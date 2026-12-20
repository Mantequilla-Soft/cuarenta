import { describe, expect, it } from '@jest/globals';
import { createPrivateKey, sign as nodeSign } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import {
  HiveRpcKeys,
  base58Decode,
  base58Encode,
  privateKeyFromWif,
  publicKeyFromString,
  publicKeyOf,
  publicKeyToString,
  recoverSigner,
  signMessage,
} from '../hive';

// A real posting key, as the Hive API returns it for @blocktrades.
const REAL_KEY = 'STM8aEbzkAqxmZxucWD6iomEvXjmGHim4HgwdueTvhRDtZGiqPnTQ';
// The well-known WIF example from the Bitcoin wiki, and the private key inside it.
const WIF = '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ';
const WIF_HEX =
  '0c28fca386c7a227600b2fe50b7cae11ec86d3bf1fbe471be89827e19d72aa1d';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const key = (n: number) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 1));

describe('base58', () => {
  it('round-trips, including leading zero bytes', () => {
    for (const bytes of [[0, 0, 1, 2, 3], [255, 254], [0], [1, 0, 0], [7]]) {
      const u = Uint8Array.from(bytes);
      expect(Array.from(base58Decode(base58Encode(u)))).toEqual(bytes);
    }
    expect(base58Encode(Uint8Array.from([0, 0, 1]))).toBe('112');
    expect(() => base58Decode('0OIl')).toThrow();
  });
});

describe('Hive keys', () => {
  it('reads a real public key, checksum included, and writes it back identically', () => {
    const bytes = publicKeyFromString(REAL_KEY);
    expect(bytes).toHaveLength(33);
    expect([2, 3]).toContain(bytes[0]);
    expect(publicKeyToString(bytes)).toBe(REAL_KEY);
  });
  it('refuses a key with a wrong checksum or prefix', () => {
    const broken = REAL_KEY.slice(0, -1) + (REAL_KEY.endsWith('Q') ? 'R' : 'Q');
    expect(() => publicKeyFromString(broken)).toThrow();
    expect(() => publicKeyFromString('XYZ' + REAL_KEY.slice(3))).toThrow();
    expect(() => publicKeyFromString('STM123')).toThrow();
  });
  it('decodes a WIF private key and checks its checksum', () => {
    expect(hex(privateKeyFromWif(WIF))).toBe(WIF_HEX);
    expect(() => privateKeyFromWif(WIF.slice(0, -1) + '1')).toThrow();
    expect(() => privateKeyFromWif(REAL_KEY)).toThrow();
  });
});

describe("signatures in the app's wire format", () => {
  const priv = privateKeyFromWif(WIF);

  it('recovers the public key of whoever signed', () => {
    const sig = signMessage('hello', priv);
    expect(sig).toMatch(/^[0-9a-f]{130}$/);
    expect(['1f', '20', '21', '22']).toContain(sig.slice(0, 2)); // recovery + 31
    expect(recoverSigner('hello', sig)).toBe(publicKeyOf(priv));
  });
  it('different keys recover to different public keys', () => {
    const keys = [1, 2, 3, 4, 5].map((n) => publicKeyOf(key(n)));
    expect(new Set(keys).size).toBe(5);
    for (const n of [1, 2, 3, 4, 5]) {
      expect(
        recoverSigner('same message', signMessage('same message', key(n)))
      ).toBe(publicKeyOf(key(n)));
    }
  });
  it('a changed message recovers someone else, never the signer', () => {
    const sig = signMessage('hello', priv);
    expect(recoverSigner('hellp', sig)).not.toBe(publicKeyOf(priv));
  });
  it('rejects malformed signatures instead of throwing', () => {
    const good = signMessage('hello', priv);
    expect(recoverSigner('hello', '')).toBeNull();
    expect(recoverSigner('hello', good.slice(2))).toBeNull(); // too short
    expect(recoverSigner('hello', good + '00')).toBeNull();
    expect(recoverSigner('hello', 'zz'.repeat(65))).toBeNull();
    expect(recoverSigner('hello', '00' + good.slice(2))).toBeNull(); // header out of range
    expect(recoverSigner('hello', '23' + good.slice(2))).toBeNull();
    expect(recoverSigner('hello', '1f' + '00'.repeat(64))).toBeNull(); // r = s = 0
  });
});

