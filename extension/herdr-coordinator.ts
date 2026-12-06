import { spawn, type ChildProcess } from "node:child_process";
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

// ---------------------------------------------------------------------------
// Worker stop notifications
//
// The Coordinator follows `hc events --json --children-of $HC_TERMINAL_ID`: a
// snapshot line ({seq, terminals}) followed by JSON-RPC `event` notifications
// (created, labels, status, turn, finished, removed, ...) and `missed` + a fresh
// snapshot when it falls behind. It is a passive subscription: it does not mark
// a child's news as seen, so the agent's own `hc wait --children any` still
// returns the same stops.
//
// hc itself already types a note into the parent when a child blocks, errors,
// or exits (unless the child has notify off or config sets `notes = false`).
// It says nothing when a turn simply ends (`done`), so that is the main gap
// filled here; the other stops are announced only when hc will not note them.
// ---------------------------------------------------------------------------

export type StopState = "done" | "blocked" | "error" | "exited";

export interface WorkerStop {
  address: string;
  name?: string;
  task?: string;
  branch?: string;
  state: StopState;
  detail?: string;
}

interface TrackedTerminal {
  name?: string;
  parent?: string | null;
  notify?: boolean;
  labels: Record<string, string>;
  status: string | null;
  turn: number;
  finished: boolean;
  // The stop already announced for the current run of work; cleared when it works again
  announced: string | null;
}

const STOP_STATUSES = new Set(["done", "blocked", "error"]);

export function createWorkerTracker(opts: { self: string; hcNotes?: boolean }) {
  const terminals = new Map<string, TrackedTerminal>();
  let seeded = false;

  const isWorker = (t: TrackedTerminal) => t.labels.role === "worker";
  // hc already notes blocked/error/exit to the parent; don't wake the agent twice
  const hcWillNote = (t: TrackedTerminal, state: StopState) =>
    state !== "done" && opts.hcNotes !== false && t.notify !== false && t.parent === opts.self;

  function stop(address: string, t: TrackedTerminal, state: StopState, detail?: string): WorkerStop[] {
    if (!isWorker(t) || t.announced === state) return [];
    t.announced = state;
    if (hcWillNote(t, state)) return [];
    return [{ address, name: t.name, task: t.labels.task, branch: t.labels.branch, state, detail }];
  }

  function fromData(data: any): TrackedTerminal {
    return {
      name: data?.name ?? undefined,
      parent: data?.parent ?? null,
      notify: data?.notify,
      labels: { ...(data?.labels ?? {}) },
      status: data?.status?.state ?? null,
      turn: Number(data?.turn ?? 0),
      finished: data?.state === "finished",
      announced: null,
    };
  }

  function exitDetail(data: any): string | undefined {
    if (data?.exit_code != null) return `exit ${data.exit_code}`;
    if (data?.signal != null) return `signal ${data.signal}`;
    return data?.reason ?? undefined;
  }

  function onStatus(address: string, t: TrackedTerminal, status: any): WorkerStop[] {
    const state = status?.state ?? null;
    t.status = state;
    if (!STOP_STATUSES.has(state)) {
      t.announced = null;
      return [];
    }
    return stop(address, t, state, typeof status?.msg === "string" ? status.msg : undefined);
  }

  // A (re)connect snapshot: announce only stops that happened while we were not listening
  function onSnapshot(list: any[]): WorkerStop[] {
    const out: WorkerStop[] = [];
    const next = new Map<string, TrackedTerminal>();
    for (const data of list) {
      const address = String(data?.address ?? "");
      if (!address) continue;
      const fresh = fromData(data);
      const prev = terminals.get(address);
      if (!seeded || !prev) {
        // Don't announce stops that predate the watcher; remember them as already known
        fresh.announced = fresh.finished ? "exited" : STOP_STATUSES.has(fresh.status!) ? fresh.status : null;
      } else {
        // A new turn since we last looked is new work, even if it stopped the same way
        fresh.announced = fresh.turn === prev.turn ? prev.announced : null;
        if (fresh.finished && !prev.finished) {
          out.push(...stop(address, fresh, "exited", exitDetail(data)));
        } else if (!fresh.finished) {
          out.push(...onStatus(address, fresh, data?.status));
        }
      }
      next.set(address, fresh);
    }
    terminals.clear();
    for (const [k, v] of next) terminals.set(k, v);
    seeded = true;
    return out;
  }

  function onEvent(params: any): WorkerStop[] {
    const address = String(params?.terminal ?? "");
    const data = params?.data ?? {};
    if (!address) return [];
    if (params.type === "created") {
      terminals.set(address, fromData({ ...data, status: null }));
      return [];
    }
    if (params.type === "removed") {
      terminals.delete(address);
      return [];
    }
    const t = terminals.get(address);
    if (!t) return [];
    switch (params.type) {
      case "labels":
        t.labels = { ...(data.labels ?? {}) };
        return [];
      case "status":
        return onStatus(address, t, data.status);
      case "turn":
        t.turn = Number(data.turn ?? t.turn);
        return [];
      case "finished":
        if (t.finished) return [];
        t.finished = true;
        return stop(address, t, "exited", exitDetail(data));
      default:
        return [];
    }
  }

  /** Feed one parsed `hc events --json` line; returns newly stopped workers. */
  function handle(msg: any): WorkerStop[] {
    if (!msg || typeof msg !== "object") return [];
    if (Array.isArray(msg.terminals)) return onSnapshot(msg.terminals);
    if (msg.method === "event") return onEvent(msg.params);
    return [];
  }

  return { handle };
}

