import { Container, Graphics, Text, type Ticker } from "pixi.js";

import type {
  CoinPick,
  PresentationHandle,
  PresenterPort,
  PresentFlipOptions,
  RoundDto,
} from "../../contracts/index.ts";
import type { PixiStage } from "../../engine/pixi/index.ts";

/** Visual animation states driven by the coin presenter state machine. */
export type CoinVisualState =
  | "idle"
  | "anticipation"
  | "spin"
  | "landing_bounce"
  | "win_celebration";

/** Optional hooks for observing `PixiCoinPresenter` visual state transitions. */
export interface PixiCoinPresenterOptions {
  readonly onStateChange?: (visualState: string) => void;
}

const TWO_PI = Math.PI * 2;
const ANGLE_EPSILON = 1e-12;
const DEFAULT_EXTRA_TURNS = 4;

const ANTICIPATION_DURATION_S = 0.1;
const SPIN_DURATION_S = 0.65;
const BOUNCE_DURATION_S = 0.18;
const CELEBRATION_DURATION_S = 0.35;
const TURBO_SPIN_DURATION_S = 0.14;
const TURBO_BOUNCE_DURATION_S = 0.055;
const TURBO_CELEBRATION_DURATION_S = 0.11;

const MAX_DT_S = 0.1;
const FALLBACK_STEP_MS = 16;
const FALLBACK_STEP_S = FALLBACK_STEP_MS / 1000;

const COIN_RADIUS = 64;
const ARC_HEIGHT = 96;
const ARC_TOP_MARGIN = 8;
const PARTICLE_POOL_SIZE = 24;
const PARTICLE_GRAVITY = 420;

interface ActiveFlip {
  readonly roundId: string;
  readonly playbackToken: string;
  readonly startAngle: number;
  readonly landingAngle: number;
  readonly isWin: boolean;
  readonly turbo: boolean;
  stateElapsed: number;
  settled: boolean;
  readonly resolve: () => void;
}

interface PooledParticle {
  readonly graphic: Graphics;
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
}

interface VisualStateController {
  enter(ctx: ActiveFlip | null): void;
  update(ctx: ActiveFlip | null, dt: number): CoinVisualState | null;
  exit(ctx: ActiveFlip | null): void;
}

/**
 * Computes the strictly forward terminal angle for a coin flip so it always
 * lands on the exact authoritative face (`heads = 0`, `tails = π` mod `2π`)
 * from any starting, fractional, or interrupted angle.
 */
export function computeCoinLandingAngle(
  currentAngle: number,
  targetFace: CoinPick,
  extraTurns = DEFAULT_EXTRA_TURNS,
): number {
  const targetMod = targetFace === "heads" ? 0 : Math.PI;
  const turns = Math.max(0, Math.floor(extraTurns));
  const normalizedCurrent = ((currentAngle % TWO_PI) + TWO_PI) % TWO_PI;
  let forwardDelta = (targetMod - normalizedCurrent + TWO_PI) % TWO_PI;
  if (Math.abs(forwardDelta - TWO_PI) < ANGLE_EPSILON) {
    forwardDelta = 0;
  }
  return currentAngle + forwardDelta + turns * TWO_PI;
}

/**
 * PixiJS v8 coin presenter implementing `PresenterPort`.
 *
 * Drives `anticipation -> spin -> landing_bounce -> win_celebration / idle`
 * via `enter` / `update(dt)` / `exit` controllers on Pixi's `Ticker`, with a
 * deterministic timer fallback when the stage is not yet initialized.
 */
export class PixiCoinPresenter implements PresenterPort {
  readonly #stage: PixiStage;
  readonly #onStateChange?: (visualState: string) => void;
  readonly #controllers: Record<CoinVisualState, VisualStateController>;

  #visualState: CoinVisualState = "idle";
  #currentAngle = 0;
  #arcHeight = ARC_HEIGHT;
  #active: ActiveFlip | null = null;
  #destroyed = false;

  #tickerAttached = false;
  #resizeAttached = false;
  #fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  #root: Container | null = null;
  #coinContainer: Container | null = null;
  #headsFace: Container | null = null;
  #tailsFace: Container | null = null;
  #shadow: Graphics | null = null;
  #glowRing: Graphics | null = null;
  #particlePool: PooledParticle[] = [];

