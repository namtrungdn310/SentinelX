import { openLBTraffic } from "./api";

export type Dispatch = { node: string; count: number; start: number };
export const ingressMs = 650;
export const travelMs = ingressMs + 950;
const singleGapMs = 210;
const batchGapMs = 320;
const maxSingles = 5;

// Branches in a grouped batch share a start time and a single client lane.
export function ingressDots(dots: Dispatch[]) {
  const combined = new Map<number, Dispatch>();
  for (const dot of dots) {
    const existing = combined.get(dot.start);
    if (existing) existing.count += dot.count;
    else combined.set(dot.start, { ...dot });
  }
  return [...combined.values()];
}

export function watchTraffic(
  project: string,
  publish: (dots: Dispatch[]) => void,
  refresh: () => void,
  reportError: (failed: boolean) => void,
) {
  let source: EventSource | undefined;
  let retry: number | undefined;
  let flush: number | undefined;
  let expiry: number | undefined;
  let next = 0;
  let dots: Dispatch[] = [];
  // Bound visual delay to five individual dispatches, then one count per
  // destination. Keep grouping sustained traffic until the input pauses.
  const singles: string[] = [];
  const grouped = new Map<string, number>();
  let grouping = false;
  let lastInput = -Infinity;

  function expire() {
    window.clearTimeout(expiry);
    const now = performance.now();
    dots = dots.filter(dot => dot.start + travelMs > now);
    publish(dots);
    if (dots.length) expiry = window.setTimeout(expire, dots[0].start + travelMs - now + 5);
  }

  function emit() {
    flush = undefined;
    const start = performance.now();
    const single = singles.shift();
    if (single !== undefined) {
      dots = dots.concat({ node: single, count: 1, start });
      next = start + singleGapMs;
    } else {
      dots = dots.concat(Array.from(grouped, ([node, count]) => ({ node, count, start })));
      grouped.clear();
      next = start + batchGapMs;
    }
    expire();
    if (singles.length || grouped.size) flush = window.setTimeout(emit, next - start);
  }

  function stop() {
    source?.close();
    source = undefined;
    window.clearTimeout(retry);
    window.clearTimeout(expiry);
    window.clearTimeout(flush);
    flush = undefined;
    next = 0;
    singles.length = 0;
    grouped.clear();
    grouping = false;
    lastInput = -Infinity;
    dots = [];
  }

  function connect() {
    stop();
    publish([]);
    if (document.hidden) return;
    const stream = openLBTraffic(project);
    source = stream;
    stream.onmessage = event => {
      if (source !== stream) return;
      const routes: [string, number][] = JSON.parse(event.data);
      reportError(false);
      if (!routes.length) return; // keepalive
      const now = performance.now();
      if (flush === undefined && now - lastInput > batchGapMs) grouping = false;
      lastInput = now;
      for (const [node, count] of routes) {
        if (!grouping && count === 1 && singles.length < maxSingles) {
          singles.push(node);
        } else {
          grouping = true;
          grouped.set(node, (grouped.get(node) ?? 0) + count);
        }
      }
      if (flush === undefined) flush = window.setTimeout(emit, Math.max(0, next - now));
      refresh(); // pollLB throttles the real counters independently of animation.
    };
    stream.onerror = () => {
      if (source !== stream) return;
      stop();
      publish([]);
      reportError(true);
      retry = window.setTimeout(connect, 1800);
    };
  }

  document.addEventListener("visibilitychange", connect);
  connect();
  return () => {
    document.removeEventListener("visibilitychange", connect);
    stop();
  };
}
