import { Application } from "pixi.js";

const FALLBACK_WIDTH = 320;
const FALLBACK_HEIGHT = 240;

/**
 * Owns the PixiJS v8 `Application` lifecycle for a host DOM element.
 *
 * Handles async `init()` cancellation when `destroy()` is called mid-boot
 * and guards against zero-sized stage elements before WebGL initialization.
 */
export class PixiStage {
  readonly #stageEl: HTMLElement;
  #app: Application | null = null;
  #initPromise: Promise<void> | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #isReady = false;
  #destroyed = false;

  constructor(stageEl: HTMLElement) {
    this.#stageEl = stageEl;
  }

  /** Initializes and mounts the PixiJS `Application` into the host element. */
  async init(): Promise<void> {
    if (this.#destroyed) return;
    if (this.#initPromise) return this.#initPromise;

    this.#initPromise = this.#bootstrap();
    return this.#initPromise;
  }

  /** Active PixiJS `Application` once ready, or `null` before init / after destroy. */
  get app(): Application | null {
    return this.#app;
  }

  /** Whether the PixiJS `Application` has finished initializing and is not destroyed. */
  get isReady(): boolean {
    return this.#isReady;
  }

  /** Destroys the PixiJS `Application` and releases all GPU resources. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#isReady = false;

    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;

    const app = this.#app;
    this.#app = null;
    if (app) {
      app.destroy(true, { children: true, texture: true });
    }
  }

  async #bootstrap(): Promise<void> {
    const app = new Application();
    const resolution =
      typeof window !== "undefined"
        ? Math.min(window.devicePixelRatio || 1, 2)
        : 1;
    const hasZeroSize = this.#hasExplicitZeroDimensions();

    try {
      await app.init({
        ...(hasZeroSize
          ? { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT }
          : { resizeTo: this.#stageEl }),
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution,
      });
    } catch (error: unknown) {
      this.#initPromise = null;
      if (this.#destroyed) return;
      throw error;
    }

    if (this.#destroyed) {
      app.destroy(true, { children: true, texture: true });
      return;
    }

    this.#app = app;
    this.#isReady = true;

    if (app.canvas && typeof this.#stageEl.appendChild === "function") {
      this.#stageEl.appendChild(app.canvas);
    }

    if (hasZeroSize) {
      this.#watchForNonZeroSize(app);
    }
  }

  #hasExplicitZeroDimensions(): boolean {
    const el = this.#stageEl;
    if (
      typeof el.clientWidth !== "number" ||
      typeof el.clientHeight !== "number"
    ) {
      return false;
    }
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      return false;
    }
    if (typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return false;
      }
    }
    return true;
  }

  #watchForNonZeroSize(app: Application): void {
    if (typeof ResizeObserver === "undefined") return;
    if (typeof Element !== "undefined" && !(this.#stageEl instanceof Element)) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (this.#destroyed || this.#app !== app) {
        observer.disconnect();
        return;
      }
      if (!this.#hasExplicitZeroDimensions()) {
        app.resizeTo = this.#stageEl;
        app.resize();
        observer.disconnect();
        if (this.#resizeObserver === observer) {
          this.#resizeObserver = null;
        }
      }
    });
    this.#resizeObserver = observer;
    observer.observe(this.#stageEl);
  }
}
