import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

process.env.HC_TERMINAL_ID = "t1";
process.env.HERDR_COORDINATOR = "1";
delete process.env.HERDR_THREAD_ROLE;

const { default: extension, createWorkerTracker, createStopBatcher, formatStops, startWorkerWatcher } = await import(
  "../extension/herdr-coordinator.ts"
);

const WORKER_LABELS = { role: "worker", project: "demo", task: "Fix login", branch: "fix-login" };

const snapshot = (terminals = []) => ({ channel: null, seq: 1, terminals });
const event = (terminal, type, data) => ({ jsonrpc: "2.0", method: "event", params: { terminal, type, data, seq: 2 } });
const created = (address, extra = {}) =>
  event(address, "created", {
    address,
    name: "fix",
    parent: "t1",
    notify: true,
    labels: WORKER_LABELS,
    state: "live",
    status: null,
    turn: 0,
    ...extra,
  });
const status = (address, state, msg) => event(address, "status", { status: state ? { app: "pi", state, msg } : null });
const finished = (address, exit_code = 0) => event(address, "finished", { exit_code, reason: "exited", signal: null });

test("announces a worker's turn ending once per run of work", () => {
  const tracker = createWorkerTracker({ self: "t1" });
  assert.deepEqual(tracker.handle(snapshot()), []);
  tracker.handle(created("t9"));
  assert.deepEqual(tracker.handle(status("t9", "idle")), []);
  assert.deepEqual(tracker.handle(status("t9", "working")), []);
  assert.deepEqual(tracker.handle(status("t9", "done", "fix")), [
    { address: "t9", name: "fix", task: "Fix login", branch: "fix-login", state: "done", detail: "fix" },
  ]);
  // The same stop reported again is not news
  assert.deepEqual(tracker.handle(status("t9", "done")), []);
  assert.deepEqual(tracker.handle(event("t9", "turn", { state: "done", turn: 1 })), []);
  // New work, new stop
  tracker.handle(status("t9", "working"));
  assert.equal(tracker.handle(status("t9", "done")).length, 1);
});

test("leaves blocked, error, and exit to hc's own parent notes", () => {
  const tracker = createWorkerTracker({ self: "t1", hcNotes: true });
  tracker.handle(snapshot());
  tracker.handle(created("t9"));
  tracker.handle(status("t9", "working"));
  assert.deepEqual(tracker.handle(status("t9", "blocked", "Allow?")), []);
  assert.deepEqual(tracker.handle(status("t9", "error", "boom")), []);
  assert.deepEqual(tracker.handle(finished("t9")), []);
});

test("announces blocked, error, and exit when hc won't note them", () => {
  for (const [opts, extra] of [
    [{ hcNotes: false }, {}],
    [{ hcNotes: true }, { notify: false }],
    [{ hcNotes: true }, { parent: "t5" }],
  ]) {
    const tracker = createWorkerTracker({ self: "t1", ...opts });
    tracker.handle(snapshot());
    tracker.handle(created("t9", extra));
    tracker.handle(status("t9", "working"));
    assert.deepEqual(
      tracker.handle(status("t9", "blocked", "Allow?")).map((s) => [s.state, s.detail]),
      [["blocked", "Allow?"]],
    );
    assert.deepEqual(
      tracker.handle(status("t9", "error", "boom")).map((s) => [s.state, s.detail]),
      [["error", "boom"]],
    );
    tracker.handle(status("t9", null));
    assert.deepEqual(
      tracker.handle(finished("t9", 1)).map((s) => [s.state, s.detail]),
      [["exited", "exit 1"]],
    );
    assert.deepEqual(tracker.handle(finished("t9", 1)), []);
  }
});

test("ignores terminals that are not workers", () => {
  const tracker = createWorkerTracker({ self: "t1", hcNotes: false });
  tracker.handle(snapshot());
  tracker.handle(created("t9", { labels: {} }));
  tracker.handle(status("t9", "working"));
  assert.deepEqual(tracker.handle(status("t9", "done")), []);
  assert.deepEqual(tracker.handle(finished("t9")), []);
  // Labels can arrive after creation
  tracker.handle(created("t10", { labels: {} }));
  tracker.handle(event("t10", "labels", { labels: { ...WORKER_LABELS, where: "Demo" } }));
  tracker.handle(status("t10", "working"));
  assert.equal(tracker.handle(status("t10", "done")).length, 1);
  // Unknown terminals and junk lines are ignored
  assert.deepEqual(tracker.handle(status("t99", "done")), []);
  assert.deepEqual(tracker.handle({ jsonrpc: "2.0", method: "heartbeat" }), []);
  assert.deepEqual(tracker.handle(null), []);
});

test("does not announce stops that predate the watcher, but catches ones missed while reconnecting", () => {
  const tracker = createWorkerTracker({ self: "t1", hcNotes: false });
  const worker = (address, state, turn, extra = {}) => ({
    address,
    name: address,
    parent: "t1",
    labels: WORKER_LABELS,
    state: "live",
    status: state ? { state } : null,
    turn,
    ...extra,
  });
  assert.deepEqual(tracker.handle(snapshot([worker("t9", "done", 1), worker("t10", "working", 0), worker("t11", "working", 0)])), []);
  // After a missed/reconnect: t9 unchanged, t10 finished its turn, t11 exited
  const stops = tracker.handle(
    snapshot([worker("t9", "done", 1), worker("t10", "done", 1), worker("t11", null, 0, { state: "finished", exit_code: 0 })]),
  );
  assert.deepEqual(
    stops.map((s) => [s.address, s.state]),
    [
      ["t10", "done"],
      ["t11", "exited"],
    ],
  );
  // t9 worked and stopped again on a new turn while we weren't listening
  assert.deepEqual(
    tracker.handle(snapshot([worker("t9", "done", 2)])).map((s) => [s.address, s.state]),
    [["t9", "done"]],
  );
});

