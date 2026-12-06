import type { ClientMessage, RoundDto, ServerMessage } from "./protocol.ts";

/** Cleanup callback returned by subscriptions and listeners. */
export type Unsubscribe = () => void;

/** Explicit connection intent for opening or replacing a WebSocket session. */
export type ConnectionIntent = "RESUME" | "TAKEOVER";

/** Options passed to `SocketPort.connect` to establish or replace a session. */
export interface SocketConnectOptions {
  readonly intent: ConnectionIntent;
  readonly sessionId: string | null;
  readonly connectionGeneration: number;
}

/** Metadata emitted when a WebSocket connection opens. */
export interface SocketOpenInfo {
  readonly connectionGeneration: number;
}

/** Metadata describing a WebSocket close event. */
export interface SocketCloseInfo {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
  readonly connectionGeneration: number;
}

/** Transport port abstracting WebSocket messaging and lifecycle. */
export interface SocketPort {
  connect(options: SocketConnectOptions): void;
  send(message: ClientMessage): void;
  onOpen(handler: (info: SocketOpenInfo) => void): Unsubscribe;
  onMessage(
    handler: (message: ServerMessage, connectionGeneration: number) => void,
  ): Unsubscribe;
  onClose(handler: (info: SocketCloseInfo) => void): Unsubscribe;
  close(code?: number, reason?: string): void;
}

/** Deterministic clock and timer port for testable timeouts and heartbeats. */
export interface ClockPort {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

/** Observable state container for immutable render models. */
export interface Store<TRenderModel> {
  getState(): TRenderModel;
  subscribe(listener: (model: TRenderModel) => void): Unsubscribe;
}

/** Audio playback and mute-state port. */
export interface AudioPort {
  unlock(): void;
  play(cue: string): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
}

/** Handle for an active, cancellable visual flip presentation. */
export interface PresentationHandle {
  readonly promise: Promise<void>;
  cancel(): void;
}

/** Options controlling a coin-flip visual presentation. */
export interface PresentFlipOptions {
  readonly turbo: boolean;
  readonly playbackToken: string;
}

/** Cancellable presentation port driving the coin animation layer. */
export interface PresenterPort {
  presentFlip(round: RoundDto, options: PresentFlipOptions): PresentationHandle;
  /** Snaps an active flip matching `(roundId, playbackToken)` to its authoritative face and completes once. */
  skip(roundId: string, playbackToken: string): void;
}
