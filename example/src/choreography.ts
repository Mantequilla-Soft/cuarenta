import type { Side, SnapshotEvent } from '@mantequilla-soft/cuarenta';
import { type SpriteTarget, planChange } from './spritePlan';

/**
 * Choreography: turn "what happened" (snapshot events) into timed sprite operations.
 * Pure data in, pure data out: no Reanimated, no Skia. A Phase is a set of operations that run
 * in parallel; phases run one after another.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface SpriteState extends Pt {
  opacity: number;
}

export type Ease = 'in' | 'out' | 'inOut';

export interface Op {
  id: string;
  /** Jump here first (instantly), then tween to the target values. */
  from?: { x: number; y: number; opacity?: number; flip?: number };
  x?: number;
  y?: number;
  opacity?: number;
  /** 0 = back showing, 1 = face showing; the card squashes through the edge in between. */
  flip?: number;
  /** Scale up to this value and back again over `ms`. */
  pulse?: number;
  ms: number;
  delay?: number;
  ease?: Ease;
}

/** What a finished round was worth. */
export interface Tally {
  cards: Record<Side, number>;
  /** Points for having taken most cards. */
  bonus: Record<Side, number>;
  /** Everything scored during the round; missing if we did not see it start. */
  added?: Record<Side, number>;
  scores: Record<Side, number>;
}

export interface Phase {
  ops: Op[];
  /** Shown as a flourish when the phase starts. */
  banner?: string;
  /** Whose doing the banner announces; it is shown on their side of the table. */
  by?: Side;
  /** Points that side scores as the phase starts. */
  points?: number;
  /** Shown from this phase until one without a tally starts. */
  tally?: Tally;
  /** Cards outlined during the phase: the ones the opponent is about to take. */
  highlight?: string[];
  /** Length of the phase: the end of its longest op. */
  ms: number;
}

export interface Geometry {
  deck: Pt;
  pile: Record<Side, Pt>;
  /** Where a card lands that is gone from the table by the end of the update. */
  table: Pt;
}

export interface PlanInput {
  events: SnapshotEvent[];
  /** Where sprites are (or will be, once queued animations finish) before this update. */
  prev: ReadonlyMap<string, SpriteState>;
  /** Where every on-screen sprite should be afterwards. */
  next: readonly SpriteTarget[];
  geo: Geometry;
  /** Cards each side had taken before this update; tells who gets a round's leftovers. */
  captured?: Record<Side, number>;
  /** The scores around this update, and when the round started, to tell what was scored. */
  scores?: {
    before: Record<Side, number>;
    after: Record<Side, number>;
    roundStart?: Record<Side, number>;
  };
  /** False snaps everything into place with no animation (resize, missed updates). */
  animate: boolean;
}

export const TIMING = {
  play: 360,
  pause: 240,
  /** The opponent's card: lifted out of the hand, held until `lead`, then flown to the table. */
  lift: 160,
  lead: 300,
  oppPlay: 440,
  /** Long enough to see which cards the opponent takes. */
  oppPause: 480,
  sweep: 380,
  sweepStagger: 45,
  deal: 320,
  dealStagger: 70,
  fade: 180,
  settle: 280,
  /** An announcement with no move of its own, e.g. a ronda. */
  announce: 700,
  /** The least time the round's tally stays up; the next deal may follow at once. */
  tally: 2800,
} as const;

/** How far the opponent's card comes out of the hand before it flies. */
const LIFT = 22;

/** Sprites that are scenery (deck and piles) rather than cards in play. */
const STATIC = /^(deck|pile)/;
const ANON_OPP = /^opp\d+$/;
const FACE = (id: string) => !/^(opp|deck|pile)/.test(id);

const phaseOf = (ops: Op[], banner?: string): Phase => ({
  ops,
  ...(banner ? { banner } : {}),
  ms: ops.reduce((m, o) => Math.max(m, (o.delay ?? 0) + o.ms), 0),
});

const differs = (a: SpriteState | undefined, t: SpriteTarget) =>
  !a ||
  Math.abs(a.x - t.x) > 0.5 ||
  Math.abs(a.y - t.y) > 0.5 ||
  Math.abs(a.opacity - t.opacity) > 0.01;

const sweepTo = (pile: Pt, id: string, k: number): Op => ({
  id,
  x: pile.x,
  y: pile.y,
  opacity: 0,
  ms: TIMING.sweep,
  delay: k * TIMING.sweepStagger,
  ease: 'in',
});

const who = (by: Side) => (by === 'opp' ? 'Opponent · ' : '');

const pointsText = (e: Extract<SnapshotEvent, { type: 'caida' | 'limpia' }>) =>
  `${e.type === 'caida' ? 'Caída' : 'Limpia'} +${e.points}`;

