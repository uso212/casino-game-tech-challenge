import { describe, expect, it } from "vitest";

import type {
  Effect,
  RoundDto,
  RoundState,
} from "../../../src/contracts/index.ts";
import {
  createInitialRoundState,
  createRoundStore,
  roundReducer,
} from "../../../src/domain/index.ts";

function makeRound(overrides: Partial<RoundDto> = {}): RoundDto {
  return {
    id: "round-1",
    bet: 5,
    pick: "heads",
    result: "heads",
    multiplier: 1.95,
    payout: 9.75,
    state: "open",
    createdAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

describe("createInitialRoundState", () => {
  it("applies default values and optional overrides", () => {
    const defaults = createInitialRoundState();
    expect(defaults).toEqual({
      phase: "Idle",
      sessionId: null,
      balance: null,
      selectedPick: "heads",
      bet: 1,
      betGeneration: 0,
      requestGeneration: 0,
      connectionGeneration: 0,
      pendingReqId: null,
      quoteSequence: 0,
      pendingQuoteReqId: null,
      quoteRefreshQueued: false,
      quote: null,
      submittedQuoteMultiplier: null,
      activeRound: null,
      activePlaybackToken: null,
      turbo: false,
      resumed: false,
      sessionReplaced: false,
      isSlow: false,
      ackRecoveryRoundId: null,
      ackRecoveryAttempts: 0,
      repriceNotice: null,
      lastError: null,
    });

    const custom = createInitialRoundState({
      sessionId: "sess-1",
      selectedPick: "tails",
      bet: 25,
      turbo: true,
    });
    expect(custom.sessionId).toBe("sess-1");
    expect(custom.selectedPick).toBe("tails");
    expect(custom.bet).toBe(25);
    expect(custom.turbo).toBe(true);
  });
});

describe("roundReducer", () => {
  it("runs a full happy-path flip lifecycle from open to settled", () => {
    let state = createInitialRoundState();
    let effects: readonly Effect[];

    [state, effects] = roundReducer(state, {
      type: "SOCKET_OPENED",
      connectionGeneration: 0,
    });
    expect(effects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "hello-0", type: "hello", clientVersion: "0.1.0" },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);

    [state, effects] = roundReducer(state, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: false,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(state.phase).toBe("Idle");
    expect(state.sessionId).toBe("sess-1");
    expect(state.balance).toBe(100);
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "SEND_MESSAGE",
        message: {
          reqId: expect.stringMatching(/^quote-0-0-\d+$/),
          type: "get_quote",
          bet: 1,
        },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const quoteMsg = effects.find((e) => e.type === "SEND_MESSAGE");
    const initialQuoteReqId =
      quoteMsg?.type === "SEND_MESSAGE" ? quoteMsg.message.reqId : "";
    [state] = roundReducer(state, {
      type: "QUOTE_RECEIVED",
      reqId: initialQuoteReqId,
      quoteId: "q-0",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(state.pendingQuoteReqId).toBeNull();

    [state, effects] = roundReducer(state, {
      type: "SELECT_PICK",
      pick: "tails",
    });
    expect(state.selectedPick).toBe("tails");
    expect(effects).toEqual([]);

    [state, effects] = roundReducer(state, { type: "SET_BET", bet: 5 });
    expect(state.bet).toBe(5);
    expect(state.betGeneration).toBe(1);
    expect(state.quote).toBeNull();
    expect(state.pendingQuoteReqId).toBeNull();
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "START_TIMER", id: "quote_debounce", delayMs: 150 },
    ]);

    [state, effects] = roundReducer(state, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    const quoteReqId =
      effects[0]?.type === "SEND_MESSAGE" ? effects[0].message.reqId : "";
    expect(quoteReqId).toMatch(/^quote-0-1-\d+$/);
    expect(state.pendingQuoteReqId).toBe(quoteReqId);

    [state] = roundReducer(state, {
      type: "QUOTE_RECEIVED",
      reqId: quoteReqId,
      quoteId: "q-1",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(state.quote?.quoteId).toBe("q-1");
    expect(state.pendingQuoteReqId).toBeNull();

    const nowMs = Date.parse("2026-12-06T00:00:00.000Z");
    [state, effects] = roundReducer(state, { type: "FLIP_REQUESTED", nowMs });
    expect(state.phase).toBe("Requesting");
    expect(state.requestGeneration).toBe(1);
    expect(effects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: {
          reqId: "place-0-1",
          type: "place_round",
          bet: 5,
          pick: "tails",
          quoteId: "q-1",
        },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);

    const round = makeRound({ pick: "tails", multiplier: 1.92, payout: 9.6 });
    [state, effects] = roundReducer(state, {
      type: "ROUND_RECEIVED",
      reqId: "place-0-1",
      round,
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(state.phase).toBe("Presenting");
    expect(state.repriceNotice).toEqual({ from: 1.95, to: 1.92 });
    expect(state.activePlaybackToken).toBe("pb-0-1-round-1");
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "START_PRESENTATION",
        round,
        playbackToken: "pb-0-1-round-1",
        turbo: false,
      },
    ]);

    [state, effects] = roundReducer(state, {
      type: "PRESENTATION_COMPLETE",
      roundId: "round-1",
      playbackToken: "pb-0-1-round-1",
    });
    expect(state.phase).toBe("Acknowledging");
    expect(state.requestGeneration).toBe(2);
    expect(effects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "ack-0-2", type: "ack_round", roundId: "round-1" },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);

    [state, effects] = roundReducer(state, {
      type: "ACKED_RECEIVED",
      reqId: "ack-0-2",
      roundId: "round-1",
      balance: 104.6,
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(state.phase).toBe("Settled");
    expect(state.balance).toBe(104.6);
    expect(state.activeRound?.state).toBe("acked");
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: {
          reqId: expect.stringMatching(/^quote-0-1-\d+$/),
          type: "get_quote",
          bet: 5,
        },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);
  });

  it("resumes into Presenting when welcome includes an openRound", () => {
    const [opened] = roundReducer(createInitialRoundState({ turbo: true }), {
      type: "SOCKET_OPENED",
      connectionGeneration: 0,
    });
    const openRound = makeRound();
    const [nextState, effects] = roundReducer(opened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 95,
      openRound,
      resumed: true,
      connectionGeneration: 0,
      requestGeneration: 0,
    });

    expect(nextState.phase).toBe("Presenting");
    expect(nextState.resumed).toBe(true);
    expect(nextState.activeRound).toEqual(openRound);
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "START_PRESENTATION",
        round: openRound,
        playbackToken: "pb-0-0-round-1",
        turbo: true,
      },
    ]);
  });

  it("fences stale connection, bet, and request generations", () => {
    const base = createInitialRoundState({ bet: 5 });
    const state = {
      ...base,
      phase: "Requesting" as const,
      connectionGeneration: 2,
      betGeneration: 3,
      requestGeneration: 4,
    };

    expect(
      roundReducer(state, { type: "SOCKET_OPENED", connectionGeneration: 1 }),
    ).toEqual([state, []]);

    expect(
      roundReducer(state, {
        type: "QUOTE_RECEIVED",
        reqId: "q",
        quoteId: "q-old",
        bet: 5,
        multiplier: 1.9,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 2,
        connectionGeneration: 2,
      }),
    ).toEqual([state, []]);

    expect(
      roundReducer(state, {
        type: "ROUND_RECEIVED",
        reqId: "r",
        round: makeRound(),
        connectionGeneration: 2,
        requestGeneration: 3,
      }),
    ).toEqual([state, []]);
  });

  it("rejects FLIP_REQUESTED when quote is missing or mismatched", () => {
    const nowMs = Date.parse("2026-12-06T00:05:00.000Z");
    const noQuote = createInitialRoundState();
    expect(roundReducer(noQuote, { type: "FLIP_REQUESTED", nowMs })).toEqual([
      noQuote,
      [],
    ]);

    const mismatchedQuote = {
      ...noQuote,
      bet: 5,
      quote: {
        quoteId: "q-old",
        bet: 1,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:10:00.000Z",
        betGeneration: 0,
      },
    };
    expect(
      roundReducer(mismatchedQuote, { type: "FLIP_REQUESTED", nowMs }),
    ).toEqual([mismatchedQuote, []]);
  });

  it("clears expired quote and issues a fresh get_quote on FLIP_REQUESTED", () => {
    const nowMs = Date.parse("2026-12-06T00:05:00.000Z");
    const expiredQuote = {
      ...createInitialRoundState(),
      quote: {
        quoteId: "q-exp",
        bet: 1,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
    };
    const [nextState, effects] = roundReducer(expiredQuote, {
      type: "FLIP_REQUESTED",
      nowMs,
    });
    expect(nextState.phase).toBe("Idle");
    expect(nextState.quote).toBeNull();
    expect(nextState.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(effects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-1", type: "get_quote", bet: 1 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);
  });

  it("emits SKIP_PLAYBACK on SKIP_PRESENTATION or enabling turbo mid-flip", () => {
    const presenting = {
      ...createInitialRoundState(),
      phase: "Presenting" as const,
      activeRound: makeRound(),
      activePlaybackToken: "pb-0-1-round-1",
    };

    const [, skipEffects] = roundReducer(presenting, {
      type: "SKIP_PRESENTATION",
    });
    expect(skipEffects).toEqual([
      {
        type: "SKIP_PLAYBACK",
        roundId: "round-1",
        playbackToken: "pb-0-1-round-1",
      },
    ]);

    const [turboState, turboEffects] = roundReducer(presenting, {
      type: "SET_TURBO",
      turbo: true,
    });
    expect(turboState.turbo).toBe(true);
    expect(turboEffects).toEqual([
      {
        type: "SKIP_PLAYBACK",
        roundId: "round-1",
        playbackToken: "pb-0-1-round-1",
      },
    ]);
  });

  it("handles server pushes, errors, slow/timeout, disconnect, and takeover", () => {
    let state = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      quote: {
        quoteId: "q-1",
        bet: 1,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
    };

    [state] = roundReducer(state, {
      type: "BALANCE_CHANGED",
      balance: 200,
      connectionGeneration: 0,
    });
    expect(state.balance).toBe(200);

    [state] = roundReducer(state, {
      type: "QUOTE_CHANGED",
      quoteId: "q-1",
      bet: 1,
      multiplier: 1.91,
      connectionGeneration: 0,
    });
    expect(state.quote?.multiplier).toBe(1.91);

    const requesting = {
      ...state,
      phase: "Requesting" as const,
      requestGeneration: 1,
      pendingReqId: "place-0-1",
    };
    const [slowState] = roundReducer(requesting, {
      type: "REQUEST_SLOW",
      requestGeneration: 1,
    });
    expect(slowState.isSlow).toBe(true);

    const [errState, errEffects] = roundReducer(slowState, {
      type: "ERROR_RECEIVED",
      reqId: "place-0-1",
      code: "QUOTE_EXPIRED",
      message: "Quote expired",
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(errState.phase).toBe("Idle");
    expect(errState.quote).toBeNull();
    expect(errState.isSlow).toBe(false);
    expect(errState.lastError).toEqual({
      code: "QUOTE_EXPIRED",
      message: "Quote expired",
    });
    expect(errEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-1", type: "get_quote", bet: 1 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const [discState, discEffects] = roundReducer(errState, {
      type: "SOCKET_DISCONNECTED",
      code: 4009,
      connectionGeneration: 0,
    });
    expect(discState.sessionReplaced).toBe(true);
    expect(discState.phase).toBe("Recovering");
    expect(discEffects.some((e) => e.type === "RESUME")).toBe(false);

    const [takeoverState, takeoverEffects] = roundReducer(discState, {
      type: "TAKEOVER_REQUESTED",
    });
    expect(takeoverState.sessionReplaced).toBe(false);
    expect(takeoverState.connectionGeneration).toBe(1);
    expect(takeoverEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "TAKEOVER", sessionId: "sess-1", connectionGeneration: 1 },
    ]);
  });

  it("recovers from ack error by querying open round", () => {
    const ackState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Acknowledging",
      balance: 100,
      requestGeneration: 2,
      pendingReqId: "ack-0-2",
      activeRound: {
        id: "r-1",
        bet: 1,
        pick: "heads",
        result: "heads",
        won: true,
        multiplier: 1.96,
        payout: 1.96,
        state: "presented",
      },
    };

    const [errState, errEffects] = roundReducer(ackState, {
      type: "ERROR_RECEIVED",
      reqId: "ack-0-2",
      code: "INTERNAL",
      message: "Ack failed",
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(errState.phase).toBe("Recovering");
    expect(errState.requestGeneration).toBe(3);
    expect(errState.pendingReqId).toBe("open-0-3");
    expect(errEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "open-0-3", type: "get_open_round" },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);

    const [recovered, recoveredEffects] = roundReducer(errState, {
      type: "OPEN_ROUND_RECEIVED",
      reqId: "open-0-3",
      round: null,
      connectionGeneration: 0,
      requestGeneration: 3,
    });
    expect(recovered.phase).toBe("Idle");
    expect(recoveredEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: {
          reqId: expect.stringMatching(/^quote-0-0-\d+$/),
          type: "get_quote",
          bet: 1,
        },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "balance-0-3", type: "get_balance" },
      },
    ]);
  });

  it("recovers from ack timeout via RESUME and fences late acked replies", () => {
    const ackState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Acknowledging",
      balance: 100,
      requestGeneration: 2,
      pendingReqId: "ack-0-2",
      activeRound: {
        id: "r-1",
        bet: 1,
        pick: "heads",
        result: "heads",
        won: true,
        multiplier: 1.96,
        payout: 1.96,
        state: "presented",
      },
    };

    const [timedOut, timeoutEffects] = roundReducer(ackState, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: 2,
    });
    expect(timedOut.phase).toBe("Recovering");
    expect(timedOut.requestGeneration).toBe(3);
    expect(timedOut.connectionGeneration).toBe(1);
    expect(timedOut.pendingReqId).toBeNull();
    expect(timeoutEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);

    const [lateAckState, lateAckEffects] = roundReducer(timedOut, {
      type: "ACKED_RECEIVED",
      reqId: "ack-0-2",
      roundId: "r-1",
      balance: 101.96,
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(lateAckState).toBe(timedOut);
    expect(lateAckEffects).toEqual([]);
  });

  it("mints distinct reqIds for repeated get_quote at the same betGeneration", () => {
    const state: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Idle",
      balance: 100,
      bet: 5,
      betGeneration: 2,
      quote: {
        quoteId: "q-1",
        bet: 5,
        multiplier: 1.96,
        expiresAt: "2026-01-01T00:00:00.000Z",
        betGeneration: 2,
      },
    };

    const [afterExpire, firstEffects] = roundReducer(state, {
      type: "QUOTE_EXPIRED",
      quoteId: "q-1",
      expiresAt: "2026-01-01T00:00:00.000Z",
      nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
    });
    const firstMsg =
      firstEffects[0]?.type === "SEND_MESSAGE" ? firstEffects[0].message : null;
    const [afterFirstReply] = roundReducer(afterExpire, {
      type: "QUOTE_RECEIVED",
      reqId: firstMsg?.reqId ?? "",
      quoteId: "q-2",
      bet: 5,
      multiplier: 1.96,
      expiresAt: "2026-01-01T00:01:00.000Z",
      betGeneration: 2,
      connectionGeneration: 0,
    });
    const [, secondEffects] = roundReducer(afterFirstReply, {
      type: "QUOTE_CHANGED",
      quoteId: "q-other",
      bet: 5,
      multiplier: 1.95,
      connectionGeneration: 0,
    });

    const secondMsg =
      secondEffects[0]?.type === "SEND_MESSAGE"
        ? secondEffects[0].message
        : null;
    expect(firstMsg?.type).toBe("get_quote");
    expect(secondMsg?.type).toBe("get_quote");
    expect(firstMsg?.reqId).not.toBe(secondMsg?.reqId);
  });

  it("is pure: identical (state, event) inputs produce identical outputs", () => {
    const state = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Idle" as const,
      balance: 100,
      bet: 5,
      betGeneration: 1,
    };
    const event = {
      type: "QUOTE_DEBOUNCED" as const,
      betGeneration: 1,
      connectionGeneration: 0,
    };

    const first = roundReducer(state, event);
    const second = roundReducer(state, event);
    expect(first).toEqual(second);
  });

  it("fences out-of-order QUOTE_RECEIVED and ignores QUOTE_CHANGED while busy", () => {
    const base = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Idle" as const,
      balance: 100,
      bet: 5,
      betGeneration: 1,
    };

    const [s1, e1] = roundReducer(base, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    const req1 = e1[0]?.type === "SEND_MESSAGE" ? e1[0].message.reqId : "";
    expect(s1.pendingQuoteReqId).toBe(req1);

    // Out-of-order / mismatched reqId is fenced out
    const [fencedState, fencedEffects] = roundReducer(s1, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-1-999",
      quoteId: "q-old",
      bet: 5,
      multiplier: 1.9,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(fencedState).toBe(s1);
    expect(fencedEffects).toEqual([]);

    // Matching req1 updates quote and clears pendingQuoteReqId
    const [quoted] = roundReducer(s1, {
      type: "QUOTE_RECEIVED",
      reqId: req1,
      quoteId: "q-new",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(quoted.pendingQuoteReqId).toBeNull();
    expect(quoted.quote?.quoteId).toBe("q-new");

    // QUOTE_CHANGED is ignored while Requesting / Presenting / Acknowledging / Recovering
    for (const phase of [
      "Requesting",
      "Presenting",
      "Acknowledging",
      "Recovering",
    ] as const) {
      const busy = { ...quoted, phase };
      const [nextBusy, busyEffects] = roundReducer(busy, {
        type: "QUOTE_CHANGED",
        quoteId: "q-other",
        bet: 5,
        multiplier: 1.92,
        connectionGeneration: 0,
      });
      expect(nextBusy).toBe(busy);
      expect(busyEffects).toEqual([]);
    }
  });

  it("escalates get_open_round timeout and error to RESUME", () => {
    const recovering: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1" }),
      phase: "Recovering",
      balance: 100,
      requestGeneration: 3,
      pendingReqId: "open-0-3",
    };

    const [timedOut, timeoutEffects] = roundReducer(recovering, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: 3,
    });
    expect(timedOut.phase).toBe("Recovering");
    expect(timedOut.connectionGeneration).toBe(1);
    expect(timedOut.pendingReqId).toBeNull();
    expect(timeoutEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);

    const [errored, errorEffects] = roundReducer(recovering, {
      type: "ERROR_RECEIVED",
      reqId: "open-0-3",
      code: "INTERNAL",
      message: "Open round lookup failed",
      connectionGeneration: 0,
      requestGeneration: 3,
    });
    expect(errored.phase).toBe("Recovering");
    expect(errored.connectionGeneration).toBe(1);
    expect(errored.pendingReqId).toBeNull();
    expect(errorEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);
  });

  it("clears stale quote on resumed welcome and blocks flip until new quote arrives", () => {
    const staleQuoted: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Recovering",
      connectionGeneration: 1,
      quote: {
        quoteId: "q-stale",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:10:00.000Z",
        betGeneration: 0,
      },
    };

    const [openedStale] = roundReducer(staleQuoted, {
      type: "SOCKET_OPENED",
      connectionGeneration: 1,
    });

    const [welcomed, welcomeEffects] = roundReducer(openedStale, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-1",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: true,
      connectionGeneration: 1,
      requestGeneration: 0,
    });
    expect(welcomed.phase).toBe("Idle");
    expect(welcomed.quote).toBeNull();
    expect(welcomed.pendingQuoteReqId).toMatch(/^quote-1-0-\d+$/);
    expect(welcomeEffects.some((e) => e.type === "SEND_MESSAGE")).toBe(true);

    const nowMs = Date.parse("2026-12-06T00:00:00.000Z");
    const [blockedFlip, blockedEffects] = roundReducer(welcomed, {
      type: "FLIP_REQUESTED",
      nowMs,
    });
    expect(blockedFlip).toBe(welcomed);
    expect(blockedEffects).toEqual([]);
  });

  it("escalates place_round timeout to RESUME and ROUND_OPEN error to get_open_round", () => {
    const requesting: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Requesting",
      balance: 100,
      requestGeneration: 1,
      pendingReqId: "place-0-1",
    };

    const [timedOut, timeoutEffects] = roundReducer(requesting, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: 1,
    });
    expect(timedOut.phase).toBe("Recovering");
    expect(timedOut.connectionGeneration).toBe(1);
    expect(timedOut.pendingReqId).toBeNull();
    expect(timeoutEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);

    const [roundOpen, roundOpenEffects] = roundReducer(requesting, {
      type: "ERROR_RECEIVED",
      reqId: "place-0-1",
      code: "ROUND_OPEN",
      message: "Round already open",
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(roundOpen.phase).toBe("Recovering");
    expect(roundOpen.requestGeneration).toBe(2);
    expect(roundOpen.pendingReqId).toBe("open-0-2");
    expect(roundOpenEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "open-0-2", type: "get_open_round" },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);
  });

  it("ignores SET_BET while Requesting, Presenting, or Acknowledging", () => {
    const quote = {
      quoteId: "q-1",
      bet: 5,
      multiplier: 1.96,
      expiresAt: "2026-01-01T00:01:00.000Z",
      betGeneration: 1,
    };
    for (const phase of [
      "Requesting",
      "Presenting",
      "Acknowledging",
    ] as const) {
      const busyState: RoundState = {
        ...createInitialRoundState({ bet: 5 }),
        phase,
        betGeneration: 1,
        quote,
      };
      const [nextState, effects] = roundReducer(busyState, {
        type: "SET_BET",
        bet: 10,
      });
      expect(nextState).toBe(busyState);
      expect(nextState.quote).toBe(quote);
      expect(effects).toEqual([]);
    }
  });

  it("keeps strictly one get_quote in flight and fires queued refresh on reply or error", () => {
    const [opened] = roundReducer(createInitialRoundState({ bet: 5 }), {
      type: "SOCKET_OPENED",
      connectionGeneration: 0,
    });
    const [welcomed, welcomeEffects] = roundReducer(opened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: false,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(welcomed.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(welcomed.quoteRefreshQueued).toBe(false);
    expect(welcomeEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-1", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    // QUOTE_CHANGED and QUOTE_DEBOUNCED while quote-0-0-1 is in flight must not emit a second get_quote
    const [afterChanged, changedEffects] = roundReducer(welcomed, {
      type: "QUOTE_CHANGED",
      quoteId: "q-other",
      bet: 5,
      multiplier: 1.94,
      connectionGeneration: 0,
    });
    expect(changedEffects).toEqual([]);
    expect(afterChanged.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(afterChanged.quoteRefreshQueued).toBe(true);

    const [afterDebounced, debouncedEffects] = roundReducer(afterChanged, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(debouncedEffects).toEqual([]);
    expect(afterDebounced.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(afterDebounced.quoteRefreshQueued).toBe(true);

    // First reply arrives -> queued refresh immediately fires quote-0-0-2
    const [afterFirstReply, firstReplyEffects] = roundReducer(afterDebounced, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-1",
      quoteId: "q-1",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(afterFirstReply.quote).toBeNull();
    expect(afterFirstReply.quoteRefreshQueued).toBe(false);
    expect(afterFirstReply.pendingQuoteReqId).toBe("quote-0-0-2");
    expect(firstReplyEffects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-2", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    // Queue again and verify quote- ERROR_RECEIVED also triggers queued refresh
    const [queuedAgain] = roundReducer(afterFirstReply, {
      type: "QUOTE_CHANGED",
      quoteId: "q-other-2",
      bet: 5,
      multiplier: 1.93,
      connectionGeneration: 0,
    });
    expect(queuedAgain.quoteRefreshQueued).toBe(true);

    const [afterQuoteError, quoteErrorEffects] = roundReducer(queuedAgain, {
      type: "ERROR_RECEIVED",
      reqId: "quote-0-0-2",
      code: "INTERNAL",
      message: "Temporary quote error",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterQuoteError.quote).toBeNull();
    expect(afterQuoteError.quoteRefreshQueued).toBe(false);
    expect(afterQuoteError.pendingQuoteReqId).toBe("quote-0-0-3");
    expect(quoteErrorEffects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-3", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const [settledQuote, settledQuoteEffects] = roundReducer(afterQuoteError, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-3",
      quoteId: "q-3",
      bet: 5,
      multiplier: 1.93,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(settledQuote.pendingQuoteReqId).toBeNull();
    expect(settledQuote.quoteRefreshQueued).toBe(false);
    expect(settledQuote.quote?.quoteId).toBe("q-3");
    expect(settledQuoteEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);
  });

  it("invalidates quote and re-issues get_quote when place_round fails with QUOTE_EXPIRED", () => {
    const requesting: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Requesting",
      balance: 100,
      requestGeneration: 1,
      pendingReqId: "place-0-1",
      quote: {
        quoteId: "q-expired",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
    };

    const [afterError, errorEffects] = roundReducer(requesting, {
      type: "ERROR_RECEIVED",
      reqId: "place-0-1",
      code: "QUOTE_EXPIRED",
      message: "Quote expired",
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(afterError.phase).toBe("Idle");
    expect(afterError.quote).toBeNull();
    expect(afterError.pendingReqId).toBeNull();
    expect(afterError.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(errorEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-1", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    // FLIP_REQUESTED is rejected until the fresh quote arrives
    const [rejectedFlip, rejectedEffects] = roundReducer(afterError, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    expect(rejectedFlip).toBe(afterError);
    expect(rejectedEffects).toEqual([]);

    // Fresh quote arrives -> FLIP_REQUESTED is now accepted
    const [withFreshQuote] = roundReducer(afterError, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-1",
      quoteId: "q-fresh",
      bet: 5,
      multiplier: 1.92,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(withFreshQuote.quote?.quoteId).toBe("q-fresh");

    const [acceptedFlip] = roundReducer(withFreshQuote, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    expect(acceptedFlip.phase).toBe("Requesting");
  });

  it("retains pendingQuoteReqId across SET_BET + QUOTE_DEBOUNCED and drains stale-bet reply before refreshing", () => {
    const initial: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 1 }),
      phase: "Idle",
      balance: 100,
      quoteSequence: 1,
      pendingQuoteReqId: "quote-0-0-1",
    };

    const [afterBet, betEffects] = roundReducer(initial, {
      type: "SET_BET",
      bet: 5,
    });
    expect(afterBet.bet).toBe(5);
    expect(afterBet.betGeneration).toBe(1);
    expect(afterBet.quote).toBeNull();
    expect(afterBet.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(betEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "START_TIMER", id: "quote_debounce", delayMs: 150 },
    ]);

    const [afterDebounce, debounceEffects] = roundReducer(afterBet, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(afterDebounce.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(afterDebounce.quoteRefreshQueued).toBe(true);
    expect(debounceEffects).toEqual([]);

    const [afterStaleReply, staleReplyEffects] = roundReducer(afterDebounce, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-1",
      quoteId: "q-stale",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(afterStaleReply.quote).toBeNull();
    expect(afterStaleReply.pendingQuoteReqId).toBe("quote-0-1-2");
    expect(afterStaleReply.quoteRefreshQueued).toBe(false);
    expect(staleReplyEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-1-2", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const [afterFreshReply] = roundReducer(afterStaleReply, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-1-2",
      quoteId: "q-new",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(afterFreshReply.pendingQuoteReqId).toBeNull();
    expect(afterFreshReply.quote?.quoteId).toBe("q-new");
    expect(afterFreshReply.quote?.bet).toBe(5);
  });

  it("blocks FLIP_REQUESTED after ACKED_RECEIVED until post-ack get_quote resolves", () => {
    const acknowledging: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Acknowledging",
      balance: 100,
      requestGeneration: 1,
      pendingReqId: "ack-0-1",
      quoteSequence: 1,
      quote: {
        quoteId: "q-used",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
      activeRound: makeRound({ state: "presented" }),
    };

    const [settled, ackEffects] = roundReducer(acknowledging, {
      type: "ACKED_RECEIVED",
      reqId: "ack-0-1",
      roundId: "round-1",
      balance: 104.6,
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(settled.phase).toBe("Settled");
    expect(settled.quote).toBeNull();
    expect(settled.pendingQuoteReqId).toBe("quote-0-0-2");
    expect(ackEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-2", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const [blockedFlip, blockedEffects] = roundReducer(settled, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    expect(blockedFlip).toBe(settled);
    expect(blockedEffects).toEqual([]);

    const [withFreshQuote] = roundReducer(settled, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-2",
      quoteId: "q-post-ack",
      bet: 5,
      multiplier: 1.94,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    const [acceptedFlip] = roundReducer(withFreshQuote, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    expect(acceptedFlip.phase).toBe("Requesting");
  });

  it("refreshes quote when QUOTE_EXPIRED fires during Requesting and ERROR_RECEIVED returns with non-QUOTE_EXPIRED code", () => {
    const requesting: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Requesting",
      balance: 100,
      requestGeneration: 1,
      pendingReqId: "place-0-1",
      quote: {
        quoteId: "q-expiring",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:00:00.000Z",
        betGeneration: 0,
      },
    };

    const [afterExpire, expireEffects] = roundReducer(requesting, {
      type: "QUOTE_EXPIRED",
      quoteId: "q-expiring",
      expiresAt: "2026-12-06T00:00:00.000Z",
      nowMs: Date.parse("2026-12-06T00:00:01.000Z"),
    });
    expect(afterExpire.phase).toBe("Requesting");
    expect(afterExpire.quote).toBeNull();
    expect(expireEffects).toEqual([]);

    const [afterError, errorEffects] = roundReducer(afterExpire, {
      type: "ERROR_RECEIVED",
      reqId: "place-0-1",
      code: "INTERNAL",
      message: "Upstream error",
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(afterError.phase).toBe("Idle");
    expect(afterError.quote).toBeNull();
    expect(afterError.pendingReqId).toBeNull();
    expect(afterError.pendingQuoteReqId).toBe("quote-0-0-1");
    expect(errorEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-1", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);
  });

  it("cancels quote_debounce on stale-bet drain, ignores redundant QUOTE_DEBOUNCED, and drains pendingQuoteReqId during active phases", () => {
    const initial: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 1 }),
      phase: "Idle",
      balance: 100,
      quoteSequence: 1,
      pendingQuoteReqId: "quote-0-0-1",
    };

    // 1. SET_BET bumps betGeneration to 1 and starts quote_debounce
    const [afterBet] = roundReducer(initial, { type: "SET_BET", bet: 5 });
    expect(afterBet.betGeneration).toBe(1);
    expect(afterBet.pendingQuoteReqId).toBe("quote-0-0-1");

    // 2. Stale-bet QUOTE_RECEIVED drains quote-0-0-1, cancels quote_debounce, and issues current-bet quote
    const [afterStale, staleEffects] = roundReducer(afterBet, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-1",
      quoteId: "q-stale",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(afterStale.pendingQuoteReqId).toBe("quote-0-1-2");
    expect(staleEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-1-2", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    // 3. Current-bet QUOTE_RECEIVED installs quote and clears pendingQuoteReqId
    const [quoted] = roundReducer(afterStale, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-1-2",
      quoteId: "q-current",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(quoted.quote?.quoteId).toBe("q-current");
    expect(quoted.pendingQuoteReqId).toBeNull();

    // 4. Redundant QUOTE_DEBOUNCED is ignored while valid quote is active
    const [afterDebounce, debounceEffects] = roundReducer(quoted, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(afterDebounce).toBe(quoted);
    expect(debounceEffects).toEqual([]);

    // 5. FLIP_REQUESTED -> ROUND_RECEIVED -> PRESENTATION_COMPLETE -> ACKED_RECEIVED -> next get_quote
    const nowMs = Date.parse("2026-12-06T00:00:00.000Z");
    const [requesting] = roundReducer(afterDebounce, {
      type: "FLIP_REQUESTED",
      nowMs,
    });
    expect(requesting.phase).toBe("Requesting");

    const [presenting] = roundReducer(requesting, {
      type: "ROUND_RECEIVED",
      reqId: "place-0-1",
      round: makeRound({ state: "awaiting_ack", bet: 5 }),
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(presenting.phase).toBe("Presenting");

    const [acknowledging] = roundReducer(presenting, {
      type: "PRESENTATION_COMPLETE",
      roundId: "round-1",
      playbackToken: presenting.activePlaybackToken!,
    });
    expect(acknowledging.phase).toBe("Acknowledging");

    const [settled, ackEffects] = roundReducer(acknowledging, {
      type: "ACKED_RECEIVED",
      reqId: "ack-0-2",
      roundId: "round-1",
      balance: 104.75,
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(settled.phase).toBe("Settled");
    expect(settled.pendingQuoteReqId).toBe("quote-0-1-3");
    expect(ackEffects).toContainEqual({
      type: "SEND_MESSAGE",
      message: { reqId: "quote-0-1-3", type: "get_quote", bet: 5 },
    });

    // Also verify matching pendingQuoteReqId drains without installing quote in active phases
    for (const phase of [
      "Requesting",
      "Presenting",
      "Acknowledging",
      "Recovering",
    ] as const) {
      const busy: RoundState = {
        ...quoted,
        phase,
        pendingQuoteReqId: "quote-0-1-9",
      };
      const [drained, drainEffects] = roundReducer(busy, {
        type: "QUOTE_RECEIVED",
        reqId: "quote-0-1-9",
        quoteId: "q-late",
        bet: 5,
        multiplier: 1.9,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 1,
        connectionGeneration: 0,
      });
      expect(drained.pendingQuoteReqId).toBeNull();
      expect(drained.quote?.quoteId).toBe("q-current");
      expect(drainEffects).toEqual([
        { type: "CANCEL_TIMER", id: "quote_deadline" },
      ]);
    }
  });

  it("escalates QUOTE_TIMEOUT to RESUME and recovers on reconnect + bet change", () => {
    const initial: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 1 }),
      phase: "Idle",
      balance: 100,
      quoteSequence: 1,
      pendingQuoteReqId: "quote-0-0-1",
    };

    // Stale reqId or wrong connectionGeneration is ignored
    const [ignoredTimeout, ignoredEffects] = roundReducer(initial, {
      type: "QUOTE_TIMEOUT",
      reqId: "quote-0-0-999",
      connectionGeneration: 0,
    });
    expect(ignoredTimeout).toBe(initial);
    expect(ignoredEffects).toEqual([]);

    // Matching QUOTE_TIMEOUT escalates to Recovering + RESUME and cancels quote_deadline
    const [timedOut, timeoutEffects] = roundReducer(initial, {
      type: "QUOTE_TIMEOUT",
      reqId: "quote-0-0-1",
      connectionGeneration: 0,
    });
    expect(timedOut.phase).toBe("Recovering");
    expect(timedOut.connectionGeneration).toBe(1);
    expect(timedOut.pendingQuoteReqId).toBeNull();
    expect(timedOut.lastError).toEqual({
      code: "INTERNAL",
      message: "Quote timed out",
    });
    expect(timeoutEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);

    // Reconnects via SOCKET_OPENED + WELCOME_RECEIVED(openRound: null) -> issues fresh quote
    const [reopened] = roundReducer(timedOut, {
      type: "SOCKET_OPENED",
      connectionGeneration: 1,
    });
    const [welcomed, welcomeEffects] = roundReducer(reopened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-1",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: true,
      connectionGeneration: 1,
      requestGeneration: 1,
    });
    expect(welcomed.phase).toBe("Idle");
    expect(welcomed.pendingQuoteReqId).toBe("quote-1-0-2");
    expect(welcomeEffects).toContainEqual({
      type: "START_TIMER",
      id: "quote_deadline",
      delayMs: 8000,
    });

    // Bet change while quote is in flight drains old quote and resolves new quote
    const [betChanged] = roundReducer(welcomed, { type: "SET_BET", bet: 5 });
    const [debounced] = roundReducer(betChanged, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 1,
    });
    expect(debounced.quoteRefreshQueued).toBe(true);

    const [drained, drainEffects] = roundReducer(debounced, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-1-0-2",
      quoteId: "q-old",
      bet: 1,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 1,
    });
    expect(drained.pendingQuoteReqId).toBe("quote-1-1-3");
    expect(drainEffects).toContainEqual({
      type: "START_TIMER",
      id: "quote_deadline",
      delayMs: 8000,
    });

    const [quoted, quotedEffects] = roundReducer(drained, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-1-1-3",
      quoteId: "q-new",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 1,
    });
    expect(quoted.pendingQuoteReqId).toBeNull();
    expect(quoted.quote?.quoteId).toBe("q-new");
    expect(quotedEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);
  });

  it("escalates reqId-less ERROR_RECEIVED in Idle/Settled with pendingQuoteReqId to RESUME", () => {
    const waitingQuote: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Idle",
      balance: 100,
      quoteSequence: 1,
      pendingQuoteReqId: "quote-0-0-1",
      quoteRefreshQueued: false,
    };

    const [afterErr, errEffects] = roundReducer(waitingQuote, {
      type: "ERROR_RECEIVED",
      code: "INTERNAL",
      message: "Upstream quote failure",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterErr.phase).toBe("Recovering");
    expect(afterErr.connectionGeneration).toBe(1);
    expect(afterErr.pendingQuoteReqId).toBeNull();
    expect(afterErr.quoteRefreshQueued).toBe(false);
    expect(afterErr.lastError).toEqual({
      code: "INTERNAL",
      message: "Upstream quote failure",
    });
    expect(errEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);
  });

  it("bounds ack_round recovery attempts per round and requires manual TAKEOVER_REQUESTED after 3 failures", () => {
    const round = makeRound({ id: "r-stuck", state: "presented" });
    let state: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Acknowledging",
      balance: 100,
      requestGeneration: 2,
      pendingReqId: "ack-0-2",
      activeRound: round,
    };

    const emittedOpenRounds: string[] = [];

    // Attempts 1..3: ack_round INTERNAL -> get_open_round -> OPEN_ROUND_RECEIVED(round) -> PRESENTATION_COMPLETE -> Acknowledging
    for (let attempt = 1; attempt <= 3; attempt++) {
      let effects: readonly Effect[];
      [state, effects] = roundReducer(state, {
        type: "ERROR_RECEIVED",
        reqId: state.pendingReqId!,
        code: "INTERNAL",
        message: "Ack failed",
        connectionGeneration: state.connectionGeneration,
        requestGeneration: state.requestGeneration,
      });
      expect(state.phase).toBe("Recovering");
      expect(state.ackRecoveryRoundId).toBe("r-stuck");
      expect(state.ackRecoveryAttempts).toBe(attempt);
      const openMsg = effects.find(
        (e) => e.type === "SEND_MESSAGE" && e.message.type === "get_open_round",
      );
      expect(openMsg).toBeDefined();
      emittedOpenRounds.push(
        openMsg?.type === "SEND_MESSAGE" ? openMsg.message.reqId : "",
      );

      [state] = roundReducer(state, {
        type: "OPEN_ROUND_RECEIVED",
        reqId: state.pendingReqId!,
        round,
        connectionGeneration: state.connectionGeneration,
        requestGeneration: state.requestGeneration,
      });
      expect(state.phase).toBe("Presenting");

      [state] = roundReducer(state, {
        type: "PRESENTATION_COMPLETE",
        roundId: "r-stuck",
        playbackToken: state.activePlaybackToken!,
      });
      expect(state.phase).toBe("Acknowledging");
    }

    expect(emittedOpenRounds).toHaveLength(3);

    // Attempt 4: budget exceeded -> stops in Recovering without get_open_round or RESUME
    const [halted, haltedEffects] = roundReducer(state, {
      type: "ERROR_RECEIVED",
      reqId: state.pendingReqId!,
      code: "INTERNAL",
      message: "Ack failed",
      connectionGeneration: state.connectionGeneration,
      requestGeneration: state.requestGeneration,
    });
    expect(halted.phase).toBe("Recovering");
    expect(halted.pendingReqId).toBeNull();
    expect(halted.pendingQuoteReqId).toBeNull();
    expect(halted.quoteRefreshQueued).toBe(false);
    expect(halted.quote).toBeNull();
    expect(halted.isSlow).toBe(false);
    expect(halted.ackRecoveryRoundId).toBe("r-stuck");
    expect(halted.ackRecoveryAttempts).toBe(4);
    expect(halted.lastError).toEqual({
      code: "INTERNAL",
      message: "Unable to confirm round settlement. Retry to reconnect.",
    });
    expect(haltedEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);

    // Manual retry via TAKEOVER_REQUESTED resets ack recovery budget and emits TAKEOVER
    const [retried, retryEffects] = roundReducer(halted, {
      type: "TAKEOVER_REQUESTED",
    });
    expect(retried.ackRecoveryRoundId).toBe("r-stuck");
    expect(retried.ackRecoveryAttempts).toBe(0);
    expect(retryEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "TAKEOVER", sessionId: "sess-1", connectionGeneration: 1 },
    ]);
  });

  it("suppresses automatic RESUME on SOCKET_DISCONNECTED after ack recovery budget exhaustion until TAKEOVER_REQUESTED", () => {
    const exhausted: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Recovering",
      balance: 95,
      connectionGeneration: 0,
      requestGeneration: 7,
      ackRecoveryRoundId: "r-stuck",
      ackRecoveryAttempts: 4,
      lastError: {
        code: "INTERNAL",
        message: "Unable to confirm round settlement. Retry to reconnect.",
      },
    };

    const [disconnected, disconnectEffects] = roundReducer(exhausted, {
      type: "SOCKET_DISCONNECTED",
      code: 1006,
      reason: "drop",
      connectionGeneration: 0,
    });
    expect(disconnected.phase).toBe("Recovering");
    expect(disconnected.connectionGeneration).toBe(0);
    expect(disconnected.pendingReqId).toBeNull();
    expect(disconnected.pendingQuoteReqId).toBeNull();
    expect(disconnected.quoteRefreshQueued).toBe(false);
    expect(disconnected.quote).toBeNull();
    expect(disconnected.isSlow).toBe(false);
    expect(disconnected.ackRecoveryRoundId).toBe("r-stuck");
    expect(disconnected.ackRecoveryAttempts).toBe(4);
    expect(disconnected.lastError).toEqual({
      code: "INTERNAL",
      message: "Unable to confirm round settlement. Retry to reconnect.",
    });
    expect(disconnectEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);
    expect(disconnectEffects.some((e) => e.type === "RESUME")).toBe(false);

    const [retried, retryEffects] = roundReducer(disconnected, {
      type: "TAKEOVER_REQUESTED",
    });
    expect(retried.phase).toBe("Recovering");
    expect(retried.connectionGeneration).toBe(1);
    expect(retried.ackRecoveryRoundId).toBe("r-stuck");
    expect(retried.ackRecoveryAttempts).toBe(0);
    expect(retried.lastError).toBeNull();
    expect(retryEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "TAKEOVER", sessionId: "sess-1", connectionGeneration: 1 },
    ]);
  });

  it("fences duplicate uncorrelated quote errors across RESUME without killing the new connection quote", () => {
    const inFlight: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 1 }),
      phase: "Idle",
      balance: 100,
      quoteSequence: 1,
      pendingQuoteReqId: "quote-0-0-1",
    };

    const [betChanged] = roundReducer(inFlight, { type: "SET_BET", bet: 5 });
    const [debounced, debounceEffects] = roundReducer(betChanged, {
      type: "QUOTE_DEBOUNCED",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(debounced.quoteRefreshQueued).toBe(true);
    expect(debounceEffects).toEqual([]);

    const [afterErr, errEffects] = roundReducer(debounced, {
      type: "ERROR_RECEIVED",
      code: "INTERNAL",
      message: "Quote failed",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterErr.phase).toBe("Recovering");
    expect(afterErr.connectionGeneration).toBe(1);
    expect(afterErr.pendingQuoteReqId).toBeNull();
    expect(afterErr.quoteRefreshQueued).toBe(false);
    expect(afterErr.lastError).toEqual({
      code: "INTERNAL",
      message: "Quote failed",
    });
    expect(errEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 1 },
    ]);

    // Duplicate uncorrelated error from old connection generation 0 is fenced
    const [afterDupErr, dupEffects] = roundReducer(afterErr, {
      type: "ERROR_RECEIVED",
      code: "INTERNAL",
      message: "Duplicate quote failed",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterDupErr).toBe(afterErr);
    expect(dupEffects).toEqual([]);

    const [opened] = roundReducer(afterDupErr, {
      type: "SOCKET_OPENED",
      connectionGeneration: 1,
    });
    const [welcomed, welcomeEffects] = roundReducer(opened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-1",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: true,
      connectionGeneration: 1,
      requestGeneration: afterErr.requestGeneration,
    });
    expect(welcomed.phase).toBe("Idle");
    expect(welcomed.pendingQuoteReqId).toBe("quote-1-1-2");
    expect(welcomeEffects).toContainEqual({
      type: "SEND_MESSAGE",
      message: { reqId: "quote-1-1-2", type: "get_quote", bet: 5 },
    });
  });

  it("gates QUOTE_CHANGED on completed handshake and emits only one get_quote after WELCOME_RECEIVED", () => {
    const [opened, openEffects] = roundReducer(
      createInitialRoundState({ bet: 5 }),
      {
        type: "SOCKET_OPENED",
        connectionGeneration: 0,
      },
    );
    expect(opened.pendingReqId).toBe("hello-0");
    expect(openEffects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "hello-0", type: "hello", clientVersion: "0.1.0" },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
      { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
    ]);

    const [afterQuoteChanged, quoteChangedEffects] = roundReducer(opened, {
      type: "QUOTE_CHANGED",
      quoteId: "q-early",
      bet: 5,
      multiplier: 1.95,
      connectionGeneration: 0,
    });
    expect(afterQuoteChanged).toBe(opened);
    expect(quoteChangedEffects).toEqual([]);

    const [welcomed, welcomeEffects] = roundReducer(afterQuoteChanged, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: false,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    const quoteMessages = welcomeEffects.filter(
      (e) => e.type === "SEND_MESSAGE" && e.message.type === "get_quote",
    );
    expect(quoteMessages).toHaveLength(1);
    expect(welcomed.pendingQuoteReqId).toBe("quote-0-0-1");
  });

  it("bounds hello handshake with slow_hint and mutation_deadline and escalates REQUEST_TIMEOUT to RESUME", () => {
    const reconnecting: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Recovering",
      balance: 100,
      connectionGeneration: 1,
      requestGeneration: 2,
    };

    const [opened, openEffects] = roundReducer(reconnecting, {
      type: "SOCKET_OPENED",
      connectionGeneration: 1,
    });
    expect(opened.pendingReqId).toBe("hello-1");
    expect(openEffects).toContainEqual({
      type: "START_TIMER",
      id: "slow_hint",
      delayMs: 2500,
    });
    expect(openEffects).toContainEqual({
      type: "START_TIMER",
      id: "mutation_deadline",
      delayMs: 8000,
    });

    const [slowState] = roundReducer(opened, {
      type: "REQUEST_SLOW",
      requestGeneration: 2,
    });
    expect(slowState.isSlow).toBe(true);

    const [timedOut, timeoutEffects] = roundReducer(slowState, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: 2,
    });
    expect(timedOut.phase).toBe("Recovering");
    expect(timedOut.connectionGeneration).toBe(2);
    expect(timedOut.pendingReqId).toBeNull();
    expect(timedOut.isSlow).toBe(false);
    expect(timeoutEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      { type: "RESUME", sessionId: "sess-1", connectionGeneration: 2 },
    ]);
    expect(
      timeoutEffects.some(
        (e) => e.type === "SEND_MESSAGE" && e.message.type === "place_round",
      ),
    ).toBe(false);
  });

  it("recovers from first-quote INTERNAL failure via RETRY_QUOTE and enables flip", () => {
    const [opened] = roundReducer(createInitialRoundState({ bet: 5 }), {
      type: "SOCKET_OPENED",
      connectionGeneration: 0,
    });
    const [welcomed] = roundReducer(opened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: false,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(welcomed.pendingQuoteReqId).toBe("quote-0-0-1");

    const [failedQuote, failEffects] = roundReducer(welcomed, {
      type: "ERROR_RECEIVED",
      reqId: "quote-0-0-1",
      code: "INTERNAL",
      message: "Quote service unavailable",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(failedQuote.phase).toBe("Idle");
    expect(failedQuote.quote).toBeNull();
    expect(failedQuote.pendingQuoteReqId).toBeNull();
    expect(failedQuote.lastError).toEqual({
      code: "INTERNAL",
      message: "Quote service unavailable",
    });
    expect(failEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);

    const [retrying, retryEffects] = roundReducer(failedQuote, {
      type: "RETRY_QUOTE",
    });
    expect(retrying.lastError).toBeNull();
    expect(retrying.pendingQuoteReqId).toBe("quote-0-0-2");
    expect(retryEffects).toEqual([
      {
        type: "SEND_MESSAGE",
        message: { reqId: "quote-0-0-2", type: "get_quote", bet: 5 },
      },
      { type: "START_TIMER", id: "quote_deadline", delayMs: 8000 },
    ]);

    const [quoted] = roundReducer(retrying, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-0-2",
      quoteId: "q-fresh",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 0,
      connectionGeneration: 0,
    });
    expect(quoted.quote?.quoteId).toBe("q-fresh");

    const [requesting, flipEffects] = roundReducer(quoted, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });
    expect(requesting.phase).toBe("Requesting");
    expect(requesting.submittedQuoteMultiplier).toBe(1.95);
    expect(flipEffects).toContainEqual({
      type: "SEND_MESSAGE",
      message: {
        reqId: "place-0-1",
        type: "place_round",
        bet: 5,
        pick: "heads",
        quoteId: "q-fresh",
      },
    });
  });

  it("preserves repriceNotice on ROUND_RECEIVED when QUOTE_EXPIRED fires during Requesting", () => {
    const quoted: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Idle",
      balance: 100,
      quote: {
        quoteId: "q-1",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:00:10.000Z",
        betGeneration: 0,
      },
    };

    const [requesting] = roundReducer(quoted, {
      type: "FLIP_REQUESTED",
      nowMs: Date.parse("2026-12-06T00:00:05.000Z"),
    });
    expect(requesting.submittedQuoteMultiplier).toBe(1.95);

    const [expiredDuringRequest] = roundReducer(requesting, {
      type: "QUOTE_EXPIRED",
      quoteId: "q-1",
      expiresAt: "2026-12-06T00:00:10.000Z",
      nowMs: Date.parse("2026-12-06T00:00:11.000Z"),
    });
    expect(expiredDuringRequest.quote).toBeNull();
    expect(expiredDuringRequest.submittedQuoteMultiplier).toBe(1.95);

    const [presenting] = roundReducer(expiredDuringRequest, {
      type: "ROUND_RECEIVED",
      reqId: "place-0-1",
      round: makeRound({ multiplier: 1.9, payout: 9.5 }),
      connectionGeneration: 0,
      requestGeneration: 1,
    });
    expect(presenting.phase).toBe("Presenting");
    expect(presenting.submittedQuoteMultiplier).toBeNull();
    expect(presenting.repriceNotice).toEqual({ from: 1.95, to: 1.9 });
  });

  it("charges ackRecoveryAttempts on subsequent hello timeouts and disconnects while ackRecoveryRoundId is active", () => {
    const round = {
      id: "r-stuck",
      bet: 5,
      pick: "heads" as const,
      outcome: "heads" as const,
      won: true,
      payout: 9.75,
      appliedMultiplier: 1.95,
    };
    let state: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Acknowledging",
      balance: 100,
      connectionGeneration: 0,
      requestGeneration: 2,
      pendingReqId: "ack-0-2",
      activeRound: round,
    };

    // Attempt 1: Acknowledging timeout -> Recovering + RESUME (connGen 1)
    let effects: readonly Effect[];
    [state, effects] = roundReducer(state, {
      type: "REQUEST_TIMEOUT",
      reqId: "ack-0-2",
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(state.phase).toBe("Recovering");
    expect(state.ackRecoveryRoundId).toBe("r-stuck");
    expect(state.ackRecoveryAttempts).toBe(1);
    expect(effects.some((e) => e.type === "RESUME")).toBe(true);

    // Attempt 2: SOCKET_OPENED -> hello times out (missing welcome) -> RESUME (connGen 2)
    [state] = roundReducer(state, {
      type: "SOCKET_OPENED",
      connectionGeneration: state.connectionGeneration,
    });
    expect(state.pendingReqId).toMatch(/^hello-/);
    [state, effects] = roundReducer(state, {
      type: "REQUEST_TIMEOUT",
      reqId: state.pendingReqId!,
      connectionGeneration: state.connectionGeneration,
      requestGeneration: state.requestGeneration,
    });
    expect(state.phase).toBe("Recovering");
    expect(state.ackRecoveryRoundId).toBe("r-stuck");
    expect(state.ackRecoveryAttempts).toBe(2);
    expect(effects.some((e) => e.type === "RESUME")).toBe(true);

    // Attempt 3: SOCKET_OPENED -> SOCKET_DISCONNECTED -> RESUME (connGen 3)
    [state] = roundReducer(state, {
      type: "SOCKET_OPENED",
      connectionGeneration: state.connectionGeneration,
    });
    [state, effects] = roundReducer(state, {
      type: "SOCKET_DISCONNECTED",
      code: 1006,
      reason: "drop",
      connectionGeneration: state.connectionGeneration,
    });
    expect(state.phase).toBe("Recovering");
    expect(state.ackRecoveryRoundId).toBe("r-stuck");
    expect(state.ackRecoveryAttempts).toBe(3);
    expect(effects.some((e) => e.type === "RESUME")).toBe(true);

    // Attempt 4: SOCKET_OPENED -> hello times out -> stops at manual Retry gate (no RESUME)
    [state] = roundReducer(state, {
      type: "SOCKET_OPENED",
      connectionGeneration: state.connectionGeneration,
    });
    const [halted, haltedEffects] = roundReducer(state, {
      type: "REQUEST_TIMEOUT",
      reqId: state.pendingReqId!,
      connectionGeneration: state.connectionGeneration,
      requestGeneration: state.requestGeneration,
    });
    expect(halted.phase).toBe("Recovering");
    expect(halted.pendingReqId).toBeNull();
    expect(halted.ackRecoveryRoundId).toBe("r-stuck");
    expect(halted.ackRecoveryAttempts).toBe(4);
    expect(halted.lastError).toEqual({
      code: "INTERNAL",
      message: "Unable to confirm round settlement. Retry to reconnect.",
    });
    expect(haltedEffects.some((e) => e.type === "RESUME")).toBe(false);
  });

  it("rejects QUOTE_RECEIVED when event.bet mismatches state.bet and allows immediate RETRY_QUOTE", () => {
    const initial: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 10 }),
      phase: "Idle",
      balance: 100,
      betGeneration: 2,
      pendingQuoteReqId: "quote-0-1",
      quoteRefreshQueued: false,
      quote: null,
    };

    const [rejected, rejectEffects] = roundReducer(initial, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-1",
      quoteId: "q-mismatch",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2030-01-01T00:00:00.000Z",
      connectionGeneration: 0,
      betGeneration: 2,
    });
    expect(rejected.quote).toBeNull();
    expect(rejected.pendingQuoteReqId).toBeNull();
    expect(rejected.lastError).toEqual({
      code: "INTERNAL",
      message: "Quote bet mismatch. Retry.",
    });
    expect(rejectEffects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);

    const [retried, retryEffects] = roundReducer(rejected, {
      type: "RETRY_QUOTE",
    });
    expect(retried.lastError).toBeNull();
    expect(retried.pendingQuoteReqId).not.toBeNull();
    expect(
      retryEffects.some(
        (e) =>
          e.type === "SEND_MESSAGE" &&
          e.message.type === "get_quote" &&
          e.message.bet === 10,
      ),
    ).toBe(true);
  });

  it("fences delayed WELCOME_RECEIVED after ack recovery budget exhaustion and after SESSION_REPLACED", () => {
    const exhaustedState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Recovering",
      connectionGeneration: 3,
      requestGeneration: 4,
      pendingReqId: null,
      ackRecoveryRoundId: "round-1",
      ackRecoveryAttempts: 3,
      lastError: {
        code: "INTERNAL",
        message: "Unable to confirm round settlement. Retry to reconnect.",
      },
    };

    const [afterExhaustedWelcome, exhaustedEffects] = roundReducer(
      exhaustedState,
      {
        type: "WELCOME_RECEIVED",
        reqId: "hello-3",
        sessionId: "sess-1",
        balance: 100,
        openRound: null,
        resumed: true,
        connectionGeneration: 3,
        requestGeneration: 4,
      },
    );
    expect(afterExhaustedWelcome).toBe(exhaustedState);
    expect(exhaustedEffects).toEqual([]);
    expect(afterExhaustedWelcome.phase).toBe("Recovering");
    expect(afterExhaustedWelcome.lastError?.message).toBe(
      "Unable to confirm round settlement. Retry to reconnect.",
    );

    const [opened] = roundReducer(createInitialRoundState({ bet: 5 }), {
      type: "SOCKET_OPENED",
      connectionGeneration: 0,
    });
    const [replaced, replaceEffects] = roundReducer(opened, {
      type: "SESSION_REPLACED",
      connectionGeneration: 0,
    });
    expect(replaced.sessionReplaced).toBe(true);
    expect(replaced.pendingReqId).toBeNull();
    expect(replaceEffects.length).toBeGreaterThan(0);

    const [afterReplacedWelcome, replacedEffects] = roundReducer(replaced, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-0",
      sessionId: "sess-1",
      balance: 100,
      openRound: null,
      resumed: false,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterReplacedWelcome).toBe(replaced);
    expect(replacedEffects).toEqual([]);
    expect(afterReplacedWelcome.sessionReplaced).toBe(true);
  });

  it("escalates uncorrelated ERROR_RECEIVED during Requesting to RESUME and ignores late round until fresh welcome", () => {
    const requesting: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Requesting",
      balance: 100,
      connectionGeneration: 0,
      requestGeneration: 0,
      pendingReqId: "round-0-0-1",
      quote: {
        quoteId: "q-1",
        bet: 5,
        multiplier: 1.95,
        expiresAt: "2030-01-01T00:00:00.000Z",
        betGeneration: 0,
      },
      submittedQuoteMultiplier: 1.95,
    };

    const [escalated, escEffects] = roundReducer(requesting, {
      type: "ERROR_RECEIVED",
      code: "INTERNAL",
      message: "Socket error",
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(escalated.phase).toBe("Recovering");
    expect(escalated.connectionGeneration).toBe(1);
    expect(escalated.requestGeneration).toBe(1);
    expect(escalated.quote).toBeNull();
    expect(escalated.pendingReqId).toBeNull();
    expect(escEffects).toContainEqual({
      type: "RESUME",
      sessionId: "sess-1",
      connectionGeneration: 1,
    });

    const [afterLateRound, lateEffects] = roundReducer(escalated, {
      type: "ROUND_RECEIVED",
      reqId: "round-0-0-1",
      round: makeRound({ id: "round-1" }),
      balance: 95,
      connectionGeneration: 0,
      requestGeneration: 0,
    });
    expect(afterLateRound).toBe(escalated);
    expect(lateEffects).toEqual([]);
    expect(afterLateRound.phase).toBe("Recovering");

    const [reopened] = roundReducer(afterLateRound, {
      type: "SOCKET_OPENED",
      connectionGeneration: 1,
    });
    const [welcomed] = roundReducer(reopened, {
      type: "WELCOME_RECEIVED",
      reqId: "hello-1",
      sessionId: "sess-1",
      balance: 95,
      openRound: makeRound({ id: "round-1" }),
      resumed: true,
      connectionGeneration: 1,
      requestGeneration: 1,
    });
    expect(welcomed.phase).toBe("Presenting");
    expect(welcomed.balance).toBe(95);
    expect(welcomed.activeRound?.id).toBe("round-1");
  });

  it("retains ackRecoveryRoundId across TAKEOVER_REQUESTED so repeated hello timeouts stop at manual Retry after 3 attempts", () => {
    const exhausted: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Recovering",
      balance: 95,
      connectionGeneration: 0,
      requestGeneration: 5,
      ackRecoveryRoundId: "r-stuck",
      ackRecoveryAttempts: 4,
      lastError: {
        code: "INTERNAL",
        message: "Unable to confirm round settlement. Retry to reconnect.",
      },
    };

    const [retried] = roundReducer(exhausted, { type: "TAKEOVER_REQUESTED" });
    expect(retried.phase).toBe("Recovering");
    expect(retried.connectionGeneration).toBe(1);
    expect(retried.ackRecoveryRoundId).toBe("r-stuck");
    expect(retried.ackRecoveryAttempts).toBe(0);
    expect(retried.lastError).toBeNull();

    let state = retried;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const [opened] = roundReducer(state, {
        type: "SOCKET_OPENED",
        connectionGeneration: state.connectionGeneration,
      });
      const [timedOut, timeoutEffects] = roundReducer(opened, {
        type: "REQUEST_TIMEOUT",
        requestGeneration: opened.requestGeneration,
      });
      expect(timedOut.phase).toBe("Recovering");
      expect(timedOut.ackRecoveryRoundId).toBe("r-stuck");
      expect(timedOut.ackRecoveryAttempts).toBe(attempt);
      expect(timeoutEffects.some((effect) => effect.type === "RESUME")).toBe(
        true,
      );
      state = timedOut;
    }

    const [openedFourth] = roundReducer(state, {
      type: "SOCKET_OPENED",
      connectionGeneration: state.connectionGeneration,
    });
    const [halted, haltedEffects] = roundReducer(openedFourth, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: openedFourth.requestGeneration,
    });
    expect(halted.phase).toBe("Recovering");
    expect(halted.ackRecoveryRoundId).toBe("r-stuck");
    expect(halted.ackRecoveryAttempts).toBe(4);
    expect(halted.lastError).toEqual({
      code: "INTERNAL",
      message: "Unable to confirm round settlement. Retry to reconnect.",
    });
    expect(haltedEffects.some((effect) => effect.type === "RESUME")).toBe(
      false,
    );
  });

  it("transitions immediately to fenced Recovering on SESSION_REPLACED and ignores subsequent QUOTE_CHANGED and ROUND_RECEIVED", () => {
    const idleState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Idle",
      balance: 100,
      connectionGeneration: 0,
      requestGeneration: 2,
      pendingQuoteReqId: "quote-0-2",
      quoteRefreshQueued: true,
      quote: {
        quoteId: "q-1",
        bet: 5,
        multiplier: 1.98,
        expiresAtMs: 99_999,
      },
      submittedQuoteMultiplier: 1.98,
      isSlow: true,
    };

    const [replacedIdle, idleEffects] = roundReducer(idleState, {
      type: "SESSION_REPLACED",
      connectionGeneration: 0,
    });
    expect(replacedIdle.phase).toBe("Recovering");
    expect(replacedIdle.sessionReplaced).toBe(true);
    expect(replacedIdle.connectionGeneration).toBe(1);
    expect(replacedIdle.requestGeneration).toBe(3);
    expect(replacedIdle.pendingReqId).toBeNull();
    expect(replacedIdle.pendingQuoteReqId).toBeNull();
    expect(replacedIdle.quoteRefreshQueued).toBe(false);
    expect(replacedIdle.quote).toBeNull();
    expect(replacedIdle.submittedQuoteMultiplier).toBeNull();
    expect(replacedIdle.isSlow).toBe(false);
    expect(idleEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ]);

    const [afterQuote, quoteEffects] = roundReducer(replacedIdle, {
      type: "QUOTE_CHANGED",
      quoteId: "q-1",
      bet: 5,
      multiplier: 1.95,
      connectionGeneration: 0,
    });
    expect(afterQuote).toBe(replacedIdle);
    expect(quoteEffects).toEqual([]);

    const requestingState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Requesting",
      balance: 100,
      connectionGeneration: 0,
      requestGeneration: 2,
      pendingReqId: "round-0-2",
    };
    const [replacedReq] = roundReducer(requestingState, {
      type: "SESSION_REPLACED",
      connectionGeneration: 0,
    });
    const [afterRound, roundEffects] = roundReducer(replacedReq, {
      type: "ROUND_RECEIVED",
      reqId: "round-0-2",
      round: makeRound({ id: "r-late" }),
      balance: 95,
      connectionGeneration: 0,
      requestGeneration: 2,
    });
    expect(afterRound).toBe(replacedReq);
    expect(roundEffects).toEqual([]);

    const presentingState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Presenting",
      balance: 95,
      connectionGeneration: 0,
      requestGeneration: 2,
      activeRound: makeRound({ id: "r-active" }),
      activePlaybackToken: "0:2:r-active",
    };
    const [, presentingEffects] = roundReducer(presentingState, {
      type: "SESSION_REPLACED",
      connectionGeneration: 0,
    });
    expect(presentingEffects).toContainEqual({ type: "CANCEL_PRESENTATION" });
  });

  it("clears lastError on ACKED_RECEIVED so repriceNotice remains intact after ack recovery settlement", () => {
    const acknowledging: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-1", bet: 5 }),
      phase: "Acknowledging",
      balance: 95,
      connectionGeneration: 1,
      requestGeneration: 4,
      pendingReqId: "ack-1-4",
      activeRound: makeRound({
        id: "r-reprice",
        multiplier: 1.92,
        payout: 9.6,
        state: "pending_ack",
      }),
      repriceNotice: { from: 1.98, to: 1.92 },
      ackRecoveryRoundId: "r-reprice",
      ackRecoveryAttempts: 1,
      lastError: { code: "INTERNAL", message: "Request timed out" },
    };

    const [settled] = roundReducer(acknowledging, {
      type: "ACKED_RECEIVED",
      reqId: "ack-1-4",
      roundId: "r-reprice",
      balance: 104.6,
      connectionGeneration: 1,
      requestGeneration: 4,
    });
    expect(settled.phase).toBe("Settled");
    expect(settled.lastError).toBeNull();
    expect(settled.repriceNotice).toEqual({ from: 1.98, to: 1.92 });
    expect(settled.ackRecoveryRoundId).toBeNull();
    expect(settled.ackRecoveryAttempts).toBe(0);
  });

  it("captures ackRecoveryRoundId on PRESENTATION_COMPLETE, SESSION_REPLACED, and 4009 so takeover hello timeouts stop at the manual Retry gate after 3 attempts", () => {
    const presenting: RoundState = {
      ...createInitialRoundState(),
      phase: "Presenting",
      sessionId: "sess-1",
      balance: 95,
      connectionGeneration: 1,
      requestGeneration: 2,
      activeRound: makeRound({ id: "round-ack-4009", state: "open" }),
      activePlaybackToken: "1:2:round-ack-4009",
    };

    const [acknowledging] = roundReducer(presenting, {
      type: "PRESENTATION_COMPLETE",
      roundId: "round-ack-4009",
      playbackToken: "1:2:round-ack-4009",
    });
    expect(acknowledging.phase).toBe("Acknowledging");
    expect(acknowledging.ackRecoveryRoundId).toBe("round-ack-4009");

    const [replaced] = roundReducer(acknowledging, {
      type: "SESSION_REPLACED",
      connectionGeneration: 1,
    });
    expect(replaced.phase).toBe("Recovering");
    expect(replaced.sessionReplaced).toBe(true);
    expect(replaced.ackRecoveryRoundId).toBe("round-ack-4009");

    const [disconnected4009] = roundReducer(replaced, {
      type: "SOCKET_DISCONNECTED",
      code: 4009,
      connectionGeneration: 2,
    });
    expect(disconnected4009.phase).toBe("Recovering");
    expect(disconnected4009.ackRecoveryRoundId).toBe("round-ack-4009");

    // Also verify direct 4009 close during Acknowledging without prior SESSION_REPLACED
    const [direct4009] = roundReducer(
      { ...acknowledging, ackRecoveryRoundId: null },
      {
        type: "SOCKET_DISCONNECTED",
        code: 4009,
        connectionGeneration: 1,
      },
    );
    expect(direct4009.ackRecoveryRoundId).toBe("round-ack-4009");

    let [current] = roundReducer(disconnected4009, {
      type: "TAKEOVER_REQUESTED",
    });
    expect(current.ackRecoveryRoundId).toBe("round-ack-4009");
    expect(current.ackRecoveryAttempts).toBe(0);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      [current] = roundReducer(current, {
        type: "SOCKET_OPENED",
        connectionGeneration: current.connectionGeneration,
      });
      const [timedOut, timeoutEffects] = roundReducer(current, {
        type: "REQUEST_TIMEOUT",
        requestGeneration: current.requestGeneration,
      });
      expect(timedOut.ackRecoveryAttempts).toBe(attempt);
      expect(timeoutEffects.some((e) => e.type === "RESUME")).toBe(true);
      current = timedOut;
    }

    [current] = roundReducer(current, {
      type: "SOCKET_OPENED",
      connectionGeneration: current.connectionGeneration,
    });
    const [gated, gatedEffects] = roundReducer(current, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: current.requestGeneration,
    });
    expect(gated.phase).toBe("Recovering");
    expect(gated.ackRecoveryAttempts).toBe(4);
    expect(gated.lastError?.code).toBe("INTERNAL");
    expect(gatedEffects.some((e) => e.type === "RESUME")).toBe(false);
  });

  it("preserves settled activeRound and repriceNotice on same-session resumed welcome with openRound null", () => {
    // (a) Dropped ack_round reply -> RESUME -> WELCOME_RECEIVED(resumed: true, openRound: null)
    const acknowledging: RoundState = {
      ...createInitialRoundState(),
      phase: "Acknowledging",
      sessionId: "sess-1",
      balance: 95,
      connectionGeneration: 1,
      requestGeneration: 4,
      pendingReqId: "ack-1-4",
      activeRound: makeRound({
        id: "r-dropped-ack",
        multiplier: 1.92,
        payout: 9.6,
        state: "pending_ack",
      }),
      repriceNotice: { from: 1.98, to: 1.92 },
      ackRecoveryRoundId: "r-dropped-ack",
      ackRecoveryAttempts: 0,
    };

    const [timedOut, timeoutEffects] = roundReducer(acknowledging, {
      type: "REQUEST_TIMEOUT",
      requestGeneration: 4,
    });
    expect(timeoutEffects.some((e) => e.type === "RESUME")).toBe(true);

    const [opened] = roundReducer(timedOut, {
      type: "SOCKET_OPENED",
      connectionGeneration: timedOut.connectionGeneration,
    });
    const [settledFromAck, settledEffects] = roundReducer(opened, {
      type: "WELCOME_RECEIVED",
      reqId: opened.pendingReqId!,
      sessionId: "sess-1",
      balance: 104.6,
      openRound: null,
      resumed: true,
      connectionGeneration: opened.connectionGeneration,
      requestGeneration: opened.requestGeneration,
    });
    expect(settledFromAck.phase).toBe("Settled");
    expect(settledFromAck.activeRound).toEqual(
      makeRound({
        id: "r-dropped-ack",
        multiplier: 1.92,
        payout: 9.6,
        state: "acked",
      }),
    );
    expect(settledFromAck.repriceNotice).toEqual({ from: 1.98, to: 1.92 });
    expect(settledFromAck.ackRecoveryRoundId).toBeNull();
    expect(settledFromAck.ackRecoveryAttempts).toBe(0);
    expect(
      settledEffects.some(
        (e) => e.type === "SEND_MESSAGE" && e.message.type === "get_quote",
      ),
    ).toBe(true);
    expect(
      settledEffects.some(
        (e) =>
          e.type === "SEND_MESSAGE" &&
          (e.message.type === "ack_round" || e.message.type === "place_round"),
      ),
    ).toBe(false);

    // (b) Disconnect from Settled -> WELCOME_RECEIVED(resumed: true, openRound: null)
    const [disconnected] = roundReducer(settledFromAck, {
      type: "SOCKET_DISCONNECTED",
      code: 1006,
      connectionGeneration: settledFromAck.connectionGeneration,
    });
    const [reopened] = roundReducer(disconnected, {
      type: "SOCKET_OPENED",
      connectionGeneration: disconnected.connectionGeneration,
    });
    const [settledAgain] = roundReducer(reopened, {
      type: "WELCOME_RECEIVED",
      reqId: reopened.pendingReqId!,
      sessionId: "sess-1",
      balance: 104.6,
      openRound: null,
      resumed: true,
      connectionGeneration: reopened.connectionGeneration,
      requestGeneration: reopened.requestGeneration,
    });
    expect(settledAgain.phase).toBe("Settled");
    expect(settledAgain.activeRound).toEqual(settledFromAck.activeRound);
    expect(settledAgain.repriceNotice).toEqual({ from: 1.98, to: 1.92 });
  });
});

