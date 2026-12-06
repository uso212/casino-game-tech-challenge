import { CompositionRoot } from "./app/CompositionRoot.ts";

const stageElement = document.getElementById("pixi-container");
if (!stageElement) {
  throw new Error("Missing #pixi-container stage element");
}

const root = new CompositionRoot({ stageElement });
await root.start();
