import { appHome, layout, readTextFile, run, shared, setShared, writeTextFile } from "herdr";

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return null;
}

export async function openThreadInViewer(addr, cx) {
  const name = shared("layout");
  if (!name || !find(layout(), "viewer")) throw new Error("This layout has no thread viewer.");
  const path = `${appHome()}/layouts/${name}.json`;

  // Write the block into the layout file. layout.set can drop terminal blocks on save.
  for (let attempt = 0; ; attempt++) {
    const raw = await readTextFile(path);
    const tree = JSON.parse(raw ?? "null");
    const viewer = find(tree, "viewer");
    if (!viewer) throw new Error("This layout has no thread viewer.");
    const at = viewer.children.findIndex((child) => child.id === "viewer-term");
    if (viewer.children[at]?.content?.terminal === addr) break;
    const block = { id: "viewer-term", type: "block", content: { terminal: addr } };
    if (at < 0) viewer.children.push(block);
    else viewer.children[at] = block;
    try {
      await writeTextFile(path, JSON.stringify(tree, null, 2) + "\n", raw);
      break;
    } catch (err) {
      if (attempt >= 2) throw err;
    }
  }

  for (let attempt = 0; ; attempt++) {
    if (shared("layout") !== name) return;
    if (find(layout(), "viewer-term")?.content?.terminal === addr) break;
    if (attempt >= 30) throw new Error("Herdr did not load the worker terminal.");
    await new Promise((resolve) => cx.timer.after(100, () => resolve()));
  }

  setShared("coord.viewerTerminal", addr);
  run("layout.select", { stack: "rhs", child: "viewer" });
  run("pane.focus", { terminal: addr });
}
