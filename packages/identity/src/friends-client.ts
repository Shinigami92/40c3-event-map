import type {
  FriendInfo,
  FriendPermissions,
  LocationKeyCertificate,
  ProfileFor,
  PutProfiles,
  RevocationQuery,
  SharingState,
  CreateInvitation,
  InvitationCreated,
  InvitationState,
  RedeemInvitation,
} from '@event-map/protocol';
import { REQUEST_TIMEOUT_MS, timeoutSignal } from './auth-client.ts';

/*
 * `/invitations` and `/friends` (SPEC.md §10). The server hands out public keys only; what
 * the client trusts is decided against pinned fingerprints (`pins.ts`).
 */

export type ApiError =
  | 'not-found'
  | 'own-invitation'
  | 'already-friends'
  | 'rate-limited'
  /** New friendships have ended for this event (SPEC.md §19, "Event shutdown"). */
  | 'closed'
  | 'signed-out'
  | 'unreachable'
  | 'rejected';

export type ApiResult<T> = { ok: true; value: T } | { ok: false; error: ApiError };

const errors: Record<number, ApiError> = {
  401: 'signed-out',
  404: 'not-found',
  409: 'already-friends',
  410: 'closed',
  422: 'own-invitation',
  429: 'rate-limited',
};

/** What the invitation flow needs, so tests can stand in for the server. */
export type FriendsApi = Pick<
  FriendsClient,
  'createInvitation' | 'redeem' | 'invitation' | 'confirm' | 'cancel' | 'friends' | 'verify'
>;

export class FriendsClient {
  readonly #base: string;
  readonly #fetch: typeof fetch;

  readonly #timeoutMs: number;

  constructor(options: { baseUrl: string; fetch?: typeof fetch; timeoutMs?: number }) {
    this.#base = options.baseUrl.replace(/\/$/, '');
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#base}${path}`, {
        method,
        credentials: 'same-origin',
        // The custom header is the CSRF protection the server insists on.
        headers: { 'content-type': 'application/json', 'x-event-map': '1' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...timeoutSignal(this.#timeoutMs),
      });
    } catch {
      return { ok: false, error: 'unreachable' };
    }
    if (!response.ok) {
      const error =
        errors[response.status] ?? (response.status >= 500 ? 'unreachable' : 'rejected');
      return { ok: false, error };
    }
    try {
      const value = (response.status === 204 ? undefined : await response.json()) as T;
      return { ok: true, value };
    } catch {
      // A body that is cut off or not the server's JSON: as if unreachable.
      return { ok: false, error: 'unreachable' };
    }
  }

  /** The token stays on this device: only its hash is sent. */
  createInvitation(request: CreateInvitation) {
    return this.#request<InvitationCreated>('POST', '/invitations', request);
  }

  redeem(secret: RedeemInvitation) {
    return this.#request<InvitationState>('POST', '/invitations/redeem', secret);
  }

  invitation(id: string) {
    return this.#request<InvitationState>('GET', `/invitations/${id}`);
  }

  confirm(id: string, keyVerified: boolean) {
    return this.#request<InvitationState>('POST', `/invitations/${id}/confirm`, { keyVerified });
  }

  cancel(id: string) {
    return this.#request<void>('DELETE', `/invitations/${id}`);
  }

  friends() {
    return this.#request<FriendInfo[]>('GET', '/friends');
  }

  verify(friendId: string) {
    return this.#request<void>('POST', `/friends/${friendId}/verify`);
  }

  /**
   * Stores a certificate of this identity's location key, for verified friends to encrypt
   * to. Uploading one the server has changes nothing, so this is repeated after every
   * sign-in (docs/CRYPTOGRAPHY.md, "Location keys").
   */
  uploadLocationKey(certificate: LocationKeyCertificate) {
    return this.#request<void>('PUT', '/location-keys', certificate);
  }

  /**
   * This identity's profile, sealed once for each friend it goes to (docs/CRYPTOGRAPHY.md,
   * "Profile"). The server keeps it only for friends verified in both directions.
   */
  /**
   * Asks which of these identities were revoked (docs/CRYPTOGRAPHY.md, "Revoking an
   * identity"). The answer is checked with `parseRevocations` and against the pinned keys.
   */
  revocations(identityIds: string[]) {
    return this.#request<unknown>('POST', '/revocations', {
      identityIds,
    } satisfies RevocationQuery);
  }

  putProfiles(profiles: ProfileFor[]) {
    return this.#request<void>('PUT', '/profiles', { profiles } satisfies PutProfiles);
  }

  remove(friendId: string) {
    return this.#request<void>('DELETE', `/friends/${friendId}`);
  }

  setPermissions(friendId: string, permissions: FriendPermissions) {
    return this.#request<void>('PUT', `/friends/${friendId}/permissions`, permissions);
  }

  /** The global sharing switch (SPEC.md §11). */
  sharing() {
    return this.#request<SharingState>('GET', '/sharing');
  }

  setSharing(active: boolean) {
    return this.#request<SharingState>('PUT', '/sharing', { active });
  }
}
