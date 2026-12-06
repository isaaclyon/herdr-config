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
      source: `export const { appHome, layout, readTextFile, run, shared, spaces, writeTextFile } = globalThis.herdr;`,
    };
  },
});

const source = readFileSync(new URL("../layouts/coordinator.json", import.meta.url), "utf8");
const addr = "remote-host/t7";
const space = "remote-host/project-space";
let raw, loaded, calls, activeSpace;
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
  spaces: () => [{ active: true, id: activeSpace }],
  writeTextFile: async (_path, text, expected) => {
    assert.equal(expected, raw);
    raw = text;
  },
};

for (const missing of [true, false]) {
  test(`opens a remote thread with the viewer block ${missing ? "missing" : "present"}`, async () => {
    const { openThreadInViewer, shownTerminal } = await import("../mods/coord-viewer-bar/viewer.js");
    loaded = JSON.parse(source);
    rhs(loaded).active = "viewer";
    activeSpace = space;
    if (missing) viewer(loaded).children.pop();
    else terminal(loaded).min = 150;
    raw = JSON.stringify(loaded);
    calls = [];

    await openThreadInViewer(addr, space, cx);

    const saved = JSON.parse(raw);
    assert.equal(viewer(saved).children.length, 2);
    assert.deepEqual(terminal(saved).content, { terminal: addr });
    assert.equal(viewer(saved).children[0].id, "viewer-bar");
    assert.equal(terminal(saved).min, missing ? undefined : 150);
    assert.equal(shownTerminal(), addr);
    assert.deepEqual(calls, [["pane.focus", { terminal: addr }]]);
  });
}

test("does not focus the thread if Herdr never loads the updated layout", async () => {
  const { openThreadInViewer, shownTerminal } = await import("../mods/coord-viewer-bar/viewer.js");
  loaded = JSON.parse(source);
  rhs(loaded).active = "viewer";
  terminal(loaded).content = { terminal: "remote-host/t6" };
  activeSpace = space;
  raw = JSON.stringify(loaded);
  calls = [];
  const stalled = { timer: { after(_ms, cb) { cb(); } } };

  await assert.rejects(openThreadInViewer(addr, space, stalled), /did not load/);
  assert.equal(shownTerminal(), "remote-host/t6");
  loaded = JSON.parse(raw);
  assert.equal(shownTerminal(), addr, "header follows the terminal after a late reload");
  assert.deepEqual(calls, []);
});

test("does not take focus after a project switch during reload", async () => {
  const { openThreadInViewer } = await import("../mods/coord-viewer-bar/viewer.js");
  loaded = JSON.parse(source);
  rhs(loaded).active = "viewer";
  activeSpace = space;
  raw = JSON.stringify(loaded);
  calls = [];
  const switching = {
    timer: { after(_ms, cb) { activeSpace = "other-project"; loaded = JSON.parse(raw); cb(); } },
  };

  await openThreadInViewer(addr, space, switching);
  assert.deepEqual(calls, []);
});