  constructor(stage: PixiStage, options?: PixiCoinPresenterOptions) {
    this.#stage = stage;
    this.#onStateChange = options?.onStateChange;
    this.#controllers = this.#createControllers();
  }

  /** Current coin flip angle in radians (`0` mod `2π` = heads, `π` mod `2π` = tails). */
  get currentAngle(): number {
    return this.#currentAngle;
  }

  /** Current visual sub-state of the coin presentation state machine. */
  get visualState(): CoinVisualState {
    return this.#visualState;
  }

  /** Starts a visual flip presentation for an authoritative round result. */
  presentFlip(
    round: RoundDto,
    options: PresentFlipOptions,
  ): PresentationHandle {
    if (this.#destroyed) {
      return { promise: Promise.resolve(), cancel: () => undefined };
    }

    this.#cancelActive();

    const startAngle = this.#currentAngle;
    const landingAngle = computeCoinLandingAngle(
      startAngle,
      round.result,
      options.turbo ? 1 : DEFAULT_EXTRA_TURNS,
    );
    const isWin = round.payout > 0 || round.result === round.pick;

    let resolve!: () => void;
    const promise = new Promise<void>((complete) => {
      resolve = complete;
    });

    const active: ActiveFlip = {
      roundId: round.id,
      playbackToken: options.playbackToken,
      startAngle,
      landingAngle,
      isWin,
      turbo: options.turbo,
      stateElapsed: 0,
      settled: false,
      resolve,
    };

    this.#active = active;
    this.#ensureScene();
    this.#layoutScene();
    this.#transitionTo(options.turbo ? "spin" : "anticipation", active);
    this.#startDriver();

    return {
      promise,
      cancel: () => {
        this.#cancelActiveIf(active);
      },
    };
  }

  /**
   * Immediately snaps an active flip matching `(roundId, playbackToken)` to
   * its exact terminal angle and resolves its completion promise once.
   */
  skip(roundId: string, playbackToken: string): void {
    const active = this.#active;
    if (
      !active ||
      active.settled ||
      active.roundId !== roundId ||
      active.playbackToken !== playbackToken
    ) {
      return;
    }

    this.#currentAngle = active.landingAngle;
    this.#stopDriver();
    this.#transitionTo("idle", null);
    this.#applyCoinPose(0, 1, 1);
    this.#completeActive(active);
  }

  /** Mounts the coin scene once the stage is ready and restores authoritative pose. */
  syncStage(settledFace: CoinPick | null = null): void {
    if (this.#destroyed || !this.#stage.isReady) return;
    this.#ensureScene();
    if (this.#active && !this.#active.settled) {
      if (!this.#tickerAttached) {
        this.#startDriver();
      }
      return;
    }
    if (settledFace !== null) {
      this.#currentAngle = computeCoinLandingAngle(
        this.#currentAngle,
        settledFace,
        0,
      );
      this.#applyCoinPose(0, 1, 1);
    }
  }