describe('signatures from an independent ECDSA implementation (OpenSSL)', () => {
  // The app signs with another library (elliptic, low-s). Sign with OpenSSL instead, build the
  // wire format the same way the app does, and check our recovery agrees on who signed.
  it('are recovered to the right public key', () => {
    const priv = privateKeyFromWif(WIF);
    const pub = secp256k1.getPublicKey(priv, false); // 04 || x || y
    const jwk = {
      kty: 'EC',
      crv: 'secp256k1',
      d: Buffer.from(priv).toString('base64url'),
      x: Buffer.from(pub.subarray(1, 33)).toString('base64url'),
      y: Buffer.from(pub.subarray(33)).toString('base64url'),
    };
    const keyObject = createPrivateKey({ key: jwk, format: 'jwk' });
    const order = secp256k1.CURVE.n;

    for (const message of [
      'cuarenta-login:alice:1:abc',
      'x',
      'cuarenta-login:bob:1700000000000:QmFzZTY0',
    ]) {
      // OpenSSL hashes the message with sha256 and signs that: the same hash the app signs
      const der = nodeSign('sha256', Buffer.from(message), {
        key: keyObject,
        dsaEncoding: 'ieee-p1363',
      });
      const r = BigInt('0x' + der.subarray(0, 32).toString('hex'));
      let s = BigInt('0x' + der.subarray(32).toString('hex'));
      if (s > order / 2n) s = order - s; // canonical, like elliptic's { canonical: true }
      const compact = Buffer.concat([
        Buffer.from(r.toString(16).padStart(64, '0'), 'hex'),
        Buffer.from(s.toString(16).padStart(64, '0'), 'hex'),
      ]);
      // the recovery parameter is whichever of 0..3 yields the signer; the app reads it from elliptic
      const matches = [0, 1, 2, 3].filter(
        (rec) =>
          recoverSigner(
            message,
            Buffer.concat([Buffer.from([31 + rec]), compact]).toString('hex')
          ) === publicKeyOf(priv)
      );
      expect(matches).toHaveLength(1);
    }
  });
});

describe('HiveRpcKeys', () => {
  const answer = (name: string) => ({
    result: [
      {
        name,
        posting: {
          weight_threshold: 1,
          account_auths: [['some-app', 1]],
          key_auths: [[REAL_KEY, 1]],
        },
      },
    ],
  });
  const fakeFetch = (
    handler: (url: string, body: { params: [string[]] }) => unknown
  ) => {
    const calls: string[] = [];
    const f = (async (url: string, init: { body: string }) => {
      calls.push(url);
      const out = handler(url, JSON.parse(init.body));
      if (out instanceof Error) throw out;
      return { ok: true, status: 200, json: async () => out };
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  it('reads the posting keys and threshold, and ignores delegated accounts', async () => {
    const { f } = fakeFetch((_u, b) => answer(b.params[0][0]!));
    const auth = await new HiveRpcKeys({ fetch: f }).getPostingAuthority(
      'blocktrades'
    );
    expect(auth).toEqual({
      threshold: 1,
      keys: { [REAL_KEY]: 1 },
    });
  });
  it('reports a missing account as null', async () => {
    const { f } = fakeFetch(() => ({ result: [] }));
    expect(
      await new HiveRpcKeys({ fetch: f }).getPostingAuthority('nobody-here')
    ).toBeNull();
  });
  it('remembers an answer for a while, then asks again', async () => {
    let t = 0;
    const { f, calls } = fakeFetch((_u, b) => answer(b.params[0][0]!));
    const keys = new HiveRpcKeys({
      fetch: f,
      now: () => t,
      cacheMs: 1000,
      nodes: ['a'],
    });
    await keys.getPostingAuthority('bob');
    await keys.getPostingAuthority('bob');
    expect(calls).toHaveLength(1);
    t = 1500;
    await keys.getPostingAuthority('bob');
    expect(calls).toHaveLength(2);
  });
  it('falls through to the next node when one fails', async () => {
    const { f, calls } = fakeFetch((url, b) =>
      url === 'bad' ? new Error('down') : answer(b.params[0][0]!)
    );
    const auth = await new HiveRpcKeys({
      fetch: f,
      nodes: ['bad', 'good'],
    }).getPostingAuthority('bob');
    expect(auth).not.toBeNull();
    expect(calls).toEqual(['bad', 'good']);
  });
  it('throws when no node answers, instead of pretending the account is missing', async () => {
    const { f } = fakeFetch(() => new Error('down'));
    await expect(
      new HiveRpcKeys({ fetch: f, nodes: ['a', 'b'] }).getPostingAuthority(
        'bob'
      )
    ).rejects.toThrow(/no Hive node/);
  });
  it('treats an unexpected answer as a failure', async () => {
    const { f } = fakeFetch(() => ({ error: 'nope' }));
    await expect(
      new HiveRpcKeys({ fetch: f, nodes: ['a'] }).getPostingAuthority('bob')
    ).rejects.toThrow();
  });
});
