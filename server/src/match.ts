import {
  type Action,
  type Seat,
  type SessionUpdate,
  IllegalMoveError,
  applyMove,
  applySoplo,
  isSoplo,
  mulberry32,
  moveFromIds,
  newRound,
  nextRound,
  other,
  type MoveIds,
} from '../../src/game';

/** What a client sends: ids only, so it is plain JSON. */
export type WireAction = { soplo: true } | MoveIds;

export interface StoredAction {
  seat: Seat;
  action: WireAction;
  /** Epoch milliseconds. */
  at: number;
}

/** Everything needed to rebuild a game exactly: the secret seed, the deal and the actions. */
export interface MatchSetup {
  seed: number;
  /** Seat that deals the first round; the other seat moves first. */
  dealer: Seat;
  actions: readonly StoredAction[];
}

/** Each round has its own shuffle, derived from the secret seed. */
export function roundRng(seed: number, round: number): () => number {
  return mulberry32((seed ^ Math.imul(round, 0x9e3779b1)) >>> 0);
}

export function toAction(a: WireAction): Action {
  if ('soplo' in a) return { soplo: true };
  return moveFromIds(a);
}

/**
 * One game, replayed from its record. Mirrors the session loop (same updates, same seq
 * numbers, the next round dealt as soon as one ends) but without a UI pause, so the whole
 * game is a pure function of the seed and the actions.
 */
export class Match {
  /** Every published update, in order; `updates[i].seq === i`. */
  readonly updates: SessionUpdate[];
  applied = 0;

  constructor(
    readonly seed: number,
    readonly dealer: Seat
  ) {
    const state = newRound({ rng: roundRng(seed, 1), dealer });
    this.updates = [{ state, events: [{ type: 'deal' }], seq: 0 }];
  }

  static replay(setup: MatchSetup): Match {
    const m = new Match(setup.seed, setup.dealer);
    for (const a of setup.actions) m.apply(a.seat, toAction(a.action));
    return m;
  }

  get latest(): SessionUpdate {
    return this.updates[this.updates.length - 1]!;
  }

  get state() {
    return this.latest.state;
  }

  /** Throws IllegalMoveError for a move the rules refuse, or one out of turn. */
  apply(seat: Seat, action: Action): void {
    const state = this.state;
    if (state.phase !== 'playing')
      throw new IllegalMoveError('the game is over');
    if (state.current !== seat) throw new IllegalMoveError('not your turn');
    const result = isSoplo(action)
      ? applySoplo(state)
      : applyMove(state, action);
    this.push(result.state, result.events);
    this.applied += 1;
    if (result.state.phase === 'roundOver') {
      const next = nextRound(
        result.state,
        roundRng(this.seed, result.state.round + 1)
      );
      this.push(next, [{ type: 'deal' }]);
    }
  }

  private push(state: SessionUpdate['state'], events: SessionUpdate['events']) {
    this.updates.push({ state, events, seq: this.updates.length });
  }

  /** Who is to move, or null when the game has ended. */
  get toMove(): Seat | null {
    return this.state.phase === 'playing' ? this.state.current : null;
  }

  get winner(): Seat | null {
    return this.state.winner;
  }
}

export { other };
