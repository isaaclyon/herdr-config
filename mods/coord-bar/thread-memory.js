// Remembers which worker thread each project had open in the RHS viewer.
// The layout (and its rhs stack) is shared by every space, so on a project switch
// we note what the old project was showing and put back what the new one had.
// Lives in coord-bar because the top bar is always shown in the Coordinator layout.

import { layout, run, setShared, shared, terminals } from "herdr";

export const MEMORY_KEY = "coord.viewer";

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return null;
}

// memory: { space, threads: { [spaceId]: addr } } from shared state.
// viewing: the thread the viewer shows for memory.space right now, or null (threads list).
// Returns null when nothing changed, else { memory, show } where show is
// undefined (leave the rhs as is), null (threads list) or the thread address to reopen.
export function switchSpace(memory, space, viewing, exists) {
  const from = memory?.space ?? null;
  if (!space || from === space) return null;
  const threads = { ...(memory?.threads ?? {}) };
  if (from) {
    if (viewing) threads[from] = viewing;
    else delete threads[from];
  }
  let show = threads[space] ?? null;
  if (show && !exists(show)) {
    delete threads[space];
    show = null;
  }
  return { memory: { space, threads }, show: from ? show : undefined };
}

// What the viewer shows for `space`: a pending open request wins over the loaded terminal.
export function viewedThread(space) {
  const tree = layout();
  if (find(tree, "rhs")?.active !== "viewer") return null;
  const pending = shared("coord.openThread");
  if (pending?.space === space) return pending.addr;
  return find(tree, "viewer-term")?.content?.terminal ?? null;
}

export function syncViewerToSpace(space) {
  const memory = shared(MEMORY_KEY);
  const viewing = viewedThread(memory?.space);
  const result = switchSpace(memory, space, viewing, (addr) => terminals().some((t) => t.address === addr));
  if (!result) return;
  setShared(MEMORY_KEY, result.memory);
  if (result.show) {
    setShared("coord.openThread", { addr: result.show, space, restore: true });
    run("layout.select", { stack: "rhs", child: "viewer" });
  } else if (result.show === null) {
    run("layout.select", { stack: "rhs", child: "threads" });
  }
}
