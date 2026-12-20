import {
  type Phase,
  type SpriteState,
  statesFromTargets,
} from './choreography';
import type { SpriteStore } from './sprites';
import type { SpriteTarget } from './spritePlan';

export interface ChoreographerHooks {
  onBanner(text: string): void;
  onBusy(busy: boolean): void;
  /** Everything queued up to and including `seq` has finished (or been snapped to). */
  onDone(seq: number | null): void;
}

interface Job {
  phases: Phase[];
  final: readonly SpriteTarget[];
  seq: number | null;
}

/** More than this many waiting jobs means we are behind: skip ahead instead of replaying. */
const MAX_QUEUE = 3;

/**
 * Runs choreography phases on the sprite store, one job at a time. Jobs queue up, so an update
 * that arrives mid-animation (the opponent replying) waits its turn. `expected` is where sprites
 * will be once everything queued has finished; plan the next update against it.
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
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wake: (() => void) | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(() => {
        timer = null;
        wake = null;
        resolve();
      }, ms);
    });

  const interruptSleep = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    wake?.();
    wake = null;
  };

  async function pump() {
    if (running) return;
    running = true;
    hooks.onBusy(true);
    while (queue.length > 0 && !disposed) {
      const job = queue.shift()!;
      const mine = generation;
      for (const phase of job.phases) {
        if (phase.banner) hooks.onBanner(phase.banner);
        for (const op of phase.ops) store.run(op);
        if (phase.ms > 0) await sleep(phase.ms);
        if (disposed || mine !== generation) break;
      }
      if (disposed || mine !== generation) continue; // skipTo already settled the scene
      store.snapTo(job.final); // guarantee the exact end state
      hooks.onDone(job.seq);
    }
    running = false;
    if (!disposed) hooks.onBusy(false);
  }

  /** Drop everything in flight and jump straight to `final`. */
  function skipTo(final: readonly SpriteTarget[], seq: number | null) {
    generation += 1;
    queue.length = 0;
    interruptSleep();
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
      if (queue.length >= MAX_QUEUE) {
        skipTo(final, seq);
        return;
      }
      queue.push({ phases, final, seq });
      void pump();
    },
    /** Jump to `final` without animating (resize, missed updates). */
    snap(final: readonly SpriteTarget[], seq: number | null) {
      skipTo(final, seq);
    },
    reset() {
      skipTo([], null);
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      interruptSleep();
    },
  };
}
export type Choreographer = ReturnType<typeof createChoreographer>;
