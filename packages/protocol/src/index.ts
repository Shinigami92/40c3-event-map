/**
 * Protocol between the app and the server: WebSocket messages (SPEC.md §12–13) and the
 * bodies of the authentication endpoints (docs/CRYPTOGRAPHY.md).
 *
 * The types in `generated/` come from the Rust server (`cargo test` writes them); never edit
 * them by hand. `parseServerMessage` checks incoming messages at runtime.
 */
export type { ClientMessage } from './generated/ClientMessage.ts';
export type { ConfirmInvitation } from './generated/ConfirmInvitation.ts';
export type { FriendInfo } from './generated/FriendInfo.ts';
export type { FriendPermissions } from './generated/FriendPermissions.ts';
export type { LocationPrecision } from './generated/LocationPrecision.ts';
export type { SharingState } from './generated/SharingState.ts';
export type { CreateInvitation } from './generated/CreateInvitation.ts';
export type { InvitationCreated } from './generated/InvitationCreated.ts';
export type { InvitationState } from './generated/InvitationState.ts';
export type { PublicIdentityBundle } from './generated/PublicIdentityBundle.ts';
export type { RedeemInvitation } from './generated/RedeemInvitation.ts';
export type { AuthChallenge } from './generated/AuthChallenge.ts';
export type { ChallengeRequest } from './generated/ChallengeRequest.ts';
export type { LoginRequest } from './generated/LoginRequest.ts';
export type { RegisterRequest } from './generated/RegisterRequest.ts';
export type { SessionInfo } from './generated/SessionInfo.ts';
export type { EncryptedLocationEnvelope } from './generated/EncryptedLocationEnvelope.ts';
export type { LocationKeyCertificate } from './generated/LocationKeyCertificate.ts';
export type { EncryptedProfile } from './generated/EncryptedProfile.ts';
export type { ProfileFor } from './generated/ProfileFor.ts';
export type { PutProfiles } from './generated/PutProfiles.ts';
export type { RevokeRequest } from './generated/RevokeRequest.ts';
export type { RevocationQuery } from './generated/RevocationQuery.ts';
export type { Revocations } from './generated/Revocations.ts';
export type { RevocationNotice } from './generated/RevocationNotice.ts';
export type { RejectCode } from './generated/RejectCode.ts';
export type { ServerMessage } from './generated/ServerMessage.ts';
export {
  PROFILE_CIPHERTEXT_CHARS,
  PROTOCOL_VERSION,
  parseEncryptedProfile,
  parseLocationKeyCertificate,
  parseRevocations,
  parseServerMessage,
} from './parse.ts';
export {
  RelayClient,
  reconnectDelayMs,
  type RelayClientOptions,
  type RelaySession,
  type RelayState,
  type WebSocketLike,
} from './client.ts';
