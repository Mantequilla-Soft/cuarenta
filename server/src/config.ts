import { randomBytes } from 'node:crypto';

export interface Config {
  port: number;
  host: string;
  /** SQLite file, created if missing. */
  dbPath: string;
  jwtSecret: string;
  /** Hive API nodes; undefined means the built-in list. */
  hiveNodes: string[] | undefined;
  /** Time a player has for each move before they forfeit. */
  turnMs: number;
  /** Local testing: made-up Hive accounts and a route to create games. Never for production. */
  dev: boolean;
  trustProxy: boolean;
  /** Said once at start-up, for things the operator should know. */
  notes: string[];
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const int = (
  raw: string | undefined,
  fallback: number,
  name: string
): number => {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(`${name} must be a positive number`);
  return n;
};

/**
 * Everything comes from environment variables:
 *
 *   CUARENTA_JWT_SECRET  at least 32 characters (required, except in dev)
 *   CUARENTA_PORT        default 3000
 *   CUARENTA_HOST        default 127.0.0.1
 *   CUARENTA_DB          default ./data/cuarenta.db
 *   CUARENTA_HIVE_NODES  comma-separated Hive API URLs
 *   CUARENTA_TURN_HOURS  default 48
 *   CUARENTA_TRUST_PROXY 1 when behind a reverse proxy you control
 *   CUARENTA_DEV         1 for local testing (see below)
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env
): Config {
  const dev = env.CUARENTA_DEV === '1';
  const host = env.CUARENTA_HOST ?? '127.0.0.1';
  const notes: string[] = [];

  if (dev) {
    // Dev mode accepts any account with a key anyone can compute, and lets anyone start games.
    if (env.NODE_ENV === 'production')
      throw new Error('CUARENTA_DEV must not be set in production');
    if (!LOOPBACK.has(host))
      throw new Error(
        'CUARENTA_DEV only runs on localhost (CUARENTA_HOST is not loopback)'
      );
    notes.push(
      'DEV MODE: any account name can log in with a public test key. Not for the internet.'
    );
  }

  let jwtSecret = env.CUARENTA_JWT_SECRET;
  if (!jwtSecret) {
    if (!dev)
      throw new Error(
        'CUARENTA_JWT_SECRET is required (at least 32 random characters)'
      );
    jwtSecret = randomBytes(32).toString('hex');
    notes.push(
      'No CUARENTA_JWT_SECRET: using a random one, so tokens stop working when the server restarts.'
    );
  }
  if (jwtSecret.length < 32)
    throw new Error('CUARENTA_JWT_SECRET must be at least 32 characters');

  const nodes = env.CUARENTA_HIVE_NODES?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    port: int(env.CUARENTA_PORT, 3000, 'CUARENTA_PORT'),
    host,
    dbPath: env.CUARENTA_DB ?? './data/cuarenta.db',
    jwtSecret,
    hiveNodes: nodes && nodes.length > 0 ? nodes : undefined,
    turnMs: int(env.CUARENTA_TURN_HOURS, 48, 'CUARENTA_TURN_HOURS') * 3_600_000,
    dev,
    trustProxy: env.CUARENTA_TRUST_PROXY === '1',
    notes,
  };
}
