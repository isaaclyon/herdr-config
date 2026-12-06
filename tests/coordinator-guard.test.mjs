import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const projectsDir = mkdtempSync(path.join(os.tmpdir(), "herdr-projects-"));
process.env.HC_TERMINAL_ID = "t1";
process.env.HERDR_COORDINATOR = "1";
process.env.HERDR_PROJECTS_DIR = projectsDir;
delete process.env.HERDR_THREAD_ROLE;

const { default: extension } = await import("../extension/herdr-coordinator.ts");

function load() {
  const handlers = {};
  const commands = {};
  extension({
    on: (name, fn) => (handlers[name] = fn),
    registerCommand: (name, opts) => (commands[name] = opts),
  });
  const ctx = { cwd: "/repo/demo", ui: { notify() {} } };
  const call = (toolName, input) => handlers.tool_call({ toolName, input }, ctx);
  return { call, commands, ctx };
}

test("blocks project file edits and writes in the Coordinator pane", async () => {
  const { call } = load();
  for (const tool of ["edit", "write"]) {
    const result = await call(tool, { path: "/repo/demo/src/a.ts" });
    assert.equal(result?.block, true, tool);
    assert.match(result.reason, /spawn-thread\.sh/);
  }
});

test("allows writing the project's MEMORY.md", async () => {
  const { call } = load();
  const memory = path.join(projectsDir, "demo", "MEMORY.md");
  assert.equal(await call("write", { path: memory }), undefined);
});

test("blocks builds, test runs, and commits but allows coordination commands", async () => {
  const { call } = load();
  for (const command of [
    "cd /repo/demo && timeout 300 pnpm vitest run packages/agent",
    "pnpm check",
    "npm test",
    "cargo test",
    "pytest -q",
    "git commit -m wip",
    "sed -i '' s/a/b/ file.ts",
  ]) {
    assert.equal((await call("bash", { command }))?.block, true, command);
  }
  for (const command of [
    "git status --short",
    "git log --oneline -5",
    "hc wait --children",
    "~/.pi/agent/skills/project-coordinator/spawn-thread.sh --project demo --prompt 'run pnpm test'",
    "rg -n test src",
  ]) {
    assert.equal(await call("bash", { command }), undefined, command);
  }
});

test("/coord-direct lets the Coordinator make changes itself", async () => {
  const { call, commands, ctx } = load();
  await commands["coord-direct"].handler("", ctx);
  assert.equal(await call("edit", { path: "/repo/demo/src/a.ts" }), undefined);
  await commands["coord-direct"].handler("", ctx);
  assert.equal((await call("edit", { path: "/repo/demo/src/a.ts" }))?.block, true);
});

test("leaves other pi sessions in the layout alone", async () => {
  const { call } = load();
  process.env.HERDR_COORDINATOR = "0";
  try {
    assert.equal(await call("edit", { path: "/repo/demo/src/a.ts" }), undefined);
  } finally {
    process.env.HERDR_COORDINATOR = "1";
  }
});
