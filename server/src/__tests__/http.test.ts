import { describe, expect, it } from '@jest/globals';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Authenticator } from '../auth';
import { LobbyService } from '../lobby';
import { MemoryOfferStore } from '../offers';
import { GameService } from '../service';
import { MemoryStore } from '../store';
import { type KeyResolver, publicKeyOf, signMessage } from '../hive';
import { type HttpRequest, RateLimiter, createApi, serve } from '../http';

const SECRET = 'a-secret-that-is-comfortably-long-enough';
const key = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 1 : 7));
const keys: KeyResolver = {
  async getPostingAuthority(name) {
    return name === 'alice'
      ? { threshold: 1, keys: { [publicKeyOf(key)]: 1 } }
      : null;
  },
};

function setup(limit = 30) {
  const clock = { t: 1_700_000_000_000 };
  const auth = new Authenticator({ secret: SECRET, keys, now: () => clock.t });
  const games = new GameService({
    store: new MemoryStore(),
    now: () => clock.t,
  });
  const api = createApi({
    auth,
    games,
    lobby: new LobbyService({ games: games, offers: new MemoryOfferStore() }),
    loginLimiter: new RateLimiter(limit, 60_000, () => clock.t),
  });
  return { api, clock };
}

const req = (over: Partial<HttpRequest>): HttpRequest => ({
  method: 'GET',
  path: '/',
  headers: {},
  ip: '1.2.3.4',
  ...over,
});

type Body = Record<string, unknown>;

async function logIn(api: ReturnType<typeof setup>['api'], ip = '1.2.3.4') {
  const c = await api(
    req({
      method: 'POST',
      path: '/auth/challenge',
      body: { username: 'alice' },
      ip,
    })
  );
  const challenge = (c.body as Body).challenge as string;
  return api(
    req({
      method: 'POST',
      path: '/auth/verify',
      body: {
        username: 'alice',
        challenge,
        signature: signMessage(challenge, key),
      },
      ip,
    })
  );
}

