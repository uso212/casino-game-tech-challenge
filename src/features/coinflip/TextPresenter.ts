import type {
  ClockPort,
  PresentationHandle,
  PresenterPort,
  PresentFlipOptions,
  RoundDto,
} from "../../contracts/index.ts";

const PRESENTATION_MS = 300;

/** Displays an authoritative coin face after a short presentation. */
export class TextPresenter implements PresenterPort {
  #active: {
    readonly roundId: string;
    readonly playbackToken: string;
    readonly finish: (showResult: boolean) => void;
  } | null = null;

  constructor(
    private readonly stage: HTMLElement,
    private readonly clock: ClockPort,
  ) {}

  /** Starts playback for the confirmed round. */
  presentFlip(
    round: RoundDto,
    options: PresentFlipOptions,
  ): PresentationHandle {
    this.#active?.finish(false);
    let resolve!: () => void;
    const promise = new Promise<void>((complete) => {
      resolve = complete;
    });
    let timer: number | undefined;
    const finish = (showResult: boolean): void => {
      if (this.#active?.finish !== finish) return;
      this.#active = null;
      if (timer !== undefined) this.clock.clearTimeout(timer);
      this.stage.textContent = showResult ? round.result : "Ready";
      resolve();
    };
    this.#active = {
      roundId: round.id,
      playbackToken: options.playbackToken,
      finish,
    };
    if (options.turbo) {
      finish(true);
    } else {
      this.stage.textContent = "Flipping…";
      timer = this.clock.setTimeout(() => finish(true), PRESENTATION_MS);
    }
    return { promise, cancel: () => finish(false) };
  }

  /** Completes the matching playback immediately. */
  skip(roundId: string, playbackToken: string): void {
    if (
      this.#active?.roundId === roundId &&
      this.#active.playbackToken === playbackToken
    ) {
      this.#active.finish(true);
    }
  }

  /** Cancels pending playback. */
  destroy(): void {
    this.#active?.finish(false);
  }
}
