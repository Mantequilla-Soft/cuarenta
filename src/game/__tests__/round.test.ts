import { describe, expect, it } from '@jest/globals';
import {
  type Card,
  type RoundState,
  IllegalMoveError,
  applyMove,
  applyRonda,
  applySoplo,
  canRonda,
  canSoplo,
  cardAssetName,
  createDeck,
  legalMoves,
  mulberry32,
  newRound,
  nextRound,
  previewCapture,
  rankIndex,
  rondaRank,
  sameMove,
} from '..';

const c = (s: string): Card => {
  const suit = (
    { C: 'clubs', D: 'diamonds', H: 'hearts', S: 'spades' } as const
  )[s[s.length - 1] as 'C'];
  return { suit, rank: s.slice(0, -1) as Card['rank'] };
};
const cs = (...xs: string[]) => xs.map(c);

function state(over: Partial<RoundState>): RoundState {
  return {
    deck: [],
    hands: [[], []],
    table: [],
    captured: [[], []],
    scores: [0, 0],
    current: 0,
    round: 1,
    dealer: 1,
    lastPlay: null,
    lastCapturer: null,
    soplo: [],
    ronda: [null, null],
    phase: 'playing',
    winner: null,
    ...over,
  };
}
const ranks = (xs: Card[]) => xs.map((x) => x.rank).sort();
const play = (s: RoundState, card: string, ...take: string[]) =>
  applyMove(s, {
    card: c(card),
    ...(take.length ? { take: cs(...take) } : {}),
  });

describe('deck and assets', () => {
  it('has 40 unique cards and no 8/9/10', () => {
    const d = createDeck();
    expect(d).toHaveLength(40);
    expect(new Set(d.map(cardAssetName)).size).toBe(40);
    expect(d.some((x) => ['8', '9', '10'].includes(x.rank))).toBe(false);
  });
  it('maps to bundled file names', () => {
    expect(cardAssetName(c('AS'))).toBe('card_spades_A');
    expect(cardAssetName(c('3H'))).toBe('card_hearts_03');
    expect(cardAssetName(c('KD'))).toBe('card_diamonds_K');
  });
  it('rank order puts J after 7', () => {
    expect(rankIndex('J')).toBe(rankIndex('7') + 1);
  });
});

describe('newRound', () => {
  it('deals 5 each, empty table, 30 in deck, deterministic by seed', () => {
    const s = newRound({ rng: mulberry32(1) });
    expect(s.hands[0]).toHaveLength(5);
    expect(s.hands[1]).toHaveLength(5);
    expect(s.deck).toHaveLength(30);
    expect(s.table).toHaveLength(0);
    expect(s.soplo).toEqual([]);
    expect(newRound({ rng: mulberry32(1) })).toEqual(s);
  });
});

