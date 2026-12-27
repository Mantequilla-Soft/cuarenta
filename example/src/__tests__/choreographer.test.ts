import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { type ChoreographerHooks, createChoreographer } from '../choreographer';
import type { Op, Phase } from '../choreography';
import type { SpriteStore } from '../sprites';
import type { SpriteTarget } from '../spritePlan';

/** A store that only records what it was asked to do. */
function fakeStore(tween: (op: Op) => Promise<void>) {
  const log: string[] = [];
  const ran: Op[] = [];
  const store = {
    sprites: [],
    get: () => {
      throw new Error('unused');
    },
    run: (op: Op) => {
      log.push(`run:${op.id}`);
      ran.push(op);
      return tween(op);
    },
    snapTo: (targets: readonly SpriteTarget[], held?: string | null) =>
      log.push(
        `snap:${targets.map((t) => t.id).join(',')}${held ? ` held:${held}` : ''}`
      ),
    dispose: () => {},
  } as unknown as SpriteStore;
  return { store, log, ran };
}

const phase = (id: string, ms: number, banner?: string): Phase => ({
  ops: [{ id, ms }],
  ms,
  ...(banner ? { banner } : {}),
});
const target = (id: string): SpriteTarget => ({ id, x: 0, y: 0, opacity: 1 });

function setup(
  tween: (op: Op) => Promise<void> = () => Promise.resolve(),
  extra: Partial<ChoreographerHooks> = {}
) {
  const { store, log, ran } = fakeStore(tween);
  const done: (number | null)[] = [];
  const busy: boolean[] = [];
  const banners: string[] = [];
  const c = createChoreographer(store, {
    onBanner: (t) => banners.push(t),
    onBusy: (b) => busy.push(b),
    onDone: (s) => done.push(s),
    ...extra,
  });
  return { c, log, ran, done, busy, banners };
}