/** At the end of a round the cards left on the table go to one side: the one that gained them. */
function leftoverSide(
  events: readonly SnapshotEvent[],
  before: Record<Side, number> | undefined
): Side | null {
  const end = events.find((e) => e.type === 'roundEnd');
  if (!before || end?.type !== 'roundEnd') return null;
  const taken = { ...before };
  for (const e of events) {
    if (e.type === 'capture') taken[e.by] += e.captured.length + 1;
    if (e.type === 'soplo') taken[e.by] += e.cards.length;
  }
  if (end.cardCounts.me > taken.me) return 'me';
  return end.cardCounts.opp > taken.opp ? 'opp' : null;
}

/** What the round was worth, from its last update. */
export function roundTally(
  events: readonly SnapshotEvent[],
  { before, after, roundStart }: NonNullable<PlanInput['scores']>
): Tally | null {
  const end = events.find((e) => e.type === 'roundEnd');
  if (end?.type !== 'roundEnd') return null;
  // Whatever was not scored by the last move itself came from the cards.
  const bonus = { me: after.me - before.me, opp: after.opp - before.opp };
  for (const e of events)
    if (e.type === 'caida' || e.type === 'limpia') bonus[e.by] -= e.points;
  return {
    cards: end.cardCounts,
    bonus,
    scores: after,
    ...(roundStart
      ? {
          added: {
            me: after.me - roundStart.me,
            opp: after.opp - roundStart.opp,
          },
        }
      : {}),
  };
}