describe('captures are chosen, not automatic', () => {
  it('drops when nothing matches', () => {
    const s = state({ hands: [cs('4C', '7D'), cs('2H')], table: cs('KS') });
    const { state: n } = play(s, '4C');
    expect(n.table).toHaveLength(2);
    expect(n.current).toBe(1);
  });
  it('pair capture takes exactly the cards named', () => {
    const s = state({
      hands: [cs('4C', '7D'), cs('2H')],
      table: cs('4S', 'KS'),
    });
    const { state: n } = play(s, '4C', '4S');
    expect(n.table).toEqual(cs('KS'));
    expect(n.captured[0]).toHaveLength(2);
  });
  it('a capture is optional: a card that could capture may be dropped instead', () => {
    const s = state({
      hands: [cs('4C', '7D'), cs('2H')],
      table: cs('4S', 'KS'),
    });
    const { state: n, events } = play(s, '4C');
    expect(n.table).toHaveLength(3);
    expect(events[0]).toMatchObject({ type: 'drop' });
    expect(n.captured[0]).toHaveLength(0);
  });
  it('the whole run can be taken', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D', '5H', '7S'),
    });
    const { state: n } = play(s, '3C', '3S', '4D', '5H');
    expect(ranks(n.table)).toEqual(['7']);
    expect(ranks(n.captured[0])).toEqual(['3', '3', '4', '5']);
  });
  it('the run can be cut short, but only from the start', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D', '5H'),
    });
    expect(ranks(play(s, '3C', '3S').state.table)).toEqual(['4', '5']);
    expect(ranks(play(s, '3C', '3S', '4D').state.table)).toEqual(['5']);
    // skipping the 4 to take the 5 is not a run
    expect(() => play(s, '3C', '3S', '5H')).toThrow(IllegalMoveError);
  });
  it('a run needs its base: the run alone is not a capture', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D'),
    });
    expect(() => play(s, '3C', '4D')).toThrow(IllegalMoveError);
  });
  it('run goes 7 -> J -> Q -> K', () => {
    const s = state({
      hands: [cs('7C', '2D'), cs('2H')],
      table: cs('7S', 'JD', 'QH', 'KS'),
    });
    const { state: n } = play(s, '7C', '7S', 'JD', 'QH', 'KS');
    expect(n.table).toHaveLength(0);
    expect(n.captured[0]).toHaveLength(5);
  });
  it('run starts above the played card, not below', () => {
    const s = state({
      hands: [cs('5C', '2D'), cs('2H')],
      table: cs('5S', '4D', '6H'),
    });
    const { state: n } = play(s, '5C', '5S', '6H');
    expect(ranks(n.table)).toEqual(['4']);
  });
  it('sum capture: both combinations are offered, the chosen one is taken', () => {
    const s = state({
      hands: [cs('7C', '2D'), cs('2H')],
      table: cs('3S', '4D', '2H', '5C'),
    });
    const sums = legalMoves(s).filter(
      (m) => m.card.rank === '7' && m.take && m.take.length === 2
    );
    expect(sums).toHaveLength(2); // 3+4 and 2+5
    const { state: n } = play(s, '7C', '3S', '4D');
    expect(ranks(n.table)).toEqual(['2', '5']);
  });
  it('sum + run uses the played card rank, and the run may be left', () => {
    const s = state({
      hands: [cs('7C', '2D'), cs('2H')],
      table: cs('3S', '4D', 'JH'),
    });
    expect(play(s, '7C', '3S', '4D', 'JH').state.table).toHaveLength(0);
    expect(play(s, '7C', '3S', '4D').state.table).toEqual(cs('JH'));
  });
  it('face cards never sum', () => {
    const s = state({ hands: [cs('KC'), cs('2H')], table: cs('3S', '7D') });
    expect(legalMoves(s)).toEqual([{ card: c('KC') }]);
  });
  it('rejects captures that are not legal', () => {
    const s = state({
      hands: [cs('4C', '2D'), cs('2H')],
      table: cs('4S', 'KH'),
    });
    expect(() => play(s, '4C', 'KH')).toThrow(IllegalMoveError); // not a match
    expect(() => play(s, '4C', '4S', 'KH')).toThrow(IllegalMoveError); // KH is not in the run
    expect(() => play(s, 'JC')).toThrow(IllegalMoveError); // not in hand
  });
  it('every legal move is accepted and previewCapture agrees', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D', '5H', '2D', 'AH'),
    });
    for (const m of legalMoves(s)) {
      expect(() => applyMove(s, m)).not.toThrow();
      expect(previewCapture(s.table, m)).toEqual(m.take ?? []);
    }
  });
  it('sameMove ignores order and treats no take as a drop', () => {
    expect(sameMove({ card: c('3C') }, { card: c('3C'), take: [] })).toBe(true);
    expect(
      sameMove(
        { card: c('7C'), take: cs('3S', '4D') },
        { card: c('7C'), take: cs('4D', '3S') }
      )
    ).toBe(true);
    expect(
      sameMove({ card: c('7C') }, { card: c('7C'), take: cs('3S', '4D') })
    ).toBe(false);
  });
});

