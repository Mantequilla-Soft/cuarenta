import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ApiError, CuarentaClient } from '../client';
import type { OpenStream } from '../stream';

type Call = { url: string; init: any };

/** A server that logs people in and answers whatever else you script. */
function setup(opts: { ttlMs?: number } = {}) {
  const clock = { t: 1_000_000 };
  const calls: Call[] = [];
  let minted = 0;
  const routes: Record<string, (init: any) => { status: number; body: any }> =
    {};
  const fetchFake = (async (url: string, init: any) => {
    calls.push({ url, init });
    const path = url.replace('https://x.test/cuarenta', '').split('?')[0]!;
    let r: { status: number; body: any };
    if (path === '/auth/challenge')
      r = { status: 200, body: { challenge: `c${++minted}` } };
    else if (path === '/auth/verify')
      r = {
        status: 200,
        body: {
          token: `t${minted}`,
          expiresAt: clock.t + (opts.ttlMs ?? 3_600_000),
        },
      };
    else
      r = routes[path]?.(init) ?? { status: 404, body: { error: 'not_found' } };
    return { status: r.status, json: async () => r.body } as Response;
  }) as unknown as typeof fetch;
  const streams: Parameters<OpenStream>[0][] = [];
  const closed: number[] = [];
  const sign = jest.fn(async (c: string) => `sig-of-${c}`);
  const client = new CuarentaClient({
    baseUrl: 'https://x.test/cuarenta/',
    username: 'alice',
    sign,
    fetch: fetchFake,
    stream: (o) => {
      const n = streams.push(o) - 1;
      return () => closed.push(n);
    },
    now: () => clock.t,
  });
  return { client, clock, calls, routes, sign, streams, closed };
}
const authPaths = (calls: Call[]) =>
  calls.filter((c) => c.url.includes('/auth/')).length;

describe('CuarentaClient login', () => {
  it('signs in on first use: challenge, sign, verify, then calls with the token', async () => {
    const { client, calls, routes, sign } = setup();
    routes['/me'] = () => ({ status: 200, body: { ok: 1 } });
    routes['/games'] = () => ({ status: 200, body: { games: [] } });
    await client.games();
    expect(sign).toHaveBeenCalledWith('c1');
    const verify = calls.find((c) => c.url.endsWith('/auth/verify'))!;
    expect(JSON.parse(verify.init.body)).toEqual({
      username: 'alice',
      challenge: 'c1',
      signature: 'sig-of-c1',
    });
    const games = calls.find((c) => c.url.endsWith('/games'))!;
    expect(games.init.headers.authorization).toBe('Bearer t1');
  });

  it('reuses the token, and signs again shortly before it expires', async () => {
    const { client, clock, routes, calls } = setup({ ttlMs: 10 * 60_000 });
    routes['/games'] = () => ({ status: 200, body: { games: [] } });
    await client.games();
    await client.games();
    expect(authPaths(calls)).toBe(2); // one login: challenge + verify
    clock.t += 9 * 60_000 + 1; // under a minute left
    await client.games();
    expect(authPaths(calls)).toBe(4);
    expect(calls.at(-1)!.init.headers.authorization).toBe('Bearer t2');
  });

  it('simultaneous calls share one login', async () => {
    const { client, routes, calls } = setup();
    routes['/games'] = () => ({ status: 200, body: { games: [] } });
    await Promise.all([client.games(), client.games(), client.games()]);
    expect(authPaths(calls)).toBe(2);
  });

  it('a 401 from a token the server dropped signs in again and retries once', async () => {
    const { client, routes, calls } = setup();
    let n = 0;
    routes['/games'] = () =>
      ++n === 1
        ? { status: 401, body: { error: 'expired' } }
        : { status: 200, body: { games: [] } };
    expect(await client.games()).toEqual([]);
    expect(authPaths(calls)).toBe(4);
  });

  it('a 401 that persists is an error, not a loop', async () => {
    const { client, routes } = setup();
    routes['/games'] = () => ({ status: 401, body: { error: 'expired' } });
    await expect(client.games()).rejects.toMatchObject({
      status: 401,
      code: 'expired',
    });
  });

  it('server errors carry their code; a dead network is "network"', async () => {
    const { client, routes } = setup();
    routes['/games/g1/actions'] = () => ({
      status: 422,
      body: { error: 'illegal_move', message: 'nope' },
    });
    await expect(client.play('g1', { card: 'clubs_7' })).rejects.toMatchObject({
      status: 422,
      code: 'illegal_move',
      message: 'nope',
    });
    const dead = new CuarentaClient({
      baseUrl: 'https://x.test',
      username: 'alice',
      sign: async () => '',
      fetch: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    const e = await dead.games().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 0, code: 'network' });
  });

  it('builds the right requests', async () => {
    const { client, routes, calls } = setup();
    for (const p of [
      '/games/g1/updates',
      '/games/g1/actions',
      '/lobby/challenges',
      '/lobby/codes/join',
      '/lobby/challenges/c%2F1/accept',
    ])
      routes[p] = () => ({ status: 200, body: {} });
    await client.updates('g1', 4);
    await client.play('g1', { card: 'clubs_7', take: ['hearts_3'] });
    await client.soplo('g1');
    await client.challenge('bob');
    await client.joinCode('abc-def');
    await client.acceptChallenge('c/1');
    const sent = calls
      .filter((c) => !c.url.includes('/auth/'))
      .map((c) => [
        c.init.method,
        c.url.replace('https://x.test/cuarenta', ''),
        c.init.body && JSON.parse(c.init.body),
      ]);
    expect(sent).toEqual([
      ['GET', '/games/g1/updates?after=4', undefined],
      ['POST', '/games/g1/actions', { card: 'clubs_7', take: ['hearts_3'] }],
      ['POST', '/games/g1/actions', { soplo: true }],
      ['POST', '/lobby/challenges', { to: 'bob' }],
      ['POST', '/lobby/codes/join', { code: 'abc-def' }],
      ['POST', '/lobby/challenges/c%2F1/accept', {}],
    ]);
  });
});

