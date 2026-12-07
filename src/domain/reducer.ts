import type {
  CoinPick,
  Effect,
  ProtocolErrorCode,
  RoundEvent,
  RoundReducer,
  RoundState,
} from "../contracts/index.ts";
import { detectReprice, isQuoteExpired, isValidBet } from "./validators.ts";

const CLIENT_VERSION = "0.1.0";
const QUOTE_DEBOUNCE_MS = 150;
const SLOW_HINT_MS = 2500;
const MUTATION_DEADLINE_MS = 8000;
const MAX_ACK_RECOVERY_ATTEMPTS = 3;

/** Options for creating the initial `RoundState`. */
export interface InitialRoundStateOptions {
  readonly sessionId?: string | null;
  readonly selectedPick?: CoinPick;
  readonly bet?: number;
  readonly turbo?: boolean;
}

/** Creates the initial immutable `RoundState` for the coin-flip domain. */
export function createInitialRoundState(
  options?: InitialRoundStateOptions,
): RoundState {
  return {
    phase: "Idle",
    sessionId: options?.sessionId ?? null,
    balance: null,
    selectedPick: options?.selectedPick ?? "heads",
    bet: options?.bet ?? 1,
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
    turbo: options?.turbo ?? false,
    resumed: false,
    sessionReplaced: false,
    isSlow: false,
    ackRecoveryRoundId: null,
    ackRecoveryAttempts: 0,
    repriceNotice: null,
    lastError: null,
  };
}

function issueQuote(
  state: RoundState,
): readonly [RoundState, readonly Effect[]] {
  if (state.pendingQuoteReqId !== null) {
    return [
      {
        ...state,
        quoteRefreshQueued: true,
      },
      [],
    ];
  }
  const nextSeq = state.quoteSequence + 1;
  const reqId = `quote-${state.connectionGeneration}-${state.betGeneration}-${nextSeq}`;
  return [
    {
      ...state,
      quoteSequence: nextSeq,
      pendingQuoteReqId: reqId,
      quoteRefreshQueued: false,
    },
    [
      {
        type: "SEND_MESSAGE",
        message: {
          reqId,
          type: "get_quote",
          bet: state.bet,
        },
      },
      {
        type: "START_TIMER",
        id: "quote_deadline",
        delayMs: MUTATION_DEADLINE_MS,
      },
    ],
  ];
}

function captureAckRecoveryRoundId(state: RoundState): string | null {
  if (state.phase === "Acknowledging" && state.activeRound !== null) {
    return state.ackRecoveryRoundId ?? state.activeRound.id;
  }
  return state.ackRecoveryRoundId;
}

function nextAckRecoveryBudget(state: RoundState): {
  readonly roundId: string | null;
  readonly attempts: number;
  readonly exceeded: boolean;
} {
  if (state.phase !== "Acknowledging" && state.ackRecoveryRoundId === null) {
    return {
      roundId: state.ackRecoveryRoundId,
      attempts: state.ackRecoveryAttempts,
      exceeded: false,
    };
  }
  const roundId = state.activeRound?.id ?? state.ackRecoveryRoundId;
  const attempts =
    state.ackRecoveryRoundId === roundId ? state.ackRecoveryAttempts + 1 : 1;
  return {
    roundId,
    attempts,
    exceeded: attempts > MAX_ACK_RECOVERY_ATTEMPTS,
  };
}

function failAckRecovery(
  state: RoundState,
  roundId: string | null,
  attempts: number,
): readonly [RoundState, readonly Effect[]] {
  return [
    {
      ...state,
      phase: "Recovering",
      requestGeneration: state.requestGeneration + 1,
      pendingReqId: null,
      pendingQuoteReqId: null,
      quoteRefreshQueued: false,
      quote: null,
      submittedQuoteMultiplier: null,
      isSlow: false,
      ackRecoveryRoundId: roundId,
      ackRecoveryAttempts: attempts,
      lastError: {
        code: "INTERNAL",
        message: "Unable to confirm round settlement. Retry to reconnect.",
      },
    },
    [
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
    ],
  ];
}

