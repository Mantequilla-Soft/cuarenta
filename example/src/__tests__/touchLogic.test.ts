import { describe, expect, it } from '@jest/globals';
import type { Snapshot } from '@mantequilla-soft/cuarenta';
import { computeLayout } from '../tableLayout';
import {
  DRAG_SLOP,
  type DragState,
  touchEnd,
  touchMove,
  touchStart,
} from '../touchLogic';

const W = 378;
const H = 580;

/** Hand: clubs_3 can drop, take the 3, or take the 3 and its run; others can only drop. */
function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    seq: 4,
    turn: 'me',
    round: 1,
    dealer: 'opp',
    phase: 'playing',
    winner: null,
    table: ['spades_3', 'diamonds_4', 'hearts_K'],
    hand: [
      {
        id: 'clubs_3',
        moves: [
          {},
          { take: ['spades_3'] },
          { take: ['spades_3', 'diamonds_4'] },
        ],
      },
      { id: 'hearts_6', moves: [{}] },
      { id: 'clubs_A', moves: [] }, // not playable right now
    ],
    opponentHandCount: 3,
    deckCount: 10,
    captured: { me: 0, opp: 0 },
    scores: { me: 0, opp: 0 },
    soplo: [],
    ronda: false,
    rondaCalled: { me: false, opp: false },
    events: [],
    ...over,
  };
}

const layoutFor = (s: Snapshot) =>
  computeLayout(
    {
      hand: s.hand.map((c) => c.id),
      table: s.table,
      opponentHandCount: s.opponentHandCount,
      deckCount: s.deckCount,
      captured: s.captured,
    },
    W,
    H,
    2
  );

const centre = (r: { x: number; y: number; w: number; h: number }) => ({
  x: r.x + r.w / 2,
  y: r.y + r.h / 2,
});

function setup(over: Partial<Snapshot> = {}, busy = false) {
  const s = snapshot(over);
  const layout = layoutFor(s);
  const ctx = { snapshot: s, layout, busy };
  const handCard = (id: string) =>
    centre(layout.hand.find((p) => p.id === id)!.art);
  const tableCard = (id: string) =>
    centre(layout.table.find((p) => p.id === id)!.art);
  return { s, layout, ctx, handCard, tableCard };
}

/** Grab `from`, drag to each point in turn, release at the last one. */
function gesture(
  t: ReturnType<typeof setup>,
  from: { x: number; y: number },
  path: { x: number; y: number }[],
  extra: { preselected?: string[]; mine?: boolean } = {}
) {
  const start = touchStart(t.ctx, from.x, from.y);
  if (start.kind !== 'drag') return { start, end: null as never };
  let drag: DragState = start.drag;
  for (const p of path) drag = touchMove(t.layout, drag, p.x, p.y).drag;
  const last = path[path.length - 1] ?? from;
  const end = touchEnd(
    {
      ...t.ctx,
      preselected: extra.preselected ?? [],
      mine: extra.mine ?? true,
    },
    { drag, tap: null },
    last.x,
    last.y
  );
  return { start, end };
}

describe('starting a touch', () => {
  it('pressing a playable card starts a drag, remembering where it was grabbed', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const r = touchStart(t.ctx, c.x + 5, c.y - 7);
    expect(r.kind).toBe('drag');
    if (r.kind === 'drag') {
      expect([r.drag.offX, r.drag.offY]).toEqual([5, -7]);
      expect(r.drag.moved).toBe(false);
    }
  });
  it('is told to wait when it is not my turn', () => {
    const t = setup({ turn: 'opp' });
    const c = t.handCard('clubs_3');
    expect(touchStart(t.ctx, c.x, c.y)).toEqual({
      kind: 'hint',
      text: 'Wait for your turn',
    });
  });
  it('refuses a card that cannot be played', () => {
    const t = setup();
    const c = t.handCard('clubs_A');
    expect(touchStart(t.ctx, c.x, c.y)).toEqual({
      kind: 'hint',
      text: 'That card cannot be played',
    });
  });
  it('ignores everything while animations run', () => {
    const t = setup({}, true);
    const c = t.handCard('clubs_3');
    expect(touchStart(t.ctx, c.x, c.y)).toEqual({ kind: 'ignore' });
  });
  it('a press on a table card starts a (cosmetic) drag; on the felt it is a tap', () => {
    const t = setup();
    const c = t.tableCard('spades_3');
    const r = touchStart(t.ctx, c.x, c.y);
    expect(r).toMatchObject({
      kind: 'drag',
      drag: { zone: 'table', id: 'spades_3', moved: false },
    });
    expect(touchStart(t.ctx, 5, 5)).toEqual({ kind: 'tap', id: null });
  });
});

