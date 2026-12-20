import { randomBytes } from 'node:crypto';
import { type KeyResolver, publicKeyFromString, recoverSigner } from './hive';
import { type TokenProblem, TokenError, signToken, verifyToken } from './jwt';

export type AuthErrorCode =
  | 'bad_request'
  | 'invalid_challenge'
  | 'invalid_signature'
  | 'unknown_account'
  | 'missing_token'
  | 'invalid_token'
  | 'expired'
  | 'unavailable'
  | 'rate_limited';

const STATUS: Record<AuthErrorCode, number> = {
  bad_request: 400,
  invalid_challenge: 401,
  invalid_signature: 401,
  unknown_account: 401,
  missing_token: 401,
  invalid_token: 401,
  expired: 401, // the app's clients re-sign silently when they see this
  unavailable: 503,
  rate_limited: 429,
};

export class AuthError extends Error {
  readonly status: number;
  constructor(
    readonly code: AuthErrorCode,
    message?: string
  ) {
    super(message ?? code);
    this.status = STATUS[code];
  }
}

export interface AuthOptions {
  /** HMAC key for tokens. At least 32 characters. */
  secret: string;
  keys: KeyResolver;
  now?: () => number;
  /** How long a token lives. Default 1 hour: a new one is a silent re-sign. */
  tokenTtlMs?: number;
  /** How long a challenge may be answered. Default 5 minutes. */
  challengeTtlMs?: number;
  random?: (bytes: number) => Buffer;
  /** Most unanswered challenges kept at once, so they cannot fill memory. */
  maxChallenges?: number;
  issuer?: string;
}

export interface Challenge {
  challenge: string;
  expiresAt: number;
}

export interface Session {
  token: string;
  username: string;
  expiresAt: number;
}

// Hive account names: 3-16 characters in dot-separated segments of at least 3. Each segment
// starts with a letter, ends with a letter or digit, and there are no double dashes.
const ACCOUNT =
  /^(?=.{3,16}$)(?!.*--)[a-z][a-z0-9-]{1,}[a-z0-9](\.[a-z][a-z0-9-]{1,}[a-z0-9])*$/;

export function parseAccount(input: unknown): string {
  if (typeof input !== 'string')
    throw new AuthError('bad_request', 'username is required');
  const name = input.trim().toLowerCase().replace(/^@/, '');
  if (!ACCOUNT.test(name))
    throw new AuthError('bad_request', 'not a Hive account name');
  return name;
}

/**
 * Login by proving you hold a posting key of a Hive account: the server hands out a random
 * challenge, the app signs it, the server recovers the key from the signature and checks the
 * chain says that key may post for the account. No password, no secret of the player's ever
 * reaches the server. Same wire protocol as Snapie's `/api/chat/auth/*`.
 */
export class Authenticator {
  private secret: string;
  private keys: KeyResolver;
  private now: () => number;
  private tokenTtlMs: number;
  private challengeTtlMs: number;
  private random: (bytes: number) => Buffer;
  private maxChallenges: number;
  private issuer: string;
  /** challenge -> who it was issued to and when it dies. Each is answerable once. */
  private open = new Map<string, { username: string; expiresAt: number }>();

  constructor(opts: AuthOptions) {
    if (opts.secret.length < 32)
      throw new Error('the token secret must be at least 32 characters');
    this.secret = opts.secret;
    this.keys = opts.keys;
    this.now = opts.now ?? Date.now;
    this.tokenTtlMs = opts.tokenTtlMs ?? 60 * 60_000;
    this.challengeTtlMs = opts.challengeTtlMs ?? 5 * 60_000;
    this.random = opts.random ?? randomBytes;
    this.maxChallenges = opts.maxChallenges ?? 10_000;
    this.issuer = opts.issuer ?? 'cuarenta';
  }

  issueChallenge(usernameInput: unknown): Challenge {
    const username = parseAccount(usernameInput);
    const now = this.now();
    this.prune(now);
    if (this.open.size >= this.maxChallenges)
      throw new AuthError('rate_limited', 'too many logins in progress');
    // The text names what is being signed, so a signature from someone's wallet is not a blank cheque.
    const challenge = `cuarenta-login:${username}:${now}:${this.random(18).toString('base64url')}`;
    const expiresAt = now + this.challengeTtlMs;
    this.open.set(challenge, { username, expiresAt });
    return { challenge, expiresAt };
  }

  async verify(
    usernameInput: unknown,
    challenge: unknown,
    signature: unknown
  ): Promise<Session> {
    const username = parseAccount(usernameInput);
    if (typeof challenge !== 'string' || typeof signature !== 'string') {
      throw new AuthError(
        'bad_request',
        'challenge and signature are required'
      );
    }
    const now = this.now();
    // Taken out before anything else: a challenge gets one attempt, right or wrong.
    const issued = this.open.get(challenge);
    this.open.delete(challenge);
    if (!issued || issued.username !== username || issued.expiresAt <= now) {
      throw new AuthError('invalid_challenge', 'unknown or expired challenge');
    }

    const signer = recoverSigner(challenge, signature);
    if (!signer) throw new AuthError('invalid_signature');

    let authority;
    try {
      authority = await this.keys.getPostingAuthority(username);
    } catch {
      throw new AuthError(
        'unavailable',
        'could not reach Hive to check the account'
      );
    }
    if (!authority) throw new AuthError('unknown_account');
    const weight = authority.keys[signer] ?? 0;
    if (weight < authority.threshold || weight === 0)
      throw new AuthError('invalid_signature');

    const iat = Math.floor(now / 1000);
    const exp = Math.floor((now + this.tokenTtlMs) / 1000);
    const token = signToken(
      { sub: username, iss: this.issuer, iat, exp },
      this.secret
    );
    return { token, username, expiresAt: exp * 1000 };
  }

  /** The Hive account behind an `Authorization: Bearer ...` header. */
  authenticate(header: string | undefined): string {
    const match = /^Bearer (\S+)$/i.exec(header ?? '');
    if (!match) throw new AuthError('missing_token');
    try {
      return verifyToken(match[1]!, this.secret, this.issuer, this.now()).sub;
    } catch (e) {
      if (e instanceof TokenError) {
        const problem: TokenProblem = e.problem;
        throw new AuthError(
          problem === 'expired' ? 'expired' : 'invalid_token'
        );
      }
      throw e;
    }
  }

  private prune(now: number) {
    for (const [challenge, c] of this.open)
      if (c.expiresAt <= now) this.open.delete(challenge);
  }
}

// re-exported for tests and tools
export { publicKeyFromString };
