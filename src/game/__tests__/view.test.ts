import { describe, expect, it } from '@jest/globals';
import {
  type Card,
  type SessionUpdate,
  applyMove,
  cardId,
  legalMoves,
  moveFromIds,
  mulberry32,
  newRound,
  toPlayerView,
  toSnapshot,
  createDeck,
} from '..';

const fresh = (seed = 7) => newRound({ rng: mulberry32(seed) });
const update = (
  state = fresh(),
  events: SessionUpdate['events'] = [],
  seq = 0
) => ({
  state,
  events,
  seq,
});

describe('PlayerView', () => {
  it('shows my hand but only a count of the opponent hand', () => {
    const s = fresh();
    const v = toPlayerView(s, 0);
    expect(v.hand).toEqual(s.hands[0]);
    expect(v.opponentHandCount).toBe(5);
    expect(JSON.stringify(v)).not.toContain(cardId(s.hands[1][0]!));
  });
  it('is relative to the viewer', () => {
    const s = { ...fresh(), scores: [12, 3] as [number, number] };
    expect(toPlayerView(s, 0).scores).toEqual({ me: 12, opp: 3 });
    expect(toPlayerView(s, 1).scores).toEqual({ me: 3, opp: 12 });
    expect(toPlayerView(s, 1).turn).toBe('opp'); // seat 0 moves first
  });
  it('only offers legal moves on my turn', () => {
    const s = fresh();
    expect(toPlayerView(s, 0).legalMoves).toEqual(legalMoves(s));
    expect(toPlayerView(s, 1).legalMoves).toEqual([]);
  });
});

describe('Snapshot', () => {
  it('is plain JSON (survives a round trip unchanged)', () => {
    const s = fresh();
    const m = legalMoves(s)[0]!;
    const { state, events } = applyMove(s, m);
    const snap = toSnapshot(update(state, events, 1), 0);
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
  });
  it('never leaks the opponent hand or the deck, for either viewer', () => {
    for (const viewer of [0, 1] as const) {
      const s = fresh(11);
      const hidden: Card[] = [...s.hands[viewer === 0 ? 1 : 0], ...s.deck];
      const json = JSON.stringify(toSnapshot(update(s), viewer));
      for (const c of hidden) expect(json).not.toContain(cardId(c));
    }
  });
  it('marks hand cards playable only on my turn', () => {
    const s = fresh();
    const mine = toSnapshot(update(s), 0);
    expect(mine.hand.every((c) => c.moves.length > 0)).toBe(true);
    const theirs = toSnapshot(update(s), 1);
    expect(theirs.hand.every((c) => c.moves.length === 0)).toBe(true);
  });
  it('translates events to my perspective', () => {
    const s = fresh();
    const { state, events } = applyMove(s, legalMoves(s)[0]!);
    const asMover = toSnapshot(update(state, events, 1), 0).events[0]!;
    const asWatcher = toSnapshot(update(state, events, 1), 1).events[0]!;
    expect(asMover).toMatchObject({ type: 'drop', by: 'me' });
    expect(asWatcher).toMatchObject({ type: 'drop', by: 'opp' });
  });
  it('lists every sum option for a card', () => {
    const s = {
      ...newRound({ rng: mulberry32(1) }),
      hands: [
        [{ suit: 'clubs', rank: '7' }],
        [{ suit: 'clubs', rank: '2' }],
      ] as never,
      table: [
        { suit: 'spades', rank: '3' },
        { suit: 'diamonds', rank: '4' },
        { suit: 'hearts', rank: '2' },
        { suit: 'clubs', rank: '5' },
      ] as Card[],
    };
    const snap = toSnapshot(update(s), 0);
    // a drop, plus each of the two sums
    expect(snap.hand[0]!.moves).toHaveLength(3);
    expect(snap.hand[0]!.moves.filter((m) => m.take).length).toBe(2);
  });
});

describe('soplo in views', () => {
  const base = () => {
    const s = fresh();
    return {
      ...s,
      current: 0 as const,
      hands: [
        [
          { suit: 'clubs', rank: '3' },
          { suit: 'clubs', rank: 'K' },
        ],
        [{ suit: 'hearts', rank: '2' }],
      ] as never,
      table: [
        { suit: 'spades', rank: '3' },
        { suit: 'diamonds', rank: '4' },
      ] as Card[],
    };
  };
  it('the player who may claim sees the cards; the other does not', () => {
    const s = base();
    const after = applyMove(s, {
      card: { suit: 'clubs', rank: '3' },
      take: [{ suit: 'spades', rank: '3' }],
    }).state;
    expect(toPlayerView(after, 1).soplo).toEqual([
      { suit: 'diamonds', rank: '4' },
    ]);
    expect(toPlayerView(after, 0).soplo).toEqual([]);
    expect(toSnapshot(update(after), 1).soplo).toEqual(['diamonds_4']);
    expect(toSnapshot(update(after), 0).soplo).toEqual([]);
  });
  it('translates a soplo event to my perspective', () => {
    const ev = [
      {
        type: 'soplo' as const,
        player: 1 as const,
        cards: [{ suit: 'diamonds' as const, rank: '4' as const }],
      },
    ];
    expect(toSnapshot(update(fresh(), ev), 1).events[0]).toEqual({
      type: 'soplo',
      by: 'me',
      cards: ['diamonds_4'],
    });
    expect(toSnapshot(update(fresh(), ev), 0).events[0]).toMatchObject({
      by: 'opp',
    });
  });
});

describe('ids', () => {
  it('round-trips moves through card ids and rejects junk', () => {
    const c = createDeck()[3]!;
    expect(moveFromIds({ card: cardId(c) })).toEqual({ card: c });
    expect(() => moveFromIds({ card: 'nope' })).toThrow();
    expect(() => moveFromIds({ card: 'spades_09' })).toThrow();
  });
});
