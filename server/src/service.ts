import { randomBytes, randomInt } from 'node:crypto';
import {
  type Seat,
  type Side,
  type Snapshot,
  IllegalMoveError,
  toSnapshot,
} from '../../src/game';
import { Match, type WireAction, toAction } from './match';
import type { EndReason, GameRecord, GameStore } from './store';

export type ErrorCode =
  | 'not_found'
  | 'not_a_player'
  | 'not_your_turn'
  | 'game_over'
  | 'illegal_move'
  | 'bad_action'
  | 'same_player'
  | 'limit_reached'
  | 'rate_limited';

export class ServiceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message?: string
  ) {
    super(message ?? code);
  }
}

export interface ServiceOptions {
  store: GameStore;
  /** Time each move may take before the player to move forfeits. Default 48 hours. */
  turnMs?: number;
  now?: () => number;
  /** A float in [0, 1): the source of secret seeds and the first dealer. Default: crypto. */
  random?: () => number;
  newId?: () => string;
}

/** What one player is allowed to know about a game. */
export interface GameView {
  id: string;
  /** The other player's Hive account. */
  opponent: string;
  status: 'active' | 'finished';
  winner: Side | null;
  endReason: EndReason | null;
  yourTurn: boolean;
  /** When the player to move forfeits; null once finished. */
  deadline: number | null;
  updatedAt: number;
  /** The newest position, from this player's seat. */
  snapshot: Snapshot;
}

export interface GameUpdates {
  /** Snapshots after `afterSeq`, oldest first, so a client can animate what it missed. */
  snapshots: Snapshot[];
  game: GameView;
}

const HOUR = 3_600_000;
const cryptoFloat = () => randomInt(0, 2 ** 31) / 2 ** 31;

export const normalizeAccount = (a: string) =>
  a.trim().toLowerCase().replace(/^@/, '');

/**
 * The rules of the game as a service: who may do what, when. No network, no auth (the caller
 * has already proven who the account is). The record is the only thing persisted; the position
 * is rebuilt from it, so a restart loses nothing.
 */
export class GameService {
  private store: GameStore;
  private turnMs: number;
  private now: () => number;
  private random: () => number;
  private newId: () => string;
  private cache = new Map<string, Match>();
  private watchers = new Map<string, Set<() => void>>();

  constructor(opts: ServiceOptions) {
    this.store = opts.store;
    this.turnMs = opts.turnMs ?? 48 * HOUR;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? cryptoFloat;
    this.newId = opts.newId ?? (() => randomBytes(9).toString('base64url'));
  }

  createGame(a: string, b: string): GameView {
    const players: [string, string] = [
      normalizeAccount(a),
      normalizeAccount(b),
    ];
    if (players[0] === players[1]) throw new ServiceError('same_player');
    const now = this.now();
    // Who sits in seat 0 and who deals first are both chosen at random.
    const swap = this.random() < 0.5;
    const record: GameRecord = {
      id: this.newId(),
      players: swap ? [players[1], players[0]] : players,
      seed: Math.floor(this.random() * 2 ** 32),
      dealer: this.random() < 0.5 ? 0 : 1,
      actions: [],
      status: 'active',
      winner: null,
      endReason: null,
      createdAt: now,
      updatedAt: now,
      deadline: now + this.turnMs,
    };
    this.store.insert(record);
    return this.view(record, players[0]);
  }

  get(id: string, account: string): GameView {
    const { record } = this.load(id);
    this.seatOf(record, account);
    return this.view(record, normalizeAccount(account));
  }

  /** Everything the player has not seen yet: the snapshots after `afterSeq`. */
  updates(id: string, account: string, afterSeq?: number): GameUpdates {
    const { record, match } = this.load(id);
    const seat = this.seatOf(record, account);
    const snapshots = match.updates
      .filter((u) =>
        afterSeq === undefined ? u === match.latest : u.seq > afterSeq
      )
      .map((u) => toSnapshot(u, seat));
    return { snapshots, game: this.view(record, normalizeAccount(account)) };
  }

  /** Calls `onChange` after every change to the game, until the returned function is called. */
  watch(id: string, account: string, onChange: () => void): () => void {
    const { record } = this.load(id);
    this.seatOf(record, account);
    const watchers = this.watchers.get(id) ?? new Set();
    this.watchers.set(id, watchers);
    watchers.add(onChange);
    return () => {
      watchers.delete(onChange);
      if (watchers.size === 0 && this.watchers.get(id) === watchers)
        this.watchers.delete(id);
    };
  }