describe('soplo', () => {
  it('leaving part of the run makes the rest claimable by the opponent', () => {
    // I play the 3 and take only the 3; the 4 is left behind.
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D'),
    });
    const { state: n } = play(s, '3C', '3S');
    expect(n.soplo).toEqual(cs('4D'));
    expect(n.current).toBe(1);
    expect(canSoplo(n)).toBe(true);
  });
  it('claiming takes the cards free and keeps the turn (a sweep is a limpia, below)', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D'),
    });
    const afterMine = play(s, '3C', '3S').state;
    const { state: n, events } = applySoplo(afterMine);
    expect(n.table).toEqual([]);
    expect(n.captured[1]).toEqual(cs('4D'));
    expect(n.current).toBe(1); // still the claimant's turn
    expect(n.hands[1]).toHaveLength(2); // nothing played
    expect(events[0]).toEqual({ type: 'soplo', player: 1, cards: cs('4D') });
    expect(canSoplo(n)).toBe(false);
    expect(n.lastCapturer).toBe(1);
  });
  it('the chance expires once the opponent plays a card', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D'),
    });
    const afterMine = play(s, '3C', '3S').state;
    const afterTheirs = play(afterMine, '2H').state;
    expect(afterTheirs.soplo).toEqual([]);
    expect(() => applySoplo(afterTheirs)).toThrow(IllegalMoveError);
  });
  it('declining a pair is soplo-able: throw a 3 over a 3', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', 'KS'),
    });
    const { state: n } = play(s, '3C'); // a drop, though 3S could be taken
    expect(n.soplo).toEqual(cs('3S'));
  });
  it('declining the whole capture also leaves the run to claim', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D'),
    });
    const { state: n } = play(s, '3C');
    expect(ranks(n.soplo)).toEqual(['3', '4']);
  });
  it('taking everything leaves nothing to claim', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H')],
      table: cs('3S', '4D', 'KS'),
    });
    expect(play(s, '3C', '3S', '4D').state.soplo).toEqual([]);
  });
  it('a plain drop with nothing capturable leaves nothing to claim', () => {
    const s = state({ hands: [cs('3C', '7D'), cs('2H')], table: cs('KS') });
    expect(play(s, '3C').state.soplo).toEqual([]);
  });
  it('choosing one sum does not make the other sum claimable: they were alternatives', () => {
    const s = state({
      hands: [cs('7C', '2D'), cs('2H')],
      table: cs('3S', '4D', 'KH', '5C', '2S'),
    });
    const { state: n } = play(s, '7C', '3S', '4D');
    expect(n.soplo).toEqual([]);
  });
  it('3, 4, 7 and J on the table, played a 7: sum + run leaves the 7 alone', () => {
    const s = state({
      hands: [cs('7C', 'AD'), cs('2H')],
      table: cs('3S', '4D', '7H', 'JH'),
    });
    expect(play(s, '7C', '3S', '4D', 'JH').state.soplo).toEqual([]);
  });
  it('...and so does the pair + run leave the 3 and 4 alone', () => {
    const s = state({
      hands: [cs('7C', 'AD'), cs('2H')],
      table: cs('3S', '4D', '7H', 'JH'),
    });
    expect(play(s, '7C', '7H', 'JH').state.soplo).toEqual([]);
  });
  it('3, 4, 7, J with a 7: both full captures are clean; stopping before the J leaves the J', () => {
    const s = state({
      hands: [cs('7C', 'AD'), cs('2H')],
      table: cs('3S', '4D', '7H', 'JH'),
    });
    expect(play(s, '7C', '7H', 'JH').state.soplo).toEqual([]);
    expect(play(s, '7C', '3S', '4D', 'JH').state.soplo).toEqual([]);
    expect(play(s, '7C', '3S', '4D').state.soplo).toEqual(cs('JH'));
    expect(play(s, '7C', '7H').state.soplo).toEqual(cs('JH'));
  });
  it('stopping a run short still leaves the rest of that run claimable', () => {
    const s = state({
      hands: [cs('7C', 'AD'), cs('2H')],
      table: cs('3S', '4D', '7H', 'JH', 'QS'),
    });
    expect(ranks(play(s, '7C', '3S', '4D', 'JH').state.soplo)).toEqual(['Q']);
    expect(ranks(play(s, '7C', '7H').state.soplo)).toEqual(['J', 'Q']);
  });
  it('dropping a card that could have captured leaves every option claimable', () => {
    const s = state({
      hands: [cs('7C', 'AD'), cs('2H')],
      table: cs('3S', '4D', '7H', 'JH'),
    });
    expect(ranks(play(s, '7C').state.soplo)).toEqual(['3', '4', '7', 'J']);
  });
  it('cannot claim when nothing was missed', () => {
    expect(() => applySoplo(state({ hands: [cs('3C'), cs('2H')] }))).toThrow(
      IllegalMoveError
    );
  });
  it('survives a re-deal but is cleared when the round ends', () => {
    const last = state({
      hands: [cs('3C'), []],
      table: cs('3S', '4D'),
    });
    const { state: n } = play(last, '3C', '3S');
    expect(n.phase).toBe('roundOver');
    expect(n.soplo).toEqual([]);
  });
});

