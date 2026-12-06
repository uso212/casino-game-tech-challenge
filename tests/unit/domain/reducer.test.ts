import { describe, expect, it } from "vitest";

import type { Effect, RoundDto } from "../../../src/contracts/index.ts";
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
      quote: null,
      activeRound: null,
      activePlaybackToken: null,
      turbo: false,
      resumed: false,
      sessionReplaced: false,
      isSlow: false,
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
      {
        type: "SEND_MESSAGE",
        message: {
          reqId: expect.stringMatching(/^quote-0-0-\d+$/),
          type: "get_quote",
          bet: 1,
        },
      },
    ]);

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
    expect(effects).toEqual([
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "START_TIMER", id: "quote_debounce", delayMs: 150 },
    ]);

    [state] = roundReducer(state, {
      type: "QUOTE_RECEIVED",
      reqId: "quote-0-1",
      quoteId: "q-1",
      bet: 5,
      multiplier: 1.95,
      expiresAt: "2026-12-06T00:05:00.000Z",
      betGeneration: 1,
      connectionGeneration: 0,
    });
    expect(state.quote?.quoteId).toBe("q-1");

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
    ]);
  });

  it("resumes into Presenting when welcome includes an openRound", () => {
    const initial = createInitialRoundState({ turbo: true });
    const openRound = makeRound();
    const [nextState, effects] = roundReducer(initial, {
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

  it("rejects FLIP_REQUESTED when quote is missing, mismatched, or expired", () => {
    const nowMs = Date.parse("2026-12-06T00:05:00.000Z");
    const noQuote = createInitialRoundState();
    expect(roundReducer(noQuote, { type: "FLIP_REQUESTED", nowMs })).toEqual([
      noQuote,
      [],
    ]);

    const expiredQuote = {
      ...noQuote,
      quote: {
        quoteId: "q-exp",
        bet: 1,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:05:00.000Z",
        betGeneration: 0,
      },
    };
    expect(
      roundReducer(expiredQuote, { type: "FLIP_REQUESTED", nowMs }),
    ).toEqual([expiredQuote, []]);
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
    expect(errState.isSlow).toBe(false);
    expect(errState.lastError).toEqual({
      code: "QUOTE_EXPIRED",
      message: "Quote expired",
    });
    expect(errEffects).toEqual([
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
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
      {
        type: "SEND_MESSAGE",
        message: { reqId: "open-0-3", type: "get_open_round" },
      },
    ]);

    const [recovered, recoveredEffects] = roundReducer(errState, {
      type: "OPEN_ROUND_RECEIVED",
      reqId: "open-0-3",
      round: null,
      connectionGeneration: 0,
      requestGeneration: 3,
    });
    expect(recovered.phase).toBe("Idle");
    expect(recoveredEffects[0]?.type).toBe("SEND_MESSAGE");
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

    const [, firstEffects] = roundReducer(state, {
      type: "QUOTE_EXPIRED",
      quoteId: "q-1",
      expiresAt: "2026-01-01T00:00:00.000Z",
      nowMs: Date.parse("2026-01-01T00:00:01.000Z"),
    });
    const [, secondEffects] = roundReducer(state, {
      type: "QUOTE_CHANGED",
      quoteId: "q-other",
      bet: 5,
      multiplier: 1.95,
      connectionGeneration: 0,
    });

    const firstMsg =
      firstEffects[0]?.type === "SEND_MESSAGE" ? firstEffects[0].message : null;
    const secondMsg =
      secondEffects[0]?.type === "SEND_MESSAGE"
        ? secondEffects[0].message
        : null;
    expect(firstMsg?.type).toBe("get_quote");
    expect(secondMsg?.type).toBe("get_quote");
    expect(firstMsg?.reqId).not.toBe(secondMsg?.reqId);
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
      "SEND_MESSAGE",
    ]);
    expect(observedStates).toEqual(["Idle:none", "Idle:sess-store"]);

    unsubscribe();
    store.dispatch({ type: "SELECT_PICK", pick: "tails" });
    expect(observedStates).toHaveLength(2);
  });
});
