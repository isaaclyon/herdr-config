import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isCoordinatorLayoutActive(): boolean {
  // Explicit opt-in (set by Herdr's "Start Coordinator" on both local and remote machines)
  if (process.env.HERDR_COORDINATOR === "1") {
    return true;
  }
  const appHome = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
  const sharedPath = path.join(appHome, "shared.json");
  try {
    const raw = fs.readFileSync(sharedPath, "utf8");
    const data = JSON.parse(raw);
    return data?.layout === "coordinator";
  } catch {
    return false;
  }
}

function resolveProjectSlug(cwd: string): string {
  const wt = cwd.match(/\/([^/]+)\/\.worktrees\/[^/]+/);
  if (wt) return slugify(wt[1]) || "project";
  const hwt = cwd.match(/\/\.herdr\/worktrees\/([^/]+)\//);
  if (hwt) return slugify(hwt[1]) || "project";
  return slugify(path.basename(cwd)) || "project";
}

function projectsDir(): string {
  return process.env.HERDR_PROJECTS_DIR || path.join(os.homedir(), ".herdr", "projects");
}

const DIRECT_HINT =
  "If the user explicitly wants the Coordinator itself to do this, ask them to run /coord-direct.";

// Builds, test runs, commits, and in-place edits belong in worker threads.
const WORKER_ONLY_COMMAND =
  /\b(pnpm|npm|yarn|bun)\s+(run\s+)?(test|check|build|lint|typecheck)\b|\b(vitest|jest|pytest|tsc)\b|\bcargo\s+(build|test|check|clippy)\b|\bgo\s+(build|test)\b|\bgit\s+commit\b|\b(sed|perl)\s+(-\S+\s+)*-i/;

function guardToolCall(toolName: string, input: any, cwd: string) {
  if (toolName === "edit" || toolName === "write") {
    const target = path.resolve(cwd, String(input?.path ?? ""));
    const allowed = [projectsDir(), os.tmpdir()].some((dir) => !path.relative(dir, target).startsWith(".."));
    if (allowed) return;
    return {
      block: true,
      reason: `Coordinator pane: ${toolName} is reserved for worker threads. Spawn a worker with spawn-thread.sh and give it this change as its task (include any context you have gathered). ${DIRECT_HINT}`,
    };
  }
  if (toolName === "bash") {
    const command = String(input?.command ?? "");
    if (/spawn-thread\.sh|^\s*hc\s/.test(command) || !WORKER_ONLY_COMMAND.test(command)) return;
    return {
      block: true,
      reason: `Coordinator pane: builds, test runs, commits, and in-place edits are reserved for worker threads. Spawn a worker with spawn-thread.sh or ask an existing worker (hc send) to run this. ${DIRECT_HINT}`,
    };
  }
}

function buildCoordinatorNote(cwd: string): { project: string; text: string } {
  const project = resolveProjectSlug(cwd);
  const memoryPath = path.join(projectsDir(), project, "MEMORY.md");
  const skillPath = path.join(os.homedir(), ".pi", "agent", "skills", "project-coordinator", "SKILL.md");

  const text = [
    `You are running in Herdr's Project Coordinator layout (left-hand Coordinator pane) for project "${project}" (${cwd}).`,
    `Before your first action, read and follow the project-coordinator skill at ${skillPath}.`,
    `You coordinate; worker threads implement. Do not edit, write, or commit project files and do not run builds or test suites yourself. Any task that changes code, or needs more than a few quick reads to answer, goes to a worker thread spawned with spawn-thread.sh. Independent pieces go to separate workers in parallel.`,
    `The only files you write are MEMORY.md and plan notes. Agreement from the user ("yes", "do it", "both") means: spawn workers for it. Edits, builds, test runs, and commits are blocked in this pane; if the user explicitly wants you to do the work yourself, they can run /coord-direct.`,
    `Shared project memory lives at ${memoryPath} (hard limit: 150 lines; repo conventions stay in AGENTS.md).`,
  ].join("\n");

  return { project, text };
}

export default function (pi: ExtensionAPI) {
  // Fast no-op outside Herdr or inside spawned worker threads
  if (!process.env.HC_TERMINAL_ID || process.env.HERDR_THREAD_ROLE === "worker") {
    return;
  }

  // Track whether we already injected the one-time message for agy/pi-gravity sessions
  let agyInjectedForProject: string | null = null;
  // /coord-direct lets the user opt this session out of the worker-only guard
  let direct = false;
  const resetAgy = () => {
    agyInjectedForProject = null;
    direct = false;
  };

  pi.registerCommand("coord-direct", {
    description: "Toggle letting the Coordinator edit, build, test, and commit itself",
    handler: async (_args, ctx) => {
      direct = !direct;
      ctx.ui.notify(
        direct ? "Coordinator may now make changes itself." : "Coordinator changes go to worker threads again.",
        "info",
      );
    },
  });

  pi.on("tool_call", (event, ctx) => {
    // Only the pane started by "Start Coordinator" is guarded, not other pi sessions in the layout
    if (direct || process.env.HERDR_COORDINATOR !== "1") return;
    return guardToolCall(event.toolName, event.input, ctx.cwd || process.cwd());
  });
  pi.on("session_start", resetAgy);
  pi.on("session_tree", resetAgy);

  pi.on("before_agent_start", (event, ctx) => {
    const active = isCoordinatorLayoutActive();
    const sections = event.systemPromptOptions?.sections;

    if (!active) {
      if (sections) delete sections.herdr_coordinator;
      agyInjectedForProject = null;
      return;
    }

    const cwd = ctx.cwd || process.cwd();
    const { project, text } = buildCoordinatorNote(cwd);

    // Native pi-bolt providers (anthropic, openai-codex, etc.): patch prompt section cleanly
    if (sections) {
      sections.herdr_coordinator = text;
    }

    // pi-gravity (agy/*) delegates to Antigravity over ACP and ignores systemPromptOptions.sections,
    // so also inject a one-time context message when entering coordinator mode.
    if (ctx.model?.provider === "agy" && agyInjectedForProject !== project) {
      agyInjectedForProject = project;
      return {
        message: {
          customType: "herdr-coordinator",
          content: `[Herdr Project Coordinator]\n${text}`,
          display: false,
        },
      };
    }
  });
}
