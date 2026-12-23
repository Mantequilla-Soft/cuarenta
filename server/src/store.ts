import { DatabaseSync } from 'node:sqlite';
import type { Seat } from '../../src/game';
import type { StoredAction } from './match';

export type EndReason = 'score' | 'resign' | 'timeout';

export interface GameRecord {
  id: string;
  /** Hive account names (lowercase), indexed by seat. */
  players: [string, string];
  /** Secret: never sent to a client. */
  seed: number;
  dealer: Seat;
  actions: StoredAction[];
  status: 'active' | 'finished';
  winner: Seat | null;
  endReason: EndReason | null;
  createdAt: number;
  updatedAt: number;
  /** When the player to move forfeits; null once finished. */
  deadline: number | null;
}

/** Where games live between requests. Synchronous: SQLite is, and games are small. */
export interface GameStore {
  insert(record: GameRecord): void;
  update(record: GameRecord): void;
  get(id: string): GameRecord | undefined;
  /** Newest first. */
  listByPlayer(account: string): GameRecord[];
  /** Active games whose deadline has passed. */
  listOverdue(now: number): GameRecord[];
}

export class MemoryStore implements GameStore {
  private games = new Map<string, GameRecord>();
  insert(r: GameRecord) {
    this.games.set(r.id, structuredClone(r));
  }
  update(r: GameRecord) {
    this.games.set(r.id, structuredClone(r));
  }
  get(id: string) {
    const r = this.games.get(id);
    return r && structuredClone(r);
  }
  listByPlayer(account: string) {
    return [...this.games.values()]
      .filter((g) => g.players.includes(account))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((g) => structuredClone(g));
  }
  listOverdue(now: number) {
    return [...this.games.values()]
      .filter(
        (g) => g.status === 'active' && g.deadline !== null && g.deadline <= now
      )
      .map((g) => structuredClone(g));
  }
}

/** One SQLite file (or ':memory:'): the record as JSON plus the columns we search by. */
export class SqliteStore implements GameStore {
  private db: DatabaseSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    // WAL lets a backup read while a move is written; a second writer waits its turn.
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        p0 TEXT NOT NULL,
        p1 TEXT NOT NULL,
        status TEXT NOT NULL,
        deadline INTEGER,
        updated_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS games_p0 ON games (p0, updated_at);
      CREATE INDEX IF NOT EXISTS games_p1 ON games (p1, updated_at);
      CREATE INDEX IF NOT EXISTS games_due ON games (status, deadline);
    `);
  }

  insert(r: GameRecord) {
    this.db
      .prepare(
        'INSERT INTO games (id, p0, p1, status, deadline, updated_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        r.id,
        r.players[0],
        r.players[1],
        r.status,
        r.deadline,
        r.updatedAt,
        JSON.stringify(r)
      );
  }

  update(r: GameRecord) {
    this.db
      .prepare(
        'UPDATE games SET status = ?, deadline = ?, updated_at = ?, data = ? WHERE id = ?'
      )
      .run(r.status, r.deadline, r.updatedAt, JSON.stringify(r), r.id);
  }

  get(id: string) {
    const row = this.db
      .prepare('SELECT data FROM games WHERE id = ?')
      .get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as GameRecord) : undefined;
  }

  listByPlayer(account: string) {
    const rows = this.db
      .prepare(
        'SELECT data FROM games WHERE p0 = ? OR p1 = ? ORDER BY updated_at DESC'
      )
      .all(account, account) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as GameRecord);
  }

  listOverdue(now: number) {
    const rows = this.db
      .prepare(
        "SELECT data FROM games WHERE status = 'active' AND deadline IS NOT NULL AND deadline <= ?"
      )
      .all(now) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as GameRecord);
  }

  close() {
    this.db.close();
  }
}