describe("createRoundStore", () => {
  it("notifies subscribers on state changes and executes effects", () => {
    const observedEffects: Effect[] = [];
    const observedStates: string[] = [];

    const store = createRoundStore(
      createInitialRoundState(),
      (effect, dispatch) => {
        observedEffects.push(effect);
        if (effect.type === "SEND_MESSAGE" && effect.message.type === "hello") {
          dispatch({
            type: "WELCOME_RECEIVED",
            reqId: effect.message.reqId,
            sessionId: "sess-store",
            balance: 50,
            openRound: null,
            resumed: false,
            connectionGeneration: 0,
            requestGeneration: 0,
          });
        }
      },
    );

    const unsubscribe = store.subscribe((s) => {
      observedStates.push(`${s.phase}:${s.sessionId ?? "none"}`);
    });

    store.dispatch({ type: "SOCKET_OPENED", connectionGeneration: 0 });
    expect(store.getState().sessionId).toBe("sess-store");
    expect(store.getState().balance).toBe(50);
    expect(observedEffects.map((e) => e.type)).toEqual([
      "SEND_MESSAGE",
      "CANCEL_TIMER",
      "CANCEL_TIMER",
      "CANCEL_TIMER",
      "SEND_MESSAGE",
      "START_TIMER",
      "START_TIMER",
      "START_TIMER",
    ]);
    expect(observedStates).toEqual(["Idle:none", "Idle:sess-store"]);

    unsubscribe();
    store.dispatch({ type: "SELECT_PICK", pick: "tails" });
    expect(observedStates).toHaveLength(2);
  });

  it("handles HEARTBEAT_TIMEOUT across Idle and Presenting and ignores stale generations", () => {
    const idleState = createInitialRoundState({ sessionId: "sess-hb" });
    const [nextIdle, idleEffects] = roundReducer(idleState, {
      type: "HEARTBEAT_TIMEOUT",
      connectionGeneration: 0,
    });
    expect(nextIdle.phase).toBe("Recovering");
    expect(nextIdle.connectionGeneration).toBe(1);
    expect(nextIdle.lastError?.message).toBe("Connection timed out");
    expect(idleEffects).toContainEqual({
      type: "RESUME",
      sessionId: "sess-hb",
      connectionGeneration: 1,
    });

    const [ignored, ignoredEffects] = roundReducer(nextIdle, {
      type: "HEARTBEAT_TIMEOUT",
      connectionGeneration: 0,
    });
    expect(ignored).toBe(nextIdle);
    expect(ignoredEffects).toEqual([]);

    const presentingState: RoundState = {
      ...createInitialRoundState({ sessionId: "sess-hb" }),
      phase: "Presenting",
      activeRound: makeRound({ id: "r-hb" }),
      activePlaybackToken: "pb-0-1-r-hb",
    };
    const [nextPresenting, presentingEffects] = roundReducer(presentingState, {
      type: "HEARTBEAT_TIMEOUT",
      connectionGeneration: 0,
    });
    expect(nextPresenting.phase).toBe("Recovering");
    expect(presentingEffects[0]).toEqual({ type: "CANCEL_PRESENTATION" });
    expect(presentingEffects).toContainEqual({
      type: "RESUME",
      sessionId: "sess-hb",
      connectionGeneration: 1,
    });
  });

  it("stops auto-reconnecting on terminal close codes 4001 and 4004 and surfaces actionable error", () => {
    for (const code of [4001, 4004] as const) {
      const initial = createInitialRoundState({ sessionId: "sess-term" });
      const [nextState, effects] = roundReducer(initial, {
        type: "SOCKET_DISCONNECTED",
        code,
        connectionGeneration: 0,
      });
      expect(nextState.phase).toBe("Recovering");
      expect(nextState.sessionId).toBeNull();
      expect(nextState.sessionReplaced).toBe(false);
      expect(nextState.lastError?.code).toBe("INTERNAL");
      expect(nextState.lastError?.message).toContain(String(code));
      expect(effects.some((e) => e.type === "RESUME")).toBe(false);

      const [retried, retryEffects] = roundReducer(nextState, {
        type: "TAKEOVER_REQUESTED",
      });
      expect(retried.lastError).toBeNull();
      expect(retryEffects).toContainEqual({
        type: "TAKEOVER",
        sessionId: null,
        connectionGeneration: 1,
      });
    }
  });
});
