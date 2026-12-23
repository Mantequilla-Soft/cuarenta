import { describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { devPrivateKey } from '../../../server/src/dev';
import { recoverSigner } from '../../../server/src/hive';
import { devKey, keyFromWif, makeSigner, signChallenge } from '../signer';

describe('signer', () => {
  it('reads a WIF key (the well-known test vector)', () => {
    const key = keyFromWif(
      '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ'
    );
    expect(Buffer.from(key).toString('hex')).toBe(
      '0c28fca386c7a227600b2fe50b7cae11ec86d3bf1fbe471be89827e19d72aa1d'
    );
  });

  it('explains what is wrong with a bad key', () => {
    const good = '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ';
    expect(() => keyFromWif('')).toThrow(/this has 0/);
    expect(() => keyFromWif('hello world')).toThrow(/51 characters/);
    expect(() =>
      keyFromWif('STM8aEbzkAqxmZxucWD6iomEvXjmGHim4HgwdueTvhRDtZGiqPnTQ')
    ).toThrow(/public key/);
    expect(() => keyFromWif('P5' + 'a'.repeat(49))).toThrow(/master password/);
    expect(() => keyFromWif(good.slice(0, 50))).toThrow(/this has 50/);
    expect(() => keyFromWif('6' + good.slice(1))).toThrow(/starts with 5/);
    expect(() => keyFromWif('5' + '0'.repeat(50))).toThrow(/cannot have/);
    // one character changed: the checksum catches it
    expect(() => keyFromWif(good.replace('H', 'J'))).toThrow(/typo/);
  });

  it('accepts a key pasted with spaces, a line break or quotes', () => {
    const good = '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ';
    const want = Buffer.from(keyFromWif(good)).toString('hex');
    for (const messy of [
      `\u200B${good}`,
      `${good}\uFEFF`,
      ` ${good}\n`,
      `"${good}"`,
      `${good.slice(0, 20)} ${good.slice(20)}`,
    ])
      expect(Buffer.from(keyFromWif(messy)).toString('hex')).toBe(want);
  });

  it('signs in the format the server reads: hex of [recovery + 31, r, s] over sha256', () => {
    const key = devKey('alice');
    const sig = signChallenge('cuarenta-login:alice:1:abc', key);
    expect(sig).toMatch(/^[0-9a-f]{130}$/);
    const bytes = hexToBytes(sig);
    expect(bytes[0]).toBeGreaterThanOrEqual(31);
    expect(bytes[0]).toBeLessThanOrEqual(34);
    const recovered = secp256k1.Signature.fromCompact(bytes.subarray(1))
      .addRecoveryBit(bytes[0]! - 31)
      .recoverPublicKey(sha256(utf8ToBytes('cuarenta-login:alice:1:abc')));
    expect(recovered.toHex(true)).toBe(
      Buffer.from(secp256k1.getPublicKey(key, true)).toString('hex')
    );
  });

  it("the server's own checker recovers the same public key from our signature", () => {
    const challenge = 'cuarenta-login:alice:1700000000000:xyz';
    const sig = signChallenge(challenge, devKey('alice'));
    const expected = recoverSigner(
      challenge,
      // what the server would get from its own signer, as a reference for the key
      signChallenge(challenge, devPrivateKey('alice'))
    );
    expect(expected).not.toBeNull();
    expect(recoverSigner(challenge, sig)).toBe(expected);
  });

  it('the dev key is the one the server derives', () => {
    for (const n of ['alice', 'bob', 'some.name'])
      expect(Buffer.from(devKey(n))).toEqual(Buffer.from(devPrivateKey(n)));
  });

  it('makeSigner signs with a dev key or a posting key', async () => {
    const dev = makeSigner({ kind: 'dev', username: 'alice' });
    expect(await dev('c')).toBe(signChallenge('c', devKey('alice')));
    const wif = '5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ';
    const real = makeSigner({ kind: 'posting', wif });
    expect(await real('c')).toBe(signChallenge('c', keyFromWif(wif)));
    expect(() => makeSigner({ kind: 'posting', wif: 'nope' })).toThrow();
  });
});