describe('moving', () => {
  it('stays a press until the finger travels past the slop', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const start = touchStart(t.ctx, c.x, c.y);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const small = touchMove(t.layout, start.drag, c.x + DRAG_SLOP - 1, c.y);
    expect(small.started).toBe(false);
    expect(small.centre).toBeNull();
    const big = touchMove(t.layout, start.drag, c.x + DRAG_SLOP + 1, c.y);
    expect(big.started).toBe(true);
    expect(big.drag.moved).toBe(true);
  });
  it('the card stays under the finger at the point it was grabbed', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const start = touchStart(t.ctx, c.x + 6, c.y + 4);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const r = touchMove(t.layout, start.drag, 100, 200);
    expect(r.centre).toEqual({ x: 100 - 6, y: 200 - 4 });
  });
  it('reports the table cards under the card only inside the playing area', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const start = touchStart(t.ctx, c.x, c.y);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const over = t.tableCard('spades_3');
    expect(touchMove(t.layout, start.drag, over.x, over.y).covered).toEqual([
      'spades_3',
    ]);
    // over the hand row: nothing is highlighted
    expect(touchMove(t.layout, start.drag, over.x, c.y).covered).toEqual([]);
  });
  it('started is only true on the move that crosses the slop', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const start = touchStart(t.ctx, c.x, c.y);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const first = touchMove(t.layout, start.drag, c.x, c.y - 30);
    const second = touchMove(t.layout, first.drag, c.x, c.y - 60);
    expect([first.started, second.started]).toEqual([true, false]);
  });
});

describe('dropping a dragged card', () => {
  it('on a table card plays it, taking that card', () => {
    const t = setup();
    const { end } = gesture(t, t.handCard('clubs_3'), [
      t.tableCard('spades_3'),
    ]);
    expect(end).toMatchObject({
      kind: 'play',
      cardId: 'clubs_3',
      move: { card: 'clubs_3', take: ['spades_3'] },
    });
  });
  it('on two table cards takes both, run included', () => {
    const t = setup();
    const a = t.tableCard('spades_3');
    const b = t.tableCard('diamonds_4');
    const { end } = gesture(t, t.handCard('clubs_3'), [
      { x: (a.x + b.x) / 2, y: a.y },
    ]);
    expect(end).toMatchObject({
      kind: 'play',
      move: {
        card: 'clubs_3',
        take: expect.arrayContaining(['spades_3', 'diamonds_4']),
      },
    });
  });
  it('on a card that is not a legal capture snaps back and says so', () => {
    const t = setup();
    const { end } = gesture(t, t.handCard('clubs_3'), [
      t.tableCard('hearts_K'),
    ]);
    expect(end).toEqual({
      kind: 'snapBack',
      cardId: 'clubs_3',
      hint: 'That is not a legal capture',
    });
  });
  it('taking the run without its base is refused', () => {
    const t = setup();
    const { end } = gesture(t, t.handCard('clubs_3'), [
      t.tableCard('diamonds_4'),
    ]);
    expect(end).toMatchObject({
      kind: 'snapBack',
      hint: 'That is not a legal capture',
    });
  });
  it('on empty felt in the playing area drops the card without capturing', () => {
    const t = setup();
    const top = t.layout.table[0]!.art.y - t.layout.artH * 1.5;
    const { end } = gesture(t, t.handCard('clubs_3'), [{ x: W / 2, y: top }]);
    expect(end).toMatchObject({
      kind: 'play',
      cardId: 'clubs_3',
      move: { card: 'clubs_3' },
      at: { x: W / 2 },
    });
  });
  it('back over the hand row sends the card home without a complaint', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const { end } = gesture(t, c, [
      { x: c.x + 40, y: c.y - 40 },
      { x: c.x + 60, y: c.y },
    ]);
    expect(end).toEqual({ kind: 'snapBack', cardId: 'clubs_3' });
  });
  it('a card with no capture options can still be dropped onto the table', () => {
    const t = setup();
    const top = t.layout.table[0]!.art.y - t.layout.artH * 1.5;
    const { end } = gesture(t, t.handCard('hearts_6'), [{ x: W / 2, y: top }]);
    expect(end).toMatchObject({ kind: 'play', move: { card: 'hearts_6' } });
  });
  it('dropping a card on a table card it cannot take is refused', () => {
    const t = setup();
    const { end } = gesture(t, t.handCard('hearts_6'), [
      t.tableCard('spades_3'),
    ]);
    expect(end).toMatchObject({
      kind: 'snapBack',
      hint: 'That is not a legal capture',
    });
  });
});

