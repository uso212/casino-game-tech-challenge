import type {
  Effect,
  RoundEvent,
  RoundState,
  Store,
  Unsubscribe,
} from "../contracts/index.ts";
import { roundReducer } from "./reducer.ts";

/** Observable store managing `RoundState` transitions and effect dispatch. */
export interface RoundStore extends Store<RoundState> {
  dispatch(event: RoundEvent): void;
}

/** Creates a reactive `RoundStore` backed by `roundReducer`. */
export function createRoundStore(
  initialState: RoundState,
  onEffect?: (effect: Effect, dispatch: (event: RoundEvent) => void) => void,
): RoundStore {
  let currentState = initialState;
  const listeners = new Set<(state: RoundState) => void>();

  const dispatch = (event: RoundEvent): void => {
    const prevState = currentState;
    const [nextState, effects] = roundReducer(prevState, event);
    currentState = nextState;

    if (nextState !== prevState) {
      for (const listener of listeners) {
        listener(nextState);
      }
    }

    if (onEffect !== undefined) {
      for (const effect of effects) {
        onEffect(effect, dispatch);
      }
    }
  };

  return {
    getState: () => currentState,
    subscribe: (listener: (state: RoundState) => void): Unsubscribe => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch,
  };
}