/** Let queued promise callbacks run after advancing fake timers. */
const advance = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('choreographer', () => {
  it('runs phases in order, waiting for each, then snaps to the final state and reports done', async () => {
    const { c, log, done } = setup();
    c.play([phase('a', 100), phase('b', 200)], [target('x')], 1);
    await advance(0);
    expect(log).toEqual(['run:a']);
    await advance(100);
    expect(log).toEqual(['run:a', 'run:b']);
    expect(done).toEqual([]);
    await advance(200);
    expect(log).toEqual(['run:a', 'run:b', 'snap:x']);
    expect(done).toEqual([1]);
  });

  it('is busy while running and idle afterwards', async () => {
    const { c, busy } = setup();
    c.play([phase('a', 50)], [target('x')], 1);
    await advance(0);
    expect(c.busy).toBe(true);
    await advance(50);
    expect(c.busy).toBe(false);
    expect(busy).toEqual([true, false]);
  });

  it('queues a second job behind the first (the opponent replying mid-animation)', async () => {
    const { c, log, done } = setup();
    c.play([phase('a', 100)], [target('x')], 1);
    c.play([phase('b', 100)], [target('y')], 2);
    await advance(0);
    expect(log).toEqual(['run:a']); // b has not started
    await advance(100);
    expect(done).toEqual([1]);
    expect(log).toEqual(['run:a', 'snap:x', 'run:b']);
    await advance(100);
    expect(done).toEqual([1, 2]);
  });

  it('plans against where sprites will end up once the queue drains', () => {
    const { c } = setup();
    c.play([phase('a', 100)], [target('x')], 1);
    c.play([phase('b', 100)], [target('y')], 2);
    expect([...c.expected.keys()]).toEqual(['y']);
  });

  it('fires banners when their phase starts', async () => {
    const { c, banners } = setup();
    c.play([phase('a', 100), phase('b', 100, 'Caída +2')], [], 1);
    await advance(0);
    expect(banners).toEqual([]);
    await advance(100);
    expect(banners).toEqual(['Caída +2']);
  });

  it('snap cancels the running job and jumps straight to the end state', async () => {
    const { c, log, done } = setup();
    c.play([phase('a', 1000), phase('b', 1000)], [target('x')], 1);
    await advance(10);
    c.snap([target('z')], 5);
    await advance(5000);
    expect(log).toEqual(['run:a', 'snap:z']); // phase b never ran, the job did not finish
    expect(done).toEqual([5]);
    expect(c.busy).toBe(false);
  });

  it('never skips: when far behind, every job still plays, only faster', async () => {
    const { c, log, ran, done } = setup();
    for (let seq = 1; seq <= 5; seq++) {
      c.play([phase(`p${seq}`, 100)], [target(`t${seq}`)], seq);
    }
    // The first starts at once; the next two have more than one job behind them.
    await advance(3 * 100 + 2 * 50);
    expect(log.filter((l) => l.startsWith('run:'))).toEqual(
      [1, 2, 3, 4, 5].map((n) => `run:p${n}`)
    );
    expect(ran.map((o) => o.ms)).toEqual([100, 50, 50, 100, 100]);
    expect(done).toEqual([1, 2, 3, 4, 5]);
  });

  it('waits for a tween that ends late before moving on', async () => {
    const { c, log } = setup(
      (op) => new Promise((r) => setTimeout(r, op.ms + 80))
    );
    c.play([phase('a', 100), phase('b', 100)], [target('x')], 1);
    await advance(150);
    expect(log).toEqual(['run:a']);
    await advance(40);
    expect(log).toEqual(['run:a', 'run:b']);
    await advance(150);
    expect(log).not.toContain('snap:x');
    await advance(40);
    expect(log).toContain('snap:x');
  });

  it('carries on if a tween never reports its end', async () => {
    const { c, done } = setup(() => new Promise(() => {}));
    c.play([phase('a', 100)], [target('x')], 1);
    await advance(300);
    expect(done).toEqual([]);
    await advance(400);
    expect(done).toEqual([1]);
  });

  it('outlines cards for their phase only, also when it is cut short', async () => {
    const outlined: string[] = [];
    const { c } = setup(undefined, {
      onHighlight: (ids) => outlined.push(ids.join(',')),
    });
    const lit = { ...phase('a', 100), highlight: ['x', 'y'] };
    c.play([phase('b', 100), lit, phase('c', 100)], [], 1);
    await advance(0);
    expect(outlined).toEqual([]);
    await advance(100);
    expect(outlined).toEqual(['x,y']);
    await advance(100);
    expect(outlined).toEqual(['x,y', '']);
    await advance(100);
    c.play([lit], [], 2);
    await advance(50);
    c.snap([], 3);
    await advance(0);
    expect(outlined).toEqual(['x,y', '', 'x,y', '']);
  });

  it('reports points once, and the tally until a phase without one', async () => {
    const said: string[] = [];
    const { c } = setup(undefined, {
      onPoints: (side, n) => said.push(`${side}+${n}`),
      onTally: (t) => said.push(t ? 'tally' : 'none'),
    });
    const zero = { me: 0, opp: 0 };
    const tally = { cards: zero, bonus: zero, scores: zero };
    c.play([{ ops: [], ms: 100, by: 'me', points: 6, tally }], [], 1);
    await advance(500);
    expect(said).toEqual(['me+6', 'tally']); // still up while nothing happens
    c.play([phase('a', 100)], [], 2);
    await advance(0);
    expect(said).toEqual(['me+6', 'tally', 'none']);
  });

  it('leaves the card under the finger alone, unless it is leaving', async () => {
    const { c, log } = setup(undefined, { held: () => 'a' });
    c.play([phase('a', 100)], [target('a')], 1);
    await advance(100);
    expect(log).toEqual(['snap:a held:a']);
    c.play([phase('a', 100)], [target('x')], 2);
    await advance(100);
    expect(log.slice(1)).toEqual(['run:a', 'snap:x']);
  });

  it('reset clears the scene and reports no sequence number', () => {
    const { c, log, done } = setup();
    c.reset();
    expect(log).toEqual(['snap:']);
    expect(done).toEqual([null]);
    expect(c.expected.size).toBe(0);
  });

  it('does nothing after dispose', async () => {
    const { c, log } = setup();
    c.play([phase('a', 100), phase('b', 100)], [target('x')], 1);
    await advance(0);
    c.dispose();
    await advance(1000);
    expect(log).toEqual(['run:a']);
  });
});
