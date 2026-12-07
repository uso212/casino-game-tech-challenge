import type {
  CoinPick,
  ProtocolErrorCode,
  QuoteExpiryInput,
  RepriceNotice,
  RoundDto,
  ServerMessage,
} from "../contracts/index.ts";

const REPRICE_EPSILON = 1e-9;

const VALID_ERROR_CODES = new Set<ProtocolErrorCode>([
  "INVALID_BET",
  "QUOTE_EXPIRED",
  "ROUND_OPEN",
  "INSUFFICIENT_BALANCE",
  "INTERNAL",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCoinPick(value: unknown): value is CoinPick {
  return value === "heads" || value === "tails";
}

function isProtocolErrorCode(value: unknown): value is ProtocolErrorCode {
  return (
    typeof value === "string" &&
    VALID_ERROR_CODES.has(value as ProtocolErrorCode)
  );
}

function parseRoundDto(raw: unknown): RoundDto | null {
  if (!isRecord(raw)) {
    return null;
  }

  const { id, bet, pick, result, multiplier, payout, state, createdAt } = raw;
  if (
    !isNonEmptyString(id) ||
    !isFiniteNumber(bet) ||
    bet <= 0 ||
    !isCoinPick(pick) ||
    !isCoinPick(result) ||
    !isFiniteNumber(multiplier) ||
    multiplier <= 0 ||
    !isFiniteNumber(payout) ||
    payout < 0 ||
    (state !== "open" && state !== "acked") ||
    !isNonEmptyString(createdAt)
  ) {
    return null;
  }

  return {
    id,
    bet,
    pick,
    result,
    multiplier,
    payout,
    state,
    createdAt,
  };
}

/**
 * Runtime-validates an inbound JSON value against the coin-flip server protocol.
 * Returns `null` for malformed or unknown frames.
 */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return null;
  }

  switch (raw.type) {
    case "welcome": {
      if (
        !isNonEmptyString(raw.reqId) ||
        !isNonEmptyString(raw.sessionId) ||
        raw.gameId !== "coinflip" ||
        !isNonEmptyString(raw.userId) ||
        !isFiniteNumber(raw.balance) ||
        raw.balance < 0 ||
        typeof raw.resumed !== "boolean"
      ) {
        return null;
      }
      const openRound =
        raw.openRound === null ? null : parseRoundDto(raw.openRound);
      if (raw.openRound !== null && openRound === null) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "welcome",
        sessionId: raw.sessionId,
        gameId: "coinflip",
        userId: raw.userId,
        balance: raw.balance,
        openRound,
        resumed: raw.resumed,
      };
    }

    case "balance": {
      if (
        !isNonEmptyString(raw.reqId) ||
        !isFiniteNumber(raw.balance) ||
        raw.balance < 0
      ) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "balance",
        balance: raw.balance,
      };
    }

    case "quote": {
      if (
        !isNonEmptyString(raw.reqId) ||
        !isNonEmptyString(raw.quoteId) ||
        !isFiniteNumber(raw.bet) ||
        raw.bet <= 0 ||
        !isFiniteNumber(raw.multiplier) ||
        raw.multiplier <= 0 ||
        !isNonEmptyString(raw.expiresAt) ||
        !Number.isFinite(Date.parse(raw.expiresAt))
      ) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "quote",
        quoteId: raw.quoteId,
        bet: raw.bet,
        multiplier: raw.multiplier,
        expiresAt: raw.expiresAt,
      };
    }

    case "open_round": {
      if (!isNonEmptyString(raw.reqId)) {
        return null;
      }
      const round = raw.round === null ? null : parseRoundDto(raw.round);
      if (raw.round !== null && round === null) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "open_round",
        round,
      };
    }

    case "round": {
      if (!isNonEmptyString(raw.reqId)) {
        return null;
      }
      const round = parseRoundDto(raw.round);
      if (round === null) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "round",
        round,
      };
    }

    case "acked": {
      if (
        !isNonEmptyString(raw.reqId) ||
        !isNonEmptyString(raw.roundId) ||
        !isFiniteNumber(raw.balance) ||
        raw.balance < 0
      ) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "acked",
        roundId: raw.roundId,
        balance: raw.balance,
      };
    }

    case "pong": {
      if (!isNonEmptyString(raw.reqId)) {
        return null;
      }
      return {
        reqId: raw.reqId,
        type: "pong",
      };
    }

    case "error": {
      if (
        !isProtocolErrorCode(raw.code) ||
        typeof raw.message !== "string" ||
        (raw.reqId !== undefined && !isNonEmptyString(raw.reqId))
      ) {
        return null;
      }
      return raw.reqId !== undefined
        ? {
            reqId: raw.reqId,
            type: "error",
            code: raw.code,
            message: raw.message,
          }
        : {
            type: "error",
            code: raw.code,
            message: raw.message,
          };
    }

    case "balance_changed": {
      if (!isFiniteNumber(raw.balance) || raw.balance < 0) {
        return null;
      }
      return {
        type: "balance_changed",
        balance: raw.balance,
      };
    }

    case "quote_changed": {
      if (
        !isNonEmptyString(raw.quoteId) ||
        !isFiniteNumber(raw.bet) ||
        raw.bet <= 0 ||
        !isFiniteNumber(raw.multiplier) ||
        raw.multiplier <= 0
      ) {
        return null;
      }
      return {
        type: "quote_changed",
        quoteId: raw.quoteId,
        bet: raw.bet,
        multiplier: raw.multiplier,
      };
    }

    case "session_replaced": {
      return {
        type: "session_replaced",
      };
    }

    default:
      return null;
  }
}

