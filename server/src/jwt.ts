import { createHmac, timingSafeEqual } from 'node:crypto';

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

export interface Claims {
  /** The Hive account. */
  sub: string;
  iss: string;
  /** Seconds since the epoch. */
  iat: number;
  exp: number;
}

export type TokenProblem =
  'malformed' | 'bad_signature' | 'expired' | 'wrong_issuer';

export class TokenError extends Error {
  constructor(readonly problem: TokenProblem) {
    super(problem);
  }
}

const HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

const sign = (data: string, secret: string) =>
  createHmac('sha256', secret).update(data).digest();

/** HS256 JWT, nothing else. The algorithm is fixed, never read from the token. */
export function signToken(claims: Claims, secret: string): string {
  const body = `${HEADER}.${b64(JSON.stringify(claims))}`;
  return `${body}.${b64(sign(body, secret))}`;
}

export function verifyToken(
  token: string,
  secret: string,
  issuer: string,
  nowMs: number
): Claims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER)
    throw new TokenError('malformed');
  const [header, payload, signature] = parts as [string, string, string];
  const want = sign(`${header}.${payload}`, secret);
  const got = Buffer.from(signature, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want))
    throw new TokenError('bad_signature');

  let claims: Partial<Claims>;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new TokenError('malformed');
  }
  if (
    typeof claims.sub !== 'string' ||
    typeof claims.exp !== 'number' ||
    typeof claims.iat !== 'number'
  ) {
    throw new TokenError('malformed');
  }
  if (claims.iss !== issuer) throw new TokenError('wrong_issuer');
  // A token without an expiry is refused above, so there is no such thing as one that lasts forever.
  if (claims.exp * 1000 <= nowMs) throw new TokenError('expired');
  return claims as Claims;
}
