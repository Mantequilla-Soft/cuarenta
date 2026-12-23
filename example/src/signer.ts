import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/**
 * Signing for the example app only. A real app (Snapie) signs with Hive Keychain's
 * `requestSignBuffer`; this does the same thing in-process so the example can log in on its own.
 * The wire format is `hex([recovery + 31, r (32 bytes), s (32 bytes)])` over `sha256(challenge)`.
 */

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Decode(text: string): Uint8Array {
  let n = 0n;
  for (const ch of text) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error('That is not a private key (bad characters).');
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of text) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** A Hive private key in WIF ("5K..."). Throws a readable error if it is not one. */
export function keyFromWif(wif: string): Uint8Array {
  const raw = base58Decode(wif.trim());
  if (raw.length !== 37 || raw[0] !== 0x80)
    throw new Error('That is not a private key (it should start with 5).');
  const want = sha256(sha256(raw.subarray(0, 33))).subarray(0, 4);
  if (!want.every((b, i) => b === raw[33 + i]))
    throw new Error('That private key has a typo (checksum does not match).');
  return raw.subarray(1, 33);
}

/**
 * The public test key for any name, matching `devPrivateKey` in `server/src/dev.ts`. The server
 * accepts it only in dev mode on localhost.
 */
export function devKey(name: string): Uint8Array {
  let seed = sha256(utf8ToBytes(`cuarenta-dev-key:${name}`));
  while (!secp256k1.utils.isValidPrivateKey(seed)) seed = sha256(seed);
  return seed;
}

export function signChallenge(challenge: string, key: Uint8Array): string {
  const sig = secp256k1.sign(sha256(utf8ToBytes(challenge)), key, {
    lowS: true,
  });
  return bytesToHex(
    Uint8Array.from([sig.recovery + 31, ...sig.toCompactRawBytes()])
  );
}

export type KeySource =
  { kind: 'dev'; username: string } | { kind: 'posting'; wif: string };

/** The `sign` callback `CuarentaClient` wants. The key lives only in this closure. */
export function makeSigner(source: KeySource) {
  const key =
    source.kind === 'dev' ? devKey(source.username) : keyFromWif(source.wif);
  return async (challenge: string) => signChallenge(challenge, key);
}
