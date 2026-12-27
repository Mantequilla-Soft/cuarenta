import {
  type Op,
  type Phase,
  type SpriteState,
  type Tally,
  statesFromTargets,
} from './choreography';
import type { Side } from '@mantequilla-soft/cuarenta';
import type { SpriteStore } from './sprites';
import type { SpriteTarget } from './spritePlan';

export interface ChoreographerHooks {
  /** `by` is the side it is about, if any. */
  onBanner(text: string, by?: Side): void;
  /** A side scores, as its banner or the tally appears. */
  onPoints?(side: Side, points: number): void;
  /** The round's tally to show from now on; null for none. */
  onTally?(tally: Tally | null): void;
  onBusy(busy: boolean): void;
  /** The cards to outline from now on; empty for none. */
  onHighlight?(ids: readonly string[]): void;
  /** Everything queued up to and including `seq` has finished (or been snapped to). */
  onDone(seq: number | null): void;
  /** The card under the player's finger, if any: animations leave it alone. */
  held?(): string | null;
}

interface Job {
  phases: Phase[];
  final: readonly SpriteTarget[];
  seq: number | null;
}

/** Give up waiting for a tween this long after it was due, so a lost callback cannot hang us. */
const LATE_MS = 500;
/** How much shorter moves get while more than one other job is waiting. */
const CATCH_UP = 0.5;

const faster = (phase: Phase, k: number): Phase => ({
  ...phase,
  ms: phase.ms * k,
  ops: phase.ops.map((op): Op => ({
    ...op,
    ms: op.ms * k,
    ...(op.delay ? { delay: op.delay * k } : {}),
  })),
});

/**
 * Runs choreography phases on the sprite store, one job at a time. Jobs queue up, so an update
 * that arrives mid-animation (the opponent replying) waits its turn. `expected` is where sprites
 * will be once everything queued has finished; plan the next update against it. No job is ever
 * skipped: when several wait, they play faster.
 */
export function createChoreographer(
  store: SpriteStore,
  hooks: ChoreographerHooks
) {
  let expected = new Map<string, SpriteState>();
  const queue: Job[] = [];
  let running = false;
  let disposed = false;
  /** Bumped whenever we skip ahead; a job started under an older generation abandons itself. */
  let generation = 0;
  /** Ends the current wait early. */
  let wake: (() => void) | null = null;

  /** Wait until `ms` has passed and every tween has ended, or until interrupted. */
  const phaseEnd = (ms: number, tweens: Promise<void>[]) =>
    new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(due);
        clearTimeout(late);
        wake = null;
        resolve();
      };
      let waiting = 2;
      const part = () => {
        waiting -= 1;
        if (waiting === 0) finish();
      };
      const due = setTimeout(part, ms);
      const late = setTimeout(finish, ms + LATE_MS);
      wake = finish;
      void Promise.all(tweens).then(part);
    });

  let highlighted: readonly string[] = [];
  const highlight = (ids: readonly string[]) => {
    if (ids.length === 0 && highlighted.length === 0) return;
    highlighted = ids;
    hooks.onHighlight?.(ids);
  };

  async function pump() {
    if (running) return;
    running = true;
    hooks.onBusy(true);
    while (queue.length > 0 && !disposed) {
      const job = queue.shift()!;
      const mine = generation;
      // A held card that is leaving the table is not protected: it has to go.
      const held = () => {
        const id = hooks.held?.() ?? null;
        return id && job.final.some((t) => t.id === id) ? id : null;
      };
      for (const planned of job.phases) {
        if (disposed || mine !== generation) break;
        const phase = queue.length > 1 ? faster(planned, CATCH_UP) : planned;
        if (phase.banner) hooks.onBanner(phase.banner, phase.by);
        if (phase.by && phase.points) hooks.onPoints?.(phase.by, phase.points);
        hooks.onTally?.(phase.tally ?? null);
        highlight(phase.highlight ?? []);
        const skip = held();
        const tweens = phase.ops
          .filter((op) => op.id !== skip)
          .map((op) => store.run(op));
        if (phase.ms > 0) await phaseEnd(phase.ms, tweens);
      }
      if (!disposed) highlight([]);
      if (disposed || mine !== generation) continue; // skipTo already settled the scene
      store.snapTo(job.final, held()); // guarantee the exact end state
      hooks.onDone(job.seq);
    }
    running = false;
    if (!disposed) hooks.onBusy(false);
  }

  /** Drop everything in flight and jump straight to `final`. */
  function skipTo(final: readonly SpriteTarget[], seq: number | null) {
    generation += 1;
    queue.length = 0;
    wake?.();
    store.snapTo(final);
    expected = statesFromTargets(final);
    hooks.onDone(seq);
  }

  return {
    /** Where sprites will be after the queue drains. */
    get expected(): ReadonlyMap<string, SpriteState> {
      return expected;
    },
    get busy() {
      return running;
    },
    play(phases: Phase[], final: readonly SpriteTarget[], seq: number | null) {
      expected = statesFromTargets(final);
      queue.push({ phases, final, seq });
      void pump();
    },
    /** Jump to `final` without animating (the first position shown). */
    snap(final: readonly SpriteTarget[], seq: number | null) {
      skipTo(final, seq);
    },
    reset() {
      skipTo([], null);
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      wake?.();
    },
  };
}
export type Choreographer = ReturnType<typeof createChoreographer>;