function enterOpenRoundRecovery(
  state: RoundState,
  error: { readonly code: ProtocolErrorCode; readonly message: string },
): readonly [RoundState, readonly Effect[]] {
  const ackBudget = nextAckRecoveryBudget(state);
  if (ackBudget.exceeded) {
    return failAckRecovery(state, ackBudget.roundId, ackBudget.attempts);
  }
  const nextReqGen = state.requestGeneration + 1;
  const reqId = `open-${state.connectionGeneration}-${nextReqGen}`;
  return [
    {
      ...state,
      phase: "Recovering",
      requestGeneration: nextReqGen,
      pendingReqId: reqId,
      pendingQuoteReqId: null,
      quoteRefreshQueued: false,
      quote: null,
      submittedQuoteMultiplier: null,
      isSlow: false,
      ackRecoveryRoundId: ackBudget.roundId,
      ackRecoveryAttempts: ackBudget.attempts,
      lastError: error,
    },
    [
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      {
        type: "SEND_MESSAGE",
        message: {
          reqId,
          type: "get_open_round",
        },
      },
      { type: "START_TIMER", id: "slow_hint", delayMs: SLOW_HINT_MS },
      {
        type: "START_TIMER",
        id: "mutation_deadline",
        delayMs: MUTATION_DEADLINE_MS,
      },
    ],
  ];
}

function escalateToResume(
  state: RoundState,
  error: { readonly code: ProtocolErrorCode; readonly message: string },
): readonly [RoundState, readonly Effect[]] {
  const ackBudget = nextAckRecoveryBudget(state);
  if (ackBudget.exceeded) {
    return failAckRecovery(state, ackBudget.roundId, ackBudget.attempts);
  }
  const nextConnGen = state.connectionGeneration + 1;
  const nextReqGen = state.requestGeneration + 1;
  const resumeEffects: Effect[] = state.sessionReplaced
    ? []
    : [
        {
          type: "RESUME",
          sessionId: state.sessionId,
          connectionGeneration: nextConnGen,
        },
      ];
  return [
    {
      ...state,
      phase: "Recovering",
      connectionGeneration: nextConnGen,
      requestGeneration: nextReqGen,
      pendingReqId: null,
      pendingQuoteReqId: null,
      quoteRefreshQueued: false,
      quote: null,
      submittedQuoteMultiplier: null,
      isSlow: false,
      ackRecoveryRoundId: ackBudget.roundId,
      ackRecoveryAttempts: ackBudget.attempts,
      lastError: error,
    },
    [
      { type: "CANCEL_TIMER", id: "slow_hint" },
      { type: "CANCEL_TIMER", id: "mutation_deadline" },
      { type: "CANCEL_TIMER", id: "quote_debounce" },
      { type: "CANCEL_TIMER", id: "quote_deadline" },
      ...resumeEffects,
    ],
  ];
}

function isHandshakeIncomplete(state: RoundState): boolean {
  return (
    state.balance === null ||
    (state.pendingReqId !== null && state.pendingReqId.startsWith("hello-"))
  );
}

function canTimePendingRequest(state: RoundState): boolean {
  return (
    state.phase === "Requesting" ||
    state.phase === "Acknowledging" ||
    ((state.phase === "Idle" || state.phase === "Recovering") &&
      state.pendingReqId !== null)
  );
}

function makePlaybackToken(
  connectionGeneration: number,
  requestGeneration: number,
  roundId: string,
): string {
  return `pb-${connectionGeneration}-${requestGeneration}-${roundId}`;
}

