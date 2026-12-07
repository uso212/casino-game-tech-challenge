import { Application, FillGradient, Graphics } from "pixi.js";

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
  #background: Graphics | null = null;
  #backgroundGradient: FillGradient | null = null;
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

  /** Returns the visible stage height above an overlapping bottom controls dock. */
  getCoinAreaHeight(width: number, height: number): number {
    const dock = this.#stageEl.ownerDocument?.querySelector(".controls");
    if (!dock) return height;

    const stage = this.#stageEl.getBoundingClientRect();
    const controls = dock.getBoundingClientRect();
    const centerX = stage.left + width / 2;
    if (
      controls.width === 0 ||
      controls.height === 0 ||
      controls.left >= centerX ||
      controls.right <= centerX ||
      controls.top <= stage.top ||
      controls.top >= stage.bottom
    ) {
      return height;
    }
    return Math.min(height, controls.top - stage.top);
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
      if (this.#background) app.renderer.off("resize", this.#resizeBackground);
      app.destroy(true, { children: true, texture: true });
    }
    this.#backgroundGradient?.destroy();
    this.#backgroundGradient = null;
    this.#background = null;
  }

  async #bootstrap(): Promise<void> {
    const resolution =
      typeof window !== "undefined"
        ? Math.min(window.devicePixelRatio || 1, 2)
        : 1;
    const hasZeroSize = this.#hasExplicitZeroDimensions();
    const baseOptions = {
      ...(hasZeroSize
        ? { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT }
        : { resizeTo: this.#stageEl }),
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution,
    };

    let app = new Application();
    try {
      await app.init(baseOptions);
    } catch (webglError: unknown) {
      app.destroy(true, { children: true, texture: true });
      if (this.#destroyed) {
        this.#initPromise = null;
        return;
      }
      // Fall back to Pixi's CanvasRenderer when WebGL/GLES fails (e.g. older Android WebViews).
      app = new Application();
      try {
        await app.init({ ...baseOptions, preference: "canvas" });
      } catch {
        this.#initPromise = null;
        if (this.#destroyed) return;
        throw webglError;
      }
    }

    if (this.#destroyed) {
      app.destroy(true, { children: true, texture: true });
      return;
    }

    this.#app = app;
    this.#mountBackground(app);
    this.#isReady = true;

    if (app.canvas && typeof this.#stageEl.appendChild === "function") {
      this.#stageEl.appendChild(app.canvas);
    }

    if (hasZeroSize) {
      this.#watchForNonZeroSize(app);
    }
  }

  #mountBackground(app: Application): void {
    // The gradient uses a DOM canvas to create its texture.
    if (!app.canvas?.ownerDocument) return;

    const gradient = new FillGradient({
      type: "radial",
      textureSpace: "local",
      center: { x: 0.5, y: 0.42 },
      outerCenter: { x: 0.5, y: 0.42 },
      innerRadius: 0,
      outerRadius: 0.65,
      colorStops: [
        { offset: 0, color: 0x253c50 },
        { offset: 0.54, color: 0x14263a },
        { offset: 1, color: 0x090f1c },
      ],
    });
    const background = new Graphics().rect(0, 0, 1, 1).fill(gradient);
    background.eventMode = "none";
    this.#backgroundGradient = gradient;
    this.#background = background;
    app.stage.addChild(background);
    this.#resizeBackground();
    app.renderer.on("resize", this.#resizeBackground);
  }

  readonly #resizeBackground = (): void => {
    if (!this.#app || !this.#background) return;
    const { width, height } = this.#app.screen;
    this.#background.scale.set(width, height);
  };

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
