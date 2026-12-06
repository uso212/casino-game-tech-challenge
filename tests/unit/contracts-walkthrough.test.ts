import { describe, expect, it } from "vitest";

import type {
  Effect,
  RoundDto,
  RoundEvent,
  RoundReducer,
  RoundState,
} from "../../src/contracts/index.ts";

function createInitialState(overrides: Partial<RoundState> = {}): RoundState {
  return {
    phase: "Idle",
    sessionId: null,
    balance: 1000,
    selectedPick: "heads",
    bet: 10,
    betGeneration: 0,
    requestGeneration: 0,
    connectionGeneration: 1,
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
    ...overrides,
  };
}

function makeRound(overrides: Partial<RoundDto> = {}): RoundDto {
  return {
    id: "r-1",
    bet: 10,
    pick: "heads",
    result: "tails",
    multiplier: 1.95,
    payout: 0,
    state: "open",
    createdAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Minimal typed reducer used solely to prove `src/contracts` can express all
 * M1-M3 lifecycle, fencing, skip, and recovery scenarios.
 */
const toyReducer: RoundReducer = (state, event) => {
  switch (event.type) {
    case "SET_BET": {
      const nextBetGen = state.betGeneration + 1;
      return [
        {
          ...state,
          bet: event.bet,
          betGeneration: nextBetGen,
          quote: null,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId: `quote-${nextBetGen}`,
              type: "get_quote",
              bet: event.bet,
            },
          },
        ],
      ];
    }

    case "QUOTE_RECEIVED": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        event.betGeneration !== state.betGeneration
      ) {
        return [state, []];
      }
      return [
        {
          ...state,
          quote: {
            quoteId: event.quoteId,
            bet: event.bet,
            multiplier: event.multiplier,
            expiresAt: event.expiresAt,
            betGeneration: event.betGeneration,
          },
        },
        [],
      ];
    }

    case "SET_TURBO": {
      const nextState: RoundState = { ...state, turbo: event.turbo };
      if (
        event.turbo &&
        state.phase === "Presenting" &&
        state.activeRound &&
        state.activePlaybackToken
      ) {
        return [
          nextState,
          [
            {
              type: "SKIP_PLAYBACK",
              roundId: state.activeRound.id,
              playbackToken: state.activePlaybackToken,
            },
          ],
        ];
      }
      return [nextState, []];
    }

    case "FLIP_REQUESTED": {
      if (
        !state.quote ||
        (state.phase !== "Idle" && state.phase !== "Settled")
      ) {
        return [state, []];
      }
      const nextReqGen = state.requestGeneration + 1;
      const reqId = `place-${nextReqGen}`;
      return [
        {
          ...state,
          phase: "Requesting",
          requestGeneration: nextReqGen,
          pendingReqId: reqId,
          isSlow: false,
          repriceNotice: null,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId,
              type: "place_round",
              bet: state.quote.bet,
              pick: state.selectedPick,
              quoteId: state.quote.quoteId,
            },
          },
          { type: "START_TIMER", id: "slow_hint", delayMs: 2500 },
          { type: "START_TIMER", id: "mutation_deadline", delayMs: 8000 },
        ],
      ];
    }

    case "REQUEST_SLOW": {
      if (
        state.phase !== "Requesting" ||
        event.requestGeneration !== state.requestGeneration
      ) {
        return [state, []];
      }
      return [{ ...state, isSlow: true }, []];
    }

    case "REQUEST_TIMEOUT": {
      if (
        (state.phase !== "Requesting" && state.phase !== "Acknowledging") ||
        event.requestGeneration !== state.requestGeneration
      ) {
        return [state, []];
      }
      const nextConnGen = state.connectionGeneration + 1;
      return [
        {
          ...state,
          phase: "Recovering",
          connectionGeneration: nextConnGen,
          pendingReqId: null,
          isSlow: false,
        },
        [
          {
            type: "RESUME",
            sessionId: state.sessionId,
            connectionGeneration: nextConnGen,
          },
        ],
      ];
    }

    case "ROUND_RECEIVED": {
      if (
        state.phase !== "Requesting" ||
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration ||
        event.reqId !== state.pendingReqId
      ) {
        return [state, []];
      }
      const playbackToken = `pb-${event.round.id}-${event.requestGeneration}`;
      return [
        {
          ...state,
          phase: "Presenting",
          pendingReqId: null,
          activeRound: event.round,
          activePlaybackToken: playbackToken,
          isSlow: false,
        },
        [
          { type: "CANCEL_TIMER", id: "slow_hint" },
          { type: "CANCEL_TIMER", id: "mutation_deadline" },
          {
            type: "START_PRESENTATION",
            round: event.round,
            playbackToken,
            turbo: state.turbo,
          },
        ],
      ];
    }

    case "SKIP_PRESENTATION": {
      if (
        state.phase !== "Presenting" ||
        !state.activeRound ||
        !state.activePlaybackToken
      ) {
        return [state, []];
      }
      return [
        state,
        [
          {
            type: "SKIP_PLAYBACK",
            roundId: state.activeRound.id,
            playbackToken: state.activePlaybackToken,
          },
        ],
      ];
    }

    case "PRESENTATION_COMPLETE": {
      if (
        state.phase !== "Presenting" ||
        !state.activeRound ||
        event.roundId !== state.activeRound.id ||
        event.playbackToken !== state.activePlaybackToken
      ) {
        return [state, []];
      }
      const nextReqGen = state.requestGeneration + 1;
      const reqId = `ack-${nextReqGen}`;
      return [
        {
          ...state,
          phase: "Acknowledging",
          requestGeneration: nextReqGen,
          pendingReqId: reqId,
          activePlaybackToken: null,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId,
              type: "ack_round",
              roundId: state.activeRound.id,
            },
          },
        ],
      ];
    }

    case "ACKED_RECEIVED": {
      if (
        state.phase !== "Acknowledging" ||
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration ||
        event.reqId !== state.pendingReqId
      ) {
        return [state, []];
      }
      return [
        {
          ...state,
          phase: "Settled",
          balance: event.balance,
          pendingReqId: null,
          activeRound: null,
        },
        [],
      ];
    }

    case "SESSION_REPLACED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      const effects: Effect[] =
        state.phase === "Presenting" ? [{ type: "CANCEL_PRESENTATION" }] : [];
      return [
        {
          ...state,
          sessionReplaced: true,
          activePlaybackToken: null,
        },
        effects,
      ];
    }

    case "SOCKET_DISCONNECTED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      if (state.sessionReplaced || event.code === 4009) {
        return [{ ...state, sessionReplaced: true }, []];
      }
      const nextConnGen = state.connectionGeneration + 1;
      return [
        { ...state, phase: "Recovering", connectionGeneration: nextConnGen },
        [
          {
            type: "RESUME",
            sessionId: state.sessionId,
            connectionGeneration: nextConnGen,
          },
        ],
      ];
    }

    case "TAKEOVER_REQUESTED": {
      const nextConnGen = state.connectionGeneration + 1;
      const nextReqGen = state.requestGeneration + 1;
      return [
        {
          ...state,
          phase: "Recovering",
          sessionReplaced: false,
          connectionGeneration: nextConnGen,
          requestGeneration: nextReqGen,
          pendingReqId: null,
        },
        [
          {
            type: "TAKEOVER",
            sessionId: state.sessionId,
            connectionGeneration: nextConnGen,
          },
        ],
      ];
    }

    case "SOCKET_OPENED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      return [
        state,
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId: `hello-${event.connectionGeneration}`,
              type: "hello",
              clientVersion: "1.0.0",
            },
          },
        ],
      ];
    }

    case "WELCOME_RECEIVED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      if (event.openRound) {
        const playbackToken = `pb-${event.openRound.id}-${state.requestGeneration}`;
        return [
          {
            ...state,
            phase: "Presenting",
            sessionId: event.sessionId,
            balance: event.balance,
            resumed: event.resumed,
            activeRound: event.openRound,
            activePlaybackToken: playbackToken,
          },
          [
            {
              type: "START_PRESENTATION",
              round: event.openRound,
              playbackToken,
              turbo: state.turbo,
            },
          ],
        ];
      }
      return [
        {
          ...state,
          phase: "Idle",
          sessionId: event.sessionId,
          balance: event.balance,
          resumed: event.resumed,
          activeRound: null,
          activePlaybackToken: null,
        },
        [],
      ];
    }

    default:
      return [state, []];
  }
};

