import { appHome, layout, readTextFile, run, shared, spaces, writeTextFile } from "herdr";

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return null;
}

export function shownTerminal() {
  return find(layout(), "viewer-term")?.content?.terminal;
}

export async function openThreadInViewer(addr, space, cx, { focus = true } = {}) {
  const name = shared("layout");
  const stillViewing = () =>
    shared("layout") === name &&
    spaces().find((s) => s.active)?.id === space &&
    find(layout(), "rhs")?.active === "viewer";
  if (!name || !stillViewing()) return;
  const path = `${appHome()}/layouts/${name}.json`;

  // Write the block into the layout file. layout.set can drop terminal blocks on save.
  for (let attempt = 0; ; attempt++) {
    const raw = await readTextFile(path);
    if (!stillViewing()) return;
    const tree = JSON.parse(raw ?? "null");
    const viewer = find(tree, "viewer");
    if (!viewer) throw new Error("This layout has no thread viewer.");
    const at = viewer.children.findIndex((child) => child.id === "viewer-term");
    if (viewer.children[at]?.content?.terminal === addr) break;
    const content = { terminal: addr };
    if (at < 0) viewer.children.push({ id: "viewer-term", type: "block", content });
    else viewer.children[at].content = content;
    try {
      await writeTextFile(path, JSON.stringify(tree, null, 2) + "\n", raw);
      break;
    } catch (err) {
      if (attempt >= 2) throw err;
    }
  }

  for (let attempt = 0; ; attempt++) {
    if (!stillViewing()) return;
    if (shownTerminal() === addr) break;
    if (attempt >= 30) throw new Error("Herdr did not load the worker terminal.");
    await new Promise((resolve) => cx.timer.after(100, () => resolve()));
  }

  if (focus) run("pane.focus", { terminal: addr });
}