describe('scoring', () => {
  it('caída: +2 for pairing the card just dropped', () => {
    const s = state({
      hands: [cs('2D', '6S'), cs('4C', '7D')],
      table: cs('KS'),
      current: 1,
    });
    const a = play(s, '4C').state; // opponent drops 4
    const s2 = {
      ...a,
      hands: [cs('4D', '6S'), a.hands[1]] as RoundState['hands'],
    };
    const { state: n, events } = play(s2, '4D', '4C');
    expect(n.scores[0]).toBe(2);
    expect(events.some((e) => e.type === 'caida')).toBe(true);
  });
  it('no caída when matching an older table card', () => {
    const s = state({
      hands: [cs('4D', '6S'), cs('2H')],
      table: cs('4S', 'KS'),
    });
    expect(play(s, '4D', '4S').state.scores[0]).toBe(0);
  });
  it('no caída for a sum capture', () => {
    const s = state({
      hands: [cs('7D', '6S'), cs('2H')],
      table: cs('3S', '4C', '7S'),
      lastPlay: { player: 1, card: c('7S'), dropped: true },
    });
    expect(play(s, '7D', '3S', '4C').state.scores[0]).toBe(0);
  });
  it('limpia: +2 when the table is emptied', () => {
    const s = state({ hands: [cs('4C', '6S'), cs('2H')], table: cs('4S') });
    const { state: n, events } = play(s, '4C', '4S');
    expect(n.scores[0]).toBe(2);
    expect(events.some((e) => e.type === 'limpia')).toBe(true);
  });
  it('caída + limpia stack to 4', () => {
    const s = state({
      hands: [cs('4C', '6S'), cs('2H')],
      table: cs('4S'),
      lastPlay: { player: 1, card: c('4S'), dropped: true },
    });
    expect(play(s, '4C', '4S').state.scores[0]).toBe(4);
  });
  it('no limpia on the final play of the round', () => {
    const s = state({ hands: [cs('4C'), []], table: cs('4S') });
    const { state: n } = play(s, '4C', '4S');
    expect(n.phase).toBe('roundOver');
    expect(n.scores).toEqual([0, 0]);
  });
  it('a soplo that does not clear the table scores nothing', () => {
    const s = state({ hands: [cs('3C', '7D'), cs('2H')], table: cs('3S') });
    const afterMine = play(s, '3C').state; // a drop: 3S claimable, 3C stays on the table
    const { state: n, events } = applySoplo(afterMine);
    expect(n.table).toEqual(cs('3C'));
    expect(n.scores).toEqual([0, 0]);
    expect(events).toEqual([{ type: 'soplo', player: 1, cards: cs('3S') }]);
  });
  it('a soplo that sweeps the table is a limpia: +2 for the claimant', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D', '5H'),
    });
    const afterMine = play(s, '3C', '3S').state; // stops short: 4D, 5H left
    const { state: n, events } = applySoplo(afterMine);
    expect(n.table).toEqual([]);
    expect(n.scores).toEqual([0, 2]);
    expect(events).toEqual([
      { type: 'soplo', player: 1, cards: cs('4D', '5H') },
      { type: 'limpia', player: 1, points: 2 },
    ]);
    expect(n.current).toBe(1); // still to play
  });
  it('a soplo limpia can win the game', () => {
    const s = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D'),
      scores: [0, 36],
    });
    const { state: n, events } = applySoplo(play(s, '3C', '3S').state);
    expect(n.scores).toEqual([0, 38]);
    expect(n.phase).toBe('playing');
    // from 38 a soplo limpia is blocked, like any limpia
    const s38 = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D'),
      scores: [0, 38],
    });
    const out = applySoplo(play(s38, '3C', '3S').state);
    expect(out.state.scores).toEqual([0, 38]);
    expect(out.events).toContainEqual({
      type: 'blocked',
      player: 1,
      points: 2,
    });
    expect(events).toContainEqual({ type: 'limpia', player: 1, points: 2 });
    const s39 = state({
      hands: [cs('3C', '7D'), cs('2H', 'KC')],
      table: cs('3S', '4D'),
      scores: [0, 39],
    });
    const win = applySoplo(play(s39, '3C', '3S').state);
    expect(win.state.phase).toBe('gameOver');
    expect(win.state.winner).toBe(1);
  });
});

