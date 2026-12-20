import { describe, expect, it } from '@jest/globals';
import {
  chooseMove,
  computeLayout,
  hitTest,
  artRectAt,
  clampToArea,
  findFreeSpot,
  moveSlot,
  reconcileSlots,
  coveredTableCards,
  inPlayArea,
  targetsFromLayout,
} from '../tableLayout';

const W = 366;
const H = 520;
const hand = ['clubs_A', 'spades_3', 'hearts_7', 'diamonds_K', 'clubs_Q'];
const base = {
  hand,
  table: ['hearts_2', 'spades_5'],
  opponentHandCount: 5,
  deckCount: 20,
};

const center = (r: { x: number; y: number; w: number; h: number }) => ({
  x: r.x + r.w / 2,
  y: r.y + r.h / 2,
});

describe('computeLayout', () => {
  const l = computeLayout(base, W, H);

  it('keeps every card inside the canvas', () => {
    for (const p of [...l.opp, ...l.deck, ...l.table, ...l.hand]) {
      expect(p.art.x).toBeGreaterThanOrEqual(0);
      expect(p.art.x + p.art.w).toBeLessThanOrEqual(W);
      expect(p.art.y).toBeGreaterThanOrEqual(0);
      expect(p.art.y + p.art.h).toBeLessThanOrEqual(H);
    }
  });
  it('uses the 42x60 art proportions inside a square image', () => {
    const p = l.hand[0]!;
    expect(p.image.w).toBeCloseTo(p.image.h);
    expect(p.art.w / p.art.h).toBeCloseTo(42 / 60);
    // The art sits at (11, 2) of the 64px image.
    expect((p.art.x - p.image.x) / p.image.w).toBeCloseTo(11 / 64);
    expect((p.art.y - p.image.y) / p.image.h).toBeCloseTo(2 / 64);
  });
  it('stacks opponent above the table above my hand', () => {
    expect(l.opp[0]!.art.y).toBeLessThan(l.table[0]!.art.y);
    expect(l.table[0]!.art.y).toBeLessThan(l.hand[0]!.art.y);
  });
  it('does not overlap table cards from the deck pile', () => {
    const deckRight = Math.max(...l.deck.map((d) => d.art.x + d.art.w));
    expect(l.table[0]!.art.x).toBeGreaterThan(deckRight);
  });
  it('shrinks spacing instead of overflowing when the table is crowded', () => {
    const ids = ['A', '2', '3', '4', '5', '6', '7', 'J', 'Q', 'K'].map(
      (r) => `clubs_${r}`
    );
    const crowded = computeLayout({ ...base, table: ids }, W, H);
    const last = crowded.table[crowded.table.length - 1]!;
    expect(last.art.x + last.art.w).toBeLessThanOrEqual(W);
    expect(crowded.table).toHaveLength(10);
  });
  it('handles empty zones', () => {
    const empty = computeLayout(
      { hand: [], table: [], opponentHandCount: 0, deckCount: 0 },
      W,
      H
    );
    expect(empty.hand).toHaveLength(0);
    expect(hitTest(empty, 10, 10)).toBeNull();
  });
});

describe('hitTest', () => {
  const l = computeLayout(base, W, H);
  it('finds each hand card at its centre', () => {
    for (const p of l.hand) {
      const c = center(p.art);
      expect(hitTest(l, c.x, c.y)).toEqual({ zone: 'hand', id: p.id });
    }
  });
  it('finds table cards', () => {
    const p = l.table[1]!;
    const c = center(p.art);
    expect(hitTest(l, c.x, c.y)).toEqual({ zone: 'table', id: p.id });
  });
  it('ignores the transparent margin of the image', () => {
    const p = l.hand[0]!;
    expect(hitTest(l, p.image.x + 1, p.image.y + 1)).toBeNull();
  });
  it('ignores the opponent hand and the deck', () => {
    const c = center(l.opp[0]!.art);
    expect(hitTest(l, c.x, c.y)).toBeNull();
    const d = center(l.deck[0]!.art);
    expect(hitTest(l, d.x, d.y)).toBeNull();
  });
  it('picks the topmost card where hand cards overlap', () => {
    const crowded = computeLayout(
      { ...base, hand: [...hand, 'clubs_2', 'clubs_4', 'clubs_5', 'clubs_6'] },
      W,
      H
    );
    const [a, b] = [crowded.hand[0]!, crowded.hand[1]!];
    expect(b.art.x).toBeLessThan(a.art.x + a.art.w); // overlap
    const x = b.art.x + 1;
    const y = b.art.y + b.art.h / 2;
    expect(hitTest(crowded, x, y)?.id).toBe(b.id);
  });
});