function describeStop(s: WorkerStop): string {
  switch (s.state) {
    case "done":
      return "turn ended";
    case "blocked":
      return s.detail ? `blocked (${s.detail})` : "blocked, waiting for input";
    case "error":
      return s.detail ? `hit an error: ${s.detail}` : "hit an error";
    case "exited":
      return s.detail ? `exited (${s.detail})` : "exited";
  }
}

function describeWorker(s: WorkerStop): string {
  const extra = [s.task && `task: ${s.task}`, s.branch && `branch: ${s.branch}`].filter(Boolean).join(", ");
  const who = s.name ? `${s.name} [${s.address}]` : s.address;
  return extra ? `${who} (${extra})` : who;
}

/** One short chat message for a batch of stops, one line per worker. */
export function formatStops(stops: WorkerStop[]): string {
  // Merge several stops of one worker (e.g. error, then exit) into one line
  const byAddress = new Map<string, WorkerStop[]>();
  for (const s of stops) byAddress.set(s.address, [...(byAddress.get(s.address) ?? []), s]);
  const lines = [...byAddress.entries()].map(([address, list]) => {
    const what = list.map(describeStop).join(", then ");
    return { address, text: `${describeWorker(list[list.length - 1])} stopped: ${what}.` };
  });
  if (lines.length === 1) {
    const [{ address, text }] = lines;
    return `[herdr] Worker ${text} Read it with \`hc read ${address}\`.`;
  }
  return [
    `[herdr] ${lines.length} workers stopped:`,
    ...lines.map(({ address, text }) => `- ${text} \`hc read ${address}\``),
  ].join("\n");
}

/** Collects stops for `delayMs` after the first one, then sends them as one message. */
export function createStopBatcher(opts: {
  delayMs?: number;
  send: (text: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}) {
  const delayMs = opts.delayMs ?? 2000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let pending: WorkerStop[] = [];
  let timer: unknown = null;

  function flush() {
    timer = null;
    const batch = pending;
    pending = [];
    if (batch.length) opts.send(formatStops(batch));
  }

  return {
    add(stops: WorkerStop[]) {
      if (!stops.length) return;
      pending.push(...stops);
      if (timer === null) timer = setTimer(flush, delayMs);
    },
    flush() {
      if (timer !== null) clearTimer(timer);
      flush();
    },
    cancel() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      pending = [];
    },
  };
}

function hcNotesEnabled(): boolean {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  try {
    const raw = fs.readFileSync(path.join(base, "herdr-core", "config.toml"), "utf8");
    return !/^\s*notes\s*=\s*false\b/m.test(raw);
  } catch {
    return true;
  }
}

/**
 * Follows `hc events` for this terminal's children and calls `onStops` for each
 * worker that stops. Restarts the stream with backoff if it ends; stays quiet if
 * `hc` is missing or fails.
 */
export function startWorkerWatcher(opts: {
  self: string;
  onStops: (stops: WorkerStop[]) => void;
  spawnHc?: (args: string[]) => ChildProcess;
  hcNotes?: boolean;
}) {
  const spawnHc =
    opts.spawnHc ?? ((args) => spawn("hc", args, { stdio: ["ignore", "pipe", "ignore"], env: process.env }));
  // One tracker for the watcher's lifetime, so a reconnect snapshot catches stops missed while down
  const tracker = createWorkerTracker({ self: opts.self, hcNotes: opts.hcNotes ?? hcNotesEnabled() });
  let child: ChildProcess | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let backoff = 2000;

  const kill = () => child?.kill();

  function connect() {
    if (stopped) return;
    let proc: ChildProcess;
    try {
      proc = spawnHc(["events", "--json", "--children-of", opts.self]);
    } catch {
      return scheduleRetry();
    }
    child = proc;
    let buffer = "";
    proc.stdout?.setEncoding?.("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      backoff = 2000;
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const stops = tracker.handle(JSON.parse(line));
          if (stops.length) opts.onStops(stops);
        } catch {
          // Ignore malformed lines and callback failures
        }
      }
    });
    proc.on("error", () => {}); // ENOENT etc.; "close" follows
    proc.on("close", () => {
      if (child === proc) child = null;
      scheduleRetry();
    });
  }

  function scheduleRetry() {
    if (stopped || retry) return;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, backoff);
    retry.unref?.();
    backoff = Math.min(backoff * 2, 60_000);
  }

  process.once("exit", kill);
  connect();

  return {
    stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
      retry = null;
      process.removeListener("exit", kill);
      kill();
      child = null;
    },
  };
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
  // Wake the Coordinator when one of its worker threads stops
  let watcher: { stop(): void } | null = null;
  let batcher: ReturnType<typeof createStopBatcher> | null = null;
  const stopWatching = () => {
    watcher?.stop();
    batcher?.cancel();
    watcher = null;
    batcher = null;
  };
  const startWatching = () => {
    stopWatching();
    if (process.env.HERDR_COORDINATOR !== "1") return;
    try {
      const b = createStopBatcher({
        send: (text) => {
          try {
            pi.sendMessage(
              { customType: "herdr-worker-stopped", content: text, display: true },
              { triggerTurn: true, deliverAs: "followUp" },
            );
          } catch {
            // Never let a notification break the session
          }
        },
      });
      batcher = b;
      watcher = startWorkerWatcher({ self: process.env.HC_TERMINAL_ID!, onStops: (stops) => b.add(stops) });
    } catch {
      stopWatching();
    }
  };

  pi.on("session_start", () => {
    resetAgy();
    startWatching();
  });
  pi.on("session_shutdown", stopWatching);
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