export function planChoreography(input: PlanInput): Phase[] {
  const { events, prev, next, geo, animate } = input;
  const sim = new Map<string, SpriteState>(prev);
  const phases: Phase[] = [];

  const record = (ops: Op[]) => {
    for (const o of ops) {
      const cur = sim.get(o.id);
      sim.set(o.id, {
        x: o.x ?? o.from?.x ?? cur?.x ?? 0,
        y: o.y ?? o.from?.y ?? cur?.y ?? 0,
        opacity: o.opacity ?? o.from?.opacity ?? cur?.opacity ?? 0,
      });
    }
  };
  const push = (ops: Op[], banner?: string) => {
    phases.push(phaseOf(ops, banner));
    record(ops);
  };
  /** A banner that is not part of a move. */
  const announce = (text: string, by?: Side, points?: number) =>
    phases.push({
      ops: [],
      ms: TIMING.announce,
      banner: text,
      ...(by ? { by } : {}),
      ...(points ? { points } : {}),
    });

  if (!animate) {
    const ops: Op[] = next.map((t) => ({
      id: t.id,
      x: t.x,
      y: t.y,
      opacity: t.opacity,
      ms: 0,
    }));
    const wanted = new Set(next.map((t) => t.id));
    for (const [id, s] of prev) {
      if (!wanted.has(id) && s.opacity > 0) ops.push({ id, opacity: 0, ms: 0 });
    }
    return [phaseOf(ops)];
  }

  const nextIds = new Set(next.map((t) => t.id));
  const targetOf = new Map(next.map((t) => [t.id, t]));

  // The opponent plays a card. It takes the place of the last back in their hand, comes out a
  // little and waits, so you see it coming, then turns over on its way to `to`. (After their
  // last card, a new deal may bring the same back in again.)
  const oppPlays = (card: string, to: Pt, opacity: number) => {
    const back = [...prev.keys()]
      .filter((id) => ANON_OPP.test(id))
      .sort()
      .pop();
    const from = (back && prev.get(back)) || geo.deck;
    push([
      {
        id: card,
        from: { x: from.x, y: from.y, opacity: 1, flip: 0 },
        y: from.y + LIFT,
        ms: TIMING.lift,
      },
      ...(back ? [{ id: back, opacity: 0, ms: 0 }] : []),
    ]);
    phases[phases.length - 1]!.ms = TIMING.lead;
    push([
      {
        id: card,
        x: to.x,
        y: to.y,
        opacity,
        flip: 1,
        ms: TIMING.oppPlay,
        ease: 'inOut',
      },
    ]);
  };
  const plays = (by: Side, card: string, to: Pt, opacity: number) => {
    if (by === 'opp') return oppPlays(card, to, opacity);
    push([
      { id: card, x: to.x, y: to.y, opacity, ms: TIMING.play, ease: 'inOut' },
    ]);
  };

  const consumed = new Set<number>();
  events.forEach((e, i) => {
    if (consumed.has(i)) return;

    if (e.type === 'drop') {
      const t = targetOf.get(e.card);
      const to = t ?? geo.table;
      plays(e.by, e.card, to, t?.opacity ?? 1);
    }

    if (e.type === 'soplo') {
      const pile = geo.pile[e.by];
      if (e.by === 'opp' && e.cards.length > 0)
        phases.push({ ops: [], ms: TIMING.oppPause, highlight: e.cards });
      push(
        e.cards.map((id, k) => sweepTo(pile, id, k)),
        `${who(e.by)}Soplo!`
      );
      phases[phases.length - 1]!.by = e.by;
    }

    if (e.type === 'capture') {
      const flourish = events
        .map((ev, j) => ({ ev, j }))
        .filter(
          (
            x
          ): x is {
            ev: Extract<SnapshotEvent, { type: 'caida' | 'limpia' }>;
            j: number;
          } => x.j > i && (x.ev.type === 'caida' || x.ev.type === 'limpia')
        );
      flourish.forEach((x) => consumed.add(x.j));
      const banner =
        flourish.length > 0
          ? who(e.by) + flourish.map((x) => pointsText(x.ev)).join(' · ')
          : undefined;

      const first = e.captured.map((id) => sim.get(id)).find(Boolean);
      const landing: Pt = first
        ? { x: first.x + 14, y: first.y + 10 }
        : geo.deck;

      // 1. the played card goes to the cards it takes
      plays(e.by, e.card, landing, 1);
      // 2. a beat, with a pop when it scored
      push(
        [{ id: e.card, pulse: banner ? 1.25 : 1.1, ms: TIMING.pause }],
        banner
      );
      const beat = phases[phases.length - 1]!;
      if (banner) {
        beat.by = e.by;
        beat.points = flourish.reduce((n, x) => n + x.ev.points, 0);
      }
      if (e.by === 'opp') {
        beat.ms = TIMING.oppPause;
        beat.highlight = e.captured;
      }
      // 3. everything sweeps to the capturer's pile
      const pile = geo.pile[e.by];
      push([e.card, ...e.captured].map((id, k) => sweepTo(pile, id, k)));
    }
  });

  // The round is over: whoever took last also gets what is left on the table.
  const heir = leftoverSide(events, input.captured);
  const leftovers = [...sim]
    .filter(([id, s]) => FACE(id) && s.opacity > 0 && !nextIds.has(id))
    .map(([id]) => id);
  if (heir && leftovers.length > 0) {
    const pile = geo.pile[heir];
    phases.push({ ops: [], ms: TIMING.pause }); // long enough to see the last card
    push(leftovers.map((id, k) => sweepTo(pile, id, k)));
  }

  // Settle: everything that is still in the wrong place moves, enters or leaves.
  const active = new Set(
    [...sim].filter(([, s]) => s.opacity > 0).map(([id]) => id)
  );
  const change = planChange(active, next);
  // Cards in play always arrive from the deck, even if we missed the update that dealt them.
  const dealIds = change.enter.filter((t) => !STATIC.test(t.id));
  const dealSet = new Set(dealIds.map((t) => t.id));

  const settle: Op[] = [];
  for (const t of change.move) {
    if (differs(sim.get(t.id), t)) {
      settle.push({
        id: t.id,
        x: t.x,
        y: t.y,
        opacity: t.opacity,
        ms: TIMING.settle,
      });
    }
  }
  for (const t of change.enter) {
    if (dealSet.has(t.id)) continue;
    settle.push({
      id: t.id,
      from: { x: t.x, y: t.y, opacity: 0 },
      opacity: t.opacity,
      ms: TIMING.fade,
    });
  }
  for (const id of change.exit)
    settle.push({ id, opacity: 0, ms: TIMING.fade });

  if (settle.length > 0) {
    const last = phases[phases.length - 1];
    if (last) {
      last.ops.push(...settle); // runs in parallel with the last move
      last.ms = phaseOf(last.ops).ms;
      record(settle);
    } else {
      push(settle);
    }
  }

  if (dealIds.length > 0) {
    push(
      dealIds.map((t, k): Op => ({
        id: t.id,
        from: { ...geo.deck, opacity: 1, flip: 0 },
        x: t.x,
        y: t.y,
        opacity: t.opacity,
        ...(FACE(t.id) ? { flip: 1 } : {}),
        ms: TIMING.deal,
        delay: k * TIMING.dealStagger,
      }))
    );
  }

  const tally = input.scores ? roundTally(events, input.scores) : null;
  events.forEach((e, i) => {
    if (e.type === 'ronda')
      announce(`${who(e.by)}Ronda +${e.points}`, e.by, e.points);
    // A limpia that no capture claimed: the soplo that swept the table.
    if (e.type === 'limpia' && !consumed.has(i))
      announce(`${who(e.by)}Limpia +${e.points}`, e.by, e.points);
    if (e.type === 'rondaCaida')
      announce(`${who(e.by)}Caída on a ronda!`, e.by);
    if (e.type === 'blocked') announce(`${who(e.by)}On 38: no points`, e.by);
    if (e.type === 'roundEnd' && !tally) announce('Round over');
    if (e.type === 'gameOver')
      announce(e.winner === 'me' ? 'You win!' : 'Opponent wins');
  });
  if (tally) {
    const best = (['me', 'opp'] as const).find((side) => tally.bonus[side] > 0);
    phases.push({
      ops: [],
      ms: TIMING.tally,
      tally,
      ...(best ? { by: best, points: tally.bonus[best] } : {}),
    });
  }

  return phases;
}

/** The sprite states once a plan has run: exactly the targets, nothing else visible. */
export function statesFromTargets(
  targets: readonly SpriteTarget[]
): Map<string, SpriteState> {
  return new Map(
    targets.map((t) => [t.id, { x: t.x, y: t.y, opacity: t.opacity }])
  );
}
