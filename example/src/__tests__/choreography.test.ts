import { describe, expect, it } from '@jest/globals';
import type { SnapshotEvent } from '@mantequilla-soft/cuarenta';
import {
  type Geometry,
  type Op,
  type SpriteState,
  TIMING,
  planChoreography,
  roundTally,
} from '../choreography';
import type { SpriteTarget } from '../spritePlan';

const geo: Geometry = {
  deck: { x: 30, y: 300 },
  pile: { me: { x: 330, y: 380 }, opp: { x: 330, y: 220 } },
  table: { x: 180, y: 310 },
};
const t = (id: string, x: number, y: number, opacity = 1): SpriteTarget => ({
  id,
  x,
  y,
  opacity,
});
const state = (x: number, y: number, opacity = 1): SpriteState => ({
  x,
  y,
  opacity,
});
const states = (entries: [string, SpriteState][]) => new Map(entries);
const find = (ops: Op[], id: string) => ops.find((o) => o.id === id);

const oppHand = (n: number) => Array.from({ length: n }, (_, i) => `opp${i}`);
const plan = (
  events: SnapshotEvent[],
  prev: [string, SpriteState][],
  next: SpriteTarget[],
  animate = true
) => planChoreography({ events, prev: states(prev), next, geo, animate });

describe('deal', () => {
  const next = [
    t('deck0', 30, 300),
    ...oppHand(3).map((id, i) => t(id, 100 + i * 20, 40)),
    ...['clubs_A', 'spades_3', 'hearts_7'].map((id, i) =>
      t(id, 100 + i * 60, 560)
    ),
  ];
  const phases = plan([{ type: 'deal' }], [], next);

  it('fades the deck in first, then deals the cards', () => {
    expect(phases).toHaveLength(2);
    expect(phases[0]!.ops.map((o) => o.id)).toEqual(['deck0']);
    expect(phases[1]!.ops).toHaveLength(6);
  });
  it('every dealt card leaves the deck and lands on its target, staggered', () => {
    const deal = phases[1]!.ops;
    for (const op of deal) {
      expect(op.from).toMatchObject({ x: geo.deck.x, y: geo.deck.y });
      const target = next.find((n) => n.id === op.id)!;
      expect([op.x, op.y]).toEqual([target.x, target.y]);
    }
    const delays = deal.map((o) => o.delay ?? 0);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(new Set(delays).size).toBe(delays.length);
  });
  it('my cards flip as they land; the opponent backs stay face down', () => {
    const deal = phases[1]!.ops;
    expect(find(deal, 'clubs_A')!.flip).toBe(1);
    expect(find(deal, 'clubs_A')!.from!.flip).toBe(0);
    expect(find(deal, 'opp0')!.flip).toBeUndefined();
  });
  it('a phase lasts until its slowest op finishes', () => {
    const deal = phases[1]!;
    const slowest = Math.max(...deal.ops.map((o) => (o.delay ?? 0) + o.ms));
    expect(deal.ms).toBe(slowest);
  });
});

describe('plays', () => {
  const prevBase: [string, SpriteState][] = [
    ...oppHand(3).map((id, i): [string, SpriteState] => [
      id,
      state(100 + i * 20, 40),
    ]),
    ['clubs_A', state(100, 560)],
    ['hearts_5', state(300, 300)],
  ];

  it('an opponent drop flies from the card that left their hand, flipping', () => {
    // opp2 is gone afterwards, spades_3 appears on the table
    const next = [
      t('opp0', 110, 40),
      t('opp1', 130, 40),
      t('clubs_A', 100, 560),
      t('hearts_5', 280, 300),
      t('spades_3', 330, 300),
    ];
    const phases = plan(
      [{ type: 'drop', by: 'opp', card: 'spades_3' }],
      prevBase,
      next
    );
    // first it comes out of the hand, still face down, and waits
    expect(phases).toHaveLength(2);
    const lift = find(phases[0]!.ops, 'spades_3')!;
    expect(lift.from).toMatchObject({ x: 140, y: 40, opacity: 1, flip: 0 }); // opp2's old spot
    expect(lift.y).toBeGreaterThan(40);
    expect(lift.flip).toBeUndefined();
    expect(phases[0]!.ms).toBe(TIMING.lead);
    // then it flies, turning over; the neighbours re-centre meanwhile
    const op = find(phases[1]!.ops, 'spades_3')!;
    expect([op.x, op.y, op.flip]).toEqual([330, 300, 1]);
    expect(find(phases[0]!.ops, 'opp2')).toMatchObject({ opacity: 0 });
    expect(find(phases[1]!.ops, 'opp0')).toMatchObject({ x: 110 });
  });

  it('my drop moves my own sprite and shifts the table in the same phase', () => {
    const next = [
      ...oppHand(3).map((id, i) => t(id, 100 + i * 20, 40)),
      t('hearts_5', 250, 300),
      t('clubs_A', 340, 300),
    ];
    const phases = plan(
      [{ type: 'drop', by: 'me', card: 'clubs_A' }],
      prevBase,
      next
    );
    expect(phases).toHaveLength(1);
    expect(find(phases[0]!.ops, 'clubs_A')).toMatchObject({ x: 340, y: 300 });
    expect(find(phases[0]!.ops, 'hearts_5')).toMatchObject({ x: 250 });
  });
});

