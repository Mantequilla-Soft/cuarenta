import type { MoveIds, Side, Snapshot } from '@mantequilla-soft/cuarenta';
import type { Pt } from './choreography';
import type { SpriteTarget } from './spritePlan';

/**
 * Pure geometry for the table. Kept free of Skia and React so it can be unit tested.
 * A card PNG is a 64x64 square whose visible art is the 42x60 region at (11, 2).
 */
export const ART = { x: 11 / 64, y: 2 / 64, w: 42 / 64, h: 60 / 64 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placed {
  id: string;
  /** Where the 64x64 image is drawn. */
  image: Rect;
  /** The visible card, used for hit testing. */
  art: Rect;
  faceDown: boolean;
}

/** Centres of the table cards' art, by card id. Insertion order is draw order (last on top). */
export type Slots = Record<string, Pt>;

export interface TableLayout {
  /** Draw order: later entries are on top. */
  opp: Placed[];
  deck: Placed[];
  table: Placed[];
  hand: Placed[];
  /** Art height, for drawing highlights. */
  artH: number;
  artW: number;
  /** Side of the square card image. */
  side: number;
  /** Top of the (unlifted) hand row: a card dragged above this is "in the playing area". */
  handTop: number;
  /** Where table cards may rest (art rectangles must stay inside). */
  area: Rect;
  /** The table cards' resting places; pass back in as `input.slots` for the next layout. */
  slots: Slots;
  /** Capture piles that currently hold cards (drawn as a back). */
  piles: Placed[];
  /** Fixed points the choreography flies cards from and to. */
  geometry: {
    deck: { x: number; y: number };
    pile: Record<Side, { x: number; y: number }>;
    /** Free space for a card that is played and swept away in the same update. */
    table: { x: number; y: number };
  };
}

export interface LayoutInput {
  hand: string[];
  table: string[];
  opponentHandCount: number;
  deckCount: number;
  /** Cards each side has captured; a pile is shown when non-zero. */
  captured?: Record<Side, number>;
  /** Where table cards already rest. Cards not listed are placed in free space. */
  slots?: Slots;
  /** Where a newly arrived table card would like to land (e.g. where the player dropped it). */
  ideals?: Record<string, Pt>;
}

const PAD = 12;

function place(
  id: string,
  artX: number,
  artY: number,
  artW: number,
  faceDown: boolean
): Placed {
  const side = artW / ART.w;
  return {
    id,
    faceDown,
    art: { x: artX, y: artY, w: artW, h: side * ART.h },
    image: { x: artX - ART.x * side, y: artY - ART.y * side, w: side, h: side },
  };
}

/** x positions for `n` cards of width `w`, centred in [left, right], overlapping when needed. */
function spread(
  n: number,
  w: number,
  left: number,
  right: number,
  ideal: number
) {
  if (n === 0) return [];
  const span = right - left;
  const step = n === 1 ? 0 : Math.min(ideal, (span - w) / (n - 1));
  const total = w + step * (n - 1);
  const start = left + (span - total) / 2;
  return Array.from({ length: n }, (_, i) => start + i * step);
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(Math.max(v, lo), Math.max(lo, hi));

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Keep a card of size w x h, centred at `p`, inside `area`. */
export function clampToArea(area: Rect, w: number, h: number, p: Pt): Pt {
  return {
    x: clamp(p.x, area.x + w / 2, area.x + area.w - w / 2),
    y: clamp(p.y, area.y + h / 2, area.y + area.h - h / 2),
  };
}

/**
 * The centre for a w x h card inside `area` that overlaps nothing in `obstacles` (with a small
 * gap) and is as close as possible to `ideal`. If the area is too crowded for that, the spot
 * with the least overlap. Deterministic: ties go to the smaller y, then the smaller x.
 */
export function findFreeSpot(
  area: Rect,
  w: number,
  h: number,
  obstacles: readonly Rect[],
  ideal: Pt,
  margin = 4
): Pt {
  const lo = clampToArea(area, w, h, { x: -Infinity, y: -Infinity });
  const hi = clampToArea(area, w, h, { x: Infinity, y: Infinity });
  const candidates: Pt[] = [clampToArea(area, w, h, ideal)];
  const stepX = Math.max(2, w / 6);
  const stepY = Math.max(2, h / 6);
  for (let y = lo.y; y <= hi.y + 0.5; y += stepY) {
    for (let x = lo.x; x <= hi.x + 0.5; x += stepX) candidates.push({ x, y });
  }
  const blocked = obstacles.map((o) => ({
    x: o.x - margin,
    y: o.y - margin,
    w: o.w + 2 * margin,
    h: o.h + 2 * margin,
  }));

  let best = candidates[0]!;
  let bestKey: number[] | null = null;
  for (const c of candidates) {
    const rect = { x: c.x - w / 2, y: c.y - h / 2, w, h };
    let overlap = 0;
    for (const o of blocked) overlap += overlapArea(rect, o);
    const key = [overlap, Math.hypot(c.x - ideal.x, c.y - ideal.y), c.y, c.x];
    if (!bestKey || lexLess(key, bestKey)) {
      best = c;
      bestKey = key;
    }
  }
  return best;
}

function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  }
  return false;
}