test("formats one stop as a single sentence and several as a list", () => {
  const one = formatStops([{ address: "t9", name: "fix", task: "Fix login", branch: "fix-login", state: "done" }]);
  assert.equal(one, "[herdr] Worker fix [t9] (task: Fix login, branch: fix-login) stopped: turn ended. Read it with `hc read t9`.");
  const many = formatStops([
    { address: "t9", name: "fix", task: "Fix login", state: "done" },
    { address: "t10", state: "error", detail: "boom" },
    { address: "t10", state: "exited", detail: "exit 1" },
  ]);
  assert.equal(
    many,
    [
      "[herdr] 2 workers stopped:",
      "- fix [t9] (task: Fix login) stopped: turn ended. `hc read t9`",
      "- t10 stopped: hit an error: boom, then exited (exit 1). `hc read t10`",
    ].join("\n"),
  );
});

test("batches stops that arrive close together into one message", () => {
  const sent = [];
  const timers = [];
  const batcher = createStopBatcher({
    delayMs: 2000,
    send: (text) => sent.push(text),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: () => {},
  });
  batcher.add([]);
  assert.equal(timers.length, 0);
  batcher.add([{ address: "t9", state: "done" }]);
  batcher.add([{ address: "t10", state: "done" }]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2000);
  assert.equal(sent.length, 0);
  timers[0].fn();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /2 workers stopped/);
  // Next stop starts a new batch
  batcher.add([{ address: "t11", state: "done" }]);
  assert.equal(timers.length, 2);
  batcher.cancel();
  timers[1].fn();
  assert.equal(sent.length, 1);
});

function fakeHc() {
  const procs = [];
  const spawnHc = (args) => {
    const proc = new EventEmitter();
    proc.args = args;
    proc.stdout = new PassThrough();
    proc.killed = false;
    proc.kill = () => {
      proc.killed = true;
      proc.emit("close", null);
    };
    procs.push(proc);
    return proc;
  };
  return { procs, spawnHc };
}

test("the watcher follows hc events for its own children and parses split lines", async () => {
  const { procs, spawnHc } = fakeHc();
  const got = [];
  const watcher = startWorkerWatcher({ self: "t1", hcNotes: true, spawnHc, onStops: (s) => got.push(...s) });
  assert.deepEqual(procs[0].args, ["events", "--json", "--children-of", "t1"]);
  const lines = [snapshot(), created("t9"), status("t9", "working"), status("t9", "done")]
    .map((m) => JSON.stringify(m) + "\n")
    .join("");
  procs[0].stdout.write("not json\n" + lines.slice(0, 50));
  procs[0].stdout.write(lines.slice(50));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    got.map((s) => [s.address, s.state]),
    [["t9", "done"]],
  );
  watcher.stop();
  assert.equal(procs[0].killed, true);
});

test("the watcher fails quietly when hc is missing", () => {
  const watcher = startWorkerWatcher({
    self: "t1",
    onStops: () => assert.fail("no stops expected"),
    spawnHc: () => {
      const proc = new EventEmitter();
      proc.kill = () => {};
      queueMicrotask(() => {
        proc.emit("error", Object.assign(new Error("spawn hc ENOENT"), { code: "ENOENT" }));
        proc.emit("close", -2);
      });
      return proc;
    },
  });
  watcher.stop();
});

test("the extension wakes the Coordinator with a follow-up turn and stops on shutdown", async () => {
  // A stand-in `hc` on PATH that prints a worker finishing its turn, then stays open
  const bin = mkdtempSync(path.join(os.tmpdir(), "fake-hc-"));
  const lines = [snapshot(), created("t9"), status("t9", "working"), status("t9", "done")].map((m) => JSON.stringify(m));
  const script = path.join(bin, "hc");
  writeFileSync(script, `#!/bin/sh\necho "$@" > "${bin}/args"\ncat <<'EOF'\n${lines.join("\n")}\nEOF\nexec sleep 30\n`);
  chmodSync(script, 0o755);

  const handlers = {};
  const messages = [];
  extension({
    on: (name, fn) => (handlers[name] = fn),
    registerCommand: () => {},
    sendMessage: (message, options) => messages.push({ message, options }),
  });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    handlers.session_start({ reason: "startup" }, {});
  } finally {
    process.env.PATH = oldPath;
  }
  await new Promise((r) => setTimeout(r, 2600));
  handlers.session_shutdown({ reason: "quit" }, {});
  assert.equal(readFileSync(path.join(bin, "args"), "utf8").trim(), "events --json --children-of t1");
  assert.deepEqual(messages, [
    {
      message: {
        customType: "herdr-worker-stopped",
        content: "[herdr] Worker fix [t9] (task: Fix login, branch: fix-login) stopped: turn ended. Read it with `hc read t9`.",
        display: true,
      },
      options: { triggerTurn: true, deliverAs: "followUp" },
    },
  ]);
});

test("the extension does not watch outside the Coordinator pane", () => {
  const handlers = {};
  extension({ on: (name, fn) => (handlers[name] = fn), registerCommand: () => {}, sendMessage: () => assert.fail() });
  process.env.HERDR_COORDINATOR = "0";
  const oldPath = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    handlers.session_start({ reason: "startup" }, {});
    handlers.session_shutdown({ reason: "quit" }, {});
  } finally {
    process.env.PATH = oldPath;
    process.env.HERDR_COORDINATOR = "1";
  }
});
