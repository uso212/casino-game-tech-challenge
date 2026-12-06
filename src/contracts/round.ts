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
 */
export interface RoundState {
  readonly phase: RoundPhase;
  readonly sessionId: string | null;
  readonly balance: number | null;
  readonly selectedPick: CoinPick;
  readonly bet: number;
  readonly betGeneration: number;
  readonly requestGeneration: number;
  readonly quote: QuoteSnapshot | null;
  readonly activeRound: RoundDto | null;
  readonly activePlaybackToken: string | null;
  readonly turbo: boolean;
  readonly resumed: boolean;
  readonly sessionReplaced: boolean;
  readonly isSlow: boolean;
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
  | { readonly type: "SET_TURBO"; readonly turbo: boolean }
  | { readonly type: "FLIP_REQUESTED"; readonly nowMs: number }
  | { readonly type: "SKIP_PRESENTATION" }
  | { readonly type: "TAKEOVER_REQUESTED" }
  | {
      readonly type: "WELCOME_RECEIVED";
      readonly reqId: string;
      readonly sessionId: string;
      readonly balance: number;
      readonly openRound: RoundDto | null;
      readonly resumed: boolean;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "OPEN_ROUND_RECEIVED";
      readonly reqId: string;
      readonly round: RoundDto | null;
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
    }
  | {
      readonly type: "QUOTE_CHANGED";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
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
      readonly requestGeneration: number;
    }
  | {
      readonly type: "ACKED_RECEIVED";
      readonly reqId: string;
      readonly roundId: string;
      readonly balance: number;
      readonly requestGeneration: number;
    }
  | { readonly type: "BALANCE_CHANGED"; readonly balance: number }
  | {
      readonly type: "ERROR_RECEIVED";
      readonly reqId?: string;
      readonly code: ProtocolErrorCode;
      readonly message: string;
      readonly requestGeneration: number;
    }
  | {
      readonly type: "PRESENTATION_COMPLETE";
      readonly roundId: string;
      readonly playbackToken: string;
    }
  | { readonly type: "REQUEST_SLOW"; readonly requestGeneration: number }
  | { readonly type: "REQUEST_TIMEOUT"; readonly requestGeneration: number }
  | { readonly type: "SOCKET_DISCONNECTED"; readonly code: number }
  | { readonly type: "SESSION_REPLACED" };

/** Declarative side effects returned by the pure round reducer. */
export type Effect =
  | { readonly type: "SEND_MESSAGE"; readonly message: ClientMessage }
  | {
      readonly type: "START_PRESENTATION";
      readonly round: RoundDto;
      readonly playbackToken: string;
      readonly turbo: boolean;
    }
  | { readonly type: "CANCEL_PRESENTATION" }
  | { readonly type: "PLAY_SFX"; readonly cue: string }
  | {
      readonly type: "START_TIMER";
      readonly id: RoundTimerId;
      readonly delayMs: number;
    }
  | { readonly type: "CANCEL_TIMER"; readonly id: RoundTimerId }
  | { readonly type: "RECONNECT" };

/** Pure state transition function signature for authoritative round logic. */
export type RoundReducer = (
  state: RoundState,
  event: RoundEvent,
) => readonly [RoundState, readonly Effect[]];
