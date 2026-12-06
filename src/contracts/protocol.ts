/** Valid coin-flip face choices. */
export type CoinPick = "heads" | "tails";

/** Authoritative server error codes observed from the coin-flip server. */
export type ProtocolErrorCode =
  | "INVALID_BET"
  | "QUOTE_EXPIRED"
  | "ROUND_OPEN"
  | "INSUFFICIENT_BALANCE"
  | "INTERNAL";

/** WebSocket close codes emitted by the coin-flip server. */
export type ServerCloseCode = 4001 | 4002 | 4004 | 4009 | 1011;

/** Authoritative round snapshot returned by the server. */
export interface RoundDto {
  readonly id: string;
  readonly bet: number;
  readonly pick: CoinPick;
  readonly result: CoinPick;
  readonly multiplier: number;
  readonly payout: number;
  readonly state: "open" | "acked";
  readonly createdAt: string;
}

/** Outbound client-to-server WebSocket protocol messages. */
export type ClientMessage =
  | {
      readonly reqId: string;
      readonly type: "hello";
      readonly clientVersion: string;
    }
  | { readonly reqId: string; readonly type: "get_balance" }
  | { readonly reqId: string; readonly type: "get_open_round" }
  | { readonly reqId: string; readonly type: "ping" }
  | { readonly reqId: string; readonly type: "get_quote"; readonly bet: number }
  | {
      readonly reqId: string;
      readonly type: "place_round";
      readonly bet: number;
      readonly pick: CoinPick;
      readonly quoteId: string;
    }
  | {
      readonly reqId: string;
      readonly type: "ack_round";
      readonly roundId: string;
    };

/** Inbound server replies correlated by `reqId` (optional on errors). */
export type ServerReply =
  | {
      readonly reqId: string;
      readonly type: "welcome";
      readonly sessionId: string;
      readonly gameId: "coinflip";
      readonly userId: string;
      readonly balance: number;
      readonly openRound: RoundDto | null;
      readonly resumed: boolean;
    }
  | {
      readonly reqId: string;
      readonly type: "balance";
      readonly balance: number;
    }
  | {
      readonly reqId: string;
      readonly type: "quote";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
      readonly expiresAt: string;
    }
  | {
      readonly reqId: string;
      readonly type: "open_round";
      readonly round: RoundDto | null;
    }
  | { readonly reqId: string; readonly type: "round"; readonly round: RoundDto }
  | {
      readonly reqId: string;
      readonly type: "acked";
      readonly roundId: string;
      readonly balance: number;
    }
  | { readonly reqId: string; readonly type: "pong" }
  | {
      readonly reqId?: string;
      readonly type: "error";
      readonly code: ProtocolErrorCode;
      readonly message: string;
    };

/** Unsolicited server push frames. */
export type ServerPush =
  | { readonly type: "balance_changed"; readonly balance: number }
  | {
      readonly type: "quote_changed";
      readonly quoteId: string;
      readonly bet: number;
      readonly multiplier: number;
    }
  | { readonly type: "session_replaced" };

/** Any valid inbound message from the coin-flip server. */
export type ServerMessage = ServerReply | ServerPush;
