import { CompositionRoot } from "./app/CompositionRoot.ts";

const stageElement = document.getElementById("pixi-container");
const coinStageElement = document.getElementById("coin-stage");
if (!stageElement || !coinStageElement) {
  throw new Error("Missing coin flip stage elements");
}

const loadingBarElement = document.getElementById("loading-bar");

const root = new CompositionRoot({
  stageElement,
  coinStageElement,
  loadingBarElement,
});
if (import.meta.hot) import.meta.hot.dispose(() => root.destroy());
await root.start();
