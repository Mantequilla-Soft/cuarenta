import { describe, expect, it } from '@jest/globals';
import { type Claims, TokenError, signToken, verifyToken } from '../jwt';

const SECRET = 'a-secret-that-is-comfortably-long-enough';
const NOW = 1_700_000_000_000;
const claims: Claims = {
  sub: 'alice',
  iss: 'cuarenta',
  iat: NOW / 1000,
  exp: NOW / 1000 + 3600,
};
const problem = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof TokenError) return e.problem;
    throw e;
  }
  return 'ok';
};
const b64 = (o: unknown) =>
  Buffer.from(JSON.stringify(o)).toString('base64url');

describe('tokens', () => {
  it('round-trips', () => {
    expect(
      verifyToken(signToken(claims, SECRET), SECRET, 'cuarenta', NOW)
    ).toEqual(claims);
  });
  it('refuses a token signed with another secret, or altered after signing', () => {
    const token = signToken(claims, SECRET);
    expect(
      problem(() => verifyToken(token, SECRET + 'x', 'cuarenta', NOW))
    ).toBe('bad_signature');
    const [h, , s] = token.split('.');
    const forged = `${h}.${b64({ ...claims, sub: 'mallory' })}.${s}`;
    expect(problem(() => verifyToken(forged, SECRET, 'cuarenta', NOW))).toBe(
      'bad_signature'
    );
  });
  it('never accepts an algorithm other than HS256 (no "none")', () => {
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
    expect(problem(() => verifyToken(none, SECRET, 'cuarenta', NOW))).toBe(
      'malformed'
    );
    const rs = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.abc`;
    expect(problem(() => verifyToken(rs, SECRET, 'cuarenta', NOW))).toBe(
      'malformed'
    );
  });
  it('expires, to the second', () => {
    const token = signToken(claims, SECRET);
    expect(
      problem(() => verifyToken(token, SECRET, 'cuarenta', NOW + 3600_000 - 1))
    ).toBe('ok');
    expect(
      problem(() => verifyToken(token, SECRET, 'cuarenta', NOW + 3600_000))
    ).toBe('expired');
  });
  it('refuses a token without an expiry: there is no such thing as one that lasts forever', () => {
    const noExp: Partial<Claims> = { ...claims };
    delete noExp.exp;
    const token = signToken(noExp as Claims, SECRET);
    expect(problem(() => verifyToken(token, SECRET, 'cuarenta', NOW))).toBe(
      'malformed'
    );
  });
  it('refuses a token from another issuer', () => {
    expect(
      problem(() =>
        verifyToken(
          signToken({ ...claims, iss: 'snapie' }, SECRET),
          SECRET,
          'cuarenta',
          NOW
        )
      )
    ).toBe('wrong_issuer');
  });
  it('refuses garbage', () => {
    for (const t of ['', 'a.b', 'a.b.c.d', 'not a token']) {
      expect(problem(() => verifyToken(t, SECRET, 'cuarenta', NOW))).toBe(
        'malformed'
      );
    }
  });
});
