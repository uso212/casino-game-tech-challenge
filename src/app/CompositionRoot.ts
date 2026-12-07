import type {
  AudioPort,
  ClientMessage,
  Effect,
  PresentationHandle,
  QuoteSnapshot,
  RoundEvent,
  RoundState,
  RoundTimerId,
  ServerMessage,
} from "../contracts/index.ts";
import { createInitialRoundState, createRoundStore } from "../domain/index.ts";
import { PixiSoundAdapter } from "../engine/audio/index.ts";
import {
  BrowserClockPort,
  BrowserWebSocketPort,
  SessionStorageAdapter,
} from "../engine/net/index.ts";
import { PixiStage } from "../engine/pixi/index.ts";
import {
  HtmlCoinflipControls,
  HtmlLoadingBar,
  PixiCoinPresenter,
} from "../features/coinflip/index.ts";

const RECONNECT_BASE_MS = 500;
const RECONNECT_CAP_MS = 15_000;
const HEARTBEAT_PING_MS = 10_000;
const HEARTBEAT_PONG_MS = 5_000;
const FOREGROUND_GRACE_MS = 2_000;
const TERMINAL_CLOSE_CODES = new Set([4001, 4004, 4009]);

/** Computes full-jitter exponential backoff delay in `[0, min(cap, base * 2^attempt))`. */
export function computeBackoffDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const maxDelay = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** attempt);
  const sample = Math.min(Math.max(random(), 0), 1 - Number.EPSILON);
  return Math.floor(sample * maxDelay);
}

/** DOM elements used to bootstrap the game. */
export interface CompositionRootOptions {
  readonly stageElement: HTMLElement;
  readonly coinStageElement: HTMLElement;
  readonly loadingBarElement?: HTMLElement | null;
  readonly audio?: AudioPort;
  readonly random?: () => number;
}

interface RequestContext {
  readonly type: ClientMessage["type"];
  readonly requestGeneration: number;
  readonly betGeneration: number;
}

const REPLY_TYPES: Record<ClientMessage["type"], ServerMessage["type"]> = {
  hello: "welcome",
  get_balance: "balance",
  get_open_round: "open_round",
  ping: "pong",
  get_quote: "quote",
  place_round: "round",
  ack_round: "acked",
};