/**
 * Keep the resting places of cards still on the table (and their stacking order), drop the
 * ones that left, and place each newcomer in free space, nearest to where it wants to be.
 */
export function reconcileSlots(
  prev: Slots,
  ids: readonly string[],
  area: Rect,
  w: number,
  h: number,
  obstacles: readonly Rect[],
  ideals: Record<string, Pt> = {}
): Slots {
  const present = new Set(ids);
  const slots: Slots = {};
  for (const id of Object.keys(prev))
    if (present.has(id)) slots[id] = prev[id]!;
  const rectAt = (c: Pt): Rect => ({
    x: c.x - w / 2,
    y: c.y - h / 2,
    w,
    h,
  });
  const fallback = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  for (const id of ids) {
    if (slots[id]) continue;
    const taken = Object.values(slots).map(rectAt);
    slots[id] = findFreeSpot(
      area,
      w,
      h,
      [...obstacles, ...taken],
      ideals[id] ?? fallback
    );
  }
  return slots;
}

/** Move one card to `p` (kept inside the area) and bring it to the top of the stack. */
export function moveSlot(
  slots: Slots,
  id: string,
  p: Pt,
  area: Rect,
  w: number,
  h: number
): Slots {
  const rest: Slots = { ...slots };
  delete rest[id]; // re-adding it puts it last, i.e. on top
  rest[id] = clampToArea(area, w, h, p);
  return rest;
}

/**
 * `pixelRatio` is the device pixel ratio. Card art is drawn at a whole number of device
 * pixels per art pixel so nearest-neighbour scaling stays crisp.
 */
export function computeLayout(
  input: LayoutInput,
  width: number,
  height: number,
  pixelRatio = 1
): TableLayout {
  const fit = (width - 2 * PAD) / 5.6; // five hand cards side by side with a little air
  const scale = Math.max(1, Math.floor((fit * pixelRatio) / 42)); // device px per art px
  const artW = (scale * 42) / pixelRatio;
  const artH = (artW / ART.w) * ART.h;

  const oppY = PAD;
  const handY = height - PAD - artH;
  const tableY = (oppY + artH + handY) / 2 - artH / 2;

  const opp = spread(
    input.opponentHandCount,
    artW,
    PAD,
    width - PAD,
    artW * 0.55
  ).map((x, i) => place(`opp${i}`, x, oppY, artW, true));

  const deckLeft = PAD;
  const deck: Placed[] = [];
  const deckLayers = Math.min(3, Math.ceil(input.deckCount / 10));
  for (let i = 0; i < deckLayers; i++) {
    deck.push(place(`deck${i}`, deckLeft + i * 2, tableY + i * 2, artW, true));
  }

  const hand = spread(
    input.hand.length,
    artW,
    PAD,
    width - PAD,
    artW * 1.2
  ).map((x, i) => place(input.hand[i]!, x, handY, artW, false));

  const tableCenterY = tableY + artH / 2;
  const pileX = width - PAD - artW;
  const pileY = {
    opp: tableCenterY - artH * 0.62,
    me: tableCenterY + artH * 0.62,
  };
  const pileCenter = (side: Side) => ({
    x: pileX + artW / 2,
    y: pileY[side],
  });
  const captured = input.captured ?? { me: 0, opp: 0 };
  const piles = (['opp', 'me'] as const)
    .filter((side) => captured[side] > 0)
    .map((side) =>
      place(`pile${side}`, pileX, pileY[side] - artH / 2, artW, true)
    );

  // The table: free space between the two rows, minus the deck and the capture piles.
  const top = oppY + artH + PAD / 2;
  const area: Rect = {
    x: PAD,
    y: top,
    w: width - 2 * PAD,
    h: handY - PAD / 2 - top,
  };
  const obstacles: Rect[] = [
    ...deck.map((d) => d.art),
    ...(['opp', 'me'] as const).map((side) => ({
      x: pileX,
      y: pileY[side] - artH / 2,
      w: artW,
      h: artH,
    })),
  ];
  const slots = reconcileSlots(
    input.slots ?? {},
    input.table,
    area,
    artW,
    artH,
    obstacles,
    input.ideals
  );
  const cardAt = (c: Pt): Rect => ({
    x: c.x - artW / 2,
    y: c.y - artH / 2,
    w: artW,
    h: artH,
  });
  const passing = findFreeSpot(
    area,
    artW,
    artH,
    [...obstacles, ...Object.values(input.slots ?? {}).map(cardAt)],
    { x: area.x + area.w / 2, y: area.y + area.h / 2 }
  );
  const table = Object.keys(slots).map((id) =>
    place(id, slots[id]!.x - artW / 2, slots[id]!.y - artH / 2, artW, false)
  );

  return {
    opp,
    deck,
    table,
    area,
    slots,
    hand,
    piles,
    handTop: handY,
    artW,
    artH,
    side: artW / ART.w,
    geometry: {
      deck: { x: deckLeft + artW / 2, y: tableCenterY },
      pile: { me: pileCenter('me'), opp: pileCenter('opp') },
      table: passing,
    },
  };
}