describe('cards that leave no trace in the next snapshot', () => {
  const backs = (n: number) =>
    oppHand(n).map((id, i) => t(id, 100 + i * 20, 40));

  it('the last card before a new deal leaves from the hand, and that back is dealt again', () => {
    const phases = plan(
      [{ type: 'drop', by: 'opp', card: 'spades_3' }, { type: 'deal' }],
      [['opp0', state(150, 40)]],
      [t('spades_3', 200, 300), ...backs(5)]
    );
    const op = find(phases[0]!.ops, 'spades_3')!;
    expect(op.from).toMatchObject({ x: 150, y: 40 });
    expect(find(phases[0]!.ops, 'opp0')).toMatchObject({ opacity: 0, ms: 0 });
    const deal = phases[phases.length - 1]!.ops;
    expect(deal.map((o) => o.id)).toEqual(oppHand(5));
    expect(deal[0]!.from).toMatchObject({ ...geo.deck });
  });

  const lastDrop = (captured: { me: number; opp: number }) =>
    planChoreography({
      events: [
        { type: 'drop', by: 'me', card: 'clubs_A' },
        {
          type: 'roundEnd',
          cardCounts: { me: 18, opp: 22 },
          majorityWinner: 'opp',
        },
      ],
      prev: states([
        ['clubs_A', state(100, 560)],
        ['hearts_5', state(200, 300)],
      ]),
      next: [],
      geo,
      captured,
      animate: true,
    });

  it('the last card of a round is played, then the leftovers go to who gained them', () => {
    const phases = lastDrop({ me: 18, opp: 20 });
    expect(phases[0]!.ops[0]).toMatchObject({ id: 'clubs_A', ...geo.table });
    expect(phases[1]).toMatchObject({ ops: [], ms: TIMING.pause });
    expect(phases[2]!.ops.map((o) => o.id)).toEqual(['clubs_A', 'hearts_5']);
    for (const o of phases[2]!.ops)
      expect(o).toMatchObject({ ...geo.pile.opp, opacity: 0 });
    expect(phases[3]!.banner).toBe('Round over');
  });

  it('nobody gained the leftovers: they fade where they are', () => {
    const phases = lastDrop({ me: 18, opp: 22 });
    expect(find(phases[0]!.ops, 'hearts_5')).toMatchObject({ opacity: 0 });
    expect(find(phases[0]!.ops, 'hearts_5')!.x).toBeUndefined();
  });

  it('a card we never saw arrive comes from the deck', () => {
    const phases = plan([], [], [t('hearts_5', 200, 300)]);
    expect(phases[0]!.ops[0]!.from).toMatchObject({ ...geo.deck });
  });
});

