import type {
  ClientMessage,
  CoinPick,
  ProtocolErrorCode,
  RoundDto,
} from "./protocol.ts";

/** Authoritative lifecycle phases for a coin-flip round. */
export type RoundPhase =
  | "Idle"
  | "Requesting"
  | "Presenting"
  | "Acknowledging"
  | "Settled"
  | "Recovering";

/** Named timer identifiers used by reducer timer effects. */
export type RoundTimerId =
  | "slow_hint"
  | "mutation_deadline"
  | "quote_debounce"
  | "quote_deadline"
  | "quote_expiry"
  | "heartbeat_ping"
  | "heartbeat_pong"
  | "reconnect_backoff";

/** Input for pure quote-expiry evaluation using `ClockPort.now()`. */
export interface QuoteExpiryInput {
  readonly expiresAt: string;
  readonly nowMs: number;
}

/** Cached quote fenced by the bet-input generation counter (`betGeneration`). */
export interface QuoteSnapshot {
  readonly quoteId: string;
  readonly bet: number;
  readonly multiplier: number;
  readonly expiresAt: string;
  readonly betGeneration: number;
}

/** Notice shown when the applied multiplier differs from the quoted multiplier. */
export interface RepriceNotice {
  readonly from: number;
  readonly to: number;
}

/**
 * Immutable state managed by the pure round reducer.
 *
 * Generation/fencing model:
 * - `betGeneration`: incremented on bet changes (`SET_BET`) to fence
 *   `get_quote` replies (`QUOTE_RECEIVED`) across rapid bet edits.
 * - `requestGeneration`: incremented on outbound round/recovery requests and
 *   connection resets (`FLIP_REQUESTED`, `SOCKET_DISCONNECTED`,
 *   `TAKEOVER_REQUESTED`) to fence stale server replies and timer events.
 * - `connectionGeneration`: incremented when a `RESUME` or `TAKEOVER`
 *   connection intent is issued; travels through `onOpen` (`SOCKET_OPENED`),
 *   `WELCOME_RECEIVED`, and socket lifecycle/server events so callbacks from
 *   superseded sockets are ignored.
 */
export interface RoundState {
  readonly phase: RoundPhase;
  readonly sessionId: string | null;
  readonly balance: number | null;
  readonly selectedPick: CoinPick;
  readonly bet: number;
  readonly betGeneration: number;
  readonly requestGeneration: number;
  readonly connectionGeneration: number;
  readonly pendingReqId: string | null;
  readonly quoteSequence: number;
  readonly pendingQuoteReqId: string | null;
  readonly quoteRefreshQueued: boolean;
  readonly quote: QuoteSnapshot | null;
  readonly submittedQuoteMultiplier: number | null;
  readonly activeRound: RoundDto | null;
  readonly activePlaybackToken: string | null;
  readonly turbo: boolean;
  readonly resumed: boolean;
  readonly sessionReplaced: boolean;
  readonly isSlow: boolean;
  readonly ackRecoveryRoundId: string | null;
  readonly ackRecoveryAttempts: number;
  readonly repriceNotice: RepriceNotice | null;
  readonly lastError: {
    readonly code: ProtocolErrorCode;
    readonly message: string;
  } | null;
}