function replay(
  initial: RoundState,
  events: readonly RoundEvent[],
): { readonly state: RoundState; readonly effects: readonly Effect[] } {
  let state = initial;
  const effects: Effect[] = [];
  for (const event of events) {
    const [nextState, emitted] = toyReducer(state, event);
    state = nextState;
    effects.push(...emitted);
  }
  return { state, effects };
}

describe("contracts walkthrough", () => {
  it("expresses the happy path: quote -> flip -> present -> ack -> settled", () => {
    const round = makeRound({ id: "r-happy", result: "heads", payout: 19.5 });
    const { state, effects } = replay(
      createInitialState({ phase: "Recovering" }),
      [
        { type: "SOCKET_OPENED", connectionGeneration: 1 },
        {
          type: "WELCOME_RECEIVED",
          reqId: "hello-1",
          sessionId: "s-1",
          balance: 1000,
          openRound: null,
          resumed: false,
          connectionGeneration: 1,
          requestGeneration: 0,
        },
        {
          type: "QUOTE_RECEIVED",
          reqId: "q-0",
          quoteId: "q-1",
          bet: 10,
          multiplier: 1.95,
          expiresAt: "2026-12-06T00:00:30.000Z",
          betGeneration: 0,
          connectionGeneration: 1,
        },
        { type: "FLIP_REQUESTED", nowMs: 1000 },
        {
          type: "ROUND_RECEIVED",
          reqId: "place-1",
          round,
          connectionGeneration: 1,
          requestGeneration: 1,
        },
        {
          type: "PRESENTATION_COMPLETE",
          roundId: "r-happy",
          playbackToken: "pb-r-happy-1",
        },
        {
          type: "ACKED_RECEIVED",
          reqId: "ack-2",
          roundId: "r-happy",
          balance: 1009.5,
          connectionGeneration: 1,
          requestGeneration: 2,
        },
      ],
    );

    expect(state.phase).toBe("Settled");
    expect(state.balance).toBe(1009.5);
    expect(state.activeRound).toBeNull();
    expect(effects.map((e) => e.type)).toEqual([
      "SEND_MESSAGE",
      "SEND_MESSAGE",
      "START_TIMER",
      "START_TIMER",
      "CANCEL_TIMER",
      "CANCEL_TIMER",
      "START_PRESENTATION",
      "SEND_MESSAGE",
    ]);
  });

  it("expresses timeout then welcome with openRound recovery", () => {
    const openRound = makeRound({ id: "r-open", state: "open" });
    const { state, effects } = replay(
      createInitialState({
        sessionId: "s-1",
        quote: {
          quoteId: "q-1",
          bet: 10,
          multiplier: 1.95,
          expiresAt: "2026-12-06T00:00:30.000Z",
          betGeneration: 0,
        },
      }),
      [
        { type: "FLIP_REQUESTED", nowMs: 1000 },
        { type: "REQUEST_SLOW", requestGeneration: 1 },
        { type: "REQUEST_TIMEOUT", requestGeneration: 1 },
        { type: "SOCKET_OPENED", connectionGeneration: 2 },
        // Stale reply from connectionGeneration 1 must be ignored
        {
          type: "ROUND_RECEIVED",
          reqId: "place-1",
          round: openRound,
          connectionGeneration: 1,
          requestGeneration: 1,
        },
        {
          type: "WELCOME_RECEIVED",
          reqId: "hello-2",
          sessionId: "s-1",
          balance: 990,
          openRound,
          resumed: true,
          connectionGeneration: 2,
          requestGeneration: 1,
        },
      ],
    );

    expect(state.phase).toBe("Presenting");
    expect(state.resumed).toBe(true);
    expect(state.activeRound?.id).toBe("r-open");
    expect(effects).toContainEqual({
      type: "RESUME",
      sessionId: "s-1",
      connectionGeneration: 2,
    });
    expect(effects).toContainEqual({
      type: "START_PRESENTATION",
      round: openRound,
      playbackToken: "pb-r-open-1",
      turbo: false,
    });
  });

  it("fences late and duplicate replies with stale or repeated reqId", () => {
    const round = makeRound({ id: "r-2" });
    const { state, effects } = replay(
      createInitialState({
        quote: {
          quoteId: "q-1",
          bet: 10,
          multiplier: 1.95,
          expiresAt: "2026-12-06T00:00:30.000Z",
          betGeneration: 0,
        },
      }),
      [
        { type: "FLIP_REQUESTED", nowMs: 1000 },
        // Stale reqId
        {
          type: "ROUND_RECEIVED",
          reqId: "place-0",
          round: makeRound({ id: "r-stale" }),
          connectionGeneration: 1,
          requestGeneration: 1,
        },
        // Matching reqId
        {
          type: "ROUND_RECEIVED",
          reqId: "place-1",
          round,
          connectionGeneration: 1,
          requestGeneration: 1,
        },
        // Duplicate delivery of the same reply
        {
          type: "ROUND_RECEIVED",
          reqId: "place-1",
          round,
          connectionGeneration: 1,
          requestGeneration: 1,
        },
      ],
    );

    expect(state.phase).toBe("Presenting");
    expect(state.activeRound?.id).toBe("r-2");
    expect(effects.filter((e) => e.type === "START_PRESENTATION")).toHaveLength(
      1,
    );
  });

  it("expresses session_replaced suppression followed by explicit TAKEOVER", () => {
    const { state, effects } = replay(
      createInitialState({
        phase: "Presenting",
        sessionId: "s-1",
        activeRound: makeRound(),
        activePlaybackToken: "pb-r-1-1",
      }),
      [
        { type: "SESSION_REPLACED", connectionGeneration: 1 },
        { type: "SOCKET_DISCONNECTED", code: 4009, connectionGeneration: 1 },
        { type: "TAKEOVER_REQUESTED" },
        // Stale open from old generation 1 ignored
        { type: "SOCKET_OPENED", connectionGeneration: 1 },
        { type: "SOCKET_OPENED", connectionGeneration: 2 },
        {
          type: "WELCOME_RECEIVED",
          reqId: "hello-2",
          sessionId: "s-1",
          balance: 990,
          openRound: null,
          resumed: false,
          connectionGeneration: 2,
          requestGeneration: 1,
        },
      ],
    );

    expect(state.phase).toBe("Idle");
    expect(state.sessionReplaced).toBe(false);
    expect(state.connectionGeneration).toBe(2);
    expect(effects).toContainEqual({ type: "CANCEL_PRESENTATION" });
    expect(effects.some((e) => e.type === "RESUME")).toBe(false);
    expect(effects).toContainEqual({
      type: "TAKEOVER",
      sessionId: "s-1",
      connectionGeneration: 2,
    });
  });

  it("expresses skip and SET_TURBO during presentation with single completion", () => {
    const round = makeRound({ id: "r-skip" });
    const presenting = createInitialState({
      phase: "Presenting",
      activeRound: round,
      activePlaybackToken: "pb-r-skip-1",
      turbo: false,
    });

    const skipRes = replay(presenting, [
      { type: "SKIP_PRESENTATION" },
      {
        type: "PRESENTATION_COMPLETE",
        roundId: "r-skip",
        playbackToken: "pb-r-skip-1",
      },
      // Duplicate completion must be ignored
      {
        type: "PRESENTATION_COMPLETE",
        roundId: "r-skip",
        playbackToken: "pb-r-skip-1",
      },
    ]);

    expect(skipRes.state.phase).toBe("Acknowledging");
    expect(skipRes.effects).toContainEqual({
      type: "SKIP_PLAYBACK",
      roundId: "r-skip",
      playbackToken: "pb-r-skip-1",
    });
    expect(
      skipRes.effects.filter((e) => e.type === "SEND_MESSAGE"),
    ).toHaveLength(1);

    const turboRes = replay(presenting, [{ type: "SET_TURBO", turbo: true }]);
    expect(turboRes.effects).toContainEqual({
      type: "SKIP_PLAYBACK",
      roundId: "r-skip",
      playbackToken: "pb-r-skip-1",
    });
  });

  it("fences quote A -> B -> A edits by betGeneration", () => {
    const { state } = replay(createInitialState(), [
      { type: "SET_BET", bet: 10 }, // betGeneration 1 (A)
      { type: "SET_BET", bet: 20 }, // betGeneration 2 (B)
      { type: "SET_BET", bet: 10 }, // betGeneration 3 (A')
      {
        type: "QUOTE_RECEIVED",
        reqId: "quote-1",
        quoteId: "q-A-stale",
        bet: 10,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:00:30.000Z",
        betGeneration: 1,
        connectionGeneration: 1,
      },
      {
        type: "QUOTE_RECEIVED",
        reqId: "quote-2",
        quoteId: "q-B-stale",
        bet: 20,
        multiplier: 1.9,
        expiresAt: "2026-12-06T00:00:30.000Z",
        betGeneration: 2,
        connectionGeneration: 1,
      },
      {
        type: "QUOTE_RECEIVED",
        reqId: "quote-3",
        quoteId: "q-A-fresh",
        bet: 10,
        multiplier: 1.95,
        expiresAt: "2026-12-06T00:00:30.000Z",
        betGeneration: 3,
        connectionGeneration: 1,
      },
    ]);

    expect(state.bet).toBe(10);
    expect(state.betGeneration).toBe(3);
    expect(state.quote?.quoteId).toBe("q-A-fresh");
  });
});
