import type { ClientMessage, RoundDto, ServerMessage } from "./protocol.ts";

/** Cleanup callback returned by subscriptions and listeners. */
export type Unsubscribe = () => void;

/** Metadata describing a WebSocket close event. */
export interface SocketCloseInfo {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
}

/** Transport port abstracting WebSocket messaging and lifecycle. */
export interface SocketPort {
  send(message: ClientMessage): void;
  onOpen(handler: () => void): Unsubscribe;
  onMessage(handler: (message: ServerMessage) => void): Unsubscribe;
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
  skip(): void;
}
