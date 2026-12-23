import { describe, expect, it } from '@jest/globals';
import { Authenticator } from '../auth';
import { type KeyResolver, publicKeyOf, signMessage } from '../hive';
import { type HttpRequest, type HttpResponse, createApi } from '../http';
import { parseAction } from '../routes';
import { LobbyService } from '../lobby';
import { MemoryOfferStore } from '../offers';
import { GameService } from '../service';
import { MemoryStore } from '../store';

const SECRET = 'a-secret-that-is-comfortably-long-enough';
const priv = (n: number) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 5));
const KEYS: Record<string, Uint8Array> = {
  alice: priv(1),
  bob: priv(2),
  carol: priv(3),
};

const chain: KeyResolver = {
  async getPostingAuthority(name) {
    const k = KEYS[name];
    return k ? { threshold: 1, keys: { [publicKeyOf(k)]: 1 } } : null;
  },
};

type Body = Record<string, any>;

function setup() {
  const clock = { t: 1_700_000_000_000 };
  const auth = new Authenticator({
    secret: SECRET,
    keys: chain,
    now: () => clock.t,
  });
  let n = 0;
  const games = new GameService({
    store: new MemoryStore(),
    now: () => clock.t,
    newId: () => `game${n++}`,
    random: (() => {
      let x = 7;
      return () => (x = (x * 48271) % 2147483647) / 2147483647;
    })(),
  });
  const api = createApi({
    auth,
    games,
    lobby: new LobbyService({ games: games, offers: new MemoryOfferStore() }),
  });

  const call = (
    method: string,
    path: string,
    token?: string,
    body?: unknown
  ): Promise<HttpResponse> => {
    const [p, qs] = path.split('?');
    const req: HttpRequest = {
      method,
      path: p!,
      query: new URLSearchParams(qs ?? ''),
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
      ip: '1.1.1.1',
    };
    return api(req);
  };

  /** The app's login: ask for a challenge, sign it, send it back. */
  const login = async (name: string): Promise<string> => {
    const c = await call('POST', '/auth/challenge', undefined, {
      username: name,
    });
    const challenge = (c.body as Body).challenge as string;
    const v = await call('POST', '/auth/verify', undefined, {
      username: name,
      challenge,
      signature: signMessage(challenge, KEYS[name]!),
    });
    expect(v.status).toBe(200);
    return (v.body as Body).token as string;
  };

  return { api, call, login, games, clock };
}

describe('every route is protected unless it says otherwise', () => {
  it('the only public routes are health and the two login calls', () => {
    const { api } = setup();
    const open = api
      .routes()
      .filter((r) => r.access === 'public')
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    // If this list changes, someone opened a route to the world. That should be deliberate.
    expect(open).toEqual([
      'GET /health',
      'POST /auth/challenge',
      'POST /auth/verify',
    ]);
  });

  it('every other route answers 401 without a token, even for a game that does not exist', async () => {
    const { api, call } = setup();
    const protectedRoutes = api.routes().filter((r) => r.access === 'user');
    expect(protectedRoutes.length).toBeGreaterThanOrEqual(6);
    for (const r of protectedRoutes) {
      const path = r.path
        .replace(':id', 'nosuchgame')
        .replace(':code', 'NOCODE');
      for (const token of [undefined, 'garbage', 'Bearer x']) {
        const out = await call(r.method, path, token, {});
        expect([r.method, r.path, out.status]).toEqual([r.method, r.path, 401]);
      }
    }
  });
});