describe('CuarentaClient.watch', () => {
  const start = async () => {
    jest.useFakeTimers();
    const t = setup();
    const log: string[] = [];
    const stop = t.client.watch('g1', {
      onChange: () => log.push('change'),
      onLive: (l) => log.push(l ? 'live' : 'lost'),
    });
    await jest.advanceTimersByTimeAsync(0);
    return { ...t, log, stop };
  };
  afterEach(() => {
    jest.useRealTimers();
  });

  it('signs in, opens the stream, and passes changes on (one on opening, to catch up)', async () => {
    const { streams, log } = await start();
    expect(streams[0]).toMatchObject({
      url: 'https://x.test/cuarenta/games/g1/stream',
      token: 't1',
    });
    streams[0]!.onOpen();
    streams[0]!.onEvent();
    expect(log).toEqual(['live', 'change', 'change']);
  });

  it('reconnects when the stream is lost, waiting longer each time', async () => {
    const { streams, log } = await start();
    streams[0]!.onOpen();
    streams[0]!.onClose(0);
    expect(log.at(-1)).toBe('lost');
    await jest.advanceTimersByTimeAsync(1000);
    expect(streams).toHaveLength(2);
    streams[1]!.onClose(0);
    await jest.advanceTimersByTimeAsync(1999);
    expect(streams).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(streams).toHaveLength(3);
  });

  it('signs in again when the token is refused', async () => {
    const { streams } = await start();
    streams[0]!.onClose(401);
    await jest.advanceTimersByTimeAsync(1000);
    expect(streams[1]!.token).toBe('t2');
  });

  it('gives up on a server without streams', async () => {
    const { streams } = await start();
    streams[0]!.onClose(404);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(streams).toHaveLength(1);
  });

  it('stopping closes the stream, or the attempt to reopen it', async () => {
    const a = await start();
    a.stop();
    expect(a.closed).toEqual([0]);
    const b = await start();
    b.streams[0]!.onClose(0);
    b.stop();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(b.streams).toHaveLength(1);
  });
});