describe('round end and game over', () => {
  it('awards leftovers to last capturer and 6 for >20 cards', () => {
    const d = createDeck();
    const s = state({
      hands: [cs('4C'), []],
      table: cs('4S', 'KS'),
      captured: [d.slice(2, 20), []], // 18 cards already
    });
    const { state: n, events } = play(s, '4C', '4S');
    expect(n.captured[0]).toHaveLength(21);
    expect(n.scores).toEqual([6, 0]);
    expect(events.find((e) => e.type === 'roundEnd')).toMatchObject({
      majorityWinner: 0,
    });
  });
  it('exactly 20 each scores no card points', () => {
    const d = createDeck();
    const s = state({
      hands: [cs('4C'), []],
      captured: [d.slice(0, 20), d.slice(20, 39)],
      lastCapturer: 1,
    });
    const { state: n } = play(s, '4C');
    expect(n.captured[0]).toHaveLength(20);
    expect(n.captured[1]).toHaveLength(20);
    expect(n.scores).toEqual([0, 0]);
  });
  it('reaching 40 ends the game immediately', () => {
    const s = state({
      hands: [cs('4C', '6S'), cs('2H')],
      table: cs('4S', 'QS'),
      scores: [38, 10],
      lastPlay: { player: 1, card: c('4S'), dropped: true },
    });
    const { state: n, events } = play(s, '4C', '4S'); // a caída: wins from 38
    expect(n.phase).toBe('gameOver');
    expect(n.winner).toBe(0);
    expect(events.some((e) => e.type === 'gameOver')).toBe(true);
    expect(legalMoves(n)).toEqual([]);
    expect(n.soplo).toEqual([]);
  });
});