/** Pure state transition function for authoritative coin-flip round logic. */
export const roundReducer: RoundReducer = (
  state: RoundState,
  event: RoundEvent,
): readonly [RoundState, readonly Effect[]] => {
  switch (event.type) {
    case "SOCKET_OPENED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      const reqId = `hello-${state.connectionGeneration}`;
      return [
        {
          ...state,
          pendingReqId: reqId,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId,
              type: "hello",
              clientVersion: CLIENT_VERSION,
            },
          },
          { type: "START_TIMER", id: "slow_hint", delayMs: SLOW_HINT_MS },
          {
            type: "START_TIMER",
            id: "mutation_deadline",
            delayMs: MUTATION_DEADLINE_MS,
          },
        ],
      ];
    }

    case "WELCOME_RECEIVED": {
      if (
        state.sessionReplaced ||
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration ||
        state.pendingReqId === null ||
        !state.pendingReqId.startsWith("hello-") ||
        event.reqId !== state.pendingReqId
      ) {
        return [state, []];
      }
      const baseState: RoundState = {
        ...state,
        sessionId: event.sessionId,
        balance: event.balance,
        resumed: event.resumed,
        sessionReplaced: false,
        lastError: null,
        isSlow: false,
        pendingReqId: null,
        quote: null,
        submittedQuoteMultiplier: null,
        pendingQuoteReqId: null,
        quoteRefreshQueued: false,
        repriceNotice: null,
      };

      if (event.openRound !== null) {
        const playbackToken = makePlaybackToken(
          state.connectionGeneration,
          state.requestGeneration,
          event.openRound.id,
        );
        return [
          {
            ...baseState,
            phase: "Presenting",
            activeRound: event.openRound,
            activePlaybackToken: playbackToken,
          },
          [
            { type: "CANCEL_TIMER", id: "slow_hint" },
            { type: "CANCEL_TIMER", id: "mutation_deadline" },
            { type: "CANCEL_TIMER", id: "quote_deadline" },
            {
              type: "START_PRESENTATION",
              round: event.openRound,
              playbackToken,
              turbo: state.turbo,
            },
          ],
        ];
      }

      const settledPreQuoteState: RoundState =
        event.resumed && state.activeRound !== null
          ? {
              ...baseState,
              phase: "Settled",
              activeRound: { ...state.activeRound, state: "acked" },
              repriceNotice: state.repriceNotice,
              activePlaybackToken: null,
              ackRecoveryRoundId: null,
              ackRecoveryAttempts: 0,
            }
          : {
              ...baseState,
              phase: "Idle",
              activeRound: null,
              repriceNotice: null,
              activePlaybackToken: null,
              ackRecoveryRoundId: null,
              ackRecoveryAttempts: 0,
            };
      const [nextState, quoteEffects] = issueQuote(settledPreQuoteState);
      return [
        nextState,
        [
          { type: "CANCEL_TIMER", id: "slow_hint" },
          { type: "CANCEL_TIMER", id: "mutation_deadline" },
          { type: "CANCEL_TIMER", id: "quote_deadline" },
          ...quoteEffects,
        ],
      ];
    }

    case "OPEN_ROUND_RECEIVED": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration ||
        state.phase !== "Recovering" ||
        (state.pendingReqId !== null && event.reqId !== state.pendingReqId)
      ) {
        return [state, []];
      }
      const cancelTimers: Effect[] = [
        { type: "CANCEL_TIMER", id: "slow_hint" },
        { type: "CANCEL_TIMER", id: "mutation_deadline" },
      ];
      if (event.round !== null) {
        const playbackToken = makePlaybackToken(
          state.connectionGeneration,
          state.requestGeneration,
          event.round.id,
        );
        return [
          {
            ...state,
            phase: "Presenting",
            activeRound: event.round,
            activePlaybackToken: playbackToken,
            resumed: event.resumed ?? state.resumed,
            isSlow: false,
            pendingReqId: null,
            quote: null,
            submittedQuoteMultiplier: null,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
          },
          [
            ...cancelTimers,
            {
              type: "START_PRESENTATION",
              round: event.round,
              playbackToken,
              turbo: state.turbo,
            },
          ],
        ];
      }
      const [nextState, quoteEffects] = issueQuote({
        ...state,
        phase: "Idle",
        activeRound: null,
        activePlaybackToken: null,
        resumed: event.resumed ?? state.resumed,
        isSlow: false,
        pendingReqId: null,
        quote: null,
        submittedQuoteMultiplier: null,
        pendingQuoteReqId: null,
        quoteRefreshQueued: false,
        ackRecoveryRoundId: null,
        ackRecoveryAttempts: 0,
      });
      return [
        nextState,
        [
          ...cancelTimers,
          ...quoteEffects,
          {
            type: "SEND_MESSAGE",
            message: {
              reqId: `balance-${state.connectionGeneration}-${state.requestGeneration}`,
              type: "get_balance",
            },
          },
        ],
      ];
    }

    case "SELECT_PICK": {
      return [
        {
          ...state,
          selectedPick: event.pick,
        },
        [],
      ];
    }

    case "SET_BET": {
      if (
        state.phase === "Requesting" ||
        state.phase === "Presenting" ||
        state.phase === "Acknowledging"
      ) {
        return [state, []];
      }
      if (!isValidBet(event.bet) || event.bet === state.bet) {
        return [state, []];
      }
      const nextBetGen = state.betGeneration + 1;
      return [
        {
          ...state,
          bet: event.bet,
          betGeneration: nextBetGen,
          quote: null,
          quoteRefreshQueued: false,
          repriceNotice: null,
        },
        [
          { type: "CANCEL_TIMER", id: "quote_debounce" },
          {
            type: "START_TIMER",
            id: "quote_debounce",
            delayMs: QUOTE_DEBOUNCE_MS,
          },
        ],
      ];
    }

    case "QUOTE_DEBOUNCED": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        event.betGeneration !== state.betGeneration ||
        isHandshakeIncomplete(state) ||
        state.sessionReplaced ||
        (state.phase !== "Idle" && state.phase !== "Settled") ||
        !isValidBet(state.bet) ||
        (state.quote !== null &&
          state.quote.betGeneration === state.betGeneration &&
          state.quote.bet === state.bet &&
          state.pendingQuoteReqId === null)
      ) {
        return [state, []];
      }
      const [nextState, quoteEffects] = issueQuote(state);
      return [nextState, quoteEffects];
    }

    case "QUOTE_RECEIVED": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        state.pendingQuoteReqId === null ||
        event.reqId !== state.pendingQuoteReqId
      ) {
        return [state, []];
      }
      if (state.phase !== "Idle" && state.phase !== "Settled") {
        return [
          {
            ...state,
            pendingQuoteReqId: null,
          },
          [{ type: "CANCEL_TIMER", id: "quote_deadline" }],
        ];
      }
      if (event.betGeneration !== state.betGeneration) {
        const drainedState: RoundState = {
          ...state,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: null,
        };
        if (
          (state.quoteRefreshQueued || state.quote === null) &&
          state.balance !== null &&
          !state.sessionReplaced
        ) {
          const [nextState, quoteEffects] = issueQuote(drainedState);
          return [
            nextState,
            [{ type: "CANCEL_TIMER", id: "quote_debounce" }, ...quoteEffects],
          ];
        }
        return [drainedState, [{ type: "CANCEL_TIMER", id: "quote_deadline" }]];
      }
      if (
        state.quoteRefreshQueued &&
        state.balance !== null &&
        !state.sessionReplaced
      ) {
        const [nextState, quoteEffects] = issueQuote({
          ...state,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: null,
        });
        return [nextState, quoteEffects];
      }
      if (event.bet !== state.bet) {
        return [
          {
            ...state,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            quote: null,
            lastError: {
              code: "INTERNAL",
              message: "Quote bet mismatch. Retry.",
            },
          },
          [{ type: "CANCEL_TIMER", id: "quote_deadline" }],
        ];
      }
      return [
        {
          ...state,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: {
            quoteId: event.quoteId,
            bet: event.bet,
            multiplier: event.multiplier,
            expiresAt: event.expiresAt,
            betGeneration: event.betGeneration,
          },
        },
        [{ type: "CANCEL_TIMER", id: "quote_deadline" }],
      ];
    }

    case "QUOTE_TIMEOUT": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        state.pendingQuoteReqId === null ||
        event.reqId !== state.pendingQuoteReqId
      ) {
        return [state, []];
      }
      return escalateToResume(state, {
        code: "INTERNAL",
        message: "Quote timed out",
      });
    }

    case "QUOTE_EXPIRED": {
      if (
        isHandshakeIncomplete(state) ||
        state.quote === null ||
        state.quote.quoteId !== event.quoteId ||
        !isQuoteExpired({ expiresAt: event.expiresAt, nowMs: event.nowMs })
      ) {
        return [state, []];
      }
      const nextBase: RoundState = {
        ...state,
        quote: null,
      };
      if (state.phase === "Idle" || state.phase === "Settled") {
        return issueQuote(nextBase);
      }
      return [nextBase, []];
    }

    case "RETRY_QUOTE": {
      if (
        (state.phase !== "Idle" && state.phase !== "Settled") ||
        state.balance === null ||
        state.sessionReplaced ||
        state.quote !== null ||
        state.pendingQuoteReqId !== null ||
        !isValidBet(state.bet) ||
        (state.pendingReqId?.startsWith("hello-") ?? false)
      ) {
        return [state, []];
      }
      return issueQuote({
        ...state,
        lastError: null,
      });
    }

    case "SET_TURBO": {
      const nextState: RoundState = {
        ...state,
        turbo: event.turbo,
      };
      if (
        event.turbo === true &&
        state.phase === "Presenting" &&
        state.activeRound !== null &&
        state.activePlaybackToken !== null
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
      if (state.phase !== "Idle" && state.phase !== "Settled") {
        return [state, []];
      }
      if (
        state.quote === null ||
        state.quote.bet !== state.bet ||
        state.quote.betGeneration !== state.betGeneration
      ) {
        return [state, []];
      }
      if (
        isQuoteExpired({
          expiresAt: state.quote.expiresAt,
          nowMs: event.nowMs,
        })
      ) {
        return issueQuote({
          ...state,
          quote: null,
        });
      }

      const nextReqGen = state.requestGeneration + 1;
      const reqId = `place-${state.connectionGeneration}-${nextReqGen}`;

      return [
        {
          ...state,
          phase: "Requesting",
          requestGeneration: nextReqGen,
          pendingReqId: reqId,
          quoteRefreshQueued: false,
          submittedQuoteMultiplier: state.quote.multiplier,
          activeRound: null,
          activePlaybackToken: null,
          isSlow: false,
          repriceNotice: null,
          lastError: null,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId,
              type: "place_round",
              bet: state.bet,
              pick: state.selectedPick,
              quoteId: state.quote.quoteId,
            },
          },
          { type: "START_TIMER", id: "slow_hint", delayMs: SLOW_HINT_MS },
          {
            type: "START_TIMER",
            id: "mutation_deadline",
            delayMs: MUTATION_DEADLINE_MS,
          },
        ],
      ];
    }

    case "ROUND_RECEIVED": {
      if (
        state.phase !== "Requesting" ||
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration
      ) {
        return [state, []];
      }

      const quoteMultiplier =
        state.submittedQuoteMultiplier ?? state.quote?.multiplier;
      const repriceNotice =
        quoteMultiplier !== undefined
          ? detectReprice(quoteMultiplier, event.round.multiplier)
          : null;
      const playbackToken = makePlaybackToken(
        state.connectionGeneration,
        event.requestGeneration,
        event.round.id,
      );

      return [
        {
          ...state,
          phase: "Presenting",
          pendingReqId: null,
          submittedQuoteMultiplier: null,
          activeRound: event.round,
          activePlaybackToken: playbackToken,
          isSlow: false,
          repriceNotice,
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
        state.activeRound === null ||
        state.activePlaybackToken === null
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
        state.activeRound === null ||
        state.activeRound.id !== event.roundId ||
        state.activePlaybackToken !== event.playbackToken
      ) {
        return [state, []];
      }

      const nextReqGen = state.requestGeneration + 1;
      const reqId = `ack-${state.connectionGeneration}-${nextReqGen}`;

      return [
        {
          ...state,
          phase: "Acknowledging",
          requestGeneration: nextReqGen,
          pendingReqId: reqId,
          activePlaybackToken: null,
          ackRecoveryRoundId: state.activeRound.id,
          isSlow: false,
        },
        [
          {
            type: "SEND_MESSAGE",
            message: {
              reqId,
              type: "ack_round",
              roundId: event.roundId,
            },
          },
          { type: "START_TIMER", id: "slow_hint", delayMs: SLOW_HINT_MS },
          {
            type: "START_TIMER",
            id: "mutation_deadline",
            delayMs: MUTATION_DEADLINE_MS,
          },
        ],
      ];
    }

    case "ACKED_RECEIVED": {
      if (
        state.phase !== "Acknowledging" ||
        event.connectionGeneration !== state.connectionGeneration ||
        event.requestGeneration !== state.requestGeneration ||
        state.activeRound === null ||
        state.activeRound.id !== event.roundId
      ) {
        return [state, []];
      }

      const settledBaseState: RoundState = {
        ...state,
        phase: "Settled",
        balance: event.balance,
        pendingReqId: null,
        quote: null,
        isSlow: false,
        ackRecoveryRoundId: null,
        ackRecoveryAttempts: 0,
        lastError: null,
        activeRound: {
          ...state.activeRound,
          state: "acked",
        },
      };
      const [settledState, quoteEffects] = issueQuote(settledBaseState);

      return [
        settledState,
        [
          { type: "CANCEL_TIMER", id: "slow_hint" },
          { type: "CANCEL_TIMER", id: "mutation_deadline" },
          ...quoteEffects,
        ],
      ];
    }

    case "BALANCE_CHANGED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      return [
        {
          ...state,
          balance: event.balance,
        },
        [],
      ];
    }

    case "QUOTE_CHANGED": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        (state.phase !== "Idle" && state.phase !== "Settled") ||
        isHandshakeIncomplete(state)
      ) {
        return [state, []];
      }
      if (state.quote !== null && state.quote.quoteId === event.quoteId) {
        return [
          {
            ...state,
            quote: {
              ...state.quote,
              multiplier: event.multiplier,
            },
          },
          [],
        ];
      }
      if (event.bet === state.bet) {
        return issueQuote({
          ...state,
          quote: null,
        });
      }
      return [state, []];
    }

    case "ERROR_RECEIVED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      if (event.reqId?.startsWith("quote-")) {
        if (
          (state.phase !== "Idle" && state.phase !== "Settled") ||
          event.reqId !== state.pendingQuoteReqId
        ) {
          return [state, []];
        }
        const errorInfo = {
          code: event.code,
          message: event.message,
        };
        if (
          state.quoteRefreshQueued &&
          state.balance !== null &&
          !state.sessionReplaced
        ) {
          return issueQuote({
            ...state,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            quote: null,
            lastError: errorInfo,
          });
        }
        return [
          {
            ...state,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            lastError: errorInfo,
          },
          [{ type: "CANCEL_TIMER", id: "quote_deadline" }],
        ];
      }

      const inMutationOrOpenRecovery =
        state.phase === "Requesting" ||
        state.phase === "Acknowledging" ||
        (state.phase === "Recovering" && state.pendingReqId !== null);
      if (
        inMutationOrOpenRecovery &&
        (event.requestGeneration !== state.requestGeneration ||
          (event.reqId !== undefined && event.reqId !== state.pendingReqId))
      ) {
        return [state, []];
      }

      const error = {
        code: event.code,
        message: event.message,
      };

      if (state.phase === "Requesting" && event.reqId === undefined) {
        return escalateToResume(state, error);
      }

      if (
        state.phase === "Acknowledging" ||
        (state.phase === "Requesting" && event.code === "ROUND_OPEN")
      ) {
        return enterOpenRoundRecovery(state, error);
      }

      if (
        (state.phase === "Recovering" && state.pendingReqId !== null) ||
        (state.phase === "Idle" && state.pendingReqId !== null)
      ) {
        return escalateToResume(state, error);
      }

      if (
        event.reqId === undefined &&
        (state.phase === "Idle" || state.phase === "Settled") &&
        state.pendingQuoteReqId !== null
      ) {
        return escalateToResume(state, error);
      }

      const nextPhase =
        state.phase === "Requesting"
          ? state.activeRound?.state === "acked"
            ? "Settled"
            : "Idle"
          : state.phase;

      const effects: Effect[] =
        state.phase === "Requesting"
          ? [
              { type: "CANCEL_TIMER", id: "slow_hint" },
              { type: "CANCEL_TIMER", id: "mutation_deadline" },
            ]
          : [];

      const nextBaseState: RoundState = {
        ...state,
        phase: nextPhase,
        pendingReqId: null,
        quote: event.code === "QUOTE_EXPIRED" ? null : state.quote,
        submittedQuoteMultiplier:
          state.phase === "Requesting" ? null : state.submittedQuoteMultiplier,
        isSlow: false,
        lastError: error,
      };

      if (
        state.phase === "Requesting" &&
        nextBaseState.quote === null &&
        nextBaseState.balance !== null &&
        !nextBaseState.sessionReplaced
      ) {
        const [nextState, quoteEffects] = issueQuote(nextBaseState);
        return [nextState, [...effects, ...quoteEffects]];
      }

      return [nextBaseState, effects];
    }

    case "REQUEST_SLOW": {
      if (
        !canTimePendingRequest(state) ||
        event.requestGeneration !== state.requestGeneration
      ) {
        return [state, []];
      }
      return [
        {
          ...state,
          isSlow: true,
        },
        [],
      ];
    }

    case "REQUEST_TIMEOUT": {
      if (
        !canTimePendingRequest(state) ||
        event.requestGeneration !== state.requestGeneration
      ) {
        return [state, []];
      }
      return escalateToResume(state, {
        code: "INTERNAL",
        message: "Request timed out",
      });
    }

    case "HEARTBEAT_TIMEOUT": {
      if (
        event.connectionGeneration !== state.connectionGeneration ||
        state.sessionReplaced
      ) {
        return [state, []];
      }
      const [nextState, effects] = escalateToResume(state, {
        code: "INTERNAL",
        message: "Connection timed out",
      });
      if (state.phase === "Presenting") {
        return [nextState, [{ type: "CANCEL_PRESENTATION" }, ...effects]];
      }
      return [nextState, effects];
    }

    case "SOCKET_DISCONNECTED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      const nextReqGen = state.requestGeneration + 1;
      const baseEffects: Effect[] = [
        { type: "CANCEL_TIMER", id: "slow_hint" },
        { type: "CANCEL_TIMER", id: "mutation_deadline" },
        { type: "CANCEL_TIMER", id: "quote_debounce" },
        { type: "CANCEL_TIMER", id: "quote_deadline" },
      ];

      if (event.code === 4009 || state.sessionReplaced) {
        return [
          {
            ...state,
            phase: "Recovering",
            requestGeneration: nextReqGen,
            pendingReqId: null,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            quote: null,
            submittedQuoteMultiplier: null,
            isSlow: false,
            ackRecoveryRoundId: captureAckRecoveryRoundId(state),
            sessionReplaced: true,
          },
          baseEffects,
        ];
      }

      if (event.code === 4001 || event.code === 4004) {
        return [
          {
            ...state,
            phase: "Recovering",
            sessionId: null,
            requestGeneration: nextReqGen,
            pendingReqId: null,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            quote: null,
            submittedQuoteMultiplier: null,
            isSlow: false,
            ackRecoveryRoundId: captureAckRecoveryRoundId(state),
            lastError: {
              code: "INTERNAL",
              message:
                event.code === 4001
                  ? "Session unauthorized (4001). Retry to reconnect."
                  : "Session not found (4004). Retry to start a new session.",
            },
          },
          baseEffects,
        ];
      }

      if (state.ackRecoveryAttempts > MAX_ACK_RECOVERY_ATTEMPTS) {
        return [
          {
            ...state,
            phase: "Recovering",
            requestGeneration: nextReqGen,
            pendingReqId: null,
            pendingQuoteReqId: null,
            quoteRefreshQueued: false,
            quote: null,
            submittedQuoteMultiplier: null,
            ackRecoveryRoundId: captureAckRecoveryRoundId(state),
            isSlow: false,
          },
          baseEffects,
        ];
      }

      const ackBudget = nextAckRecoveryBudget(state);
      if (ackBudget.exceeded) {
        return failAckRecovery(state, ackBudget.roundId, ackBudget.attempts);
      }

      const nextConnGen = state.connectionGeneration + 1;
      return [
        {
          ...state,
          phase: "Recovering",
          connectionGeneration: nextConnGen,
          requestGeneration: nextReqGen,
          pendingReqId: null,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: null,
          submittedQuoteMultiplier: null,
          isSlow: false,
          ackRecoveryRoundId: ackBudget.roundId,
          ackRecoveryAttempts: ackBudget.attempts,
        },
        [
          ...baseEffects,
          {
            type: "RESUME",
            sessionId: state.sessionId,
            connectionGeneration: nextConnGen,
          },
        ],
      ];
    }

    case "SESSION_REPLACED": {
      if (event.connectionGeneration !== state.connectionGeneration) {
        return [state, []];
      }
      const effects: Effect[] = [
        { type: "CANCEL_TIMER", id: "slow_hint" },
        { type: "CANCEL_TIMER", id: "mutation_deadline" },
        { type: "CANCEL_TIMER", id: "quote_debounce" },
        { type: "CANCEL_TIMER", id: "quote_deadline" },
      ];
      if (state.phase === "Presenting") {
        effects.push({ type: "CANCEL_PRESENTATION" });
      }
      return [
        {
          ...state,
          phase: "Recovering",
          sessionReplaced: true,
          connectionGeneration: state.connectionGeneration + 1,
          requestGeneration: state.requestGeneration + 1,
          pendingReqId: null,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: null,
          submittedQuoteMultiplier: null,
          ackRecoveryRoundId: captureAckRecoveryRoundId(state),
          isSlow: false,
        },
        effects,
      ];
    }

    case "TAKEOVER_REQUESTED": {
      const nextConnGen = state.connectionGeneration + 1;
      const nextReqGen = state.requestGeneration + 1;
      return [
        {
          ...state,
          phase: "Recovering",
          connectionGeneration: nextConnGen,
          requestGeneration: nextReqGen,
          pendingReqId: null,
          pendingQuoteReqId: null,
          quoteRefreshQueued: false,
          quote: null,
          submittedQuoteMultiplier: null,
          isSlow: false,
          ackRecoveryRoundId: state.ackRecoveryRoundId,
          ackRecoveryAttempts: 0,
          sessionReplaced: false,
          lastError: null,
        },
        [
          { type: "CANCEL_TIMER", id: "quote_deadline" },
          {
            type: "TAKEOVER",
            sessionId: state.sessionId,
            connectionGeneration: nextConnGen,
          },
        ],
      ];
    }
  }
};
