import { type Player, abortError } from './player';
import {
  type NewRoundOptions,
  type RoundState,
  applyMove,
  applySoplo,
  isSoplo,
  newRound,
  nextRound,
  other,
} from './round';
import { type SessionUpdate, toPlayerView } from './view';

export interface SessionOptions extends NewRoundOptions {
  /** Indexed by seat. */
  players: [Player, Player];
  /** Start from this position instead of a fresh deal (resuming a game, or tests). */
  initial?: RoundState;
  /**
   * Play a whole match: after each round that does not end the game, deal the next one (the
   * deal alternates) and carry the scores over, until someone reaches 40. Default false: `run`
   * returns after one round.
   */
  match?: boolean;
  /**
   * Called when a round has ended and the match goes on; the next round is dealt when the
   * promise resolves. Lets a UI show the round summary first. Default: deal at once.
   */
  betweenRounds?: (finished: RoundState, signal: AbortSignal) => Promise<void>;
}

export interface Session {
  readonly state: RoundState;
  readonly seq: number;
  /** The listener also gets the current state immediately (seq 0, a `deal` event). */
  subscribe(listener: (u: SessionUpdate) => void): () => void;
  /** Plays until the round (or, with `match`, the game) is over. Rejects with an AbortError if aborted. */
  run(): Promise<RoundState>;
  abort(): void;
}

/** The game loop: ask whoever's turn it is, apply the move, publish. No UI, no React. */
export function createSession(opts: SessionOptions): Session {
  const rng = opts.rng ?? Math.random;
  let state = opts.initial ?? openingRound(opts, rng);
  let seq = 0;
  const controller = new AbortController();
  const listeners = new Set<(u: SessionUpdate) => void>();
  let latest: SessionUpdate = { state, events: [{ type: 'deal' }], seq };

  const publish = (u: SessionUpdate) => {
    latest = u;
    listeners.forEach((l) => l(u));
  };

  return {
    get state() {
      return state;
    },
    get seq() {
      return seq;
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(latest);
      return () => listeners.delete(listener);
    },
    async run() {
      for (;;) {
        await playRound();
        if (!opts.match || state.phase !== 'roundOver') return state;
        await opts.betweenRounds?.(state, controller.signal);
        if (controller.signal.aborted) throw abortError();
        state = nextRound(state, rng);
        seq += 1;
        publish({ state, events: [{ type: 'deal' }], seq });
      }
    },
    abort() {
      controller.abort();
    },
  };

  async function playRound() {
    while (state.phase === 'playing') {
      if (controller.signal.aborted) throw abortError();
      const seat = state.current;
      const action = await opts.players[seat].choose(
        toPlayerView(state, seat),
        controller.signal
      );
      if (controller.signal.aborted) throw abortError();
      // A bad action throws IllegalMoveError. A soplo does not end the turn.
      const result = isSoplo(action)
        ? applySoplo(state)
        : applyMove(state, action);
      state = result.state;
      seq += 1;
      publish({ state, events: result.events, seq });
    }
  }
}

/** The first deal: unless told otherwise, who deals is random. */
function openingRound(opts: SessionOptions, rng: () => number): RoundState {
  const round = newRound({ ...opts, rng });
  if (opts.dealer !== undefined || opts.first !== undefined) return round;
  // Chosen after the shuffle, so a seeded deck is the same whoever deals.
  const dealer = rng() < 0.5 ? 0 : 1;
  return { ...round, dealer, current: other(dealer) };
}
