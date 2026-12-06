import { Application } from "pixi.js";

/** Options for bootstrapping the minimal empty-stage application. */
export interface CompositionRootOptions {
  readonly stageElement: HTMLElement;
}

/**
 * Minimal composition root for M0 baseline bootstrap.
 * Initializes an empty PixiJS v8 Application inside `stageElement` and handles
 * concurrent `start()` calls (single-flight) as well as cancellation if
 * `destroy()` is called before `app.init()` resolves.
 */
export class CompositionRoot {
  readonly #stageElement: HTMLElement;
  #app: Application | null = null;
  #startPromise: Promise<void> | null = null;
  #destroyed = false;

  constructor(options: CompositionRootOptions) {
    this.#stageElement = options.stageElement;
  }

  /** Initializes the PixiJS application and mounts its canvas (single-flight). */
  start(): Promise<void> {
    if (this.#destroyed || this.#app) {
      return Promise.resolve();
    }
    if (this.#startPromise) {
      return this.#startPromise;
    }

    this.#startPromise = this.#init().finally(() => {
      this.#startPromise = null;
    });
    return this.#startPromise;
  }

  async #init(): Promise<void> {
    // Ensure the stage element has non-zero CSS dimensions before resizeTo init.
    if (this.#stageElement.clientWidth === 0) {
      this.#stageElement.style.width = "100%";
    }
    if (this.#stageElement.clientHeight === 0) {
      this.#stageElement.style.height = "100%";
    }

    const app = new Application();
    await app.init({
      background: "#0f172a",
      resizeTo: this.#stageElement,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      antialias: true,
    });

    if (this.#destroyed) {
      app.destroy(true, { children: true });
      return;
    }

    this.#app = app;
    this.#stageElement.appendChild(app.canvas);
  }

  /** Tears down the PixiJS application and removes its canvas. */
  destroy(): void {
    this.#destroyed = true;
    if (this.#app) {
      this.#app.destroy(true, { children: true });
      this.#app = null;
    }
  }
}
