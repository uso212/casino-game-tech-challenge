const fallback = new Map<string, string>();

/** Stores a session ID within its endpoint, game and user scope. */
export class SessionStorageAdapter {
  readonly #key: string;

  constructor(
    endpoint: string,
    gameId: string,
    userId: string,
    private readonly getStorage: () => Storage = () => window.sessionStorage,
  ) {
    this.#key = `session:${JSON.stringify([endpoint, gameId, userId])}`;
  }

  /** Reads the session ID, including an unsaved in-memory update. */
  read(): string | null {
    if (fallback.has(this.#key)) return fallback.get(this.#key) ?? null;
    try {
      return this.getStorage().getItem(this.#key);
    } catch {
      return null;
    }
  }

  /** Saves the session ID, falling back to memory if storage is unavailable. */
  write(sessionId: string): void {
    try {
      this.getStorage().setItem(this.#key, sessionId);
      fallback.delete(this.#key);
    } catch {
      fallback.set(this.#key, sessionId);
    }
  }

  /** Clears any saved session ID from storage and the memory fallback. */
  clear(): void {
    fallback.delete(this.#key);
    try {
      this.getStorage().removeItem(this.#key);
    } catch {
      // Storage unavailable; memory fallback already cleared.
    }
  }
}