describe('chooseMove', () => {
  const card = {
    id: 'clubs_7',
    moves: [
      {}, // drop
      { take: ['hearts_3', 'spades_4'] },
      { take: ['hearts_3', 'spades_4', 'diamonds_J'] },
      { take: ['hearts_2', 'clubs_5'] },
    ],
  };
  it('no cards means dropping without capturing', () => {
    expect(chooseMove(card, [])).toEqual({ card: 'clubs_7' });
  });
  it('matches a capture regardless of pick order', () => {
    expect(chooseMove(card, ['spades_4', 'hearts_3'])).toEqual({
      card: 'clubs_7',
      take: ['hearts_3', 'spades_4'],
    });
  });
  it('the run is a separate choice from its base', () => {
    expect(chooseMove(card, ['hearts_3', 'spades_4', 'diamonds_J'])).toEqual({
      card: 'clubs_7',
      take: ['hearts_3', 'spades_4', 'diamonds_J'],
    });
  });
  it('returns null for a combination that is not legal', () => {
    expect(chooseMove(card, ['hearts_3'])).toBeNull();
    expect(chooseMove(card, ['hearts_3', 'clubs_5'])).toBeNull();
  });
  it('is null for a drop that is not on offer', () => {
    expect(
      chooseMove({ id: 'clubs_7', moves: [{ take: ['a', 'b'] }] }, [])
    ).toBeNull();
  });
});

describe('dragging into the playing area', () => {
  const l = computeLayout(base, W, H);
  const first = l.table[0]!;
  const second = l.table[1]!;
  const centre = (p: {
    art: { x: number; y: number; w: number; h: number };
  }) => ({
    x: p.art.x + p.art.w / 2,
    y: p.art.y + p.art.h / 2,
  });

  it('a card dropped squarely on a table card covers it', () => {
    const c = centre(first);
    expect(coveredTableCards(l, artRectAt(l, c.x, c.y))).toEqual([first.id]);
  });
  it('a card dropped on empty felt covers nothing', () => {
    expect(
      coveredTableCards(l, artRectAt(l, W / 2, l.table[0]!.art.y - 100))
    ).toEqual([]);
  });
  it('a card straddling two table cards covers both', () => {
    const a = centre(first);
    const b = centre(second);
    const mid = { x: (a.x + b.x) / 2, y: a.y };
    expect(coveredTableCards(l, artRectAt(l, mid.x, mid.y)).sort()).toEqual(
      [first.id, second.id].sort()
    );
  });
  it('a card that only grazes a table card does not count', () => {
    const c = centre(first);
    const graze = artRectAt(l, c.x + l.artW * 0.85, c.y);
    expect(coveredTableCards(l, graze)).not.toContain(first.id);
  });
  it('the dragged rect has the size of a card, centred on the point', () => {
    const r = artRectAt(l, 100, 200);
    expect([r.w, r.h]).toEqual([l.artW, l.artH]);
    expect([r.x + r.w / 2, r.y + r.h / 2]).toEqual([100, 200]);
  });
  it('the playing area is everything above the hand row', () => {
    expect(inPlayArea(l, l.table[0]!.art.y)).toBe(true);
    expect(inPlayArea(l, l.handTop - l.artH)).toBe(true);
    expect(inPlayArea(l, l.handTop + l.artH / 2)).toBe(false); // back over the hand
    expect(inPlayArea(l, H)).toBe(false);
  });
  it('the opponent hand and deck are above the hand row too (dropping there is a drop)', () => {
    expect(inPlayArea(l, l.opp[0]!.art.y)).toBe(true);
  });
});

describe('pixel scaling', () => {
  it('draws art at a whole number of device pixels per art pixel', () => {
    for (const [w, pr] of [
      [378, 3],
      [320, 2],
      [412, 2.625],
      [366, 1],
    ] as const) {
      const l = computeLayout(base, w, 560, pr);
      const devicePxPerArtPx = (l.artW * pr) / 42;
      expect(devicePxPerArtPx).toBeCloseTo(Math.round(devicePxPerArtPx), 6);
      expect(devicePxPerArtPx).toBeGreaterThanOrEqual(1);
    }
  });
  it('is larger on a bigger canvas and never overflows the hand', () => {
    const small = computeLayout(base, 300, 560, 3);
    const large = computeLayout(base, 420, 560, 3);
    expect(large.artW).toBeGreaterThanOrEqual(small.artW);
    const last = large.hand[large.hand.length - 1]!;
    expect(last.art.x + last.art.w).toBeLessThanOrEqual(420);
  });
});