describe('ronda', () => {
  const rondaHand = cs('5C', '5D', '5H', '2S', 'KS');

  it('three or four of a rank in a fresh hand is a ronda, nothing less', () => {
    expect(rondaRank(cs('5C', '5D', '5H', '2S', 'KS'))).toBe('5');
    expect(rondaRank(cs('5C', '5D', '5H', '5S', 'KS'))).toBe('5');
    expect(rondaRank(cs('5C', '5D', '2H', '2S', 'KS'))).toBeNull();
    expect(canRonda(state({ hands: [rondaHand, cs('3C')] }))).toBe(true);
    expect(
      canRonda(state({ hands: [cs('5C', '5D', '2H', '2S', 'KS'), []] }))
    ).toBe(false);
  });

  it('only before the first card of the deal, and only once', () => {
    // four cards left means a card has been played
    expect(canRonda(state({ hands: [rondaHand.slice(0, 4), []] }))).toBe(false);
    const s = state({ hands: [rondaHand, cs('3C')] });
    const { state: n } = applyRonda(s);
    expect(canRonda(n)).toBe(false);
    expect(() => applyRonda(n)).toThrow(IllegalMoveError);
    expect(() =>
      applyRonda(state({ hands: [cs('5C', '5D', '2H', '2S', 'KS'), []] }))
    ).toThrow(IllegalMoveError);
  });

  it('is worth 2 points, keeps the turn, and the card is still to be played', () => {
    const s = state({ hands: [rondaHand, cs('3C')] });
    const { state: n, events } = applyRonda(s);
    expect(n.scores).toEqual([2, 0]);
    expect(n.current).toBe(0);
    expect(n.hands[0]).toHaveLength(5);
    expect(n.ronda).toEqual(['5', null]);
    expect(events).toEqual([{ type: 'ronda', player: 0, points: 2 }]);
  });

  it('can be claimed after a soplo, and the player may be second to move', () => {
    const s = state({
      current: 1,
      hands: [cs('3C'), rondaHand],
      table: cs('3S', '4D', '5H'),
      soplo: cs('4D'),
    });
    const afterSoplo = applySoplo(s).state;
    expect(canRonda(afterSoplo)).toBe(true);
    expect(applyRonda(afterSoplo).state.scores[1]).toBe(2);
  });

  it('scores nothing on 38, and from 39 it wins the game', () => {
    const on38 = applyRonda(state({ hands: [rondaHand, []], scores: [38, 0] }));
    expect(on38.state.scores).toEqual([38, 0]);
    expect(on38.events).toEqual([{ type: 'blocked', player: 0, points: 2 }]);
    expect(on38.state.ronda[0]).toBe('5'); // announced all the same
    const from39 = applyRonda(
      state({ hands: [rondaHand, []], scores: [39, 0] })
    );
    expect(from39.state.phase).toBe('gameOver');
    expect(from39.state.winner).toBe(0);
  });

  it('a new deal clears it', () => {
    // the last card of the deal is played: both hands empty with cards left in the deck
    const s = state({
      deck: createDeck().slice(0, 10),
      hands: [cs('2S'), []],
      ronda: ['5', null],
    });
    const { state: n } = play(s, '2S');
    expect(n.hands[0]).toHaveLength(5);
    expect(n.ronda).toEqual([null, null]);
  });

  describe('a caída on a ronda wins the game', () => {
    // seat 0 announced a ronda of 5s and drops a 5; seat 1 holds a 5
    const dropped = (over: Partial<RoundState> = {}) =>
      state({
        current: 1,
        hands: [cs('5D', '5H', '2S', 'KS'), cs('5S', '3C')],
        table: cs('5C'),
        lastPlay: { player: 0, card: c('5C'), dropped: true },
        ronda: ['5', null],
        ...over,
      });

    it('the opponent takes the dropped card of the announced rank', () => {
      const { state: n, events } = play(dropped(), '5S', '5C');
      expect(n.phase).toBe('gameOver');
      expect(n.winner).toBe(1);
      expect(events.map((e) => e.type)).toEqual([
        'capture',
        'rondaCaida',
        'gameOver',
      ]);
      expect(n.scores).toEqual([0, 0]); // nobody scored: the game just ends
      expect(legalMoves(n)).toEqual([]);
    });

    it('works even for a player on 38', () => {
      const { state: n } = play(dropped({ scores: [0, 38] }), '5S', '5C');
      expect(n.winner).toBe(1);
    });

    it('not if the ronda was never announced', () => {
      const { state: n, events } = play(
        dropped({ ronda: [null, null] }),
        '5S',
        '5C'
      );
      expect(n.phase).toBe('playing');
      expect(n.scores).toEqual([0, 4]); // an ordinary caída that also sweeps the table
      expect(events.some((e) => e.type === 'rondaCaida')).toBe(false);
    });

    it('not if the dropped card is another rank', () => {
      const s = dropped({
        hands: [cs('5D', '5H', '2S', 'KS'), cs('2D', '3C')],
        table: cs('2C'),
        lastPlay: { player: 0, card: c('2C'), dropped: true },
      });
      const { state: n } = play(s, '2D', '2C');
      expect(n.phase).toBe('playing');
      expect(n.scores).toEqual([0, 4]);
    });

    it('not if the card was captured without a caída (it was not just dropped)', () => {
      const s = dropped({
        table: cs('5C', 'JD'),
        lastPlay: { player: 0, card: c('JD'), dropped: true },
      });
      const { state: n } = play(s, '5S', '5C');
      expect(n.phase).toBe('playing');
      expect(n.scores).toEqual([0, 0]);
    });

    it('not if the one who announced is the one capturing', () => {
      // seat 1 announced; seat 1 itself drops and takes back its own card later: no caída
      const s = state({
        current: 1,
        hands: [cs('3C'), cs('5S', '5D', '5H', '2S')],
        table: cs('5C'),
        lastPlay: { player: 1, card: c('5C'), dropped: true },
        ronda: [null, '5'],
      });
      const { state: n } = play(s, '5S', '5C');
      expect(n.phase).toBe('playing');
    });
  });
});

