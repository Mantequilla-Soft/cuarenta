import { type Card, sameCard } from './cards';
import {
  type Action,
  type Move,
  HARD_SCORE,
  isRonda,
  isSoplo,
  previewCapture,
  sameMove,
} from './round';
import type { PlayerView } from './view';

/**
 * A Player decides moves from what it is allowed to see. The game loop does not
 * know or care whether the decision comes from a person, an algorithm or the network.
 */
export interface Player {
  /** A card to play, or a soplo or ronda claim (after which the player is asked again). */
  choose(view: PlayerView, signal: AbortSignal): Promise<Action>;
}

export function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}
export const isAbortError = (e: unknown): boolean =>
  e instanceof Error && e.name === 'AbortError';

// ---------------------------------------------------------------------------
// Human: resolved from outside (the UI calls submit when a renderer emits `play`).
// ---------------------------------------------------------------------------

export interface HumanPlayer extends Player {
  readonly waiting: boolean;
  /** Returns false (and keeps waiting) if nothing is pending or the action is not legal. */
  submit(action: Action): boolean;
}

export function createHumanPlayer(): HumanPlayer {
  let pending: { view: PlayerView; resolve: (a: Action) => void } | null = null;
  return {
    get waiting() {
      return pending !== null;
    },
    choose(view, signal) {
      if (pending)
        return Promise.reject(new Error('already waiting for a move'));
      return new Promise<Action>((resolve, reject) => {
        if (signal.aborted) return reject(abortError());
        const onAbort = () => {
          pending = null;
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending = {
          view,
          resolve: (m) => {
            signal.removeEventListener('abort', onAbort);
            pending = null;
            resolve(m);
          },
        };
      });
    },
    submit(action) {
      if (!pending) return false;
      if (isSoplo(action)) {
        if (pending.view.soplo.length === 0) return false;
      } else if (isRonda(action)) {
        if (!pending.view.ronda) return false;
      } else if (!pending.view.legalMoves.some((m) => sameMove(m, action))) {
        return false;
      }
      pending.resolve(action);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// Computer
// ---------------------------------------------------------------------------

export type Strategy = (view: PlayerView, rng: () => number) => Move;

const pick = <T>(items: T[], rng: () => number): T =>
  items[Math.floor(rng() * items.length)]!;

export const randomStrategy: Strategy = (view, rng) =>
  pick(view.legalMoves, rng);

/** Prefers the move that takes the most cards, with bonuses for a caída or a clean sweep. */
export const greedyStrategy: Strategy = (view, rng) => {
  const last = view.lastPlay;
  const score = (m: Move): number => {
    const taken = previewCapture(view.table, m);
    if (taken.length === 0) return 0;
    let s = taken.length * 10;
    if (taken.length === view.table.length) s += 15; // limpia
    const caida =
      !m.take &&
      last !== null &&
      last.by === 'opp' &&
      last.dropped &&
      taken.some((c: Card) => sameCard(c, last.card));
    if (caida) s += 15;
    return s;
  };
  const scored = view.legalMoves.map((m) => ({ m, s: score(m) }));
  const best = Math.max(...scored.map((x) => x.s));
  return pick(
    scored.filter((x) => x.s === best).map((x) => x.m),
    rng
  );
};

export interface ComputerOptions {
  rng?: () => number;
  /** Artificial "thinking" time, so replies do not land mid-animation. Default 0. */
  delayMs?: number;
  strategy?: Strategy;
}

export function createComputerPlayer(opts: ComputerOptions = {}): Player {
  const rng = opts.rng ?? Math.random;
  const strategy = opts.strategy ?? greedyStrategy;
  const delayMs = opts.delayMs ?? 0;
  return {
    async choose(view, signal) {
      if (signal.aborted) throw abortError();
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, delayMs);
          const onAbort = () => {
            clearTimeout(t);
            reject(abortError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      // A soplo is free, so the computer always claims one when it is offered.
      if (view.soplo.length > 0) return { soplo: true };
      // A ronda is worth 2, except on 38 where it scores nothing and only gives the rank away.
      if (view.ronda && view.scores.me !== HARD_SCORE) return { ronda: true };
      return strategy(view, rng);
    },
  };
}