describe('playing through the API', () => {
  it('lists, shows and updates a game for each player from their own seat', async () => {
    const { call, login, games } = setup();
    const a = await login('alice');
    const b = await login('bob');
    const g = games.createGame('alice', 'bob');

    for (const [token, other] of [
      [a, 'bob'],
      [b, 'alice'],
    ] as const) {
      const list = (await call('GET', '/games', token)).body as Body;
      expect(list.games).toHaveLength(1);
      expect(list.games[0].id).toBe(g.id);
      expect(list.games[0].opponent).toBe(other);
      const one = await call('GET', `/games/${g.id}`, token);
      expect(one.status).toBe(200);
      expect((one.body as Body).snapshot.hand).toHaveLength(5);
    }
    const updates = (await call('GET', `/games/${g.id}/updates?after=-1`, a))
      .body as Body;
    expect(updates.snapshots).toHaveLength(1);
    expect(
      (await call('GET', `/games/${g.id}/updates?after=0`, a)).body
    ).toMatchObject({ snapshots: [] });
  });

  it('plays a whole game to the end with each player acting through their own token', async () => {
    const { call, login, games } = setup();
    const tokens: Record<string, string> = {
      alice: await login('alice'),
      bob: await login('bob'),
    };
    const g = games.createGame('alice', 'bob');

    let moves = 0;
    for (; moves < 3000; moves++) {
      const view = (await call('GET', `/games/${g.id}`, tokens.alice))
        .body as Body;
      if (view.status !== 'active') break;
      const mover = view.yourTurn ? 'alice' : 'bob';
      const snap = (
        (await call('GET', `/games/${g.id}/updates`, tokens[mover]))
          .body as Body
      ).snapshots[0];
      let action: Body;
      if (snap.soplo.length > 0) {
        action = { soplo: true };
      } else {
        let best: Body = {};
        let size = -1;
        for (const c of snap.hand) {
          for (const m of c.moves) {
            const n = m.take?.length ?? 0;
            if (n > size) {
              size = n;
              best = { card: c.id, ...(m.take ? { take: m.take } : {}) };
            }
          }
        }
        action = best;
      }
      const out = await call(
        'POST',
        `/games/${g.id}/actions`,
        tokens[mover],
        action
      );
      expect(out.status).toBe(200);
    }
    const done = (await call('GET', `/games/${g.id}`, tokens.bob)).body as Body;
    expect(done.status).toBe('finished');
    expect(done.endReason).toBe('score');
    expect(moves).toBeGreaterThan(40);
    // nothing more can be played
    const after = await call('POST', `/games/${g.id}/actions`, tokens.alice, {
      card: 'clubs_A',
    });
    expect(after.status).toBe(409);
    expect(after.body).toMatchObject({ error: 'game_over' });
    expect(
      ((await call('GET', '/games', tokens.bob)).body as Body).games[0].status
    ).toBe('finished');
  });

  it("resigning ends it in the opponent's favour", async () => {
    const { call, login, games } = setup();
    const a = await login('alice');
    const b = await login('bob');
    const g = games.createGame('alice', 'bob');
    const out = (await call('POST', `/games/${g.id}/resign`, a)).body as Body;
    expect(out).toMatchObject({
      status: 'finished',
      endReason: 'resign',
      winner: 'opp',
    });
    expect(((await call('GET', `/games/${g.id}`, b)).body as Body).winner).toBe(
      'me'
    );
    expect((await call('POST', `/games/${g.id}/resign`, b)).status).toBe(409);
  });
});

describe('who is calling comes from the token and nothing else', () => {
  it('a body that claims to be someone else is refused, or ignored', async () => {
    const { call, login, games } = setup();
    const a = await login('alice');
    const b = await login('bob');
    const g = games.createGame('alice', 'bob');
    const aliceToMove = ((await call('GET', `/games/${g.id}`, a)).body as Body)
      .yourTurn as boolean;
    const idle = aliceToMove ? b : a;
    const mover = aliceToMove ? a : b;
    const card = ((await call('GET', `/games/${g.id}`, mover)).body as Body)
      .snapshot.hand[0].id as string;

    // extra fields such as "username" are not part of an action
    const claim = await call('POST', `/games/${g.id}/actions`, idle, {
      card,
      username: aliceToMove ? 'alice' : 'bob',
    });
    expect(claim.status).toBe(400);
    // and the idle player simply is not the one to move, whatever they say
    const out = await call('POST', `/games/${g.id}/actions`, idle, { card });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ error: 'not_your_turn' });
    // the real mover can play it
    expect(
      (await call('POST', `/games/${g.id}/actions`, mover, { card })).status
    ).toBe(200);
  });

  it('a game you are not in looks exactly like one that does not exist', async () => {
    const { call, login, games } = setup();
    const carol = await login('carol');
    const g = games.createGame('alice', 'bob');
    const outsider = await call('GET', `/games/${g.id}`, carol);
    const missing = await call('GET', '/games/doesnotexist', carol);
    expect(outsider).toEqual(missing);
    expect(outsider.status).toBe(404);
    for (const [method, suffix, body] of [
      ['GET', '/updates', undefined],
      ['POST', '/actions', { card: 'clubs_A' }],
      ['POST', '/resign', undefined],
    ] as const) {
      const a = await call(method, `/games/${g.id}${suffix}`, carol, body);
      const b = await call(method, `/games/doesnotexist${suffix}`, carol, body);
      expect(a).toEqual(b);
      expect(a.status).toBe(404);
    }
    expect(((await call('GET', '/games', carol)).body as Body).games).toEqual(
      []
    );
  });

  it('an expired token is refused with "expired", so the app signs in again', async () => {
    const { call, login, games, clock } = setup();
    const a = await login('alice');
    const g = games.createGame('alice', 'bob');
    clock.t += 2 * 3_600_000;
    const out = await call('GET', `/games/${g.id}`, a);
    expect(out.status).toBe(401);
    expect(out.body).toMatchObject({ error: 'expired' });
  });
});