describe('captures', () => {
  const prev: [string, SpriteState][] = [
    ...oppHand(2).map((id, i): [string, SpriteState] => [
      id,
      state(100 + i * 20, 40),
    ]),
    ['clubs_A', state(100, 560)],
    ['hearts_5', state(200, 300)],
    ['spades_6', state(260, 300)],
    ['diamonds_K', state(320, 300)],
  ];
  // I play clubs_5 ... use hearts_5/spades_6 as the captured pair+run, king stays.
  const captureMe: SnapshotEvent = {
    type: 'capture',
    by: 'me',
    card: 'clubs_A',
    captured: ['hearts_5', 'spades_6'],
    via: 'pair',
  };
  const next = [
    t('deckX', 30, 300), // stand-in scenery
    t('pileme', geo.pile.me.x, geo.pile.me.y),
    ...oppHand(2).map((id, i) => t(id, 100 + i * 20, 40)),
    t('diamonds_K', 260, 300),
  ];

  const phases = plan([captureMe], prev, next);

  it('goes play -> pause -> sweep', () => {
    expect(phases).toHaveLength(3);
    expect(phases[0]!.ops.map((o) => o.id)).toEqual(['clubs_A']);
    expect(phases[1]!.ops[0]).toMatchObject({
      id: 'clubs_A',
      ms: TIMING.pause,
    });
    expect(phases[1]!.ops[0]!.pulse).toBeGreaterThan(1);
  });
  it('the played card lands next to the first captured card', () => {
    const op = phases[0]!.ops[0]!;
    expect(Math.abs(op.x! - 200)).toBeLessThan(30);
    expect(Math.abs(op.y! - 300)).toBeLessThan(30);
  });
  it('the played card and captured cards sweep to my pile, staggered, fading out', () => {
    const sweep = phases[2]!.ops.filter((o) => o.opacity === 0);
    expect(sweep.map((o) => o.id)).toEqual(['clubs_A', 'hearts_5', 'spades_6']);
    for (const o of sweep) {
      expect([o.x, o.y]).toEqual([geo.pile.me.x, geo.pile.me.y]);
      expect(o.ease).toBe('in');
    }
    expect(sweep.map((o) => o.delay)).toEqual([
      0,
      TIMING.sweepStagger,
      2 * TIMING.sweepStagger,
    ]);
  });
  it('the pile appears and the remaining table card re-centres during the sweep', () => {
    const sweep = phases[2]!.ops;
    expect(find(sweep, 'pileme')).toMatchObject({ opacity: 1 });
    expect(find(sweep, 'diamonds_K')).toMatchObject({ x: 260 });
  });
  it('an opponent capture flies in face down, then sweeps to the opponent pile', () => {
    const phasesOpp = plan(
      [{ ...captureMe, by: 'opp', card: 'spades_3' }],
      [...prev, ['opp2', state(140, 40)]],
      next
    );
    const first = phasesOpp[0]!.ops[0]!;
    expect(first.from).toMatchObject({ x: 140, y: 40, flip: 0 });
    expect(phasesOpp[1]!.ops[0]!.flip).toBe(1);
    const sweep = phasesOpp[3]!.ops.find((o) => o.id === 'spades_3')!;
    expect([sweep.x, sweep.y]).toEqual([geo.pile.opp.x, geo.pile.opp.y]);
  });
  it('the cards the opponent takes are outlined before they go; mine are not', () => {
    const p = plan(
      [{ ...captureMe, by: 'opp', card: 'spades_3' }],
      [...prev, ['opp2', state(140, 40)]],
      next
    );
    expect(p.map((x) => x.highlight)).toEqual([
      undefined,
      undefined,
      ['hearts_5', 'spades_6'],
      undefined,
    ]);
    expect(p[2]!.ms).toBe(TIMING.oppPause);
    expect(phases.some((x) => x.highlight)).toBe(false);
  });
  it('a caída shows a banner on the pause and adds no phases', () => {
    const p = plan(
      [captureMe, { type: 'caida', by: 'me', points: 2 }],
      prev,
      next
    );
    expect(p).toHaveLength(3);
    expect(p[1]!.banner).toBe('Caída +2');
    expect(p[1]!.ops[0]!.pulse).toBeGreaterThan(1.1);
  });
  it('caída + limpia are combined into one banner; the opponent is named', () => {
    const p = plan(
      [
        { ...captureMe, by: 'opp', card: 'spades_3' },
        { type: 'caida', by: 'opp', points: 2 },
        { type: 'limpia', by: 'opp', points: 2 },
      ],
      [...prev, ['opp2', state(140, 40)]],
      next
    );
    expect(p[2]!.banner).toBe('Opponent · Caída +2 · Limpia +2');
  });
});