describe('full random rounds', () => {
  it('always play out: 40 cards accounted for, terminates', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = mulberry32(seed);
      let s = newRound({ rng });
      let plays = 0;
      while (s.phase === 'playing') {
        // Claim a soplo whenever it is offered, otherwise play a random legal move.
        if (canSoplo(s)) s = applySoplo(s).state;
        if (canRonda(s) && rng() < 0.7) s = applyRonda(s).state;
        const moves = legalMoves(s);
        expect(moves.length).toBeGreaterThan(0);
        s = applyMove(s, moves[Math.floor(rng() * moves.length)]!).state;
        plays++;
        expect(plays).toBeLessThanOrEqual(40);
        if (s.phase === 'playing') {
          const total =
            s.deck.length +
            s.hands[0].length +
            s.hands[1].length +
            s.table.length +
            s.captured[0].length +
            s.captured[1].length;
          expect(total).toBe(40);
          // Anything claimable is really on the table.
          for (const x of s.soplo) {
            expect(
              s.table.some((t) => t.suit === x.suit && t.rank === x.rank)
            ).toBe(true);
          }
        }
      }
      if (s.phase === 'roundOver') {
        expect(plays).toBe(40);
        expect(s.captured[0].length + s.captured[1].length).toBe(40);
      }
    }
  });
});

describe('rounds of a match', () => {
  it('the default deal: seat 1 deals and seat 0 moves first', () => {
    const s = newRound({ rng: mulberry32(1) });
    expect([s.round, s.dealer, s.current]).toEqual([1, 1, 0]);
  });
  it('the player after the dealer moves first', () => {
    const s = newRound({ rng: mulberry32(1), dealer: 0 });
    expect([s.dealer, s.current]).toEqual([0, 1]);
  });
  it('the next round keeps the scores, counts up and alternates the deal', () => {
    const done = state({
      scores: [17, 9],
      dealer: 1,
      current: 0,
      round: 1,
      phase: 'roundOver',
    });
    const next = nextRound(done, mulberry32(5));
    expect(next.scores).toEqual([17, 9]);
    expect(next.round).toBe(2);
    expect(next.dealer).toBe(0); // seat 0 moved first last round, so it deals now
    expect(next.current).toBe(1); // and seat 1 plays first
    expect(next.phase).toBe('playing');
    expect(next.hands[0]).toHaveLength(5);
    expect(next.deck).toHaveLength(30);
    expect(next.table).toEqual([]);
    expect(next.captured).toEqual([[], []]);
    expect(nextRound(next, mulberry32(6)).dealer).toBe(1);
  });
});