describe('what the API refuses', () => {
  it('malformed actions are 400 and change nothing', async () => {
    const { call, login, games } = setup();
    const a = await login('alice');
    const b = await login('bob');
    const g = games.createGame('alice', 'bob');
    const mover = ((await call('GET', `/games/${g.id}`, a)).body as Body)
      .yourTurn
      ? a
      : b;
    for (const body of [
      undefined,
      [],
      'clubs_A',
      {},
      { card: 7 },
      { card: 'clubs_9' },
      { card: 'rubies_A' },
      { card: 'clubs_A', take: 'hearts_3' },
      { card: 'clubs_A', take: ['nope'] },
      { card: 'clubs_A', take: Array(21).fill('hearts_3') },
      { card: 'clubs_A', extra: 1 },
      { soplo: false },
      { soplo: true, card: 'clubs_A' },
    ]) {
      const out = await call('POST', `/games/${g.id}/actions`, mover, body);
      expect([JSON.stringify(body), out.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
    }
    expect(
      ((await call('GET', `/games/${g.id}`, mover)).body as Body).snapshot.seq
    ).toBe(0);
  });

  it('rules violations are 422, and a bad "after" is 400', async () => {
    const { call, login, games } = setup();
    const a = await login('alice');
    const b = await login('bob');
    const g = games.createGame('alice', 'bob');
    const aliceFirst = ((await call('GET', `/games/${g.id}`, a)).body as Body)
      .yourTurn as boolean;
    const mover = aliceFirst ? a : b;
    const waiting = aliceFirst ? b : a;
    const theirs = ((await call('GET', `/games/${g.id}`, waiting)).body as Body)
      .snapshot.hand[0].id as string;
    // a card from the other player's hand
    expect(
      (await call('POST', `/games/${g.id}/actions`, mover, { card: theirs }))
        .status
    ).toBe(422);
    // nothing to claim
    expect(
      (await call('POST', `/games/${g.id}/actions`, mover, { soplo: true }))
        .status
    ).toBe(422);
    for (const after of ['abc', '1.5', '99999999999', '']) {
      expect(
        (await call('GET', `/games/${g.id}/updates?after=${after}`, mover))
          .status
      ).toBe(400);
    }
  });

  it('knows its paths and methods', async () => {
    const { call, login } = setup();
    const a = await login('alice');
    expect((await call('GET', '/nope', a)).status).toBe(404);
    expect((await call('GET', '/games/a/b/c', a)).status).toBe(404);
    expect((await call('DELETE', '/games/abc', a)).status).toBe(405);
    expect((await call('GET', '/games/abc/actions', a)).status).toBe(405);
    // ids that are not plain tokens never reach the handlers
    expect((await call('GET', '/games/..%2Fetc', a)).status).toBe(404);
    expect((await call('GET', `/games/${'x'.repeat(100)}`, a)).status).toBe(
      404
    );
  });
});

describe('parseAction', () => {
  it('accepts exactly the two shapes', () => {
    expect(parseAction({ soplo: true })).toEqual({ soplo: true });
    expect(parseAction({ card: 'clubs_7' })).toEqual({ card: 'clubs_7' });
    expect(
      parseAction({ card: 'clubs_7', take: ['hearts_3', 'spades_4'] })
    ).toEqual({
      card: 'clubs_7',
      take: ['hearts_3', 'spades_4'],
    });
  });
});

describe('the lobby over HTTP', () => {
  it('random matchmaking: the first seeker waits, the second is matched, both see the game', async () => {
    const { call, login } = setup();
    const [a, b] = [await login('alice'), await login('bob')];

    const first = await call('POST', '/lobby/seek', a);
    expect(first.status).toBe(200);
    expect((first.body as Body).status).toBe('waiting');
    expect(((await call('GET', '/lobby', a)).body as Body).seek).not.toBeNull();

    const second = await call('POST', '/lobby/seek', b);
    const game = (second.body as Body).game as Body;
    expect((second.body as Body).status).toBe('matched');
    expect(game.opponent).toBe('alice');

    // alice's seek is gone and the game is in her list
    expect(((await call('GET', '/lobby', a)).body as Body).seek).toBeNull();
    const list = (await call('GET', '/games', a)).body as Body;
    expect(list.games.map((g: Body) => g.id)).toEqual([game.id]);
  });

  it('friends: challenge by username, the other side accepts, a stranger cannot', async () => {
    const { call, login } = setup();
    const [a, b, c] = [
      await login('alice'),
      await login('bob'),
      await login('carol'),
    ];
    const sent = await call('POST', '/lobby/challenges', a, { to: '@Bob' });
    expect((sent.body as Body).status).toBe('sent');
    const id = (sent.body as Body).challenge.id as string;

    const lobbyB = (await call('GET', '/lobby', b)).body as Body;
    expect(lobbyB.incoming).toMatchObject([{ id, with: 'alice' }]);
    expect(
      ((await call('GET', '/lobby', a)).body as Body).outgoing
    ).toMatchObject([{ id, with: 'bob' }]);

    // the challenger cannot accept their own challenge; a bystander cannot even see it
    for (const t of [a, c]) {
      const out = await call('POST', `/lobby/challenges/${id}/accept`, t);
      expect([out.status, out.body]).toEqual([404, { error: 'not_found' }]);
    }
    const done = await call('POST', `/lobby/challenges/${id}/accept`, b);
    expect(done.status).toBe(200);
    expect(((done.body as Body).game as Body).opponent).toBe('alice');
    // it can be accepted only once
    expect(
      (await call('POST', `/lobby/challenges/${id}/accept`, b)).status
    ).toBe(404);
  });

  it('challenge input is checked: yourself and malformed names are refused', async () => {
    const { call, login } = setup();
    const a = await login('alice');
    expect(
      (await call('POST', '/lobby/challenges', a, { to: 'alice' })).status
    ).toBe(400);
    for (const to of [undefined, 42, '', 'x', 'a b c']) {
      const out = await call('POST', '/lobby/challenges', a, { to });
      expect(out.status).toBe(400);
    }
  });

  it('private codes: create, join, and a wrong code is a plain 404', async () => {
    const { call, login } = setup();
    const [a, b] = [await login('alice'), await login('bob')];
    const made = (await call('POST', '/lobby/codes', a)).body as Body;
    expect(made.code).toMatch(/^[A-Z2-9]{6}$/);

    const wrong = await call('POST', '/lobby/codes/join', b, {
      code: 'ZZZZZZ',
    });
    expect([wrong.status, wrong.body]).toEqual([404, { error: 'not_found' }]);
    expect(
      (await call('POST', '/lobby/codes/join', a, { code: made.code })).status
    ).toBe(400);

    const joined = await call('POST', '/lobby/codes/join', b, {
      code: String(made.code).toLowerCase(),
    });
    expect(joined.status).toBe(200);
    expect(((joined.body as Body).game as Body).opponent).toBe('alice');
    // a code is single use
    expect(
      (await call('POST', '/lobby/codes/join', b, { code: made.code })).status
    ).toBe(404);
  });

  it('guessing codes is rate limited', async () => {
    const { call, login } = setup();
    const b = await login('bob');
    let last = 0;
    for (let i = 0; i < 12; i++)
      last = (await call('POST', '/lobby/codes/join', b, { code: 'AAAAAA' }))
        .status;
    expect(last).toBe(429);
  });

  it('cancelling works for the owner and looks like "not found" for anyone else', async () => {
    const { call, login } = setup();
    const [a, b] = [await login('alice'), await login('bob')];
    const code = ((await call('POST', '/lobby/codes', a)).body as Body).code;
    expect((await call('POST', `/lobby/codes/${code}/cancel`, b)).status).toBe(
      404
    );
    expect((await call('POST', `/lobby/codes/${code}/cancel`, a)).status).toBe(
      200
    );
    expect((await call('POST', '/lobby/codes/join', b, { code })).status).toBe(
      404
    );

    await call('POST', '/lobby/seek', a);
    expect((await call('POST', '/lobby/seek/cancel', a)).status).toBe(200);
    expect(((await call('GET', '/lobby', a)).body as Body).seek).toBeNull();
  });
});