describe('targetsFromLayout', () => {
  const l = computeLayout(base, W, H, 2);
  const targets = targetsFromLayout(l);
  it('has one target per on-screen card, in draw order', () => {
    expect(targets.map((t) => t.id)).toEqual([
      ...l.deck.map((p) => p.id),
      ...l.piles.map((p) => p.id),
      ...l.opp.map((p) => p.id),
      ...l.table.map((p) => p.id),
      ...l.hand.map((p) => p.id),
    ]);
    expect(new Set(targets.map((t) => t.id)).size).toBe(targets.length);
  });
  it('targets the centre of the art (which is the centre of the image)', () => {
    for (const p of [...l.table, ...l.hand]) {
      const t = targets.find((x) => x.id === p.id)!;
      expect(t.x).toBeCloseTo(p.art.x + p.art.w / 2);
      expect(t.y).toBeCloseTo(p.art.y + p.art.h / 2);
    }
  });
  it('dims only the requested cards', () => {
    const dimmed = targetsFromLayout(l, new Set(['spades_3']));
    expect(dimmed.find((t) => t.id === 'spades_3')!.opacity).toBeLessThan(1);
    expect(dimmed.find((t) => t.id === 'clubs_A')!.opacity).toBe(1);
  });
});

describe('capture piles', () => {
  it('shows a pile only for a side that has captured cards', () => {
    const none = computeLayout(base, W, H);
    expect(none.piles).toHaveLength(0);
    const some = computeLayout({ ...base, captured: { me: 4, opp: 0 } }, W, H);
    expect(some.piles.map((p) => p.id)).toEqual(['pileme']);
    const both = computeLayout({ ...base, captured: { me: 4, opp: 2 } }, W, H);
    expect(both.piles.map((p) => p.id).sort()).toEqual(['pileme', 'pileopp']);
  });
  it('keeps piles clear of table cards and inside the canvas', () => {
    const ids = ['A', '2', '3', '4', '5', '6', '7', 'J', 'Q', 'K'].map(
      (r) => `clubs_${r}`
    );
    const l = computeLayout(
      { ...base, table: ids, captured: { me: 4, opp: 2 } },
      W,
      H
    );
    const pileLeft = Math.min(...l.piles.map((p) => p.art.x));
    const tableRight = Math.max(...l.table.map((p) => p.art.x + p.art.w));
    expect(tableRight).toBeLessThanOrEqual(pileLeft);
    for (const p of l.piles) expect(p.art.x + p.art.w).toBeLessThanOrEqual(W);
  });
  it('exposes fixed fly-to points, even before a pile exists', () => {
    const l = computeLayout(base, W, H);
    expect(l.geometry.pile.opp.y).toBeLessThan(l.geometry.pile.me.y);
    expect(l.geometry.pile.me.x).toBeGreaterThan(l.geometry.deck.x);
  });
});

