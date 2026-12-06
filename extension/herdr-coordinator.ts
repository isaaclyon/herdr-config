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

function buildCoordinatorNote(cwd: string): { project: string; text: string } {
  const project = resolveProjectSlug(cwd);
  const projectsDir = process.env.HERDR_PROJECTS_DIR || path.join(os.homedir(), ".herdr", "projects");
  const memoryPath = path.join(projectsDir, project, "MEMORY.md");
  const skillPath = path.join(os.homedir(), ".pi", "agent", "skills", "project-coordinator", "SKILL.md");

  const text = [
    `You are running in Herdr's Project Coordinator layout (left-hand Coordinator pane) for project "${project}" (${cwd}).`,
    `Before your first action, read and follow the project-coordinator skill at ${skillPath}.`,
    `You coordinate; worker threads implement. Do not edit, write, or commit project files and do not run builds or test suites yourself. Any task that changes code, or needs more than a few quick reads to answer, goes to a worker thread spawned with spawn-thread.sh. Independent pieces go to separate workers in parallel.`,
    `The only files you write are MEMORY.md and plan notes. If the user asks you to make a change directly, spawn a worker for it unless they explicitly say to do it yourself.`,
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
  const resetAgy = () => {
    agyInjectedForProject = null;
  };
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
