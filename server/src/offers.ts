import { DatabaseSync } from 'node:sqlite';

/**
 * Something a player has put on the table while they wait for an opponent:
 * - `seek`: "match me with anyone" (random matchmaking)
 * - `challenge`: "play me", addressed to one Hive account (`to`)
 * - `code`: a private code; whoever types it gets the game
 */
export interface Offer {
  id: string;
  kind: 'seek' | 'challenge' | 'code';
  /** Who made the offer (lowercase Hive account). */
  from: string;
  /** Challenges only: who it is addressed to. */
  to: string | null;
  /** Codes only: the code, upper case. */
  code: string | null;
  createdAt: number;
  expiresAt: number;
}

/** Where offers live. Synchronous like `GameStore`: a lookup and its delete cannot be interleaved. */
export interface OfferStore {
  insert(offer: Offer): void;
  get(id: string): Offer | undefined;
  delete(id: string): void;
  /** Offers the account made or received, expired ones included. */
  listByAccount(account: string): Offer[];
  /** The oldest unexpired seek not made by `account`. */
  oldestSeek(account: string, now: number): Offer | undefined;
  /** The unexpired code offer, if any. */
  findCode(code: string, now: number): Offer | undefined;
  /** Remove expired offers; returns how many went. */
  deleteExpired(now: number): number;
}

export class MemoryOfferStore implements OfferStore {
  private offers = new Map<string, Offer>();
  insert(o: Offer) {
    this.offers.set(o.id, { ...o });
  }
  get(id: string) {
    const o = this.offers.get(id);
    return o && { ...o };
  }
  delete(id: string) {
    this.offers.delete(id);
  }
  listByAccount(account: string) {
    return [...this.offers.values()]
      .filter((o) => o.from === account || o.to === account)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((o) => ({ ...o }));
  }
  oldestSeek(account: string, now: number) {
    const found = [...this.offers.values()]
      .filter(
        (o) => o.kind === 'seek' && o.from !== account && o.expiresAt > now
      )
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    return found && { ...found };
  }
  findCode(code: string, now: number) {
    const found = [...this.offers.values()].find(
      (o) => o.kind === 'code' && o.code === code && o.expiresAt > now
    );
    return found && { ...found };
  }
  deleteExpired(now: number) {
    let n = 0;
    for (const [id, o] of this.offers)
      if (o.expiresAt <= now) {
        this.offers.delete(id);
        n += 1;
      }
    return n;
  }
}

interface Row {
  id: string;
  kind: Offer['kind'];
  from_account: string;
  to_account: string | null;
  code: string | null;
  created_at: number;
  expires_at: number;
}

const fromRow = (r: Row): Offer => ({
  id: r.id,
  kind: r.kind,
  from: r.from_account,
  to: r.to_account,
  code: r.code,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

export class SqliteOfferStore implements OfferStore {
  private db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    // WAL lets a backup read while a move is written; a second writer waits its turn.
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS offers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        from_account TEXT NOT NULL,
        to_account TEXT,
        code TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS offers_from ON offers (from_account);
      CREATE INDEX IF NOT EXISTS offers_to ON offers (to_account);
      CREATE INDEX IF NOT EXISTS offers_seek ON offers (kind, created_at);
    `);
  }

  insert(o: Offer) {
    this.db
      .prepare(
        'INSERT INTO offers (id, kind, from_account, to_account, code, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(o.id, o.kind, o.from, o.to, o.code, o.createdAt, o.expiresAt);
  }

  get(id: string) {
    const row = this.db.prepare('SELECT * FROM offers WHERE id = ?').get(id) as
      Row | undefined;
    return row && fromRow(row);
  }

  delete(id: string) {
    this.db.prepare('DELETE FROM offers WHERE id = ?').run(id);
  }

  listByAccount(account: string) {
    const rows = this.db
      .prepare(
        'SELECT * FROM offers WHERE from_account = ? OR to_account = ? ORDER BY created_at'
      )
      .all(account, account) as unknown as Row[];
    return rows.map(fromRow);
  }

  oldestSeek(account: string, now: number) {
    const row = this.db
      .prepare(
        "SELECT * FROM offers WHERE kind = 'seek' AND from_account != ? AND expires_at > ? ORDER BY created_at LIMIT 1"
      )
      .get(account, now) as Row | undefined;
    return row && fromRow(row);
  }

  findCode(code: string, now: number) {
    const row = this.db
      .prepare(
        "SELECT * FROM offers WHERE kind = 'code' AND code = ? AND expires_at > ?"
      )
      .get(code, now) as Row | undefined;
    return row && fromRow(row);
  }

  deleteExpired(now: number) {
    const r = this.db
      .prepare('DELETE FROM offers WHERE expires_at <= ?')
      .run(now);
    return Number(r.changes);
  }

  close() {
    this.db.close();
  }
}
