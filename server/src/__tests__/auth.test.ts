import { describe, expect, it } from '@jest/globals';
import { AuthError, Authenticator, parseAccount } from '../auth';
import {
  type KeyResolver,
  type PostingAuthority,
  publicKeyOf,
  signMessage,
} from '../hive';

const SECRET = 'a-secret-that-is-comfortably-long-enough';
const priv = (n: number) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 7));

/** Accounts and their posting keys, as the chain would have them. */
function chain(
  accounts: Record<string, PostingAuthority>
): KeyResolver & { down: boolean } {
  return {
    down: false,
    async getPostingAuthority(name) {
      if (this.down) throw new Error('node down');
      return accounts[name] ?? null;
    },
  };
}

const alicesKey = priv(1);
const ALICE: PostingAuthority = {
  threshold: 1,
  keys: { [publicKeyOf(alicesKey)]: 1 },
};

function setup(
  over: { accounts?: Record<string, PostingAuthority>; ttl?: number } = {}
) {
  const clock = { t: 1_700_000_000_000 };
  const keys = chain(
    over.accounts ?? {
      alice: ALICE,
      bob: { threshold: 1, keys: { [publicKeyOf(priv(2))]: 1 } },
    }
  );
  const auth = new Authenticator({
    secret: SECRET,
    keys,
    now: () => clock.t,
    ...(over.ttl ? { tokenTtlMs: over.ttl } : {}),
  });
  return { auth, clock, keys };
}

const code = async (fn: () => unknown): Promise<string> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AuthError) return e.code;
    throw e;
  }
  return 'ok';
};

/** What the app does: ask for a challenge, sign it, send it back. */
async function login(auth: Authenticator, name: string, key: Uint8Array) {
  const { challenge } = auth.issueChallenge(name);
  return auth.verify(name, challenge, signMessage(challenge, key));
}

describe('logging in with a posting key', () => {
  it('works for the real key holder and yields a token that names the account', async () => {
    const { auth } = setup();
    const session = await login(auth, 'alice', alicesKey);
    expect(session.username).toBe('alice');
    expect(auth.authenticate(`Bearer ${session.token}`)).toBe('alice');
  });
  it('accepts @Names and any case', async () => {
    const { auth } = setup();
    const { challenge } = auth.issueChallenge('@Alice');
    expect(challenge).toContain('cuarenta-login:alice:');
    const s = await auth.verify(
      'ALICE',
      challenge,
      signMessage(challenge, alicesKey)
    );
    expect(s.username).toBe('alice');
  });
  it("refuses a signature from a key that is not the account's posting key", async () => {
    const { auth } = setup();
    expect(await code(() => login(auth, 'alice', priv(99)))).toBe(
      'invalid_signature'
    );
    // bob's real key does not work for alice
    expect(await code(() => login(auth, 'alice', priv(2)))).toBe(
      'invalid_signature'
    );
  });
  it('refuses a signature over something other than the challenge', async () => {
    const { auth } = setup();
    const { challenge } = auth.issueChallenge('alice');
    expect(
      await code(() =>
        auth.verify(
          'alice',
          challenge,
          signMessage('something else', alicesKey)
        )
      )
    ).toBe('invalid_signature');
  });
  it('refuses garbage signatures and missing fields', async () => {
    const { auth } = setup();
    const { challenge } = auth.issueChallenge('alice');
    expect(await code(() => auth.verify('alice', challenge, 'nonsense'))).toBe(
      'invalid_signature'
    );
    const again = auth.issueChallenge('alice').challenge;
    expect(await code(() => auth.verify('alice', again, 42))).toBe(
      'bad_request'
    );
    expect(await code(() => auth.verify('alice', undefined, 'x'))).toBe(
      'bad_request'
    );
    expect(await code(() => auth.verify(undefined, again, 'x'))).toBe(
      'bad_request'
    );
  });
  it('a challenge can be answered once, right or wrong (no replay)', async () => {
    const { auth } = setup();
    const { challenge } = auth.issueChallenge('alice');
    const sig = signMessage(challenge, alicesKey);
    expect(await code(() => auth.verify('alice', challenge, sig))).toBe('ok');
    expect(await code(() => auth.verify('alice', challenge, sig))).toBe(
      'invalid_challenge'
    );

    const second = auth.issueChallenge('alice').challenge;
    await code(() => auth.verify('alice', second, 'wrong'));
    expect(
      await code(() =>
        auth.verify('alice', second, signMessage(second, alicesKey))
      )
    ).toBe('invalid_challenge');
  });
  it('a challenge only works for the account it was issued to', async () => {
    const { auth } = setup();
    const { challenge } = auth.issueChallenge('alice');
    // bob signs alice's challenge with his own valid key and claims to be bob
    expect(
      await code(() =>
        auth.verify('bob', challenge, signMessage(challenge, priv(2)))
      )
    ).toBe('invalid_challenge');
  });
  it('refuses a challenge the server never issued', async () => {
    const { auth } = setup();
    const made = 'cuarenta-login:alice:1:made-up';
    expect(
      await code(() => auth.verify('alice', made, signMessage(made, alicesKey)))
    ).toBe('invalid_challenge');
  });
  it('a challenge expires after five minutes', async () => {
    const { auth, clock } = setup();
    const { challenge } = auth.issueChallenge('alice');
    clock.t += 5 * 60_000;
    expect(
      await code(() =>
        auth.verify('alice', challenge, signMessage(challenge, alicesKey))
      )
    ).toBe('invalid_challenge');
  });
  it('unknown accounts cannot log in', async () => {
    const { auth } = setup();
    expect(await code(() => login(auth, 'ghost', alicesKey))).toBe(
      'unknown_account'
    );
  });
  it('honours the weight threshold of the posting authority', async () => {
    const k1 = priv(11);
    const k2 = priv(12);
    const { auth } = setup({
      accounts: {
        shared: {
          threshold: 2,
          keys: { [publicKeyOf(k1)]: 1, [publicKeyOf(k2)]: 1 },
        },
      },
    });
    // one key alone is not enough
    expect(await code(() => login(auth, 'shared', k1))).toBe(
      'invalid_signature'
    );
    const { auth: ok } = setup({
      accounts: { solo: { threshold: 1, keys: { [publicKeyOf(k1)]: 1 } } },
    });
    expect(await code(() => login(ok, 'solo', k1))).toBe('ok');
    const { auth: zero } = setup({
      accounts: { odd: { threshold: 0, keys: { [publicKeyOf(k1)]: 0 } } },
    });
    expect(await code(() => login(zero, 'odd', k1))).toBe('invalid_signature');
  });
  it('says "unavailable" (not "wrong signature") when Hive cannot be reached', async () => {
    const { auth, keys } = setup();
    keys.down = true;
    expect(await code(() => login(auth, 'alice', alicesKey))).toBe(
      'unavailable'
    );
  });
  it('limits unanswered challenges', () => {
    const auth = new Authenticator({
      secret: SECRET,
      keys: chain({}),
      maxChallenges: 3,
    });
    for (let i = 0; i < 3; i++) auth.issueChallenge('alice');
    expect(() => auth.issueChallenge('alice')).toThrow(/too many/);
  });
  it('forgets expired challenges, making room', async () => {
    const clock = { t: 1_000_000 };
    const auth = new Authenticator({
      secret: SECRET,
      keys: chain({}),
      maxChallenges: 2,
      now: () => clock.t,
    });
    auth.issueChallenge('alice');
    auth.issueChallenge('alice');
    clock.t += 6 * 60_000;
    expect(() => auth.issueChallenge('alice')).not.toThrow();
  });
});

