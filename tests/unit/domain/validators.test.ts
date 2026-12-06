import { describe, expect, it } from "vitest";

import {
  computeProjectedPayout,
  detectReprice,
  isQuoteExpired,
  isValidBet,
  parseServerMessage,
} from "../../../src/domain/index.ts";

const VALID_ROUND = {
  id: "round-1",
  bet: 10,
  pick: "heads",
  result: "heads",
  multiplier: 1.95,
  payout: 19.5,
  state: "open",
  createdAt: "2026-12-06T00:00:00.000Z",
} as const;

describe("parseServerMessage", () => {
  it("parses all valid server reply and push frames", () => {
    expect(
      parseServerMessage({
        reqId: "r1",
        type: "welcome",
        sessionId: "s1",
        gameId: "coinflip",
        userId: "u1",
        balance: 100,
        openRound: null,
        resumed: false,
      }),
    ).toEqual({
      reqId: "r1",
      type: "welcome",
      sessionId: "s1",
      gameId: "coinflip",
      userId: "u1",
      balance: 100,
      openRound: null,
      resumed: false,
    });

    expect(
      parseServerMessage({
        reqId: "r2",
        type: "welcome",
        sessionId: "s1",
        gameId: "coinflip",
        userId: "u1",
        balance: 80,
        openRound: VALID_ROUND,
        resumed: true,
      }),
    ).toMatchObject({ type: "welcome", openRound: VALID_ROUND, resumed: true });

    expect(
      parseServerMessage({ reqId: "r3", type: "balance", balance: 250 }),
    ).toEqual({ reqId: "r3", type: "balance", balance: 250 });

    expect(
      parseServerMessage({
        reqId: "r4",
        type: "quote",
        quoteId: "q1",
        bet: 5,
        multiplier: 1.98,
        expiresAt: "2026-12-06T00:01:00.000Z",
      }),
    ).toEqual({
      reqId: "r4",
      type: "quote",
      quoteId: "q1",
      bet: 5,
      multiplier: 1.98,
      expiresAt: "2026-12-06T00:01:00.000Z",
    });

    expect(
      parseServerMessage({ reqId: "r5", type: "open_round", round: null }),
    ).toEqual({ reqId: "r5", type: "open_round", round: null });

    expect(
      parseServerMessage({ reqId: "r6", type: "round", round: VALID_ROUND }),
    ).toEqual({ reqId: "r6", type: "round", round: VALID_ROUND });

    expect(
      parseServerMessage({
        reqId: "r7",
        type: "acked",
        roundId: "round-1",
        balance: 119.5,
      }),
    ).toEqual({
      reqId: "r7",
      type: "acked",
      roundId: "round-1",
      balance: 119.5,
    });

    expect(parseServerMessage({ reqId: "r8", type: "pong" })).toEqual({
      reqId: "r8",
      type: "pong",
    });

    expect(
      parseServerMessage({
        type: "error",
        code: "QUOTE_EXPIRED",
        message: "Expired",
      }),
    ).toEqual({
      type: "error",
      code: "QUOTE_EXPIRED",
      message: "Expired",
    });

    expect(
      parseServerMessage({
        reqId: "r9",
        type: "error",
        code: "INVALID_BET",
        message: "Bad bet",
      }),
    ).toEqual({
      reqId: "r9",
      type: "error",
      code: "INVALID_BET",
      message: "Bad bet",
    });

    expect(
      parseServerMessage({ type: "balance_changed", balance: 42 }),
    ).toEqual({ type: "balance_changed", balance: 42 });

    expect(
      parseServerMessage({
        type: "quote_changed",
        quoteId: "q2",
        bet: 10,
        multiplier: 1.92,
      }),
    ).toEqual({
      type: "quote_changed",
      quoteId: "q2",
      bet: 10,
      multiplier: 1.92,
    });

    expect(parseServerMessage({ type: "session_replaced" })).toEqual({
      type: "session_replaced",
    });
  });

  it("returns null on malformed or unknown frames", () => {
    expect(parseServerMessage(null)).toBeNull();
    expect(parseServerMessage("welcome")).toBeNull();
    expect(parseServerMessage([])).toBeNull();
    expect(parseServerMessage({})).toBeNull();
    expect(parseServerMessage({ type: "unknown_frame" })).toBeNull();
    expect(
      parseServerMessage({
        reqId: "r1",
        type: "welcome",
        sessionId: "s1",
        gameId: "other",
        userId: "u1",
        balance: 100,
        openRound: null,
        resumed: false,
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        reqId: "r1",
        type: "quote",
        quoteId: "q1",
        bet: 0,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:01:00.000Z",
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        reqId: "r1",
        type: "quote",
        quoteId: "q1",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "not-a-date",
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        reqId: "r1",
        type: "round",
        round: { ...VALID_ROUND, pick: "side" },
      }),
    ).toBeNull();
    expect(
      parseServerMessage({
        type: "error",
        code: "UNKNOWN_CODE",
        message: "oops",
      }),
    ).toBeNull();
    expect(
      parseServerMessage({ type: "balance_changed", balance: Number.NaN }),
    ).toBeNull();
  });
});

describe("bet, quote expiry, payout, and reprice helpers", () => {
  it("validates positive finite bets", () => {
    expect(isValidBet(0.5)).toBe(true);
    expect(isValidBet(10)).toBe(true);
    expect(isValidBet(0)).toBe(false);
    expect(isValidBet(-1)).toBe(false);
    expect(isValidBet(Number.NaN)).toBe(false);
    expect(isValidBet(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("evaluates quote expiry accurately", () => {
    const expiresAt = "2026-12-06T00:01:00.000Z";
    const expiresAtMs = Date.parse(expiresAt);

    expect(isQuoteExpired({ expiresAt, nowMs: expiresAtMs - 1 })).toBe(false);
    expect(isQuoteExpired({ expiresAt, nowMs: expiresAtMs })).toBe(true);
    expect(isQuoteExpired({ expiresAt, nowMs: expiresAtMs + 500 })).toBe(true);
    expect(isQuoteExpired({ expiresAt: "not-a-date", nowMs: 0 })).toBe(true);
  });

  it("computes cent-safe projected payouts", () => {
    expect(computeProjectedPayout(10, 1.95)).toBe(19.5);
    expect(computeProjectedPayout(0.1, 3)).toBe(0.3);
    expect(computeProjectedPayout(1.235, 1)).toBe(1.24);
    expect(computeProjectedPayout(1, 1.005)).toBe(1.01);
  });

  it("detects multiplier repricing beyond floating-point epsilon", () => {
    expect(detectReprice(1.95, 1.95)).toBeNull();
    expect(detectReprice(1.95, 1.95 + 1e-12)).toBeNull();
    expect(detectReprice(1.95, 1.92)).toEqual({ from: 1.95, to: 1.92 });
  });
});