/** Events consumed by the pure round reducer. */
export type RoundEvent =
  | { readonly type: "SELECT_PICK"; readonly pick: CoinPick }
  | { readonly type: "SET_BET"; readonly bet: number }
  | {
      readonly type: "QUOTE_DEBOUNCED";
      readonly betGeneration: number;
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "QUOTE_TIMEOUT";
      readonly reqId: string;
      readonly connectionGeneration: number;
    }
  /**
   * Updates Turbo mode. When `turbo` is set to `true` during an in-flight
   * `Presenting` phase, the reducer uses the same `SKIP_PLAYBACK` path as
   * `SKIP_PRESENTATION`.
   */
  | { readonly type: "SET_TURBO"; readonly turbo: boolean }
  | { readonly type: "FLIP_REQUESTED"; readonly nowMs: number }
  | { readonly type: "RETRY_QUOTE" }
  | { readonly type: "SKIP_PRESENTATION" }
  | { readonly type: "TAKEOVER_REQUESTED" }
  | { readonly type: "SOCKET_OPENED"; readonly connectionGeneration: number }
  | {
      readonly type: "WELCOME_RECEIVED";
      readonly reqId: string;
      readonly sessionId: string;
      readonly balance: number;
      readonly openRound: RoundDto | null;
      readonly resumed: boolean;
      readonly connectionGeneration: number;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "OPEN_ROUND_RECEIVED";
      readonly reqId: string;
      readonly round: RoundDto | null;
      readonly connectionGeneration: number;
      readonly requestGeneration: number;
      readonly resumed?: boolean;
    }
  | {
      readonly type: "QUOTE_RECEIVED";
      readonly reqId: string;
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
      readonly expiresAt: string;
      readonly betGeneration: number;
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "QUOTE_CHANGED";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "QUOTE_EXPIRED";
      readonly quoteId: string;
      readonly expiresAt: string;
      readonly nowMs: number;
    }
  | {
      readonly type: "ROUND_RECEIVED";
      readonly reqId: string;
      readonly round: RoundDto;
      readonly connectionGeneration: number;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "ACKED_RECEIVED";
      readonly reqId: string;
      readonly roundId: string;
      readonly balance: number;
      readonly connectionGeneration: number;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "BALANCE_CHANGED";
      readonly balance: number;
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "ERROR_RECEIVED";
      readonly reqId?: string;
      readonly code: ProtocolErrorCode;
      readonly message: string;
      readonly connectionGeneration: number;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "PRESENTATION_COMPLETE";
      readonly roundId: string;
      readonly playbackToken: string;
    }
  | { readonly type: "REQUEST_SLOW"; readonly requestGeneration: number }
  | { readonly type: "REQUEST_TIMEOUT"; readonly requestGeneration: number }
  | {
      readonly type: "HEARTBEAT_TIMEOUT";
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "SOCKET_DISCONNECTED";
      readonly code: number;
      readonly connectionGeneration: number;
    }
  | {
      readonly type: "SESSION_REPLACED";
      readonly connectionGeneration: number;
    };

/** Declarative side effects returned by the pure round reducer. */
export type Effect =
  | { readonly type: "SEND_MESSAGE"; readonly message: ClientMessage }
  | {
      readonly type: "START_PRESENTATION";
      readonly round: RoundDto;
      readonly playbackToken: string;
      readonly turbo: boolean;
    }
  /**
   * Snaps an active presentation matching `(roundId, playbackToken)` to its
   * authoritative face and completes exactly once via `PRESENTATION_COMPLETE`
   * with the same `(roundId, playbackToken)`. Enabling `SET_TURBO` during an
   * in-flight presentation uses this same `SKIP_PLAYBACK` path.
   */
  | {
      readonly type: "SKIP_PLAYBACK";
      readonly roundId: string;
      readonly playbackToken: string;
    }
  /**
   * Tears down an active presentation immediately without emitting
   * `PRESENTATION_COMPLETE`.
   */
  | { readonly type: "CANCEL_PRESENTATION" }
  | { readonly type: "PLAY_SFX"; readonly cue: string }
  | {
      readonly type: "START_TIMER";
      readonly id: RoundTimerId;
      readonly delayMs: number;
    }
  | { readonly type: "CANCEL_TIMER"; readonly id: RoundTimerId }
  /**
   * Reuses the saved `sessionId` (if any) to open or resume a socket under
   * `connectionGeneration`. Suppressed after `session_replaced` / close 4009.
   */
  | {
      readonly type: "RESUME";
      readonly sessionId: string | null;
      readonly connectionGeneration: number;
    }
  /**
   * Replaces any live socket, bypasses reconnect suppression after
   * `session_replaced` / close 4009, and connects under `connectionGeneration`.
   */
  | {
      readonly type: "TAKEOVER";
      readonly sessionId: string | null;
      readonly connectionGeneration: number;
    };

/** Pure state transition function signature for authoritative round logic. */
export type RoundReducer = (
  state: RoundState,
  event: RoundEvent,
) => readonly [RoundState, readonly Effect[]];