describe('tokens in requests', () => {
  it('expire after their lifetime, and say so', async () => {
    const { auth, clock } = setup({ ttl: 60 * 60_000 });
    const { token } = await login(auth, 'alice', alicesKey);
    clock.t += 59 * 60_000;
    expect(auth.authenticate(`Bearer ${token}`)).toBe('alice');
    clock.t += 2 * 60_000;
    expect(await code(() => auth.authenticate(`Bearer ${token}`))).toBe(
      'expired'
    );
  });
  it('are refused when missing, malformed or forged', async () => {
    const { auth } = setup();
    const { token } = await login(auth, 'alice', alicesKey);
    expect(await code(() => auth.authenticate(undefined))).toBe(
      'missing_token'
    );
    expect(await code(() => auth.authenticate(''))).toBe('missing_token');
    expect(await code(() => auth.authenticate(token))).toBe('missing_token'); // no "Bearer"
    expect(await code(() => auth.authenticate('Bearer abc'))).toBe(
      'invalid_token'
    );
    expect(await code(() => auth.authenticate(`Bearer ${token}x`))).toBe(
      'invalid_token'
    );
    const other = new Authenticator({
      secret: 'another-secret-that-is-long-enough!!',
      keys: chain({}),
    });
    expect(await code(() => other.authenticate(`Bearer ${token}`))).toBe(
      'invalid_token'
    );
  });
  it('need a long enough secret', () => {
    expect(
      () => new Authenticator({ secret: 'short', keys: chain({}) })
    ).toThrow(/32/);
  });
});

describe('account names', () => {
  it('accepts Hive names and normalises them', () => {
    for (const ok of [
      'alice',
      '@Alice ',
      'bob-smith',
      'abc.def-g1',
      'abc',
      'abcdefghijklmnop',
    ]) {
      expect(parseAccount(ok)).toBe(ok.trim().toLowerCase().replace(/^@/, ''));
    }
  });
  it('refuses everything else', () => {
    for (const bad of [
      '',
      'ab',
      'abcdefghijklmnopq',
      '1abc',
      'ab_c',
      'a b c',
      'abc-',
      'a..b',
      '../etc',
      7,
      null,
      {},
    ]) {
      expect(() => parseAccount(bad)).toThrow(AuthError);
    }
  });
});
