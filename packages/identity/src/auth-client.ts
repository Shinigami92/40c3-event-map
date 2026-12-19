import {
  base64url,
  fromBase64url,
  loginMessage,
  publicIdentity,
  registerMessage,
  sign,
  type IdentityKeys,
  type RevocationCertificate,
} from '@event-map/crypto';
import type {
  AuthChallenge,
  ChallengeRequest,
  RevokeRequest,
  SessionInfo,
} from '@event-map/protocol';

/*
 * The client side of docs/CRYPTOGRAPHY.md, "Authentication": challenge, then a signed
 * registration or sign-in. The session itself is an HttpOnly cookie the code never sees.
 */

export type AuthResult =
  | 'ok'
  | 'unknown-identity'
  | 'id-taken'
  /** The identity was revoked: the server never takes it again. */
  | 'revoked'
  | 'rejected'
  | 'unreachable';

/** `unknown`: the server has no identity with this ID and these keys. `invalid`: not a
 * revocation the server accepts. */
export type RevokeResult = 'ok' | 'unknown' | 'invalid' | 'unreachable';

export interface AuthClientOptions {
  /** Base URL of the API, for example `/api`. */
  baseUrl: string;
  /** The origin the signatures are bound to: the page's own (`location.origin`). */
  origin: string;
  fetch?: typeof fetch;
  /** A request that takes longer counts as "server not reachable" (default 15 s). */
  timeoutMs?: number;
}

/** How long a request may take before the app gives up and says the server is unreachable. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** An abort signal after `ms`, where the browser supports it (Safari 16+). */
export function timeoutSignal(ms: number): { signal?: AbortSignal } {
  return typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(ms) } : {};
}

export class AuthClient {
  readonly #base: string;
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: AuthClientOptions) {
    this.#base = options.baseUrl.replace(/\/$/, '');
    this.#origin = options.origin;
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  #post(path: string, body?: unknown): Promise<Response | null> {
    return this.#send('POST', path, body);
  }

  async #send(method: string, path: string, body?: unknown): Promise<Response | null> {
    try {
      return await this.#fetch(`${this.#base}${path}`, {
        method,
        credentials: 'same-origin',
        // The custom header is the CSRF protection the server insists on.
        headers: { 'content-type': 'application/json', 'x-event-map': '1' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...timeoutSignal(this.#timeoutMs),
      });
    } catch {
      return null;
    }
  }

  /** `identityId`: to sign in, which counts against the sign-in limits, not the anonymous
   * ones that registrations use (docs/HARDENING.md, "Rate limits"). */
  async #challenge(identityId?: string): Promise<{ id: string; nonce: Uint8Array } | null> {
    const request: ChallengeRequest | undefined = identityId ? { identityId } : undefined;
    const response = await this.#post('/auth/challenge', request);
    if (!response?.ok) return null;
    // Not the server's JSON (for example an error page of a proxy): as if unreachable.
    try {
      const body = (await response.json()) as AuthChallenge;
      const nonce = fromBase64url(body.nonce);
      return nonce.length === 32 ? { id: body.challengeId, nonce } : null;
    } catch {
      return null;
    }
  }

  /** The identity of the current session cookie, or null (none, expired, server down). */
  async session(): Promise<string | null> {
    try {
      const response = await this.#fetch(`${this.#base}/auth/session`, {
        credentials: 'same-origin',
        ...timeoutSignal(this.#timeoutMs),
      });
      if (!response.ok) return null;
      return ((await response.json()) as SessionInfo).identityId;
    } catch {
      return null;
    }
  }

  async register(keys: IdentityKeys): Promise<AuthResult> {
    const challenge = await this.#challenge();
    if (!challenge) return 'unreachable';
    const identity = await publicIdentity(keys);
    const signature = await sign(keys, registerMessage(this.#origin, challenge.nonce, identity));
    const response = await this.#post('/auth/register', {
      identityId: identity.identityId,
      signingKey: base64url(identity.signingKey),
      encryptionKey: base64url(identity.encryptionKey),
      challengeId: challenge.id,
      signature: base64url(signature),
    });
    return outcome(response, { 409: 'id-taken', 410: 'revoked' });
  }

  async login(keys: IdentityKeys): Promise<AuthResult> {
    const challenge = await this.#challenge(keys.identityId);
    if (!challenge) return 'unreachable';
    const signature = await sign(
      keys,
      loginMessage(this.#origin, challenge.nonce, keys.identityId),
    );
    const response = await this.#post('/auth/login', {
      identityId: keys.identityId,
      challengeId: challenge.id,
      signature: base64url(signature),
    });
    return outcome(response, { 401: 'unknown-identity' });
  }

  /**
   * Revokes the identity the certificate names, for good (docs/CRYPTOGRAPHY.md, "Revoking
   * an identity"). Needs no session: it is used when the device with the keys is lost.
   */
  async revoke(certificate: RevocationCertificate): Promise<RevokeResult> {
    const { identity, signature } = certificate;
    const request: RevokeRequest = {
      identityId: identity.identityId,
      signingKey: base64url(identity.signingKey),
      encryptionKey: base64url(identity.encryptionKey),
      signature: base64url(signature),
    };
    const response = await this.#post('/auth/revoke', request);
    if (!response || response.status >= 500 || response.status === 429) return 'unreachable';
    if (response.ok) return 'ok';
    return response.status === 404 ? 'unknown' : 'invalid';
  }

  async logout(): Promise<void> {
    await this.#post('/auth/logout');
  }

  /**
   * Deletes the signed-in identity on the server for good: friendships, settings and
   * sessions go with it. `rejected` means there was no session.
   */
  async deleteIdentity(): Promise<'ok' | 'rejected' | 'unreachable'> {
    const result = outcome(await this.#send('DELETE', '/auth/identity'), {});
    return result === 'ok' || result === 'unreachable' ? result : 'rejected';
  }
}

function outcome(response: Response | null, special: Record<number, AuthResult>): AuthResult {
  if (!response) return 'unreachable';
  if (response.ok) return 'ok';
  if (response.status >= 500 || response.status === 429) return 'unreachable';
  return special[response.status] ?? 'rejected';
}