describe('on 38 only a plain caída wins ("38 que no juega")', () => {
  // seat 0 is on 38; seat 1 just dropped a 5, so a pair with it is a caída
  const base = (over: Partial<RoundState>) =>
    state({
      scores: [38, 10],
      current: 0,
      lastPlay: { player: 1, card: c('5H'), dropped: true },
      ...over,
    });

  it('a plain caída wins the game', () => {
    const s = base({
      hands: [cs('5C', 'KD'), cs('2H')],
      table: cs('5H', 'QS'),
    });
    const r = play(s, '5C', '5H');
    expect(r.state.scores[0]).toBe(40);
    expect(r.state.phase).toBe('gameOver');
    expect(r.state.winner).toBe(0);
  });
  it('a limpia scores nothing', () => {
    const s = base({
      lastPlay: null,
      hands: [cs('5C', 'KD'), cs('2H')],
      table: cs('5H'),
    });
    const r = play(s, '5C', '5H');
    expect(r.state.scores[0]).toBe(38);
    expect(r.state.phase).toBe('playing');
    expect(r.events).toContainEqual({ type: 'blocked', player: 0, points: 2 });
    expect(r.events.some((e) => e.type === 'limpia')).toBe(false);
  });
  it('a caída that also sweeps the table (caída y limpia) scores nothing', () => {
    const s = base({
      hands: [cs('5C', 'KD'), cs('2H')],
      table: cs('5H'),
    });
    const r = play(s, '5C', '5H');
    expect(r.state.scores[0]).toBe(38);
    expect(r.state.phase).toBe('playing');
    expect(r.events).toContainEqual({ type: 'blocked', player: 0, points: 4 });
    expect(r.events.some((e) => e.type === 'caida')).toBe(false);
  });
  it('the cards cannot win it either: more than 20 cards scores nothing', () => {
    const mine = Array.from({ length: 21 }, (_, i) =>
      c(`${(i % 7) + 1}${'CDHS'[i % 4]}`)
    );
    const s = base({
      deck: [],
      captured: [mine, []],
      hands: [[c('KD')], []],
      table: [],
      lastPlay: null,
      lastCapturer: 0,
    });
    const r = play(s, 'KD');
    expect(r.state.phase).toBe('roundOver');
    expect(r.state.scores[0]).toBe(38);
    expect(r.events).toContainEqual({ type: 'blocked', player: 0, points: 6 });
  });
  it('the opponent of the player on 38 scores normally', () => {
    const s = state({
      scores: [38, 10],
      current: 1,
      lastPlay: null,
      hands: [cs('2H'), cs('5C', 'KD')],
      table: cs('5H'),
    });
    expect(play(s, '5C', '5H').state.scores).toEqual([38, 12]);
  });
  it('below 38 everything scores as usual (36 + limpia = 38)', () => {
    const s = state({
      scores: [36, 10],
      current: 0,
      hands: [cs('5C', 'KD'), cs('2H')],
      table: cs('5H'),
    });
    expect(play(s, '5C', '5H').state.scores[0]).toBe(38);
  });
  it('the cards still decide the round for the others: 6 points when on 36', () => {
    const mine = Array.from({ length: 21 }, (_, i) =>
      c(`${(i % 7) + 1}${'CDHS'[i % 4]}`)
    );
    const s = state({
      scores: [36, 10],
      current: 0,
      deck: [],
      captured: [mine, []],
      hands: [[c('KD')], []],
      lastCapturer: 0,
    });
    expect(play(s, 'KD').state.scores[0]).toBe(42);
  });
});