  submit(id: string, account: string, action: WireAction): GameView {
    const { record, match } = this.load(id);
    const seat = this.seatOf(record, account);
    if (record.status !== 'active') throw new ServiceError('game_over');
    if (match.toMove !== seat) throw new ServiceError('not_your_turn');

    let parsed;
    try {
      parsed = toAction(action);
    } catch {
      throw new ServiceError('bad_action', 'unknown card');
    }
    try {
      match.apply(seat, parsed);
    } catch (e) {
      // apply() changes nothing when it throws, so the cache stays valid.
      if (e instanceof IllegalMoveError)
        throw new ServiceError('illegal_move', e.message);
      throw e;
    }

    const now = this.now();
    record.actions.push({ seat, action, at: now });
    record.updatedAt = now;
    if (match.state.phase === 'gameOver') {
      this.finish(record, match.winner, 'score', now);
    } else {
      record.deadline = now + this.turnMs;
    }
    this.save(record);
    return this.view(record, normalizeAccount(account));
  }

  resign(id: string, account: string): GameView {
    const { record } = this.load(id);
    const seat = this.seatOf(record, account);
    if (record.status !== 'active') throw new ServiceError('game_over');
    this.finish(record, seat === 0 ? 1 : 0, 'resign', this.now());
    this.save(record);
    return this.view(record, normalizeAccount(account));
  }

  /** Forfeit every game whose player to move ran out of time. Returns how many ended. */
  sweepTimeouts(): number {
    const now = this.now();
    let n = 0;
    for (const record of this.store.listOverdue(now)) {
      const { match } = this.load(record.id);
      const loser = match.toMove;
      if (loser === null) continue;
      this.finish(record, loser === 0 ? 1 : 0, 'timeout', now);
      this.save(record);
      n += 1;
    }
    return n;
  }

  /** The player's games: the ones waiting for them first, finished games last. */
  list(account: string): GameView[] {
    const me = normalizeAccount(account);
    const views = this.store.listByPlayer(me).map((r) => this.view(r, me));
    // Waiting for you first, then games waiting for the opponent, then finished ones.
    const rank = (g: GameView) =>
      g.status === 'finished' ? 2 : g.yourTurn ? 0 : 1;
    return views.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  }

  // ---- internals ----

  /** Store a change, then tell whoever is watching the game. */
  private save(record: GameRecord) {
    this.store.update(record);
    for (const tell of [...(this.watchers.get(record.id) ?? [])]) tell();
  }

  private finish(
    record: GameRecord,
    winner: Seat | null,
    reason: EndReason,
    now: number
  ) {
    record.status = 'finished';
    record.winner = winner;
    record.endReason = reason;
    record.deadline = null;
    record.updatedAt = now;
  }

  private seatOf(record: GameRecord, account: string): Seat {
    const seat = record.players.indexOf(normalizeAccount(account));
    if (seat === -1) throw new ServiceError('not_a_player');
    return seat as Seat;
  }

  /** The record plus its position, rebuilt (and cached) when the stored actions moved on. */
  private load(id: string): { record: GameRecord; match: Match } {
    const record = this.store.get(id);
    if (!record) throw new ServiceError('not_found');
    let match = this.cache.get(id);
    if (!match || match.applied !== record.actions.length) {
      match = Match.replay(record);
      this.cache.set(id, match);
    }
    return { record, match };
  }

  private view(record: GameRecord, account: string): GameView {
    const { match } = this.load(record.id);
    const seat = record.players.indexOf(account) as Seat;
    const opponentSeat: Seat = seat === 0 ? 1 : 0;
    const side = (s: Seat | null): Side | null =>
      s === null ? null : s === seat ? 'me' : 'opp';
    return {
      id: record.id,
      opponent: record.players[opponentSeat],
      status: record.status,
      winner: side(record.winner),
      endReason: record.endReason,
      yourTurn: record.status === 'active' && match.toMove === seat,
      deadline: record.deadline,
      updatedAt: record.updatedAt,
      snapshot: toSnapshot(match.latest, seat),
    };
  }
}
