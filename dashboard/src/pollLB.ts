import { fetchProjectLBStatus } from "./api";
import type { ProjectLBStatus } from "./types";

// One outstanding read per view. Invalidate even a response already being decoded
// when a write starts, a WebSocket revision arrives or the tab is hidden.
export function pollLB(
  projectId: string,
  receive: (status: ProjectLBStatus) => void,
  fail: (error: unknown) => void,
  refresh?: { current: (() => void) | null },
) {
  let current: AbortController | undefined;
  let timer: number | undefined;
  let reading = false;
  let lastRead = -Infinity;
  const stop = () => {
    reading = false;
    window.clearTimeout(timer);
    current?.abort();
  };
  const poll = async () => {
    stop();
    if (document.hidden) return;
    reading = true;
    lastRead = performance.now();
    current = new AbortController();
    const { signal } = current;
    try {
      const result = await fetchProjectLBStatus(projectId, signal);
      if (!signal.aborted) receive(result);
    } catch (error) {
      if (!signal.aborted) fail(error);
    }
    if (!signal.aborted) {
      reading = false;
      timer = window.setTimeout(poll, 2500);
    }
  };
  // Coalesce counter refreshes during sustained traffic, never abort an active read.
  if (refresh) refresh.current = () => {
    if (reading || document.hidden) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(poll, Math.max(0, lastRead + 450 - performance.now()));
  };
  document.addEventListener("visibilitychange", poll);
  void poll();
  return () => {
    if (refresh) refresh.current = null;
    document.removeEventListener("visibilitychange", poll);
    stop();
  };
}