/** Returns `true` if `bet` is a finite positive number (`> 0`). */
export function isValidBet(bet: number): boolean {
  return typeof bet === "number" && Number.isFinite(bet) && bet > 0;
}

/**
 * Evaluates whether a quote has expired at `input.nowMs`.
 * Returns `true` if `expiresAt` is invalid/NaN or `nowMs >= expiresAtMs`.
 */
export function isQuoteExpired(input: QuoteExpiryInput): boolean {
  const expiresAtMs = Date.parse(input.expiresAt);
  if (!Number.isFinite(expiresAtMs)) {
    return true;
  }
  return input.nowMs >= expiresAtMs;
}

interface DecimalParts {
  readonly sign: -1 | 1;
  readonly digits: bigint;
  readonly scale: number;
}

function pow10(exponent: number): bigint {
  return BigInt(`1${"0".repeat(exponent)}`);
}

function parseDecimal(value: number): DecimalParts {
  const raw = value.toString();
  const sign: -1 | 1 = raw.startsWith("-") ? -1 : 1;
  const unsigned = sign === -1 ? raw.slice(1) : raw;
  const [mantissa, expPart] = unsigned.split(/[eE]/);
  const exp = expPart !== undefined ? Number.parseInt(expPart, 10) : 0;
  const [intPart = "", fracPart = ""] = (mantissa ?? "").split(".");
  let digits = BigInt(`${intPart}${fracPart}` || "0");
  let scale = fracPart.length - exp;
  if (scale < 0) {
    digits *= pow10(-scale);
    scale = 0;
  }
  return { sign, digits, scale };
}

/** Computes a cent-safe projected payout rounded half-up to 2 decimal places. */
export function computeProjectedPayout(
  bet: number,
  multiplier: number,
): number {
  if (!Number.isFinite(bet) || !Number.isFinite(multiplier)) {
    return 0;
  }
  const a = parseDecimal(bet);
  const b = parseDecimal(multiplier);
  const sign = a.sign * b.sign;
  const product = a.digits * b.digits;
  const scale = a.scale + b.scale;

  let cents: bigint;
  if (scale <= 2) {
    cents = product * pow10(2 - scale);
  } else {
    const divisor = pow10(scale - 2);
    const remainder = product % divisor;
    cents = product / divisor + (remainder * 2n >= divisor ? 1n : 0n);
  }

  const rounded = Number(cents) / 100;
  return sign < 0 && rounded !== 0 ? -rounded : rounded;
}

/**
 * Returns a `RepriceNotice` when `appliedMultiplier` differs from
 * `quotedMultiplier` beyond floating-point epsilon (`1e-9`), or `null` otherwise.
 */
export function detectReprice(
  quotedMultiplier: number,
  appliedMultiplier: number,
): RepriceNotice | null {
  if (Math.abs(quotedMultiplier - appliedMultiplier) > REPRICE_EPSILON) {
    return {
      from: quotedMultiplier,
      to: appliedMultiplier,
    };
  }
  return null;
}
