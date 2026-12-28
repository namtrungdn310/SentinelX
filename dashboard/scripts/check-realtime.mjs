import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";

// Execute the real hook against a clock/socket harness: no browser or extra dependencies.
const source = await readFile(new URL("../src/useWebSocket.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env", "({})"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
let now = 0;
let nextId = 0;
let connection = null;
const effects = [];
const timers = new Map();
const sockets = [];
const received = [];
function schedule(callback, delay, repeat = false) {
  const id = ++nextId;
  timers.set(id, { callback, due: now + delay, delay, repeat });
  return id;
}
function advance(ms) {
  const target = now + ms;
  for (;;) {
    const next = [...timers.entries()].filter(([, t]) => t.due <= target)
      .sort((a, b) => a[1].due - b[1].due)[0];
    if (!next) break;
    const [id, timer] = next;
    now = timer.due;
    if (timer.repeat) timer.due += timer.delay;
    else timers.delete(id);
    timer.callback();
  }
  now = target;
}
class Socket {
  static OPEN = 1;
  readyState = 0;
  sent = [];
  constructor() { sockets.push(this); }
  open() { this.readyState = 1; this.onopen(); }
  send(message) { this.sent.push(JSON.parse(message)); }
  close() { this.readyState = 3; this.onclose?.(); }
  message(message) { this.onmessage({ data: JSON.stringify(message) }); }
}
const exports = {};
const listeners = new Map();
const events = {
  addEventListener(name, listener) { listeners.set(name, listener); },
  removeEventListener(name, listener) {
    assert.equal(listeners.get(name), listener);
    listeners.delete(name);
  },
};
const navigator = { onLine: true };
const document = { ...events, hidden: false };
const clock = {
  setInterval: (fn, delay) => schedule(fn, delay, true),
  clearInterval: (id) => timers.delete(id),
  setTimeout: (fn, delay) => schedule(fn, delay),
  clearTimeout: (id) => timers.delete(id),
};
vm.runInNewContext(outputText, {
  exports,
  require: (name) => {
    assert.equal(name, "react");
    return {
      useEffect: (fn) => effects.push(fn),
      useRef: (value) => ({ current: value }),
      useState: (value) => [value, (next) => { connection = next; }],
    };
  },
  performance: { now: () => now },
  WebSocket: Socket,
  navigator, document,
  window: {
    ...events, ...clock,
    location: { protocol: "http:", host: "controller.test" },
  },
});
exports.useWebSocket({ onMessage: (message) => received.push(message) });
const cleanups = effects.map((effect) => effect()).filter(Boolean);
sockets[0].open();
advance(5000);
assert.equal(sockets[0].sent.length, 1);
advance(10000);
assert.equal(connection, null, "An OPEN socket without pong must lose connected status");
assert.equal(sockets[0].readyState, 3);
assert.equal(sockets[0].sent.length, 1, "Pending ping deadline must not be overwritten");
advance(3000);
assert.equal(sockets.length, 2, "Timed-out socket must reconnect");
sockets[1].open();
advance(5000);
advance(37);
sockets[1].message({ event: "pong", data: {} });
assert.equal(connection.latencyMs, 37);
sockets[1].message({ event: "node_status", data: { node_id: "vm-1" } });
assert.equal(received.length, 1);
navigator.onLine = false;
listeners.get("offline")();
assert.equal(connection, null);
advance(20000);
assert.equal(sockets.length, 2);
navigator.onLine = true;
listeners.get("online")();
assert.equal(sockets.length, 3);
advance(13000);
assert.equal(sockets.length, 4, "A stalled handshake must retry");
sockets[3].open();
sockets[2].onopen();
sockets[2].message({ event: "metric_update", data: {} });
assert.equal(received.length, 1, "Superseded sockets cannot deliver messages");
listeners.get("visibilitychange")();
assert.equal(sockets[3].sent.length, 1);
for (const cleanup of cleanups) cleanup();
assert.equal(listeners.size, 0);
advance(60000);
assert.equal(sockets.length, 4, "Unmount must stop reconnecting");
assert.equal(timers.size, 0);
console.log("PASS WebSocket pong timeout, reconnect, latency, delivery and cleanup");

const syncExports = {};
const syncSource = await readFile(new URL("../src/realtimeSync.ts", import.meta.url), "utf8");
vm.runInNewContext(ts.transpileModule(syncSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: syncExports, window: clock });
let finish;
const batches = [];
const queue = syncExports.createSyncQueue(scopes => {
  batches.push([...scopes]);
  return new Promise(resolve => { finish = resolve; });
});
for (let i = 0; i < 25; i++) queue.request("incidents");
queue.request("policies");
advance(120);
assert.deepEqual(batches, [["incidents", "policies"]]);
queue.request("inventory");
queue.request("full");
advance(1000);
assert.equal(batches.length, 1, "Background reads must never overlap");
finish();
await new Promise(resolve => setImmediate(resolve));
advance(120);
assert.deepEqual(batches[1], ["inventory", "full"]);
queue.request("incidents");
queue.dispose();
finish();
await new Promise(resolve => setImmediate(resolve));
advance(2000);
assert.equal(batches.length, 2);
assert.equal(timers.size, 0);
console.log("PASS Burst coalescing, bounded in-flight synchronization, follow-up and cleanup");

const pollSource = await readFile(new URL("../src/pollLB.ts", import.meta.url), "utf8");
const lbModule = {};
const requests = [];
vm.runInNewContext(ts.transpileModule(pollSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: lbModule, document, window: clock, AbortController, performance: { now: () => now },
  require: () => ({
    fetchProjectLBStatus: (id, signal) => new Promise(resolve => requests.push({ id, signal, resolve })),
  }),
});
const updates = [];
const watch = () => lbModule.pollLB("demo", value => updates.push(value), assert.fail);
document.hidden = false;
const beforeWrite = watch();
advance(3000);
assert.equal(requests.length, 1);
beforeWrite();
assert.equal(requests[0].signal.aborted, true);
const afterWrite = watch();
requests[1].resolve("drained");
await new Promise(resolve => setImmediate(resolve));
requests[0].resolve("stale");
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(updates, ["drained"]);
document.hidden = true;
await listeners.get("visibilitychange")();
advance(5000);
assert.equal(requests.length, 2);
document.hidden = false;
const resumed = listeners.get("visibilitychange")();
requests[2].resolve("enabled");
await resumed;
assert.deepEqual(updates, ["drained", "enabled"]);
advance(2500);
assert.equal(requests.length, 4);
afterWrite();
assert.equal(requests[3].signal.aborted, true);
assert.equal(timers.size, 0);
console.log("PASS LB ignores pre-write responses and resumes immediately on tab return");

const traffic = {};
const feeds = [];
const feedSource = await readFile(new URL("../src/lbTraffic.ts", import.meta.url), "utf8");
vm.runInNewContext(ts.transpileModule(feedSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: traffic, document, window: clock, performance: { now: () => now },
  require: () => ({
    openLBTraffic: project => {
      const stream = { project, close() { this.closed = true; } };
      feeds.push(stream);
      return stream;
    },
  }),
});
let dots = [];
let refreshes = 0;
let failed = false;
const closeFeed = traffic.watchTraffic("demo", next => { dots = next; },
  () => refreshes++, value => { failed = value; });
const send = (stream, data) => stream.onmessage({ data: JSON.stringify(data) });
send(feeds[0], []);
advance(3000);
assert.equal(dots.length, 0);
assert.equal(refreshes, 0);
send(feeds[0], [["n2", 1], ["n1", 1], ["n2", 1]]);
assert.equal(refreshes, 1);
advance(100);
assert.equal(dots.length, 1);
advance(400);
assert.deepEqual(Array.from(dots, d => d.node), ["n2", "n1", "n2"]);
assert.ok(dots[2].start > dots[1].start && dots[1].start > dots[0].start);
assert.equal(traffic.ingressDots(dots).length, 3);
advance(1600);
assert.equal(dots.length, 0);
send(feeds[0], [["n1", 1], ["n2", 1], ["n1", 2], ["n2", 4], ["n2", 10]]);
advance(500);
assert.deepEqual(Array.from(dots, d => [d.node, d.count]), [["n1", 1], ["n2", 1], ["n1", 2], ["n2", 14]]);
assert.deepEqual(Array.from(traffic.ingressDots(dots), d => d.count), [1, 1, 16]);
advance(1600);

// A quick client check spans several stream messages. No simulated routing.
const burst = Array.from({ length: 30 }, (_, i) => [i % 2 ? "n2" : "n1", 1]);
for (let i = 0; i < burst.length; i += 6) {
  send(feeds[0], burst.slice(i, i + 6));
  advance(40);
}
advance(900);
assert.deepEqual(Array.from(dots.slice(0, 5), d => [d.node, d.count]), burst.slice(0, 5));
assert.deepEqual(Array.from(dots.slice(5), d => [d.node, d.count]), [["n2", 13], ["n1", 12]]);
assert.equal(traffic.ingressDots(dots).reduce((sum, d) => sum + d.count, 0), 30);
advance(1600);
assert.equal(dots.length, 0);

// Replay 30,000 dispatches in memory with skewed targets. Count each wave once.
const seen = new Map();
function inspectWaves() {
  assert.ok(dots.length <= 16);
  for (const d of dots) seen.set(d.start + "/" + d.node, d);
}
for (let i = 0; i < 300; i++) {
  send(feeds[0], [["n2", 1], ["n1", 1], ["n1", 72], ["n2", 26]]);
  advance(40);
  inspectWaves();
}
advance(350);
inspectWaves();
const sumFor = node => [...seen.values()].reduce((sum, d) => sum + (d.node === node ? d.count : 0), 0);
assert.equal(sumFor("n1"), 21900);
assert.equal(sumFor("n2"), 8100);
advance(1600);
assert.equal(dots.length, 0);
console.log("PASS 30 and 30,000 dispatches, bounded playback and exact per-target totals");
send(feeds[0], burst);
advance(100);
assert.equal(dots.length, 1);
document.hidden = true;
listeners.get("visibilitychange")();
assert.ok(feeds[0].closed);
assert.equal(dots.length, 0);
document.hidden = false;
listeners.get("visibilitychange")();
send(feeds[0], [["n2", 1]]);
advance(500);
assert.equal(dots.length, 0);
feeds[1].onerror();
assert.equal(failed, true);
advance(1800);
send(feeds[2], []);
assert.equal(failed, false);
send(feeds[2], [["n1", 1]]);
closeFeed();
advance(500);
assert.ok(feeds[2].closed);
assert.equal(dots.length, 0);
assert.equal(timers.size, 0);
console.log("PASS Live routes, order, idle, burst counts, visibility, reconnect and cleanup");

// Exercise both SVG halves with a shared animation clock, including the handoff.
const dotSource = await readFile(new URL("../src/components/TrafficDot.tsx", import.meta.url), "utf8");
const dotModule = {};
let group;
let reduced = false;
const disposeFrames = [];
const frames = new Map();
vm.runInNewContext(ts.transpileModule(dotSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, {
  exports: dotModule,
  require: name => {
    if (name === "../lbTraffic") return traffic;
    if (name === "react/jsx-runtime") return { jsx: () => null, jsxs: () => null };
    return {
      useRef: () => ({ current: group }),
      useLayoutEffect: effect => disposeFrames.push(effect()),
    };
  },
  window: { matchMedia: () => ({ matches: reduced }) },
  requestAnimationFrame: fn => { frames.set(++nextId, fn); return nextId; },
  cancelAnimationFrame: id => frames.delete(id),
});
function segment(targetY) {
  group = { visibility: "hidden", setAttribute(key, value) { this[key] = value; } };
  dotModule.TrafficDot({ dot: { node: "n1", count: 1, start: 100 }, midY: 160, targetY });
  return group;
}
function paint(at) {
  for (const [id, frame] of [...frames]) {
    frames.delete(id);
    frame(at);
  }
}
const incoming = segment();
const outgoing = segment(60);
paint(99);
assert.equal(incoming.visibility, "hidden");
paint(425);
assert.equal(incoming.visibility, "visible");
assert.match(incoming.transform, /translate\(60 160\)/);
assert.equal(outgoing.visibility, "hidden");
paint(750);
assert.equal(incoming.visibility, "hidden");
assert.equal(outgoing.visibility, "visible");
assert.match(outgoing.transform, /translate\(0 160\)/);
paint(1225);
assert.match(outgoing.transform, /translate\(80 110\)/);
paint(1700);
assert.equal(outgoing.visibility, "hidden");
assert.equal(frames.size, 0);
reduced = true;
segment(100);
assert.equal(frames.size, 0);
disposeFrames.forEach(dispose => dispose?.());
console.log("PASS SVG handoff, actual branch path, expiry and reduced motion");
