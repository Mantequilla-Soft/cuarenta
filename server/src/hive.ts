import { createHash } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out;
}

export function base58Decode(text: string): Uint8Array {
  let n = 0n;
  for (const ch of text) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error('not base58');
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

const sha256 = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest();
const ripemd160 = (data: Uint8Array) =>
  createHash('ripemd160').update(data).digest();

/** A compressed secp256k1 public key in Hive's text form: "STM" + base58(key + checksum). */
export function publicKeyToString(compressed: Uint8Array): string {
  const checksum = ripemd160(compressed).subarray(0, 4);
  return 'STM' + base58Encode(Uint8Array.from([...compressed, ...checksum]));
}

/** The compressed key inside a "STM..." string, or throws if the checksum does not match. */
export function publicKeyFromString(text: string): Uint8Array {
  if (!text.startsWith('STM')) throw new Error('not a Hive public key');
  const raw = base58Decode(text.slice(3));
  if (raw.length !== 37) throw new Error('bad key length');
  const key = raw.subarray(0, 33);
  const checksum = raw.subarray(33);
  const want = ripemd160(key).subarray(0, 4);
  if (!want.every((b, i) => b === checksum[i]))
    throw new Error('bad key checksum');
  return key;
}

/** The private key bytes inside a WIF string (what Snapie stores), checking its checksum. */
export function privateKeyFromWif(wif: string): Uint8Array {
  const raw = base58Decode(wif);
  if (raw.length !== 37 || raw[0] !== 0x80) throw new Error('not a WIF key');
  const body = raw.subarray(0, 33);
  const want = sha256(sha256(body)).subarray(0, 4);
  if (!want.every((b, i) => b === raw[33 + i]))
    throw new Error('bad WIF checksum');
  return raw.subarray(1, 33);
}

/**
 * Recover the public key that signed `message`.
 * `signature` is hex of 65 bytes, [recovery + 31, r (32), s (32)]: what Hive Keychain's
 * requestSignBuffer returns and what Snapie's app produces. The signed hash is sha256(message).
 * Returns the "STM..." string, or null if the signature is malformed.
 */
export function recoverSigner(
  message: string,
  signature: string
): string | null {
  if (!/^[0-9a-fA-F]{130}$/.test(signature)) return null;
  const bytes = Buffer.from(signature, 'hex');
  const header = bytes[0]!;
  if (header < 31 || header > 34) return null; // compressed-key signatures only
  try {
    const sig = secp256k1.Signature.fromCompact(
      bytes.subarray(1)
    ).addRecoveryBit(header - 31);
    const point = sig.recoverPublicKey(sha256(message));
    return publicKeyToString(point.toRawBytes(true));
  } catch {
    return null;
  }
}

/** Sign like the app does (for tests and tools). Same wire format as recoverSigner reads. */
export function signMessage(message: string, privateKey: Uint8Array): string {
  const sig = secp256k1.sign(sha256(message), privateKey, { lowS: true });
  return Buffer.concat([
    Buffer.from([sig.recovery + 31]),
    Buffer.from(sig.toCompactRawBytes()),
  ]).toString('hex');
}

export function publicKeyOf(privateKey: Uint8Array): string {
  return publicKeyToString(secp256k1.getPublicKey(privateKey, true));
}

/** Who may sign for an account's posting authority: public keys and their weights. */
export interface PostingAuthority {
  threshold: number;
  keys: Record<string, number>;
}

/** Where the server learns an account's posting keys. */
export interface KeyResolver {
  /** null when the account does not exist. */
  getPostingAuthority(username: string): Promise<PostingAuthority | null>;
}

export interface HiveRpcOptions {
  /** Hive API nodes, tried in order. */
  nodes?: string[];
  fetch?: typeof fetch;
  now?: () => number;
  /** How long a result is reused. Default 5 minutes. */
  cacheMs?: number;
  timeoutMs?: number;
}

export const DEFAULT_HIVE_NODES = [
  'https://api.hive.blog',
  'https://api.deathwing.me',
  'https://anyx.io',
];

/** Reads posting keys straight from a Hive node (`condenser_api.get_accounts`), with a small cache. */
export class HiveRpcKeys implements KeyResolver {
  private nodes: string[];
  private doFetch: typeof fetch;
  private now: () => number;
  private cacheMs: number;
  private timeoutMs: number;
  private cache = new Map<
    string,
    { at: number; value: PostingAuthority | null }
  >();

  constructor(opts: HiveRpcOptions = {}) {
    this.nodes = opts.nodes ?? DEFAULT_HIVE_NODES;
    this.doFetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.cacheMs = opts.cacheMs ?? 5 * 60_000;
    this.timeoutMs = opts.timeoutMs ?? 8_000;
  }

  async getPostingAuthority(
    username: string
  ): Promise<PostingAuthority | null> {
    const hit = this.cache.get(username);
    if (hit && this.now() - hit.at < this.cacheMs) return hit.value;

    let lastError: unknown;
    for (const node of this.nodes) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), this.timeoutMs);
      try {
        const res = await this.doFetch(node, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            method: 'condenser_api.get_accounts',
            params: [[username]],
            id: 1,
          }),
          signal: abort.signal,
        });
        if (!res.ok) throw new Error(`node answered ${res.status}`);
        const data = (await res.json()) as {
          result?: {
            name: string;
            posting: {
              weight_threshold: number;
              key_auths: [string, number][];
            };
          }[];
        };
        if (!Array.isArray(data.result)) throw new Error('unexpected answer');
        const account = data.result.find((a) => a.name === username);
        const value: PostingAuthority | null = account
          ? {
              threshold: account.posting.weight_threshold,
              // Only keys count. Accounts a user has delegated posting to (account_auths) could
              // be honoured too, but a login should come from a key the player holds.
              keys: Object.fromEntries(account.posting.key_auths),
            }
          : null;
        this.cache.set(username, { at: this.now(), value });
        return value;
      } catch (e) {
        lastError = e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(
      `no Hive node answered: ${lastError instanceof Error ? lastError.message : lastError}`
    );
  }
}
