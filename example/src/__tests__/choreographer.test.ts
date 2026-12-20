import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { createChoreographer } from '../choreographer';
import type { Op, Phase } from '../choreography';
import type { SpriteStore } from '../sprites';
import type { SpriteTarget } from '../spritePlan';

/** A store that only records what it was asked to do. */
function fakeStore() {
  const log: string[] = [];
  const store = {
    sprites: [],
    get: () => {
      throw new Error('unused');
    },
    run: (op: Op) => log.push(`run:${op.id}`),
    snapTo: (targets: readonly SpriteTarget[]) =>
      log.push(`snap:${targets.map((t) => t.id).join(',')}`),
    dispose: () => {},
  } as unknown as SpriteStore;
  return { store, log };
}

const phase = (id: string, ms: number, banner?: string): Phase => ({
  ops: [{ id, ms }],
  ms,
  ...(banner ? { banner } : {}),
});
const target = (id: string): SpriteTarget => ({ id, x: 0, y: 0, opacity: 1 });

function setup() {
  const { store, log } = fakeStore();
  const done: (number | null)[] = [];
  const busy: boolean[] = [];
  const banners: string[] = [];
  const c = createChoreographer(store, {
    onBanner: (t) => banners.push(t),
    onBusy: (b) => busy.push(b),
    onDone: (s) => done.push(s),
  });
  return { c, log, done, busy, banners };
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

  it('skips ahead instead of replaying when too far behind', async () => {
    const { c, log, done } = setup();
    for (let seq = 1; seq <= 5; seq++) {
      c.play([phase(`p${seq}`, 100)], [target(`t${seq}`)], seq);
    }
    await advance(0);
    // The fifth job found a full queue, so everything jumped to its final state.
    expect(log).toContain('snap:t5');
    expect(done).toContain(5);
    await advance(2000);
    expect(log.filter((l) => l.startsWith('run:')).length).toBeLessThan(5);
    expect(done[done.length - 1]).toBe(5);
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
