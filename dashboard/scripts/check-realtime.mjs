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
  window: {
    location: { protocol: "http:", host: "controller.test" },
    setInterval: (fn, delay) => schedule(fn, delay, true),
    clearInterval: (id) => timers.delete(id),
    setTimeout: (fn, delay) => schedule(fn, delay),
    clearTimeout: (id) => timers.delete(id),
  },
});
exports.useWebSocket({ onMessage: (message) => received.push(message) });
const cleanups = effects.map((effect) => effect()).filter(Boolean);
sockets[0].open();
advance(8000);
assert.equal(sockets[0].sent.length, 1);
advance(24000);
assert.equal(connection, null, "An OPEN socket without pong must lose connected status");
assert.equal(sockets[0].readyState, 3);
assert.equal(sockets[0].sent.length, 1, "Pending ping deadline must not be overwritten");
advance(3000);
assert.equal(sockets.length, 2, "Timed-out socket must reconnect");
sockets[1].open();
advance(8000);
advance(37);
sockets[1].message({ event: "pong", data: {} });
assert.equal(connection.latencyMs, 37);
sockets[1].message({ event: "node_status", data: { node_id: "vm-1" } });
assert.equal(received.length, 1);
for (const cleanup of cleanups) cleanup();
advance(60000);
assert.equal(sockets.length, 2, "Unmount must stop reconnecting");
assert.equal(timers.size, 0);
console.log("PASS WebSocket pong timeout, reconnect, latency, delivery and cleanup");