describe('marking table cards', () => {
  it('marked cards count toward what is taken, together with the covered ones', () => {
    const t = setup();
    // 4 is marked by tapping; the card is dropped on the 3 only.
    const { end } = gesture(
      t,
      t.handCard('clubs_3'),
      [t.tableCard('spades_3')],
      {
        preselected: ['diamonds_4'],
      }
    );
    expect(end).toMatchObject({
      kind: 'play',
      move: {
        card: 'clubs_3',
        take: expect.arrayContaining(['spades_3', 'diamonds_4']),
      },
    });
  });
  it('a marked card that is not part of a legal capture makes the play illegal', () => {
    const t = setup();
    const { end } = gesture(
      t,
      t.handCard('clubs_3'),
      [t.tableCard('spades_3')],
      {
        preselected: ['hearts_K'],
      }
    );
    expect(end).toMatchObject({
      kind: 'snapBack',
      hint: 'That is not a legal capture',
    });
  });
  it('marking and covering the same card counts it once', () => {
    const t = setup();
    const { end } = gesture(
      t,
      t.handCard('clubs_3'),
      [t.tableCard('spades_3')],
      {
        preselected: ['spades_3'],
      }
    );
    expect(end).toMatchObject({ kind: 'play', move: { take: ['spades_3'] } });
  });
  it('releasing a tap on a table card toggles its mark; on the felt it clears them', () => {
    const t = setup();
    const base = { ...t.ctx, preselected: [] as string[], mine: true };
    const c = t.tableCard('spades_3');
    const press = touchStart(t.ctx, c.x, c.y);
    if (press.kind !== 'drag') throw new Error('expected a drag');
    expect(touchEnd(base, { drag: press.drag, tap: null }, c.x, c.y)).toEqual({
      kind: 'toggle',
      id: 'spades_3',
    });
    expect(touchEnd(base, { drag: null, tap: { id: null } }, 0, 0)).toEqual({
      kind: 'clearMarks',
    });
  });
  it('taps do nothing when it is not my turn or animations are running', () => {
    const t = setup();
    const c = t.tableCard('spades_3');
    const down = touchStart(t.ctx, c.x, c.y);
    if (down.kind !== 'drag') throw new Error('expected a drag');
    const press = { drag: down.drag, tap: null };
    expect(
      touchEnd({ ...t.ctx, preselected: [], mine: false }, press, 0, 0)
    ).toEqual({
      kind: 'none',
    });
    expect(
      touchEnd(
        { ...t.ctx, busy: true, preselected: [], mine: true },
        press,
        0,
        0
      )
    ).toEqual({ kind: 'none' });
  });
});

describe('a press that never became a drag', () => {
  it('tells the player to drag', () => {
    const t = setup();
    const c = t.handCard('clubs_3');
    const start = touchStart(t.ctx, c.x, c.y);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const end = touchEnd(
      { ...t.ctx, preselected: [], mine: true },
      { drag: start.drag, tap: null },
      c.x,
      c.y
    );
    expect(end).toEqual({
      kind: 'hint',
      text: 'Drag the card onto the table to play it',
    });
  });
});

describe('moving a table card', () => {
  it('works on either turn, but not while animations run', () => {
    const c = (t: ReturnType<typeof setup>) => t.tableCard('hearts_K');
    const opp = setup({ turn: 'opp' });
    expect(touchStart(opp.ctx, c(opp).x, c(opp).y).kind).toBe('drag');
    const busy = setup({}, true);
    expect(touchStart(busy.ctx, c(busy).x, c(busy).y).kind).toBe('ignore');
  });
  it('follows the finger, kept inside the playing area', () => {
    const t = setup();
    const c = t.tableCard('hearts_K');
    const start = touchStart(t.ctx, c.x, c.y);
    if (start.kind !== 'drag') throw new Error('expected a drag');
    const inside = touchMove(t.layout, start.drag, c.x + 20, c.y + 30);
    expect(inside.centre).toEqual({ x: c.x + 20, y: c.y + 30 });
    expect(inside.covered).toEqual([]);
    const far = touchMove(t.layout, start.drag, -500, 5000);
    expect(far.centre!.x).toBeCloseTo(t.layout.area.x + t.layout.artW / 2);
    expect(far.centre!.y).toBeCloseTo(
      t.layout.area.y + t.layout.area.h - t.layout.artH / 2
    );
  });
  it('releasing after a drag moves it there (and does not mark it)', () => {
    const t = setup();
    const c = t.tableCard('hearts_K');
    const { end } = gesture(t, c, [{ x: c.x + 25, y: c.y - 40 }]);
    expect(end).toEqual({
      kind: 'moveTable',
      id: 'hearts_K',
      to: { x: c.x + 25, y: c.y - 40 },
    });
  });
});