describe('soplo', () => {
  const prev: [string, SpriteState][] = [
    ['opp0', state(100, 40)],
    ['hearts_4', state(200, 300)],
    ['spades_5', state(260, 300)],
    ['diamonds_K', state(320, 300)],
  ];
  const next = [
    t('opp0', 100, 40),
    t('pileme', geo.pile.me.x, geo.pile.me.y),
    t('diamonds_K', 260, 300),
  ];
  it('the claimed cards sweep to the claimant pile, staggered, with a banner', () => {
    const phases = plan(
      [{ type: 'soplo', by: 'me', cards: ['hearts_4', 'spades_5'] }],
      prev,
      next
    );
    expect(phases).toHaveLength(1);
    expect(phases[0]!.banner).toBe('Soplo!');
    const sweep = phases[0]!.ops.filter((o) => o.opacity === 0);
    expect(sweep.map((o) => o.id)).toEqual(['hearts_4', 'spades_5']);
    for (const o of sweep)
      expect([o.x, o.y]).toEqual([geo.pile.me.x, geo.pile.me.y]);
    expect(sweep.map((o) => o.delay)).toEqual([0, TIMING.sweepStagger]);
    // the pile appears and the king re-centres in the same phase
    expect(find(phases[0]!.ops, 'pileme')).toMatchObject({ opacity: 1 });
    expect(find(phases[0]!.ops, 'diamonds_K')).toMatchObject({ x: 260 });
  });
  it('names the opponent when they claim', () => {
    const phases = plan(
      [{ type: 'soplo', by: 'opp', cards: ['hearts_4'] }],
      prev,
      [t('opp0', 100, 40), t('pileopp', geo.pile.opp.x, geo.pile.opp.y)]
    );
    expect(phases[0]!.highlight).toEqual(['hearts_4']);
    expect(phases[1]!.banner).toBe('Opponent · Soplo!');
    const op = find(phases[1]!.ops, 'hearts_4')!;
    expect([op.x, op.y]).toEqual([geo.pile.opp.x, geo.pile.opp.y]);
  });
});

describe('ronda and soplo limpia banners', () => {
  const banners = (events: SnapshotEvent[]) =>
    plan(events, [], [])
      .map((p) => p.banner)
      .filter(Boolean);
  it('a ronda announcement is a banner, naming the opponent when it is theirs', () => {
    expect(banners([{ type: 'ronda', by: 'me', points: 2 }])).toEqual([
      'Ronda +2',
    ]);
    expect(banners([{ type: 'ronda', by: 'opp', points: 2 }])).toEqual([
      'Opponent · Ronda +2',
    ]);
  });
  it('a caída on a ronda announces the end of the game', () => {
    expect(
      banners([
        { type: 'rondaCaida', by: 'me' },
        { type: 'gameOver', winner: 'me' },
      ])
    ).toEqual(['Caída on a ronda!', 'You win!']);
  });
  it('a limpia with no capture (the soplo swept the table) still gets its banner', () => {
    expect(
      banners([
        { type: 'soplo', by: 'me', cards: [] },
        { type: 'limpia', by: 'me', points: 2 },
      ])
    ).toContain('Limpia +2');
  });
});

