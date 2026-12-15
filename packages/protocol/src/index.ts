/**
 * Protocol between the app and the server: WebSocket messages (SPEC.md §12–13) and the
 * bodies of the authentication endpoints (docs/CRYPTOGRAPHY.md).
 *
 * The types in `generated/` come from the Rust server (`cargo test` writes them); never edit
 * them by hand. `parseServerMessage` checks incoming messages at runtime.
 */
export type { ClientMessage } from './generated/ClientMessage.ts';
export type { AuthChallenge } from './generated/AuthChallenge.ts';
export type { LoginRequest } from './generated/LoginRequest.ts';
export type { RegisterRequest } from './generated/RegisterRequest.ts';
export type { SessionInfo } from './generated/SessionInfo.ts';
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
