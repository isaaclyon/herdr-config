import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const mocks = {
  herdr: `export const { appHome, layout, readTextFile, run, shared, spaces, writeTextFile,
    terminals, agents, panes, setShared, exec, notify, theme, home } = globalThis.herdr;`,
  "gpui-kit": "export class View {} export const div = globalThis.testElement;",
  "gpui-base": "export const h_flex = globalThis.testElement;",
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
const addr = "remote-host/t7";
const space = "remote-host/project-space";
let raw, loaded, calls, activeSpace, request;
const elementIds = [];
globalThis.testElement = () => {
  const el = new Proxy({}, { get(_target, key) {
    if (key === "id") return (id) => { elementIds.push(id); return el; };
    if (key === "when") return (cond, f) => cond ? f(el) : el;
    return () => el;
  } });
  return el;
};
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
  shared: (key) => key === "coord.openThread" ? request : "coordinator",
  theme: () => ({}),
  terminals: () => [{ address: "remote-host/t6", state: "live" }],
  agents: () => [],
  panes: () => [],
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

test("reopens a remembered thread without taking focus", async () => {
  const { openThreadInViewer, shownTerminal } = await import("../mods/coord-viewer-bar/viewer.js");
  loaded = JSON.parse(source);
  rhs(loaded).active = "viewer";
  activeSpace = space;
  raw = JSON.stringify(loaded);
  calls = [];

  await openThreadInViewer(addr, space, cx, { focus: false });
  assert.equal(shownTerminal(), addr);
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

test("honors an open request from the new project without showing stale controls", async () => {
  const { default: ViewerBar } = await import("../mods/coord-viewer-bar/main.js");
  loaded = JSON.parse(source);
  rhs(loaded).active = "viewer";
  terminal(loaded).content = { terminal: "remote-host/t6" };
  activeSpace = space;
  request = { addr, space };
  const bar = new ViewerBar();
  bar.init();
  calls = [];
  let spawned = false;

  bar.render({ spawn() { spawned = true; } });

  assert.equal(spawned, true);
  assert.deepEqual(calls, [], "do not return to the thread list for a valid request");
  assert.ok(elementIds.includes("cvb-back"));
  assert.ok(!elementIds.includes("cvb-cleanup"));
  assert.ok(!elementIds.includes("cvb-keep"));
});
