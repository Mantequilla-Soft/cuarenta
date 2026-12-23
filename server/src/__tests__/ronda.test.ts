import { describe, expect, it } from '@jest/globals';
import { type Seat, canRonda, toSnapshot } from '../../../src/game';
import { Match } from '../match';
import { parseAction } from '../routes';
import { GameService, ServiceError } from '../service';
import { MemoryStore } from '../store';

/** A seed whose first deal gives the player to move a ronda. */
function seedWithRonda(): { seed: number; dealer: Seat } {
  for (let seed = 1; seed < 5000; seed++) {
    for (const dealer of [0, 1] as Seat[]) {
      if (canRonda(new Match(seed, dealer).state)) return { seed, dealer };
    }
  }
  throw new Error('no seed found');
}

describe('ronda on the server', () => {
  const { seed, dealer } = seedWithRonda();

  it('the wire format is strict', () => {
    expect(parseAction({ ronda: true })).toEqual({ ronda: true });
    for (const bad of [
      { ronda: false },
      { ronda: true, card: 'clubs_7' },
      { ronda: 1 },
    ])
      expect(() => parseAction(bad)).toThrow(ServiceError);
  });

  it('announcing scores 2, replays identically and is shown to the opponent without the rank', () => {
    const m = new Match(seed, dealer);
    const seat = m.state.current;
    m.apply(seat, { ronda: true });
    expect(m.state.scores[seat]).toBe(2);
    expect(m.latest.seq).toBe(1);

    const replayed = Match.replay({
      seed,
      dealer,
      actions: [{ seat, action: { ronda: true }, at: 0 }],
    });
    expect(replayed.state).toEqual(m.state);

    const mine = toSnapshot(m.latest, seat);
    const theirs = toSnapshot(m.latest, seat === 0 ? 1 : 0);
    expect(mine.rondaCalled).toEqual({ me: true, opp: false });
    expect(theirs.rondaCalled).toEqual({ me: false, opp: true });
    expect(mine.ronda).toBe(false); // already announced
    expect(theirs.ronda).toBe(false);
    expect(mine.events).toEqual([{ type: 'ronda', by: 'me', points: 2 }]);
    expect(theirs.events).toEqual([{ type: 'ronda', by: 'opp', points: 2 }]);
    // what the opponent learns is only that a ronda was announced, never of which rank
    expect(
      Object.values(theirs.rondaCalled).every((v) => v === true || v === false)
    ).toBe(true);
    expect(theirs.events[0]).not.toHaveProperty('rank');
  });

  it('is offered only to the player to move, once', () => {
    const m = new Match(seed, dealer);
    const seat = m.state.current;
    expect(toSnapshot(m.latest, seat).ronda).toBe(true);
    expect(toSnapshot(m.latest, seat === 0 ? 1 : 0).ronda).toBe(false);
    expect(() => m.apply(seat === 0 ? 1 : 0, { ronda: true })).toThrow();
    m.apply(seat, { ronda: true });
    expect(() => m.apply(seat, { ronda: true })).toThrow();
  });

  it('goes through the service: a refused claim is an illegal move', () => {
    const games = new GameService({
      store: new MemoryStore(),
      random: (() => {
        const draws = [0.9, 0, 0]; // keep seats, dealer 0
        let i = 0;
        return () => draws[i++] ?? 0.5;
      })(),
    });
    const g = games.createGame('alice', 'bob');
    // whoever is to move either has a ronda or the claim is refused; never an internal error
    const mover = g.yourTurn ? 'alice' : 'bob';
    try {
      const out = games.submit(g.id, mover, { ronda: true });
      expect(out.snapshot.rondaCalled.me).toBe(true);
    } catch (e) {
      expect(e).toMatchObject({ code: 'illegal_move' });
    }
  });
});