/** Wires the round store to browser services and owns their lifecycle. */
export class CompositionRoot {
  readonly #coinStageElement: HTMLElement;
  readonly #random: () => number;
  readonly #clock = new BrowserClockPort();
  readonly #socket = new BrowserWebSocketPort();
  readonly #sessions = new SessionStorageAdapter(
    this.#socket.endpoint,
    "coinflip",
    this.#socket.userId,
  );
  readonly #stage: PixiStage;
  readonly #presenter: PixiCoinPresenter;
  readonly #audio: AudioPort;
  readonly #loadingBar: HtmlLoadingBar | null;
  readonly #store = createRoundStore(
    createInitialRoundState({ sessionId: this.#sessions.read() }),
    (effect) => this.#runEffect(effect),
  );
  readonly #timers = new Map<RoundTimerId, number>();
  readonly #requests = new Map<string, RequestContext>();
  #activePresentation: PresentationHandle | null = null;
  #startPromise: Promise<void> | null = null;
  #controls: HtmlCoinflipControls | null = null;
  #unsubscribe: (() => void) | undefined;
  #scheduledQuote: QuoteSnapshot | null = null;
  #lastQuotedMultiplier: number | null = null;
  #connected = false;
  #reconnectAttempt = 0;
  #pendingReconnectWhileHidden = false;
  #destroyed = false;

  constructor(options: CompositionRootOptions) {
    this.#coinStageElement = options.coinStageElement;
    this.#random = options.random ?? Math.random;
    this.#stage = new PixiStage(options.stageElement);
    this.#presenter = new PixiCoinPresenter(this.#stage, {
      onStateChange: (visualState) => {
        if (visualState === "landing_bounce") {
          this.#audio.play("land");
        }
      },
    });
    this.#audio = options.audio ?? new PixiSoundAdapter({ preload: false });
    this.#loadingBar = options.loadingBarElement
      ? new HtmlLoadingBar(options.loadingBarElement)
      : null;
  }

  /** Starts the game and mounts its Pixi canvas. */
  start(): Promise<void> {
    if (this.#startPromise) return this.#startPromise;
    if (this.#destroyed || this.#stage.isReady) return Promise.resolve();

    this.#controls = new HtmlCoinflipControls(
      this.#store,
      this.#clock,
      this.#audio,
    );
    this.#controls.render(this.#store.getState(), this.#stage.isReady);
    this.#unsubscribe = this.#store.subscribe((state) => {
      this.#controls?.render(state, this.#stage.isReady);
      this.#syncLoadingBar(state);
      const quote = state.phase === "Recovering" ? null : state.quote;
      if (quote !== this.#scheduledQuote) {
        this.#scheduledQuote = quote;
        this.#cancelTimer("quote_expiry");
        if (quote) {
          if (
            this.#lastQuotedMultiplier !== null &&
            quote.multiplier !== this.#lastQuotedMultiplier
          ) {
            this.#audio.play(
              quote.multiplier > this.#lastQuotedMultiplier
                ? "tier_up"
                : "tier_down",
            );
          }
          this.#lastQuotedMultiplier = quote.multiplier;
          this.#startTimer(
            "quote_expiry",
            Math.max(0, Date.parse(quote.expiresAt) - this.#clock.now()),
          );
        }
      }
      if (
        state.sessionId !== null &&
        state.sessionId !== this.#sessions.read()
      ) {
        this.#sessions.write(state.sessionId);
      } else if (
        state.sessionId === null &&
        state.phase === "Recovering" &&
        state.lastError !== null &&
        this.#sessions.read() !== null
      ) {
        this.#sessions.clear();
      }
    });
    if (
      typeof document !== "undefined" &&
      typeof document.addEventListener === "function"
    ) {
      document.addEventListener("visibilitychange", this.#onVisibilityChange);
    }
    this.#socket.onOpen((info) =>
      this.#store.dispatch({ type: "SOCKET_OPENED", ...info }),
    );
    this.#socket.onMessage((message, generation) =>
      this.#receive(message, generation),
    );
    this.#socket.onClose(({ code, connectionGeneration }) => {
      if (connectionGeneration !== this.#store.getState().connectionGeneration)
        return;
      this.#connected = false;
      this.#cancelTimer("heartbeat_ping");
      this.#cancelTimer("heartbeat_pong");
      if (TERMINAL_CLOSE_CODES.has(code)) {
        this.#pendingReconnectWhileHidden = false;
        this.#cancelTimer("reconnect_backoff");
      }
      this.#cancelPresentation();
      this.#store.dispatch({
        type: "SOCKET_DISCONNECTED",
        code,
        connectionGeneration,
      });
    });

    const { sessionId, connectionGeneration } = this.#store.getState();
    this.#runEffect({ type: "RESUME", sessionId, connectionGeneration });
    this.#startPromise = this.#init().catch((error: unknown) => {
      this.destroy();
      throw error;
    });
    return this.#startPromise;
  }

  async #init(): Promise<void> {
    await this.#stage.init();
    if (this.#destroyed) return;
    this.#loadingBar?.markRendererReady();
    if (this.#stage.isReady) {
      this.#coinStageElement.textContent = "";
      const state = this.#store.getState();
      const poseFace =
        state.activeRound &&
        (state.phase === "Presenting" || state.phase === "Settled")
          ? state.activeRound.result
          : null;
      this.#presenter.syncStage(poseFace);
      this.#controls?.render(state, true);
      this.#syncLoadingBar(state);
    }
  }

  #syncLoadingBar(state: RoundState): void {
    if (state.balance !== null) {
      this.#loadingBar?.markWelcomeReceived();
    }
    if (
      this.#stage.isReady &&
      state.balance !== null &&
      state.quote !== null &&
      state.quote.bet === state.bet &&
      state.phase !== "Recovering"
    ) {
      this.#loadingBar?.markReady();
    }
  }

  #send(message: ClientMessage): void {
    const { requestGeneration, betGeneration } = this.#store.getState();
    // Superseded quote requests can accumulate if the server drops responses.
    if (this.#requests.size >= 128) {
      const oldest = this.#requests.keys().next().value;
      if (oldest !== undefined) this.#requests.delete(oldest);
    }
    this.#requests.set(message.reqId, {
      type: message.type,
      requestGeneration,
      betGeneration,
    });
    this.#socket.send(message);
  }

  #receive(message: ServerMessage, connectionGeneration: number): void {
    const state = this.#store.getState();
    if (connectionGeneration !== state.connectionGeneration) return;

    if (this.#connected && message.type !== "session_replaced") {
      this.#recordInboundLiveness();
    }

    const reqId = "reqId" in message ? message.reqId : undefined;
    const context = reqId === undefined ? undefined : this.#requests.get(reqId);
    if (reqId !== undefined && context === undefined) return;
    if (
      context &&
      message.type !== "error" &&
      message.type !== REPLY_TYPES[context.type]
    )
      return;
    if (reqId !== undefined) this.#requests.delete(reqId);
    const requestGeneration =
      context?.requestGeneration ?? state.requestGeneration;
    const betGeneration = context?.betGeneration ?? state.betGeneration;
    let event: RoundEvent;
    switch (message.type) {
      case "welcome":
        event = {
          ...message,
          type: "WELCOME_RECEIVED",
          connectionGeneration,
          requestGeneration,
        };
        break;
      case "balance":
      case "balance_changed":
        if (
          message.type === "balance" &&
          context?.requestGeneration !== state.requestGeneration
        ) {
          return;
        }
        event = {
          type: "BALANCE_CHANGED",
          balance: message.balance,
          connectionGeneration,
        };
        break;
      case "quote":
        event = {
          ...message,
          type: "QUOTE_RECEIVED",
          connectionGeneration,
          betGeneration,
        };
        break;
      case "quote_changed":
        event = { ...message, type: "QUOTE_CHANGED", connectionGeneration };
        break;
      case "open_round":
        event = {
          ...message,
          type: "OPEN_ROUND_RECEIVED",
          connectionGeneration,
          requestGeneration,
        };
        break;
      case "round":
        event = {
          ...message,
          type: "ROUND_RECEIVED",
          connectionGeneration,
          requestGeneration,
        };
        break;
      case "acked":
        event = {
          ...message,
          type: "ACKED_RECEIVED",
          connectionGeneration,
          requestGeneration,
        };
        break;
      case "error":
        if (
          (state.phase === "Requesting" ||
            state.phase === "Acknowledging" ||
            state.pendingReqId !== null) &&
          reqId !== undefined &&
          reqId !== state.pendingReqId
        )
          return;
        event = {
          ...message,
          type: "ERROR_RECEIVED",
          connectionGeneration,
          requestGeneration,
        };
        break;
      case "session_replaced":
        this.#connected = false;
        this.#pendingReconnectWhileHidden = false;
        this.#cancelTimer("heartbeat_ping");
        this.#cancelTimer("heartbeat_pong");
        this.#cancelTimer("reconnect_backoff");
        this.#cancelPresentation();
        event = { type: "SESSION_REPLACED", connectionGeneration };
        break;
      case "pong":
        this.#cancelTimer("heartbeat_pong");
        return;
    }
    this.#store.dispatch(event);
    if (message.type === "welcome") {
      const nextState = this.#store.getState();
      if (
        !nextState.sessionReplaced &&
        nextState.pendingReqId === null &&
        nextState.connectionGeneration === connectionGeneration
      ) {
        this.#connected = true;
        this.#reconnectAttempt = 0;
        if (!this.#isDocumentHidden()) {
          this.#startTimer("heartbeat_ping", HEARTBEAT_PING_MS);
        }
      }
    }
  }

  #runEffect(effect: Effect): void {
    switch (effect.type) {
      case "SEND_MESSAGE":
        this.#send(effect.message);
        break;
      case "START_PRESENTATION": {
        const { round, playbackToken, turbo } = effect;
        this.#audio.play("flip");
        const handle = this.#presenter.presentFlip(round, {
          playbackToken,
          turbo,
        });
        this.#activePresentation = handle;
        void handle.promise.then(() => {
          if (this.#activePresentation !== handle) return;
          this.#activePresentation = null;
          this.#audio.play(round.payout > 0 ? "win" : "lose");
          this.#store.dispatch({
            type: "PRESENTATION_COMPLETE",
            roundId: round.id,
            playbackToken,
          });
        });
        break;
      }
      case "SKIP_PLAYBACK":
        this.#presenter.skip(effect.roundId, effect.playbackToken);
        break;
      case "CANCEL_PRESENTATION":
        this.#cancelPresentation();
        break;
      case "START_TIMER":
        this.#startTimer(effect.id, effect.delayMs);
        break;
      case "CANCEL_TIMER":
        this.#cancelTimer(effect.id);
        break;
      case "RESUME":
        if (effect.connectionGeneration !== 0) {
          this.#connected = false;
          this.#cancelTimer("heartbeat_ping");
          this.#cancelTimer("heartbeat_pong");
          this.#socket.close();
          if (this.#isDocumentHidden()) {
            this.#pendingReconnectWhileHidden = true;
            break;
          }
          const delayMs = computeBackoffDelayMs(
            this.#reconnectAttempt,
            this.#random,
          );
          this.#reconnectAttempt += 1;
          this.#startTimer("reconnect_backoff", delayMs);
          break;
        }
        this.#connect(effect);
        break;
      case "TAKEOVER":
        this.#reconnectAttempt = 0;
        this.#pendingReconnectWhileHidden = false;
        this.#cancelTimer("reconnect_backoff");
        this.#connect(effect);
        break;
      case "PLAY_SFX":
        this.#audio.play(effect.cue);
        break;
    }
  }

  #connect(effect: Extract<Effect, { type: "RESUME" | "TAKEOVER" }>): void {
    this.#connected = false;
    this.#cancelTimer("heartbeat_ping");
    this.#cancelTimer("heartbeat_pong");
    this.#requests.clear();
    this.#socket.connect({
      intent: effect.type,
      sessionId: effect.sessionId,
      connectionGeneration: effect.connectionGeneration,
    });
  }

  #startTimer(id: RoundTimerId, delayMs: number): void {
    this.#cancelTimer(id);
    const scheduledState = this.#store.getState();
    const timer = this.#clock.setTimeout(() => {
      this.#timers.delete(id);
      const state = this.#store.getState();
      if (state.connectionGeneration !== scheduledState.connectionGeneration)
        return;
      const { connectionGeneration, requestGeneration, quote } = scheduledState;
      switch (id) {
        case "slow_hint":
          this.#store.dispatch({ type: "REQUEST_SLOW", requestGeneration });
          break;
        case "mutation_deadline":
          this.#store.dispatch({ type: "REQUEST_TIMEOUT", requestGeneration });
          break;
        case "heartbeat_pong":
          this.#connected = false;
          this.#cancelTimer("heartbeat_ping");
          this.#cancelPresentation();
          this.#socket.close(4000, "Heartbeat timeout");
          this.#store.dispatch({
            type: "HEARTBEAT_TIMEOUT",
            connectionGeneration,
          });
          break;
        case "quote_expiry":
          if (quote)
            this.#store.dispatch({
              type: "QUOTE_EXPIRED",
              quoteId: quote.quoteId,
              expiresAt: quote.expiresAt,
              nowMs: this.#clock.now(),
            });
          break;
        case "quote_debounce":
          this.#store.dispatch({
            type: "QUOTE_DEBOUNCED",
            connectionGeneration,
            betGeneration: scheduledState.betGeneration,
          });
          break;
        case "quote_deadline":
          if (scheduledState.pendingQuoteReqId !== null)
            this.#store.dispatch({
              type: "QUOTE_TIMEOUT",
              reqId: scheduledState.pendingQuoteReqId,
              connectionGeneration,
            });
          break;
        case "heartbeat_ping":
          if (
            this.#isDocumentHidden() ||
            !this.#connected ||
            state.sessionReplaced
          ) {
            break;
          }
          this.#send({
            type: "ping",
            reqId: `ping-${connectionGeneration}-${this.#clock.now()}`,
          });
          this.#startTimer("heartbeat_pong", HEARTBEAT_PONG_MS);
          break;
        case "reconnect_backoff":
          if (!state.sessionReplaced)
            this.#connect({
              type: "RESUME",
              sessionId: state.sessionId,
              connectionGeneration,
            });
          break;
      }
    }, delayMs);
    this.#timers.set(id, timer);
  }

  #cancelTimer(id: RoundTimerId): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) this.#clock.clearTimeout(timer);
    this.#timers.delete(id);
  }

  #cancelPresentation(): void {
    const handle = this.#activePresentation;
    this.#activePresentation = null;
    handle?.cancel();
  }

  #recordInboundLiveness(): void {
    this.#cancelTimer("heartbeat_pong");
    if (!this.#isDocumentHidden()) {
      this.#startTimer("heartbeat_ping", HEARTBEAT_PING_MS);
    }
  }

  #isDocumentHidden(): boolean {
    return typeof document !== "undefined" && document.hidden === true;
  }

  readonly #onVisibilityChange = (): void => {
    if (this.#destroyed) return;
    if (this.#isDocumentHidden()) {
      this.#cancelTimer("heartbeat_ping");
      this.#cancelTimer("heartbeat_pong");
      if (this.#timers.has("reconnect_backoff")) {
        this.#cancelTimer("reconnect_backoff");
        this.#pendingReconnectWhileHidden = true;
      }
      return;
    }
    const state = this.#store.getState();
    if (this.#pendingReconnectWhileHidden) {
      this.#pendingReconnectWhileHidden = false;
      if (
        state.phase === "Recovering" &&
        !state.sessionReplaced &&
        !this.#connected
      ) {
        this.#startTimer("reconnect_backoff", FOREGROUND_GRACE_MS);
      }
    }
    if (this.#connected && !state.sessionReplaced) {
      this.#startTimer("heartbeat_ping", FOREGROUND_GRACE_MS);
    }
    const nowMs = this.#clock.now();
    if (state.quote !== null && Date.parse(state.quote.expiresAt) <= nowMs) {
      this.#store.dispatch({
        type: "QUOTE_EXPIRED",
        quoteId: state.quote.quoteId,
        expiresAt: state.quote.expiresAt,
        nowMs,
      });
    }
  };

  /** Tears down the socket, timers and both views. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#connected = false;
    this.#pendingReconnectWhileHidden = false;
    if (
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener(
        "visibilitychange",
        this.#onVisibilityChange,
      );
    }
    this.#unsubscribe?.();
    this.#controls?.destroy();
    this.#loadingBar?.destroy();
    this.#socket.destroy();
    for (const id of this.#timers.keys()) this.#cancelTimer(id);
    this.#cancelPresentation();
    this.#presenter.destroy();
    this.#stage.destroy();
    if (this.#audio instanceof PixiSoundAdapter) {
      this.#audio.destroy();
    }
  }
}
