/**
 * WebSocket protocol between the app and the server (SPEC.md §12–13).
 *
 * The types in `generated/` come from the Rust server (`cargo test` writes them); never edit
 * them by hand. `parseServerMessage` checks incoming messages at runtime.
 */
export type { ClientMessage } from './generated/ClientMessage.ts';
export type { EncryptedLocationEnvelope } from './generated/EncryptedLocationEnvelope.ts';
export type { RejectCode } from './generated/RejectCode.ts';
export type { ServerMessage } from './generated/ServerMessage.ts';
export { PROTOCOL_VERSION, parseServerMessage } from './parse.ts';
export {
  RelayClient,
  reconnectDelayMs,
  type RelayClientOptions,
  type RelaySession,
  type RelayState,
  type WebSocketLike,
} from './client.ts';
