import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";

const mocks = {
  herdr: "export const { layout, run, setShared, shared, terminals } = globalThis.herdr;",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    return Object.hasOwn(mocks, specifier)
      ? { url: `mock:${specifier}`, shortCircuit: true }
      : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    return url.startsWith("mock:")
      ? { format: "module", shortCircuit: true, source: mocks[url.slice(5)] }
      : nextLoad(url, context);
  },
});

const source = readFileSync(new URL("../layouts/coordinator.json", import.meta.url), "utf8");
const rhs = (tree) => tree.children[1].children[1];
const terminal = (tree) => rhs(tree).children[1].children.find((node) => node.id === "viewer-term");

let loaded, store, live, calls;
globalThis.herdr = {
  layout: () => loaded,
  shared: (key) => store[key],
  setShared: (key, value) => { store[key] = value; },
  terminals: () => live.map((address) => ({ address })),
  run: (name, args) => {
    calls.push([name, args]);
    if (name === "layout.select" && args.stack === "rhs") rhs(loaded).active = args.child;
  },
};

const { MEMORY_KEY, switchSpace, syncViewerToSpace } = await import("../mods/coord-bar/thread-memory.js");

beforeEach(() => {
  loaded = JSON.parse(source);
  store = {};
  live = ["host/t1", "host/t2"];
  calls = [];
});

// What the viewer bar does with an open request once it loads the terminal.
function openInViewer(addr) {
  rhs(loaded).active = "viewer";
  terminal(loaded).content = { terminal: addr };
  store["coord.openThread"] = null;
}

test("restores a project's open thread after visiting another project", () => {
  syncViewerToSpace("A");
  assert.deepEqual(calls, [], "first sight of a project leaves the viewer alone");
  openInViewer("host/t1");

  syncViewerToSpace("B");
  assert.equal(rhs(loaded).active, "threads", "B had no open thread");
  assert.deepEqual(store[MEMORY_KEY], { space: "B", threads: { A: "host/t1" } });

  calls = [];
  syncViewerToSpace("A");
  assert.deepEqual(store["coord.openThread"], { addr: "host/t1", space: "A", restore: true });
  assert.deepEqual(calls, [["layout.select", { stack: "rhs", child: "viewer" }]]);
  assert.equal(store[MEMORY_KEY].space, "A");
});

test("swaps between two projects' threads", () => {
  syncViewerToSpace("A");
  openInViewer("host/t1");
  syncViewerToSpace("B");
  openInViewer("host/t2");

  syncViewerToSpace("A");
  assert.equal(store["coord.openThread"].addr, "host/t1");
  assert.equal(rhs(loaded).active, "viewer");
  openInViewer("host/t1");

  syncViewerToSpace("B");
  assert.deepEqual(store["coord.openThread"], { addr: "host/t2", space: "B", restore: true });
  assert.equal(rhs(loaded).active, "viewer");
});

test("remembers a thread that was still opening when the project changed", () => {
  syncViewerToSpace("A");
  rhs(loaded).active = "viewer";
  terminal(loaded).content = { terminal: "host/t2" };
  store["coord.openThread"] = { addr: "host/t1", space: "A" };

  syncViewerToSpace("B");
  assert.deepEqual(store[MEMORY_KEY].threads, { A: "host/t1" });
});

test("going back to the thread list forgets the project's thread", () => {
  syncViewerToSpace("A");
  openInViewer("host/t1");
  syncViewerToSpace("B");
  syncViewerToSpace("A");
  openInViewer("host/t1");
  rhs(loaded).active = "threads"; // ← Threads, Cleanup or a failed open

  syncViewerToSpace("B");
  calls = [];
  syncViewerToSpace("A");
  assert.deepEqual(store[MEMORY_KEY].threads, {});
  assert.equal(store["coord.openThread"], null);
  assert.deepEqual(calls, [["layout.select", { stack: "rhs", child: "threads" }]]);
});

test("falls back to the thread list when the remembered terminal is gone", () => {
  syncViewerToSpace("A");
  openInViewer("host/t1");
  syncViewerToSpace("B");
  live = ["host/t2"];

  calls = [];
  syncViewerToSpace("A");
  assert.deepEqual(store[MEMORY_KEY], { space: "A", threads: {} });
  assert.equal(store["coord.openThread"], null);
  assert.deepEqual(calls, [["layout.select", { stack: "rhs", child: "threads" }]]);
});

test("does nothing while the project stays the same", () => {
  assert.equal(switchSpace({ space: "A", threads: { A: "host/t1" } }, "A", null, () => true), null);
  assert.equal(switchSpace({ space: "A", threads: {} }, undefined, null, () => true), null);
});
