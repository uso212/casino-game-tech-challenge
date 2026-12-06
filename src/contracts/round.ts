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

/** Cached quote fenced by the bet-input generation counter. */
export interface QuoteSnapshot {
  readonly quoteId: string;
  readonly bet: number;
  readonly multiplier: number;
  readonly expiresAt: string;
  readonly generation: number;
}

/** Notice shown when the applied multiplier differs from the quoted multiplier. */
export interface RepriceNotice {
  readonly from: number;
  readonly to: number;
}

/** Immutable state managed by the pure round reducer. */
export interface RoundState {
  readonly phase: RoundPhase;
  readonly sessionId: string | null;
  readonly balance: number | null;
  readonly selectedPick: CoinPick;
  readonly bet: number;
  readonly generation: number;
  readonly quote: QuoteSnapshot | null;
  readonly activeRound: RoundDto | null;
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
  | { readonly type: "FLIP_REQUESTED" }
  | { readonly type: "SKIP_ANIMATION" }
  | {
      readonly type: "WELCOME_RECEIVED";
      readonly sessionId: string;
      readonly balance: number;
      readonly openRound: RoundDto | null;
      readonly resumed: boolean;
    }
  | {
      readonly type: "QUOTE_RECEIVED";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
      readonly expiresAt: string;
      readonly generation: number;
    }
  | {
      readonly type: "QUOTE_CHANGED";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
    }
  | {
      readonly type: "ROUND_RECEIVED";
      readonly round: RoundDto;
      readonly generation: number;
    }
  | {
      readonly type: "ACKED_RECEIVED";
      readonly roundId: string;
      readonly balance: number;
    }
  | { readonly type: "BALANCE_CHANGED"; readonly balance: number }
  | {
      readonly type: "ERROR_RECEIVED";
      readonly code: ProtocolErrorCode;
      readonly message: string;
    }
  | {
      readonly type: "PRESENTATION_COMPLETE";
      readonly roundId: string;
      readonly playbackToken: string;
    }
  | { readonly type: "REQUEST_SLOW" }
  | { readonly type: "REQUEST_TIMEOUT" }
  | { readonly type: "SOCKET_DISCONNECTED"; readonly code: number }
  | { readonly type: "SESSION_REPLACED" };

/** Declarative side effects returned by the pure round reducer. */
export type Effect =
  | { readonly type: "SEND_MESSAGE"; readonly message: ClientMessage }
  | {
      readonly type: "START_PRESENTATION";
      readonly round: RoundDto;
      readonly playbackToken: string;
    }
  | { readonly type: "CANCEL_PRESENTATION" }
  | { readonly type: "PLAY_SFX"; readonly cue: string }
  | {
      readonly type: "START_TIMER";
      readonly id: string;
      readonly delayMs: number;
    }
  | { readonly type: "CANCEL_TIMER"; readonly id: string }
  | { readonly type: "RECONNECT" };

/** Pure state transition function signature for authoritative round logic. */
export type RoundReducer = (
  state: RoundState,
  event: RoundEvent,
) => readonly [RoundState, readonly Effect[]];
