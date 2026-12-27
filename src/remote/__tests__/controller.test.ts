import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import type { Snapshot } from '../../game';
import { ApiError, type GameWatcher } from '../client';
import {
  type RemoteGameApi,
  RemoteGameController,
  type RemoteGameState,
} from '../controller';
import type { GameUpdates, GameView } from '../types';

const snap = (seq: number, extra: Partial<Snapshot> = {}): Snapshot => ({
  seq,
  turn: 'me',
  round: 1,
  dealer: 'opp',
  phase: 'playing',
  winner: null,
  table: [],
  hand: [],
  opponentHandCount: 5,
  deckCount: 30,
  captured: { me: 0, opp: 0 },
  scores: { me: 0, opp: 0 },
  soplo: [],
  ronda: false,
  rondaCalled: { me: false, opp: false },
  events: [{ type: 'deal' }],
  ...extra,
});

/** A scripted server: a list of snapshots and whose turn it is. */
function fakeServer(initial: number, turnMine = true) {
  const s = {
    snaps: Array.from({ length: initial + 1 }, (_, i) => snap(i)),
    yourTurn: turnMine,
    status: 'active' as 'active' | 'finished',
    calls: [] as string[],
    failNext: null as ApiError | null,
  };
  const view = (): GameView => ({
    id: 'g1',
    opponent: 'bob',
    status: s.status,
    winner: null,
    endReason: null,
    yourTurn: s.yourTurn,
    deadline: null,
    updatedAt: 0,
    snapshot: s.snaps[s.snaps.length - 1]!,
  });
  const maybeFail = () => {
    if (s.failNext) {
      const e = s.failNext;
      s.failNext = null;
      throw e;
    }
  };
  const api: RemoteGameApi = {
    async game() {
      s.calls.push('game');
      maybeFail();
      return view();
    },
    async updates(_id, after): Promise<GameUpdates> {
      s.calls.push(`updates:${after}`);
      maybeFail();
      return {
        snapshots: s.snaps.filter((x) => after === undefined || x.seq > after),
        game: view(),
      };
    },
    async play(_id, move) {
      s.calls.push(`play:${move.card}${move.take ? `+${move.take}` : ''}`);
      maybeFail();
      // our move, then the opponent's reply is not played yet
      s.snaps.push(snap(s.snaps.length));
      s.yourTurn = false;
      return view();
    },
    async soplo() {
      s.calls.push('soplo');
      maybeFail();
      s.snaps.push(snap(s.snaps.length));
      return view();
    },
    async ronda() {
      s.calls.push('ronda');
      maybeFail();
      s.snaps.push(snap(s.snaps.length));
      return view();
    },
    async resign() {
      s.calls.push('resign');
      s.status = 'finished';
      return view();
    },
  };
  return { s, api };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('RemoteGameController', () => {
  let states: RemoteGameState[];
  const make = (api: RemoteGameApi, opts = {}) =>
    new RemoteGameController(api, 'g1', {
      onChange: (st) => states.push(st),
      ...opts,
    });
  const last = () => states[states.length - 1]!;

  beforeEach(() => {
    jest.useFakeTimers();
    states = [];
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens a game in progress showing the position without replaying its events', async () => {
    const { api } = fakeServer(7);
    const c = make(api);
    await c.start();
    expect(last().loading).toBe(false);
    expect(last().snapshot?.seq).toBe(7);
    expect(last().snapshot?.events).toEqual([]);
    c.stop();
  });

  it('a brand new game keeps its deal to animate', async () => {
    const { api } = fakeServer(0);
    const c = make(api);
    await c.start();
    expect(last().snapshot?.events).toEqual([{ type: 'deal' }]);
    c.stop();
  });

  it('moves made while away are fed to the renderer one at a time, in order', async () => {
    const { api } = fakeServer(5);
    const c = make(api, { lastSeenSeq: 2 });
    await c.start();
    await flush();
    // first the position last seen, not replayed; the next waits for the renderer
    expect(last().snapshot).toMatchObject({ seq: 2, events: [] });
    c.onGameEvent({ type: 'animationsDone', seq: 2 });
    expect(last().snapshot).toMatchObject({
      seq: 3,
      events: [{ type: 'deal' }],
    });
    c.onGameEvent({ type: 'animationsDone', seq: 3 });
    expect(last().snapshot?.seq).toBe(4);
    // a stale "done" does not skip ahead
    c.onGameEvent({ type: 'animationsDone', seq: 3 });
    expect(last().snapshot?.seq).toBe(4);
    c.onGameEvent({ type: 'animationsDone', seq: 4 });
    expect(last().snapshot?.seq).toBe(5);
    c.stop();
  });

  it('carries on if the renderer never says it is done', async () => {
    const { api } = fakeServer(4);
    const c = make(api, { lastSeenSeq: 2, animationTimeoutMs: 1000 });
    await c.start();
    expect(last().snapshot?.seq).toBe(2);
    jest.advanceTimersByTime(1000);
    expect(last().snapshot?.seq).toBe(3);
    jest.advanceTimersByTime(1000);
    expect(last().snapshot?.seq).toBe(4);
    c.stop();
  });

  it('sends a move on your turn, then shows the snapshot the server made for it', async () => {
    const { s, api } = fakeServer(1);
    const c = make(api);
    await c.start();
    c.onGameEvent({ type: 'play', card: 'clubs_7', take: ['hearts_3'] });
    await flush();
    expect(s.calls).toContain('play:clubs_7+hearts_3');
    expect(last().snapshot?.seq).toBe(2);
    expect(last().game?.yourTurn).toBe(false);
    c.stop();
  });

  it('a soplo claim goes to the server', async () => {
    const { s, api } = fakeServer(1);
    const c = make(api);
    await c.start();
    c.onGameEvent({ type: 'soplo' });
    await flush();
    expect(s.calls).toContain('soplo');
    c.stop();
  });

  it('a ronda announcement goes to the server', async () => {
    const { s, api } = fakeServer(1);
    const c = make(api);
    await c.start();
    c.onGameEvent({ type: 'ronda' });
    await flush();
    expect(s.calls).toContain('ronda');
    c.stop();
  });

  it('ignores a move when it is not your turn and puts the card back', async () => {
    const { s, api } = fakeServer(3, false);
    const c = make(api);
    await c.start();
    const before = last().snapshot;
    c.onGameEvent({ type: 'play', card: 'clubs_7' });
    await flush();
    expect(s.calls.some((x) => x.startsWith('play'))).toBe(false);
    // same position, a new object, no events: the renderer resets the dragged card
    expect(last().snapshot).not.toBe(before);
    expect(last().snapshot).toEqual({ ...before, events: [] });
    c.stop();
  });

  it('does not send a second move while one is in flight', async () => {
    const { s, api } = fakeServer(1);
    const c = make(api);
    await c.start();
    c.onGameEvent({ type: 'play', card: 'clubs_7' });
    c.onGameEvent({ type: 'play', card: 'clubs_6' });
    await flush();
    expect(s.calls.filter((x) => x.startsWith('play'))).toEqual([
      'play:clubs_7',
    ]);
    c.stop();
  });

  it('a refused move is reported, the card goes back, and the controller catches up', async () => {
    const { s, api } = fakeServer(2);
    const c = make(api);
    await c.start();
    s.failNext = new ApiError(422, 'illegal_move', 'no');
    c.onGameEvent({ type: 'play', card: 'clubs_7' });
    await flush();
    expect(last().error).toMatchObject({ code: 'illegal_move' });
    expect(last().snapshot?.events).toEqual([]);

    // not_your_turn means the position moved: fetch it
    s.snaps.push(snap(3));
    s.failNext = new ApiError(409, 'not_your_turn');
    c.onGameEvent({ type: 'play', card: 'clubs_7' });
    await flush();
    expect(last().snapshot?.seq).toBe(3);
    c.stop();
  });

  it('polls for the opponent, quickly when you wait and slowly on your turn', async () => {
    const { s, api } = fakeServer(1, false);
    const c = make(api, { pollMs: 1000 });
    await c.start();
    s.snaps.push(snap(2));
    s.yourTurn = true;
    await jest.advanceTimersByTimeAsync(1000);
    expect(last().snapshot?.seq).toBe(2);
    expect(last().game?.yourTurn).toBe(true);
    // now it is your turn: the next poll is 4x later
    const n = s.calls.length;
    await jest.advanceTimersByTimeAsync(3999);
    expect(s.calls.length).toBe(n);
    await jest.advanceTimersByTimeAsync(1);
    expect(s.calls.length).toBeGreaterThan(n);
    c.stop();
  });

  it('keeps polling after a network error and recovers', async () => {
    const { s, api } = fakeServer(1, false);
    const c = make(api, { pollMs: 1000 });
    await c.start();
    s.failNext = new ApiError(0, 'network');
    await jest.advanceTimersByTimeAsync(1000);
    expect(last().error).toMatchObject({ code: 'network' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(last().error).toBeNull();
    c.stop();
  });

  it('stops polling once the game is finished and everything is shown', async () => {
    const { s, api } = fakeServer(2, false);
    const c = make(api, { pollMs: 1000 });
    await c.start();
    s.status = 'finished';
    await jest.advanceTimersByTimeAsync(1000);
    const n = s.calls.length;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(s.calls.length).toBe(n);
    expect(last().game?.status).toBe('finished');
    c.stop();
  });

  it('pause stops polling and refresh resumes it', async () => {
    const { s, api } = fakeServer(1, false);
    const c = make(api, { pollMs: 1000 });
    await c.start();
    c.pause();
    const n = s.calls.length;
    await jest.advanceTimersByTimeAsync(5000);
    expect(s.calls.length).toBe(n);
    s.snaps.push(snap(2));
    await c.refresh();
    expect(last().snapshot?.seq).toBe(2);
    await jest.advanceTimersByTimeAsync(1000);
    expect(s.calls.length).toBeGreaterThan(n + 1);
    c.stop();
  });

  it('resigning ends the game', async () => {
    const { api } = fakeServer(2);
    const c = make(api);
    await c.start();
    await c.resign();
    expect(last().game?.status).toBe('finished');
    c.stop();
  });

  it('reports a game that cannot be opened', async () => {
    const { s, api } = fakeServer(1);
    s.failNext = new ApiError(404, 'not_found');
    const c = make(api);
    await c.start();
    expect(last()).toMatchObject({
      loading: false,
      snapshot: null,
      error: { code: 'not_found' },
    });
    c.stop();
  });

  describe('with a server that pushes', () => {
    const pushing = (initial: number, turnMine: boolean) => {
      const { s, api } = fakeServer(initial, turnMine);
      const watchers: GameWatcher[] = [];
      const stopped: number[] = [];
      api.watch = (_id, w) => {
        const n = watchers.push(w) - 1;
        return () => stopped.push(n);
      };
      return { s, api, watchers, stopped };
    };

    it("shows the opponent's move at once, and polls slowly while connected", async () => {
      const { s, api, watchers } = pushing(1, false);
      const c = make(api, { pollMs: 1000 });
      await c.start();
      watchers[0]!.onLive(true);
      s.snaps.push(snap(2));
      watchers[0]!.onChange();
      await flush();
      expect(last().snapshot?.seq).toBe(2);
      const n = s.calls.length;
      await jest.advanceTimersByTimeAsync(3900);
      expect(s.calls.length).toBe(n);
      watchers[0]!.onLive(false);
      await jest.advanceTimersByTimeAsync(1000);
      expect(s.calls.length).toBe(n + 1);
      c.stop();
    });

    it('stops watching in the background, when finished and when closed', async () => {
      const { s, api, watchers, stopped } = pushing(1, false);
      const c = make(api);
      await c.start();
      c.pause();
      expect(stopped).toEqual([0]);
      await c.refresh();
      expect(watchers).toHaveLength(2);
      s.status = 'finished';
      watchers[1]!.onChange();
      await flush();
      expect(stopped).toEqual([0, 1]);
      await c.refresh();
      expect(watchers).toHaveLength(2);
      c.stop();
    });

    it('a slow answer does not bring back an older view of the game', async () => {
      const { api, watchers } = pushing(1, false);
      const c = make(api);
      await c.start();
      const real = api.updates;
      const at = (updatedAt: number, yourTurn: boolean) => async () => {
        const u = await real('g1', 1);
        return { ...u, game: { ...u.game, updatedAt, yourTurn } };
      };
      api.updates = at(20, true);
      watchers[0]!.onChange();
      await flush();
      api.updates = at(10, false);
      watchers[0]!.onChange();
      await flush();
      expect(last().game).toMatchObject({ updatedAt: 20, yourTurn: true });
      c.stop();
    });
  });
});
