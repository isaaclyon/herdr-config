import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === "herdr"
      ? { url: "mock:herdr", shortCircuit: true }
      : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url !== "mock:herdr") return nextLoad(url, context);
    return {
      format: "module", shortCircuit: true,
      source: `export const { appHome, layout, readTextFile, run, shared, setShared, writeTextFile } = globalThis.herdr;`,
    };
  },
});

const source = readFileSync(new URL("../layouts/coordinator.json", import.meta.url), "utf8");
const addr = "remote-host/t7";
let raw, loaded, calls;
const rhs = (tree) => tree.children[1].children[1];
const viewer = (tree) => rhs(tree).children[1];
const terminal = (tree) => viewer(tree).children.find((node) => node.id === "viewer-term");
const cx = { timer: { after(_ms, cb) { loaded = JSON.parse(raw); cb(); } } };

globalThis.herdr = {
  appHome: () => "/herdr",
  layout: () => loaded,
  readTextFile: async (path) => {
    assert.equal(path, "/herdr/layouts/coordinator.json");
    return raw;
  },
  run: (name, args) => {
    assert.equal(terminal(loaded)?.content.terminal, addr, "do not select or focus an unloaded terminal");
    calls.push([name, args]);
  },
  shared: () => "coordinator",
  setShared: (key, value) => calls.push([key, value]),
  writeTextFile: async (_path, text, expected) => {
    assert.equal(expected, raw);
    raw = text;
  },
};

for (const missing of [true, false]) {
  test(`opens a remote thread with the viewer block ${missing ? "missing" : "present"}`, async () => {
    const { openThreadInViewer } = await import("../mods/coord-bar/viewer.js");
    loaded = JSON.parse(source);
    if (missing) viewer(loaded).children.pop();
    raw = JSON.stringify(loaded);
    calls = [];

    await openThreadInViewer(addr, cx);

    const saved = JSON.parse(raw);
    assert.equal(viewer(saved).children.length, 2);
    assert.deepEqual(terminal(saved).content, { terminal: addr });
    assert.equal(viewer(saved).children[0].id, "viewer-bar");
    assert.equal(rhs(saved).active, "threads", "leave saved navigation alone");
    assert.deepEqual(calls, [
      ["coord.viewerTerminal", addr],
      ["layout.select", { stack: "rhs", child: "viewer" }],
      ["pane.focus", { terminal: addr }],
    ]);
  });
}

test("does not focus the thread if Herdr never loads the updated layout", async () => {
  const { openThreadInViewer } = await import("../mods/coord-bar/viewer.js");
  loaded = JSON.parse(source);
  raw = source;
  calls = [];
  const stalled = { timer: { after(_ms, cb) { cb(); } } };

  await assert.rejects(openThreadInViewer(addr, stalled), /did not load/);
  assert.deepEqual(calls, []);
});
