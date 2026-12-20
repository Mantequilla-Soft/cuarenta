import type { MoveIds, Snapshot } from '@mantequilla-soft/cuarenta';
import type { Pt } from './choreography';
import {
  type TableLayout,
  artRectAt,
  clampToArea,
  chooseMove,
  coveredTableCards,
  hitTest,
  inPlayArea,
} from './tableLayout';

/**
 * The touch state machine, free of React and Skia so whole gestures can be unit tested.
 * Dragging a hand card into the playing area plays it; the table cards it lies on (plus any the
 * player marked by tapping) are what it takes. Anything the engine would refuse snaps back.
 */

/** Finger travel before a press becomes a drag; below it, a release is a tap. */
export const DRAG_SLOP = 8;

export interface DragState {
  /** A hand card being played, or a table card being moved around. */
  zone: 'hand' | 'table';
  id: string;
  /** Where the finger grabbed the card, relative to its centre. */
  offX: number;
  offY: number;
  startX: number;
  startY: number;
  moved: boolean;
}

export interface TouchContext {
  snapshot: Snapshot;
  layout: TableLayout;
  /** Animations are running: ignore touches. */
  busy: boolean;
}

export type TouchStart =
  | { kind: 'drag'; drag: DragState }
  /** A press on empty felt: clears the marked cards when released. */
  | { kind: 'tap'; id: string | null }
  | { kind: 'hint'; text: string }
  | { kind: 'ignore' };

export function touchStart(
  ctx: TouchContext,
  x: number,
  y: number
): TouchStart {
  const { snapshot, layout, busy } = ctx;
  if (busy) return { kind: 'ignore' };
  const hit = hitTest(layout, x, y);
  if (!hit) return { kind: 'tap', id: null };
  if (hit.zone === 'table') {
    // Moving a table card is cosmetic, so it works on either player's turn.
    const placed = layout.table.find((p) => p.id === hit.id)!;
    return {
      kind: 'drag',
      drag: {
        zone: 'table',
        id: hit.id,
        offX: x - (placed.art.x + placed.art.w / 2),
        offY: y - (placed.art.y + placed.art.h / 2),
        startX: x,
        startY: y,
        moved: false,
      },
    };
  }

  const card = snapshot.hand.find((c) => c.id === hit.id);
  const placed = layout.hand.find((p) => p.id === hit.id);
  if (!card || !placed) return { kind: 'ignore' };
  if (snapshot.turn !== 'me')
    return { kind: 'hint', text: 'Wait for your turn' };
  if (card.moves.length === 0) {
    return { kind: 'hint', text: 'That card cannot be played' };
  }
  return {
    kind: 'drag',
    drag: {
      zone: 'hand',
      id: card.id,
      offX: x - (placed.art.x + placed.art.w / 2),
      offY: y - (placed.art.y + placed.art.h / 2),
      startX: x,
      startY: y,
      moved: false,
    },
  };
}

export interface DragUpdate {
  drag: DragState;
  /** True on the move that turned the press into a drag. */
  started: boolean;
  /** Where the card's centre should be drawn. */
  centre: { x: number; y: number } | null;
  /** Table cards it is lying on (only once it is in the playing area). */
  covered: string[];
}

export function touchMove(
  layout: TableLayout,
  drag: DragState,
  x: number,
  y: number
): DragUpdate {
  let started = false;
  let next = drag;
  if (!drag.moved) {
    if (Math.hypot(x - drag.startX, y - drag.startY) < DRAG_SLOP) {
      return { drag, started, centre: null, covered: [] };
    }
    next = { ...drag, moved: true };
    started = true;
  }
  const cx = x - next.offX;
  const cy = y - next.offY;
  if (next.zone === 'table') {
    const centre = clampToArea(layout.area, layout.artW, layout.artH, {
      x: cx,
      y: cy,
    });
    return { drag: next, started, centre, covered: [] };
  }
  const covered = inPlayArea(layout, cy)
    ? coveredTableCards(layout, artRectAt(layout, cx, cy))
    : [];
  return { drag: next, started, centre: { x: cx, y: cy }, covered };
}

export type TouchEnd =
  /** Send this move to the game. */
  | { kind: 'play'; cardId: string; move: MoveIds; at: Pt }
  /** A table card was moved to a new resting place. */
  | { kind: 'moveTable'; id: string; to: Pt }
  /** Put the dragged card back in the hand, optionally explaining why. */
  | { kind: 'snapBack'; cardId: string; hint?: string }
  | { kind: 'hint'; text: string }
  /** Mark or unmark a table card for taking. */
  | { kind: 'toggle'; id: string }
  | { kind: 'clearMarks' }
  | { kind: 'none' };

export function touchEnd(
  ctx: TouchContext & { preselected: readonly string[]; mine: boolean },
  press: { drag: DragState | null; tap: { id: string | null } | null },
  x: number,
  y: number
): TouchEnd {
  const { snapshot, layout, preselected } = ctx;
  const { drag, tap } = press;

  if (drag?.moved && drag.zone === 'table') {
    const to = clampToArea(layout.area, layout.artW, layout.artH, {
      x: x - drag.offX,
      y: y - drag.offY,
    });
    return { kind: 'moveTable', id: drag.id, to };
  }
  if (drag?.moved) {
    const card = snapshot.hand.find((c) => c.id === drag.id);
    const cx = x - drag.offX;
    const cy = y - drag.offY;
    if (!card || !inPlayArea(layout, cy)) {
      return { kind: 'snapBack', cardId: drag.id }; // not dropped on the table
    }
    // What to take: the marked cards plus whatever the card is lying on.
    const take = [
      ...new Set([
        ...preselected,
        ...coveredTableCards(layout, artRectAt(layout, cx, cy)),
      ]),
    ];
    const move = chooseMove(card, take);
    if (!move) {
      return {
        kind: 'snapBack',
        cardId: drag.id,
        hint: 'That is not a legal capture',
      };
    }
    return { kind: 'play', cardId: drag.id, move, at: { x: cx, y: cy } };
  }
  if (drag?.zone === 'table') {
    // pressed and released without moving: mark or unmark it for taking
    return ctx.mine && !ctx.busy
      ? { kind: 'toggle', id: drag.id }
      : { kind: 'none' };
  }
  if (drag)
    return { kind: 'hint', text: 'Drag the card onto the table to play it' };

  if (tap && ctx.mine && !ctx.busy) return { kind: 'clearMarks' };
  return { kind: 'none' };
}
