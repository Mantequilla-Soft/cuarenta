import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Player,
  type RoundState,
  type Snapshot,
  createComputerPlayer,
  createHumanPlayer,
  createSession,
  abortError,
  isAbortError,
  mulberry32,
  moveFromIds,
  toSnapshot,
} from './game';
import type { RendererEvent } from './renderer';

export interface UseGameOptions {
  /** Seed for a reproducible deal. Random if omitted. */
  seed?: number;
  /** The opponent in seat 1. Default: a computer player. */
  opponent?: Player;
  /** Thinking time for the default computer opponent. */
  opponentDelayMs?: number;
}

/**
 * Wires a Session to a renderer. The human sits in seat 0. The hook only translates:
 * session updates → snapshots, renderer `play` events → the human player. Play starts when the
 * renderer reports `ready`, so an opponent who goes first does not move before the deal is seen.
 */
export function useGame(options: UseGameOptions = {}) {
  const { seed, opponent, opponentDelayMs = 700 } = options;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<RoundState | null>(null);
  /** A round has ended and the next is dealt when `nextRound` is called. */
  const [betweenRounds, setBetweenRounds] = useState(false);
  const proceed = useRef<(() => void) | null>(null);
  const humanRef = useRef(createHumanPlayer());
  const latest = useRef<Snapshot | null>(null);
  const ready = useRef(false);
  const begin = useRef<(() => void) | null>(null);

  useEffect(() => {
    const human = createHumanPlayer();
    humanRef.current = human;
    const rng = seed === undefined ? Math.random : mulberry32(seed + round);
    const session = createSession({
      players: [
        human,
        opponent ?? createComputerPlayer({ rng, delayMs: opponentDelayMs }),
      ],
      rng,
      match: true,
      betweenRounds: (_finished, signal) =>
        new Promise<void>((resolve, reject) => {
          const done = () => {
            proceed.current = null;
            setBetweenRounds(false);
            resolve();
          };
          proceed.current = done;
          setBetweenRounds(true);
          signal.addEventListener('abort', () => reject(abortError()), {
            once: true,
          });
        }),
    });
    setResult(null);
    setBetweenRounds(false);
    const unsubscribe = session.subscribe((u) => {
      latest.current = toSnapshot(u, 0);
      setSnapshot(latest.current);
    });
    begin.current = () => {
      begin.current = null;
      session.run().then(setResult, (e) => {
        if (!isAbortError(e)) throw e;
      });
    };
    if (ready.current) begin.current();
    return () => {
      begin.current = null;
      unsubscribe();
      session.abort();
    };
  }, [seed, opponent, opponentDelayMs, round]);

  const onGameEvent = useCallback((e: RendererEvent) => {
    if (e.type === 'ready') {
      ready.current = true;
      begin.current?.();
      return;
    }
    if (e.type !== 'play' && e.type !== 'soplo' && e.type !== 'ronda') return;
    let accepted = false;
    try {
      accepted = humanRef.current.submit(
        e.type === 'soplo'
          ? { soplo: true }
          : e.type === 'ronda'
            ? { ronda: true }
            : moveFromIds(e)
      );
    } catch {
      accepted = false; // malformed ids
    }
    if (!accepted && latest.current) {
      // Re-sync: same state, no events, new identity so the renderer puts the card back.
      setSnapshot({ ...latest.current, events: [] });
    }
  }, []);

  /** Start a brand new match. */
  const restart = useCallback(() => setRound((r) => r + 1), []);
  /** Deal the next round of the match (after a round ended and nobody has 40 yet). */
  const nextRound = useCallback(() => proceed.current?.(), []);

  return { snapshot, onGameEvent, restart, nextRound, betweenRounds, result };
}
