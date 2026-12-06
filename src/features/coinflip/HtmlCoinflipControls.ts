import type {
  AudioPort,
  ClockPort,
  RoundEvent,
  RoundState,
  Store,
} from "../../contracts/index.ts";
import { computeProjectedPayout } from "../../domain/index.ts";

const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });

function requiredElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

function isQuoteRetryEligible(state: RoundState): boolean {
  return (
    (state.phase === "Idle" || state.phase === "Settled") &&
    state.quote === null &&
    state.pendingQuoteReqId === null &&
    state.lastError !== null &&
    !state.sessionReplaced
  );
}

/** Binds accessible HTML controls and renders the round store state. */
export class HtmlCoinflipControls {
  readonly #listeners = new AbortController();
  readonly #heads = requiredElement<HTMLButtonElement>("pick-heads");
  readonly #tails = requiredElement<HTMLButtonElement>("pick-tails");
  readonly #bet = requiredElement<HTMLInputElement>("bet");
  readonly #chips = document.querySelectorAll<HTMLButtonElement>("[data-bet]");
  readonly #flip = requiredElement<HTMLButtonElement>("flip");
  readonly #turbo = requiredElement<HTMLInputElement>("turbo");
  readonly #mute = document.getElementById("mute") as HTMLButtonElement | null;
  readonly #takeover = requiredElement<HTMLButtonElement>("takeover");
  readonly #balance = requiredElement("balance");
  readonly #quote = requiredElement("quote");
  readonly #result = requiredElement("result");
  readonly #status = requiredElement("round-status");
  readonly #audio: AudioPort | undefined;
  #stageReady = true;

  constructor(
    store: Store<RoundState> & { dispatch(event: RoundEvent): void },
    clock: ClockPort,
    audio?: AudioPort,
  ) {
    this.#audio = audio;
    const dispatch = (event: RoundEvent): void => store.dispatch(event);
    const unlockAudio = (event?: Event): void => {
      if (!event || event.isTrusted) {
        this.#audio?.unlock();
      }
    };
    this.#bet.value = String(store.getState().bet);
    const setBet = (event?: Event): void => {
      unlockAudio(event);
      const bet = this.#bet.valueAsNumber;
      if (bet > 0 && this.#bet.validity.valid)
        dispatch({ type: "SET_BET", bet });
      this.render(store.getState());
    };
    const options = { signal: this.#listeners.signal };
    this.#heads.addEventListener(
      "click",
      (event) => {
        unlockAudio(event);
        this.#audio?.play("click");
        dispatch({ type: "SELECT_PICK", pick: "heads" });
      },
      options,
    );
    this.#tails.addEventListener(
      "click",
      (event) => {
        unlockAudio(event);
        this.#audio?.play("click");
        dispatch({ type: "SELECT_PICK", pick: "tails" });
      },
      options,
    );
    this.#bet.addEventListener("input", setBet, options);
    for (const chip of this.#chips) {
      chip.addEventListener(
        "click",
        (event) => {
          unlockAudio(event);
          this.#audio?.play("click");
          this.#bet.value = chip.dataset.bet ?? "";
          setBet(event);
        },
        options,
      );
    }
    this.#flip.addEventListener(
      "click",
      (event) => {
        unlockAudio(event);
        dispatch({ type: "FLIP_REQUESTED", nowMs: clock.now() });
      },
      options,
    );
    this.#turbo.addEventListener(
      "change",
      (event) => {
        unlockAudio(event);
        dispatch({ type: "SET_TURBO", turbo: this.#turbo.checked });
      },
      options,
    );
    if (this.#mute) {
      this.#syncMuteButton();
      this.#mute.addEventListener(
        "click",
        (event) => {
          unlockAudio(event);
          if (!this.#audio) return;
          this.#audio.setMuted(!this.#audio.isMuted());
          this.#syncMuteButton();
          if (!this.#audio.isMuted()) {
            this.#audio.play("click");
          }
        },
        options,
      );
    }
    this.#takeover.addEventListener(
      "click",
      (event) => {
        unlockAudio(event);
        dispatch(
          isQuoteRetryEligible(store.getState())
            ? { type: "RETRY_QUOTE" }
            : { type: "TAKEOVER_REQUESTED" },
        );
      },
      options,
    );
  }

  /** Updates controls and round feedback from the current state. */
  render(state: RoundState, stageReady?: boolean): void {
    if (stageReady !== undefined) {
      this.#stageReady = stageReady;
    }
    this.#heads.setAttribute(
      "aria-pressed",
      String(state.selectedPick === "heads"),
    );
    this.#tails.setAttribute(
      "aria-pressed",
      String(state.selectedPick === "tails"),
    );
    this.#turbo.checked = state.turbo;
    const showRecoveryRetry =
      state.phase === "Recovering" &&
      state.pendingReqId === null &&
      state.lastError !== null &&
      !state.sessionReplaced;
    const showRetry = showRecoveryRetry || isQuoteRetryEligible(state);
    this.#takeover.hidden = !state.sessionReplaced && !showRetry;
    this.#takeover.disabled = false;
    this.#takeover.textContent = showRetry ? "Retry" : "Use this tab";
    const busy =
      state.phase === "Requesting" ||
      state.phase === "Presenting" ||
      state.phase === "Acknowledging";
    const betDisabled =
      state.sessionReplaced || state.phase === "Recovering" || busy;
    this.#bet.disabled = betDisabled;
    for (const chip of this.#chips) {
      chip.disabled = betDisabled;
    }
    const validBet =
      this.#bet.validity.valid && this.#bet.valueAsNumber === state.bet;
    const quote =
      validBet && state.quote?.bet === state.bet ? state.quote : null;
    this.#flip.disabled =
      !this.#stageReady || betDisabled || state.balance === null || quote === null;

    this.#balance.textContent =
      state.balance === null ? "—" : amount.format(state.balance);
    this.#quote.textContent = quote
      ? `${amount.format(quote.multiplier)}× · Projected payout ${amount.format(computeProjectedPayout(state.bet, quote.multiplier))}`
      : "Awaiting quote";
    this.#result.textContent =
      state.activeRound && state.phase !== "Presenting"
        ? `${state.activeRound.result} · Payout ${amount.format(state.activeRound.payout)}`
        : "—";
    this.#status.textContent = state.sessionReplaced
      ? "Session opened in another tab."
      : state.isSlow
        ? "Waiting for the server…"
        : state.phase === "Recovering"
          ? showRecoveryRetry
            ? (state.lastError?.message ?? "Connecting…")
            : "Connecting…"
          : (state.lastError?.message ??
            (state.balance === null
              ? "Connecting…"
              : state.phase === "Requesting"
                ? "Placing round…"
                : state.phase === "Acknowledging"
                  ? "Confirming payout…"
                  : state.repriceNotice
                    ? `Multiplier changed from ${amount.format(state.repriceNotice.from)}x to ${amount.format(state.repriceNotice.to)}x`
                    : ""));
  }

  /** Removes input listeners. */
  destroy(): void {
    this.#listeners.abort();
  }

  #syncMuteButton(): void {
    if (!this.#mute) return;
    const muted = this.#audio?.isMuted() ?? false;
    this.#mute.setAttribute("aria-pressed", String(muted));
    this.#mute.setAttribute(
      "aria-label",
      muted ? "Unmute sound" : "Mute sound",
    );
    this.#mute.textContent = muted ? "Sound Off" : "Sound On";
  }
}
