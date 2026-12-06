import type {
  ClientMessage,
  ServerMessage,
  SocketCloseInfo,
  SocketConnectOptions,
  SocketOpenInfo,
  SocketPort,
  Unsubscribe,
} from "../../contracts/index.ts";
import { parseServerMessage } from "../../domain/index.ts";

const DEFAULT_ENDPOINT = "ws://localhost:8080/games/coinflip";

/** Browser transport with per-connection event metadata. */
export class BrowserWebSocketPort implements SocketPort {
  readonly #url: URL;
  readonly #open = new Set<(info: SocketOpenInfo) => void>();
  readonly #message = new Set<
    (message: ServerMessage, generation: number) => void
  >();
  readonly #close = new Set<(info: SocketCloseInfo) => void>();
  #socket: WebSocket | null = null;

  constructor(location: URL = new URL(window.location.href)) {
    this.#url = new URL(
      location.searchParams.get("ws") ||
        import.meta.env.VITE_WS_URL ||
        DEFAULT_ENDPOINT,
    );
    const userId =
      location.searchParams.get("userId") ||
      this.#url.searchParams.get("userId") ||
      "player-1";
    this.#url.searchParams.set("userId", userId);
    this.#url.searchParams.delete("sessionId");
  }

  /** Endpoint used to scope saved sessions. */
  get endpoint(): string {
    return this.#url.href;
  }

  /** User selected in the page or endpoint query string. */
  get userId(): string {
    return this.#url.searchParams.get("userId") ?? "";
  }

  /** Opens a new socket using the supplied session and generation. */
  connect({ sessionId, connectionGeneration }: SocketConnectOptions): void {
    this.close();
    const url = new URL(this.#url);
    if (sessionId !== null) url.searchParams.set("sessionId", sessionId);
    const socket = new WebSocket(url);
    this.#socket = socket;

    socket.addEventListener("open", () => {
      for (const listener of this.#open) listener({ connectionGeneration });
    });
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (typeof event.data !== "string") return;
      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        return;
      }
      const message = parseServerMessage(raw);
      if (message !== null) {
        for (const listener of this.#message)
          listener(message, connectionGeneration);
      }
    });
    socket.addEventListener("close", ({ code, reason, wasClean }) => {
      if (this.#socket === socket) this.#socket = null;
      for (const listener of this.#close) {
        listener({ code, reason, wasClean, connectionGeneration });
      }
    });
  }

  /** Sends a serialized protocol message on the open connection. */
  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  /** Subscribes to socket opens. */
  onOpen(listener: (info: SocketOpenInfo) => void): Unsubscribe {
    this.#open.add(listener);
    return () => {
      this.#open.delete(listener);
    };
  }

  /** Subscribes to validated messages. */
  onMessage(
    listener: (message: ServerMessage, generation: number) => void,
  ): Unsubscribe {
    this.#message.add(listener);
    return () => {
      this.#message.delete(listener);
    };
  }

  /** Subscribes to socket closes. */
  onClose(listener: (info: SocketCloseInfo) => void): Unsubscribe {
    this.#close.add(listener);
    return () => {
      this.#close.delete(listener);
    };
  }

  /** Closes the current connection. */
  close(code?: number, reason?: string): void {
    const socket = this.#socket;
    this.#socket = null;
    socket?.close(code, reason);
  }

  /** Releases listeners and closes the transport. */
  destroy(): void {
    this.#open.clear();
    this.#message.clear();
    this.#close.clear();
    this.close();
  }
}