describe('the login routes', () => {
  it('challenge, sign, verify, then call a protected route with the token', async () => {
    const { api } = setup();
    const verified = await logIn(api);
    expect(verified.status).toBe(200);
    const { token, username } = verified.body as Body;
    expect(username).toBe('alice');
    const me = await api(
      req({ path: '/me', headers: { authorization: `Bearer ${token}` } })
    );
    expect(me).toEqual({ status: 200, body: { username: 'alice' } });
  });
  it('protected routes answer 401 without a good token, and "expired" once it has', async () => {
    const { api, clock } = setup();
    expect((await api(req({ path: '/me' }))).body).toMatchObject({
      error: 'missing_token',
    });
    expect(
      (
        await api(
          req({ path: '/me', headers: { authorization: 'Bearer nope' } })
        )
      ).status
    ).toBe(401);
    const { token } = (await logIn(api)).body as Body;
    clock.t += 2 * 3_600_000;
    const late = await api(
      req({ path: '/me', headers: { authorization: `Bearer ${token}` } })
    );
    expect(late.status).toBe(401);
    expect(late.body).toMatchObject({ error: 'expired' });
  });
  it('a wrong signature is a 401, an unknown account a 401, a malformed request a 400', async () => {
    const { api } = setup();
    const c = await api(
      req({
        method: 'POST',
        path: '/auth/challenge',
        body: { username: 'alice' },
      })
    );
    const challenge = (c.body as Body).challenge as string;
    const bad = await api(
      req({
        method: 'POST',
        path: '/auth/verify',
        body: { username: 'alice', challenge, signature: 'ab'.repeat(65) },
      })
    );
    expect(bad.status).toBe(401);
    const ghost = await api(
      req({
        method: 'POST',
        path: '/auth/challenge',
        body: { username: 'ghost' },
      })
    );
    const gc = (ghost.body as Body).challenge as string;
    const gv = await api(
      req({
        method: 'POST',
        path: '/auth/verify',
        body: {
          username: 'ghost',
          challenge: gc,
          signature: signMessage(gc, key),
        },
      })
    );
    expect(gv.body).toMatchObject({ error: 'unknown_account' });
    for (const body of [undefined, [], 'x', {}, { username: 5 }]) {
      expect(
        (await api(req({ method: 'POST', path: '/auth/challenge', body })))
          .status
      ).toBe(400);
    }
  });
  it('never puts the token, a key or a signature in an error', async () => {
    const { api } = setup();
    const out = await api(
      req({
        method: 'POST',
        path: '/auth/verify',
        body: { username: 'alice', challenge: 'c', signature: 'sig-xyz' },
      })
    );
    expect(JSON.stringify(out)).not.toContain('sig-xyz');
  });
  it('rate limits the login routes per address, not the others', async () => {
    const { api, clock } = setup(3);
    const ask = (ip: string) =>
      api(
        req({
          method: 'POST',
          path: '/auth/challenge',
          body: { username: 'alice' },
          ip,
        })
      );
    for (let i = 0; i < 3; i++) expect((await ask('9.9.9.9')).status).toBe(200);
    expect((await ask('9.9.9.9')).status).toBe(429);
    expect((await ask('8.8.8.8')).status).toBe(200); // someone else is fine
    expect((await api(req({ path: '/health', ip: '9.9.9.9' }))).status).toBe(
      200
    );
    clock.t += 61_000;
    expect((await ask('9.9.9.9')).status).toBe(200); // the window moved on
  });
  it('knows its routes and methods', async () => {
    const { api } = setup();
    expect((await api(req({ path: '/health' }))).body).toEqual({ ok: true });
    expect((await api(req({ path: '/nope' }))).status).toBe(404);
    expect(
      (await api(req({ method: 'GET', path: '/auth/challenge' }))).status
    ).toBe(405);
    expect((await api(req({ method: 'POST', path: '/me' }))).status).toBe(405);
  });
  it('reports Hive being unreachable as 503, and hides unexpected bugs behind a plain 500', async () => {
    const down = new Authenticator({
      secret: SECRET,
      keys: {
        getPostingAuthority: async () => {
          throw new Error('node down');
        },
      },
    });
    const g1 = new GameService({ store: new MemoryStore() });
    const api = createApi({
      auth: down,
      games: g1,
      lobby: new LobbyService({ games: g1, offers: new MemoryOfferStore() }),
    });
    const c = await api(
      req({
        method: 'POST',
        path: '/auth/challenge',
        body: { username: 'alice' },
      })
    );
    const challenge = (c.body as Body).challenge as string;
    const out = await api(
      req({
        method: 'POST',
        path: '/auth/verify',
        body: {
          username: 'alice',
          challenge,
          signature: signMessage(challenge, key),
        },
      })
    );
    expect(out.status).toBe(503);

    const logged: string[] = [];
    const broken = {
      authenticate() {
        throw new TypeError('secret detail');
      },
    } as unknown as Authenticator;
    const g2 = new GameService({ store: new MemoryStore() });
    const out500 = await createApi({
      auth: broken,
      games: g2,
      lobby: new LobbyService({ games: g2, offers: new MemoryOfferStore() }),
      log: (l) => logged.push(l),
    })(req({ path: '/me' }));
    expect(out500).toEqual({ status: 500, body: { error: 'internal' } });
    expect(logged).toEqual(['request failed: secret detail']);
  });
});

describe('over a real socket', () => {
  const call = (
    port: number,
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = {}
  ) =>
    new Promise<{ status: number; json: Body }>((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port,
          method,
          path,
          headers: { 'content-type': 'application/json', ...headers },
        },
        (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () =>
            resolve({ status: res.statusCode!, json: JSON.parse(text) })
          );
        }
      );
      r.on('error', reject);
      r.end(body);
    });

  it('serves the whole login and a protected call as JSON', async () => {
    const { api } = setup();
    const server = serve(api);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const c = await call(
        port,
        'POST',
        '/auth/challenge',
        JSON.stringify({ username: 'alice' })
      );
      expect(c.status).toBe(200);
      const challenge = c.json.challenge as string;
      const v = await call(
        port,
        'POST',
        '/auth/verify',
        JSON.stringify({
          username: 'alice',
          challenge,
          signature: signMessage(challenge, key),
        })
      );
      expect(v.status).toBe(200);
      const me = await call(port, 'GET', '/me', undefined, {
        authorization: `Bearer ${v.json.token}`,
      });
      expect(me).toEqual({ status: 200, json: { username: 'alice' } });
      expect(
        (await call(port, 'POST', '/auth/challenge', '{not json')).status
      ).toBe(400);
      expect(
        (
          await call(
            port,
            'POST',
            '/auth/challenge',
            JSON.stringify({ username: 'x'.repeat(20000) })
          )
        ).status
      ).toBe(400);
      expect((await call(port, 'GET', '/nope')).status).toBe(404);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('RateLimiter', () => {
  it('counts per key within a window', () => {
    let t = 0;
    const l = new RateLimiter(2, 1000, () => t);
    expect([l.allow('a'), l.allow('a'), l.allow('a'), l.allow('b')]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    t = 1000;
    expect(l.allow('a')).toBe(true);
  });
});