  /** Cancels any active presentation and releases all PixiJS display objects. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;

    this.#cancelActive();
    this.#stopDriver();

    if (this.#resizeAttached) {
      const app = this.#stage.app;
      if (app && typeof app.renderer?.off === "function") {
        app.renderer.off("resize", this.#onResize);
      }
      this.#resizeAttached = false;
    }

    if (this.#root) {
      this.#root.removeFromParent();
      this.#root.destroy({ children: true });
      this.#root = null;
    }

    this.#coinContainer = null;
    this.#headsFace = null;
    this.#tailsFace = null;
    this.#shadow = null;
    this.#glowRing = null;
    this.#particlePool = [];
  }

  #createControllers(): Record<CoinVisualState, VisualStateController> {
    return {
      idle: {
        enter: () => {
          this.#deactivateParticles();
          if (this.#glowRing) {
            this.#glowRing.visible = false;
          }
          this.#applyCoinPose(0, 1, 1);
        },
        update: () => null,
        exit: () => undefined,
      },
      anticipation: {
        enter: (ctx) => {
          if (ctx) ctx.stateElapsed = 0;
        },
        update: (ctx, dt) => {
          if (!ctx) return "idle";
          ctx.stateElapsed += dt;
          const progress = Math.min(
            1,
            ctx.stateElapsed / ANTICIPATION_DURATION_S,
          );
          this.#applyCoinPose(
            6 * progress,
            1 + 0.12 * progress,
            1 - 0.14 * progress,
          );
          return progress >= 1 ? "spin" : null;
        },
        exit: () => undefined,
      },
      spin: {
        enter: (ctx) => {
          if (ctx) ctx.stateElapsed = 0;
        },
        update: (ctx, dt) => {
          if (!ctx) return "idle";
          ctx.stateElapsed += dt;
          const duration = ctx.turbo ? TURBO_SPIN_DURATION_S : SPIN_DURATION_S;
          const progress = Math.min(1, ctx.stateElapsed / duration);
          const eased = ctx.turbo ? progress : 1 - (1 - progress) ** 3;
          this.#currentAngle =
            ctx.startAngle + (ctx.landingAngle - ctx.startAngle) * eased;
          const arcHeight = this.#arcHeight * (ctx.turbo ? 0.55 : 1);
          const yOffset = -Math.sin(progress * Math.PI) * arcHeight;
          this.#applyCoinPose(yOffset, 1, 1);
          if (progress >= 1) {
            this.#currentAngle = ctx.landingAngle;
            return "landing_bounce";
          }
          return null;
        },
        exit: (ctx) => {
          if (ctx) {
            this.#currentAngle = ctx.landingAngle;
          }
        },
      },
      landing_bounce: {
        enter: (ctx) => {
          if (ctx) {
            ctx.stateElapsed = 0;
            this.#currentAngle = ctx.landingAngle;
            this.#spawnBurst(
              PARTICLE_POOL_SIZE / 2,
              ctx.turbo ? TURBO_BOUNCE_DURATION_S : BOUNCE_DURATION_S,
            );
            this.#applyShockwave(0, false);
          }
        },
        update: (ctx, dt) => {
          if (!ctx) return "idle";
          ctx.stateElapsed += dt;
          const duration = ctx.turbo
            ? TURBO_BOUNCE_DURATION_S
            : BOUNCE_DURATION_S;
          const progress = Math.min(1, ctx.stateElapsed / duration);
          const squash = Math.sin(progress * Math.PI);
          this.#applyCoinPose(4 * squash, 1 + 0.1 * squash, 1 - 0.1 * squash);
          this.#updateParticles(dt);
          this.#applyShockwave(progress, false);
          if (progress >= 1) {
            this.#applyCoinPose(0, 1, 1);
            return ctx.isWin ? "win_celebration" : "idle";
          }
          return null;
        },
        exit: () => {
          this.#applyCoinPose(0, 1, 1);
        },
      },
      win_celebration: {
        enter: (ctx) => {
          if (!ctx) return;
          ctx.stateElapsed = 0;
          this.#spawnBurst(
            PARTICLE_POOL_SIZE,
            ctx.turbo ? TURBO_CELEBRATION_DURATION_S : CELEBRATION_DURATION_S,
          );
          this.#applyShockwave(0, true);
        },
        update: (ctx, dt) => {
          if (!ctx) return "idle";
          ctx.stateElapsed += dt;
          const duration = ctx.turbo
            ? TURBO_CELEBRATION_DURATION_S
            : CELEBRATION_DURATION_S;
          const progress = Math.min(1, ctx.stateElapsed / duration);
          this.#updateParticles(dt);
          this.#applyShockwave(progress, true);
          return progress >= 1 ? "idle" : null;
        },
        exit: () => {
          this.#deactivateParticles();
          if (this.#glowRing) {
            this.#glowRing.visible = false;
          }
        },
      },
    };
  }

  #transitionTo(next: CoinVisualState, ctx: ActiveFlip | null): void {
    const prev = this.#visualState;
    if (prev !== next) {
      this.#controllers[prev].exit(ctx);
      this.#visualState = next;
      this.#onStateChange?.(next);
    }
    this.#controllers[next].enter(ctx);
  }

  #step(dt: number): void {
    const active = this.#active;
    if (!active || active.settled) {
      this.#stopDriver();
      return;
    }

    const clampedDt = Math.min(Math.max(dt, 0), MAX_DT_S);
    const nextState = this.#controllers[this.#visualState].update(
      active,
      clampedDt,
    );

    if (nextState !== null) {
      if (nextState === "idle") {
        this.#stopDriver();
        this.#transitionTo("idle", null);
        this.#completeActive(active);
      } else {
        this.#transitionTo(nextState, active);
      }
    }
  }

  readonly #onTick = (ticker: Ticker): void => {
    this.#step(ticker.deltaMS / 1000);
  };

  readonly #onResize = (): void => {
    this.#layoutScene();
  };

  #startDriver(): void {
    this.#stopDriver();
    const app = this.#stage.isReady ? this.#stage.app : null;
    if (app?.ticker) {
      app.ticker.add(this.#onTick);
      this.#tickerAttached = true;
      return;
    }
    this.#scheduleFallbackStep();
  }

  #scheduleFallbackStep(): void {
    if (this.#destroyed || !this.#active || this.#active.settled) return;
    this.#fallbackTimer = setTimeout(() => {
      this.#fallbackTimer = null;
      this.#step(FALLBACK_STEP_S);
      if (this.#active && !this.#active.settled && !this.#tickerAttached) {
        this.#scheduleFallbackStep();
      }
    }, FALLBACK_STEP_MS);
  }

  #stopDriver(): void {
    if (this.#tickerAttached) {
      this.#stage.app?.ticker?.remove(this.#onTick);
      this.#tickerAttached = false;
    }
    if (this.#fallbackTimer !== null) {
      clearTimeout(this.#fallbackTimer);
      this.#fallbackTimer = null;
    }
  }

  #completeActive(active: ActiveFlip): void {
    if (active.settled) return;
    active.settled = true;
    if (this.#active === active) {
      this.#active = null;
    }
    active.resolve();
  }

  #cancelActive(): void {
    if (this.#active) {
      this.#cancelActiveIf(this.#active);
    }
  }

  #cancelActiveIf(active: ActiveFlip): void {
    if (this.#active !== active || active.settled) return;
    this.#stopDriver();
    this.#transitionTo("idle", null);
    this.#completeActive(active);
  }

  #ensureScene(): void {
    if (this.#root || this.#destroyed) return;
    const app = this.#stage.isReady ? this.#stage.app : null;
    if (!app?.stage) return;

    const root = new Container();

    const shadow = new Graphics()
      .ellipse(0, COIN_RADIUS + 18, COIN_RADIUS * 0.8, 12)
      .fill({ color: 0x000000, alpha: 0.35 });

    const glowRing = new Graphics()
      .circle(0, 0, COIN_RADIUS + 14)
      .stroke({ width: 9, color: 0xfbbf24, alpha: 0.3 })
      .circle(0, 0, COIN_RADIUS + 14)
      .stroke({ width: 2, color: 0xfff4c2 });
    glowRing.visible = false;

    const coinContainer = new Container();
    const headsFace = this.#buildFace("H", 0xf59e0b, 0xfef3c7, 0x78350f);
    const tailsFace = this.#buildFace("T", 0xcbd5e1, 0xf8fafc, 0x1e293b);
    tailsFace.visible = false;
    coinContainer.addChild(headsFace, tailsFace);

    const particleContainer = new Container();
    this.#particlePool = [];
    for (let i = 0; i < PARTICLE_POOL_SIZE; i += 1) {
      const color = i % 2 === 0 ? 0xfde047 : 0xf59e0b;
      const graphic = new Graphics()
        .poly([0, -6, 5, 0, 0, 6, -5, 0])
        .fill({ color });
      graphic.visible = false;
      particleContainer.addChild(graphic);
      this.#particlePool.push({
        graphic,
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0,
        maxLife: CELEBRATION_DURATION_S,
        rotation: 0,
        vRot: 0,
      });
    }

    root.addChild(shadow, glowRing, coinContainer, particleContainer);
    app.stage.addChild(root);

    this.#root = root;
    this.#shadow = shadow;
    this.#glowRing = glowRing;
    this.#coinContainer = coinContainer;
    this.#headsFace = headsFace;
    this.#tailsFace = tailsFace;

    this.#layoutScene();
    this.#applyCoinPose(0, 1, 1);

    if (!this.#resizeAttached && typeof app.renderer?.on === "function") {
      app.renderer.on("resize", this.#onResize);
      this.#resizeAttached = true;
    }
  }

  #buildFace(
    label: string,
    fillColor: number,
    ringColor: number,
    textColor: number,
  ): Container {
    const face = new Container();
    const disc = new Graphics()
      .circle(0, 0, COIN_RADIUS)
      .fill({ color: fillColor })
      .stroke({ width: 6, color: 0x92400e })
      .circle(0, 0, COIN_RADIUS - 10)
      .stroke({ width: 3, color: ringColor });

    const emblem = new Text({
      text: label,
      style: {
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: 48,
        fontWeight: "800",
        fill: textColor,
      },
    });
    emblem.anchor.set(0.5);

    face.addChild(disc, emblem);
    return face;
  }

  #computeScale(width: number, height: number): number {
    return Math.min(1.25, Math.max(0.55, Math.min(width, height) / 260));
  }

  #layoutScene(): void {
    if (!this.#root) return;
    const app = this.#stage.app;
    if (!app?.screen) return;

    const width = app.screen.width || 320;
    const height = app.screen.height || 240;
    const availableHeight = this.#stage.getCoinAreaHeight(width, height);
    const hasOverlay = availableHeight < height;
    const centerY = hasOverlay ? availableHeight / 2 : height * 0.56;
    const scale = hasOverlay
      ? Math.min(
          this.#computeScale(width, availableHeight),
          availableHeight / 200,
        )
      : this.#computeScale(width, height);
    const topClearance = Math.max(
      0,
      centerY - (COIN_RADIUS + 3) * scale - ARC_TOP_MARGIN,
    );
    this.#arcHeight = Math.min(ARC_HEIGHT, topClearance / scale);

    this.#root.position.set(width / 2, centerY);
    this.#root.scale.set(scale);
  }

  #applyCoinPose(yOffset: number, scaleX: number, scaleY: number): void {
    if (!this.#coinContainer) return;

    const cosAngle = Math.cos(this.#currentAngle);
    const showHeads = cosAngle >= 0;
    const flipScaleY = Math.max(0.06, Math.abs(cosAngle));

    if (this.#headsFace) this.#headsFace.visible = showHeads;
    if (this.#tailsFace) this.#tailsFace.visible = !showHeads;

    this.#coinContainer.y = yOffset;
    this.#coinContainer.scale.set(scaleX, scaleY * flipScaleY);

    if (this.#shadow) {
      const arcHeight = this.#arcHeight;
      const altitudeRatio =
        arcHeight > 0 ? Math.min(1, Math.max(0, -yOffset / arcHeight)) : 0;
      this.#shadow.scale.set(1 - 0.35 * altitudeRatio);
      this.#shadow.alpha = 0.35 * (1 - 0.5 * altitudeRatio);
    }
  }

  #applyShockwave(progress: number, isWin: boolean): void {
    if (!this.#glowRing) return;
    this.#glowRing.visible = progress < 1;
    this.#glowRing.scale.set(0.92 + (isWin ? 0.66 : 0.48) * progress);
    this.#glowRing.alpha = (isWin ? 1 : 0.8) * (1 - progress);
  }

  #spawnBurst(size: number, duration: number): void {
    const count = Math.min(size, this.#particlePool.length);
    for (let i = 0; i < count; i += 1) {
      const particle = this.#particlePool[i]!;
      const angle = (i / count) * TWO_PI;
      const speed = 130 + (i % 3) * 55;
      particle.active = true;
      particle.x = Math.cos(angle) * COIN_RADIUS;
      particle.y = Math.sin(angle) * COIN_RADIUS;
      particle.vx = Math.cos(angle) * speed;
      particle.vy = Math.sin(angle) * speed - 60;
      particle.life = 0;
      particle.maxLife = duration;
      particle.rotation = angle;
      particle.vRot = i % 2 === 0 ? 6 : -6;
      particle.graphic.visible = true;
      particle.graphic.alpha = 1;
      particle.graphic.position.set(particle.x, particle.y);
      particle.graphic.rotation = angle;
    }
  }

  #updateParticles(dt: number): void {
    for (let i = 0; i < this.#particlePool.length; i += 1) {
      const particle = this.#particlePool[i]!;
      if (!particle.active) continue;
      particle.life += dt;
      if (particle.life >= particle.maxLife) {
        particle.active = false;
        particle.graphic.visible = false;
        continue;
      }
      particle.vy += PARTICLE_GRAVITY * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.rotation += particle.vRot * dt;
      particle.graphic.position.set(particle.x, particle.y);
      particle.graphic.rotation = particle.rotation;
      particle.graphic.alpha = Math.max(
        0,
        1 - particle.life / particle.maxLife,
      );
    }
  }

  #deactivateParticles(): void {
    for (let i = 0; i < this.#particlePool.length; i += 1) {
      const particle = this.#particlePool[i]!;
      particle.active = false;
      particle.graphic.visible = false;
    }
  }
}
