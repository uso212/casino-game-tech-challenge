/**
 * Progress bar tracking startup milestones (`shell` -> `renderer` / `welcome`
 * -> `first quote`) and hiding smoothly once Flip is ready.
 */
export class HtmlLoadingBar {
  readonly #container: HTMLElement;
  readonly #fill: HTMLElement | null;
  readonly #label: HTMLElement | null;
  #rendererReady = false;
  #welcomeReceived = false;
  #ready = false;
  #hideTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement) {
    this.#container = container;
    this.#fill = container.querySelector<HTMLElement>("[data-loading-fill]");
    this.#label = container.querySelector<HTMLElement>("[data-loading-label]");
    this.#render(20, "Loading shell…");
  }

  /** Marks the Pixi stage renderer as initialized. */
  markRendererReady(): void {
    if (this.#ready || this.#rendererReady) return;
    this.#rendererReady = true;
    this.#sync();
  }

  /** Marks the server `welcome` snapshot as received. */
  markWelcomeReceived(): void {
    if (this.#ready || this.#welcomeReceived) return;
    this.#welcomeReceived = true;
    this.#sync();
  }

  /** Marks the first quote received (Flip enabled) and hides the bar. */
  markReady(): void {
    if (this.#ready) return;
    this.#ready = true;
    this.#rendererReady = true;
    this.#welcomeReceived = true;
    this.#render(100, "Ready");
    this.#container.classList.add("is-complete");
    this.#container.setAttribute("aria-hidden", "true");
    if (this.#hideTimer !== null) clearTimeout(this.#hideTimer);
    this.#hideTimer = setTimeout(() => {
      this.#container.hidden = true;
      this.#hideTimer = null;
    }, 320);
  }

  /** Returns the current completion percentage (0–100). */
  getProgress(): number {
    if (this.#ready) return 100;
    let progress = 20;
    if (this.#rendererReady) progress += 30;
    if (this.#welcomeReceived) progress += 30;
    return progress;
  }

  /** Cancels any pending hide timer. */
  destroy(): void {
    if (this.#hideTimer !== null) {
      clearTimeout(this.#hideTimer);
      this.#hideTimer = null;
    }
  }

  #sync(): void {
    const progress = this.getProgress();
    const text =
      this.#rendererReady && this.#welcomeReceived
        ? "Fetching quote…"
        : this.#welcomeReceived
          ? "Initializing stage…"
          : "Connecting session…";
    this.#render(progress, text);
  }

  #render(percent: number, text: string): void {
    this.#container.setAttribute("aria-valuenow", String(percent));
    if (this.#fill) {
      this.#fill.style.width = `${percent}%`;
    }
    if (this.#label) {
      this.#label.textContent = text;
    }
  }
}