describe('free-space placement', () => {
  const area = { x: 0, y: 0, w: 300, h: 300 };
  const w = 40;
  const h = 60;
  const rect = (p: { x: number; y: number }) => ({
    x: p.x - w / 2,
    y: p.y - h / 2,
    w,
    h,
  });
  const overlaps = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it('lands exactly on the wanted spot when it is free', () => {
    expect(findFreeSpot(area, w, h, [], { x: 120, y: 90 })).toEqual({
      x: 120,
      y: 90,
    });
  });
  it('is pushed to the nearest free spot when the wanted one is taken', () => {
    const taken = rect({ x: 150, y: 150 });
    const spot = findFreeSpot(area, w, h, [taken], { x: 150, y: 150 });
    expect(overlaps(rect(spot), taken)).toBe(false);
    expect(Math.hypot(spot.x - 150, spot.y - 150)).toBeLessThan(w + h);
  });
  it('is kept inside the area', () => {
    const spot = findFreeSpot(area, w, h, [], { x: -50, y: 999 });
    expect(spot).toEqual({ x: w / 2, y: 300 - h / 2 });
    expect(clampToArea(area, w, h, { x: 1e9, y: -1e9 })).toEqual({
      x: 300 - w / 2,
      y: h / 2,
    });
  });
  it('leaves a gap and never overlaps while there is room', () => {
    const placed: { x: number; y: number }[] = [];
    for (let i = 0; i < 10; i++) {
      placed.push(
        findFreeSpot(area, w, h, placed.map(rect), { x: 150, y: 150 })
      );
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(overlaps(rect(placed[i]!), rect(placed[j]!))).toBe(false);
      }
    }
  });
  it('falls back to the least overlap when the area is full', () => {
    const full: ReturnType<typeof rect>[] = [];
    for (let x = w / 2; x < 300; x += w) {
      for (let y = h / 2; y < 300; y += h) full.push(rect({ x, y }));
    }
    const spot = findFreeSpot(area, w, h, full, { x: 150, y: 150 }, 0);
    expect(spot.x).toBeGreaterThanOrEqual(w / 2);
    expect(spot.x).toBeLessThanOrEqual(300 - w / 2);
  });
  it('is deterministic', () => {
    const obstacles = [rect({ x: 100, y: 100 }), rect({ x: 160, y: 100 })];
    expect(findFreeSpot(area, w, h, obstacles, { x: 130, y: 100 })).toEqual(
      findFreeSpot(area, w, h, obstacles, { x: 130, y: 100 })
    );
  });

  describe('reconcileSlots', () => {
    it('keeps cards where they are, drops departed ones, places newcomers clear of everything', () => {
      const first = reconcileSlots({}, ['a', 'b', 'c'], area, w, h, []);
      const next = reconcileSlots(first, ['b', 'c', 'd'], area, w, h, []);
      expect(next.b).toEqual(first.b);
      expect(next.c).toEqual(first.c);
      expect(next.a).toBeUndefined();
      for (const id of ['b', 'c']) {
        expect(overlaps(rect(next.d!), rect(next[id]!))).toBe(false);
      }
    });
    it('a newcomer goes near its ideal, and avoids obstacles', () => {
      const wall = rect({ x: 60, y: 60 });
      const s = reconcileSlots({}, ['a'], area, w, h, [wall], {
        a: { x: 60, y: 60 },
      });
      expect(overlaps(rect(s.a!), wall)).toBe(false);
      expect(Math.hypot(s.a!.x - 60, s.a!.y - 60)).toBeLessThan(w + h);
    });
    it('the same input gives the same table', () => {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      expect(reconcileSlots({}, ids, area, w, h, [])).toEqual(
        reconcileSlots({}, ids, area, w, h, [])
      );
    });
    it('moveSlot clamps and brings the card to the top of the stack', () => {
      const s = reconcileSlots({}, ['a', 'b', 'c'], area, w, h, []);
      const moved = moveSlot(s, 'a', { x: 9999, y: 150 }, area, w, h);
      expect(Object.keys(moved)).toEqual(['b', 'c', 'a']);
      expect(moved.a).toEqual({ x: 300 - w / 2, y: 150 });
    });
  });

  describe('in the layout', () => {
    const l = computeLayout(
      { ...base, table: ['a_1', 'b_2', 'c_3', 'd_4', 'e_5', 'f_6'] },
      W,
      H,
      2
    );
    it('no table card overlaps another, the deck or a pile', () => {
      const others = [
        ...l.deck.map((p) => p.art),
        ...l.piles.map((p) => p.art),
        ...['me', 'opp'].map((side) => ({
          x: l.geometry.pile[side as 'me' | 'opp'].x - l.artW / 2,
          y: l.geometry.pile[side as 'me' | 'opp'].y - l.artH / 2,
          w: l.artW,
          h: l.artH,
        })),
      ];
      const arts = l.table.map((p) => p.art);
      arts.forEach((a, i) => {
        arts.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false));
        others.forEach((o) => expect(overlaps(a, o)).toBe(false));
      });
    });
    it('every table card is inside the playing area', () => {
      for (const p of l.table) {
        expect(p.art.x).toBeGreaterThanOrEqual(l.area.x - 0.01);
        expect(p.art.y).toBeGreaterThanOrEqual(l.area.y - 0.01);
        expect(p.art.x + p.art.w).toBeLessThanOrEqual(
          l.area.x + l.area.w + 0.01
        );
        expect(p.art.y + p.art.h).toBeLessThanOrEqual(
          l.area.y + l.area.h + 0.01
        );
      }
    });
    it('the area sits between the opponent row and the hand row', () => {
      expect(l.area.y).toBeGreaterThan(l.opp[0]!.art.y + l.artH);
      expect(l.area.y + l.area.h).toBeLessThan(l.handTop);
    });
    it('feeding the slots back keeps every card exactly where it was', () => {
      const again = computeLayout(
        {
          ...base,
          table: ['a_1', 'b_2', 'c_3', 'd_4', 'e_5', 'f_6'],
          slots: l.slots,
        },
        W,
        H,
        2
      );
      expect(again.table.map((p) => p.art)).toEqual(l.table.map((p) => p.art));
    });
    it('a new card lands next to where it was dropped', () => {
      const dropAt = { x: 150, y: 200 };
      const withNew = computeLayout(
        {
          ...base,
          table: ['a_1', 'b_2', 'c_3', 'd_4', 'e_5', 'f_6', 'g_7'],
          slots: l.slots,
          ideals: { g_7: dropAt },
        },
        W,
        H,
        2
      );
      const g = withNew.table.find((p) => p.id === 'g_7')!;
      const cx = g.art.x + g.art.w / 2;
      const cy = g.art.y + g.art.h / 2;
      expect(Math.hypot(cx - dropAt.x, cy - dropAt.y)).toBeLessThan(l.artW * 2);
    });
  });
});