describe('edge cases', () => {
  const next = [t('clubs_A', 100, 560), t('hearts_5', 200, 300)];
  it('animate:false snaps everything in one instant phase and hides leftovers', () => {
    const phases = plan(
      [],
      [
        ['clubs_A', state(0, 0)],
        ['ghost', state(5, 5)],
      ],
      next,
      false
    );
    expect(phases).toHaveLength(1);
    const ops = phases[0]!.ops;
    expect(ops.every((o) => o.ms === 0)).toBe(true);
    expect(phases[0]!.ms).toBe(0);
    expect(find(ops, 'ghost')).toMatchObject({ opacity: 0 });
    expect(find(ops, 'hearts_5')).toMatchObject({ x: 200, y: 300, opacity: 1 });
  });
  it('a resync with nothing to change plans nothing', () => {
    const phases = plan(
      [],
      [
        ['clubs_A', state(100, 560)],
        ['hearts_5', state(200, 300)],
      ],
      next
    );
    expect(phases).toEqual([]);
  });
  it('a rejected card goes back: a plain move, no events', () => {
    const phases = plan(
      [],
      [
        ['clubs_A', state(100, 400)], // lifted
        ['hearts_5', state(200, 300)],
      ],
      next
    );
    expect(phases).toHaveLength(1);
    expect(find(phases[0]!.ops, 'clubs_A')).toMatchObject({ y: 560 });
  });
  it('round end and game over become banners', () => {
    const p = plan(
      [
        {
          type: 'roundEnd',
          cardCounts: { me: 21, opp: 19 },
          majorityWinner: 'me',
        },
        { type: 'gameOver', winner: 'me' },
      ],
      [
        ['clubs_A', state(100, 560)],
        ['hearts_5', state(200, 300)],
      ],
      next
    );
    expect(p.map((x) => x.banner)).toEqual(['Round over', 'You win!']);
  });
  it('is deterministic and does not mutate its inputs', () => {
    const prev = states([['clubs_A', state(0, 0)]]);
    const before = JSON.stringify([...prev]);
    const a = planChoreography({
      events: [{ type: 'deal' }],
      prev,
      next,
      geo,
      animate: true,
    });
    const b = planChoreography({
      events: [{ type: 'deal' }],
      prev,
      next,
      geo,
      animate: true,
    });
    expect(a).toEqual(b);
    expect(JSON.stringify([...prev])).toBe(before);
  });
});

describe('scoring', () => {
  const end: SnapshotEvent = {
    type: 'roundEnd',
    cardCounts: { me: 24, opp: 16 },
    majorityWinner: 'me',
  };
  const limpia: SnapshotEvent = { type: 'limpia', by: 'me', points: 2 };
  const scores = {
    before: { me: 10, opp: 8 },
    after: { me: 18, opp: 8 },
    roundStart: { me: 6, opp: 4 },
  };

  it('points go with the banner, to the side that scored them', () => {
    const phases = plan(
      [
        {
          type: 'capture',
          by: 'opp',
          card: 'spades_3',
          captured: ['hearts_3'],
          via: 'pair',
        },
        { type: 'caida', by: 'opp', points: 2 },
        { type: 'limpia', by: 'opp', points: 2 },
      ],
      [
        ['opp0', state(100, 40)],
        ['hearts_3', state(200, 300)],
      ],
      []
    );
    const scoring = phases.filter((p) => p.points);
    expect(scoring).toHaveLength(1);
    expect(scoring[0]).toMatchObject({ by: 'opp', points: 4 });
  });

  it('a ronda scores, and stays up long enough to be read', () => {
    const [p] = plan([{ type: 'ronda', by: 'me', points: 2 }], [], []);
    expect(p).toMatchObject({ by: 'me', points: 2, ms: TIMING.announce });
  });

  it('points blocked on 38 are announced but not added', () => {
    const [p] = plan([{ type: 'blocked', by: 'me', points: 2 }], [], []);
    expect(p!.by).toBe('me');
    expect(p!.points).toBeUndefined();
  });

  it('the tally tells the card bonus from what the last move scored', () => {
    expect(roundTally([limpia, end], scores)).toEqual({
      cards: { me: 24, opp: 16 },
      bonus: { me: 6, opp: 0 },
      added: { me: 12, opp: 4 },
      scores: { me: 18, opp: 8 },
    });
    expect(roundTally([limpia], scores)).toBeNull();
  });

  it('without the start of the round the tally leaves out what it added', () => {
    const { before, after } = scores;
    expect(roundTally([end], { before, after })).not.toHaveProperty('added');
  });

  it('the round ends on the tally, which awards the bonus', () => {
    const phases = planChoreography({
      events: [limpia, end],
      prev: new Map(),
      next: [],
      geo,
      scores,
      animate: true,
    });
    expect(phases[phases.length - 1]).toMatchObject({
      by: 'me',
      points: 6,
      ms: TIMING.tally,
      tally: { bonus: { me: 6, opp: 0 } },
    });
    expect(phases.map((p) => p.banner)).not.toContain('Round over');
  });
});