/** Where every on-screen sprite should be, in draw order (bottom first). */
export function targetsFromLayout(
  layout: TableLayout,
  dimmed: ReadonlySet<string> = new Set()
): SpriteTarget[] {
  return [
    ...layout.deck,
    ...layout.piles,
    ...layout.opp,
    ...layout.table,
    ...layout.hand,
  ].map((p) => ({
    id: p.id,
    x: p.image.x + p.image.w / 2,
    y: p.image.y + p.image.h / 2,
    opacity: dimmed.has(p.id) ? 0.55 : 1,
  }));
}

const inside = (r: Rect, x: number, y: number) =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/** What was tapped, topmost first: hand, then table. */
export function hitTest(
  layout: TableLayout,
  x: number,
  y: number
): { zone: 'hand' | 'table'; id: string } | null {
  for (const zone of ['hand', 'table'] as const) {
    const cards = layout[zone];
    for (let i = cards.length - 1; i >= 0; i--) {
      if (inside(cards[i]!.art, x, y)) return { zone, id: cards[i]!.id };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dragging a card into the playing area
// ---------------------------------------------------------------------------

/** The visible card (art) when its centre is at (cx, cy). */
export function artRectAt(layout: TableLayout, cx: number, cy: number): Rect {
  return {
    x: cx - layout.artW / 2,
    y: cy - layout.artH / 2,
    w: layout.artW,
    h: layout.artH,
  };
}

/** A table card counts as "under" the dragged card when this fraction of it is covered. */
export const COVER_THRESHOLD = 0.35;

/** The table cards the dragged card is lying on top of. */
export function coveredTableCards(
  layout: TableLayout,
  dragged: Rect
): string[] {
  return layout.table
    .filter(
      (p) =>
        overlapArea(dragged, p.art) / (p.art.w * p.art.h) >= COVER_THRESHOLD
    )
    .map((p) => p.id);
}

/** Dropped above the hand row counts as playing the card; below it, the card goes back. */
export function inPlayArea(layout: TableLayout, cy: number): boolean {
  return cy < layout.handTop - layout.artH * 0.15;
}

// ---------------------------------------------------------------------------
// Turning a drop into a move
// ---------------------------------------------------------------------------

type HandCard = Snapshot['hand'][number];

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/**
 * The legal move for exactly these table cards (preselected plus covered), or null if that is
 * not a legal capture. No cards means dropping the card without capturing.
 */
export function chooseMove(card: HandCard, taking: string[]): MoveIds | null {
  const match = card.moves.find((m) =>
    taking.length === 0 ? !m.take : m.take && sameIds(m.take, taking)
  );
  if (!match) return null;
  return { card: card.id, ...(match.take ? { take: match.take } : {}) };
}
