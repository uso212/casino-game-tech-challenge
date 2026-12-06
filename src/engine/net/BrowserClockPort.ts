import type { ClockPort } from "../../contracts/index.ts";

/** Browser clock and timeout adapter. */
export class BrowserClockPort implements ClockPort {
  /** Returns the current Unix time in milliseconds. */
  now(): number {
    return Date.now();
  }

  /** Schedules a browser timeout. */
  setTimeout(callback: () => void, delayMs: number): number {
    return window.setTimeout(callback, delayMs);
  }

  /** Cancels a browser timeout. */
  clearTimeout(id: number): void {
    window.clearTimeout(id);
  }
}
