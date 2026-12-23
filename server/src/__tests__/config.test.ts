import { describe, expect, it } from '@jest/globals';
import { Authenticator } from '../auth';
import { loadConfig } from '../config';
import { DevKeys, devPrivateKey, devRoutes } from '../dev';
import { signMessage } from '../hive';
import { createApi } from '../http';
import { LobbyService } from '../lobby';
import { MemoryOfferStore } from '../offers';
import { GameService } from '../service';
import { MemoryStore } from '../store';

const SECRET = 'x'.repeat(40);
const fails = (env: Record<string, string>) => {
  try {
    loadConfig(env);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

describe('loadConfig', () => {
  it('has sensible defaults once a secret is given', () => {
    const c = loadConfig({ CUARENTA_JWT_SECRET: SECRET });
    expect(c).toMatchObject({
      port: 3000,
      host: '127.0.0.1',
      dbPath: './data/cuarenta.db',
      dev: false,
      trustProxy: false,
    });
    expect(c.turnMs).toBe(48 * 3_600_000);
    expect(c.hiveNodes).toBeUndefined();
  });
  it('refuses to start without a proper secret outside dev', () => {
    expect(fails({})).toMatch(/CUARENTA_JWT_SECRET is required/);
    expect(fails({ CUARENTA_JWT_SECRET: 'short' })).toMatch(/32/);
  });
  it('reads the other settings', () => {
    const c = loadConfig({
      CUARENTA_JWT_SECRET: SECRET,
      CUARENTA_PORT: '8080',
      CUARENTA_HOST: '0.0.0.0',
      CUARENTA_DB: '/var/lib/c.db',
      CUARENTA_TURN_HOURS: '24',
      CUARENTA_HIVE_NODES: 'https://a.example, https://b.example',
      CUARENTA_TRUST_PROXY: '1',
    });
    expect(c).toMatchObject({
      port: 8080,
      host: '0.0.0.0',
      dbPath: '/var/lib/c.db',
      trustProxy: true,
    });
    expect(c.turnMs).toBe(24 * 3_600_000);
    expect(c.hiveNodes).toEqual(['https://a.example', 'https://b.example']);
    expect(
      fails({ CUARENTA_JWT_SECRET: SECRET, CUARENTA_PORT: 'abc' })
    ).toMatch(/CUARENTA_PORT/);
    expect(
      fails({ CUARENTA_JWT_SECRET: SECRET, CUARENTA_TURN_HOURS: '0' })
    ).toMatch(/CUARENTA_TURN_HOURS/);
  });
  it('dev mode runs without a secret (a random one) and says so', () => {
    const c = loadConfig({ CUARENTA_DEV: '1' });
    expect(c.dev).toBe(true);
    expect(c.jwtSecret.length).toBeGreaterThanOrEqual(32);
    expect(c.notes.join(' ')).toMatch(/DEV MODE/);
    expect(c.notes.join(' ')).toMatch(/random one/);
    expect(loadConfig({ CUARENTA_DEV: '1' }).jwtSecret).not.toBe(c.jwtSecret);
  });
  it('dev mode refuses production and anything but localhost', () => {
    expect(fails({ CUARENTA_DEV: '1', NODE_ENV: 'production' })).toMatch(
      /production/
    );
    expect(fails({ CUARENTA_DEV: '1', CUARENTA_HOST: '0.0.0.0' })).toMatch(
      /localhost/
    );
    expect(fails({ CUARENTA_DEV: '1', CUARENTA_HOST: '192.168.1.5' })).toMatch(
      /localhost/
    );
    expect(fails({ CUARENTA_DEV: '1', CUARENTA_HOST: '::1' })).toBeNull();
    expect(
      fails({
        CUARENTA_DEV: '0',
        CUARENTA_HOST: '0.0.0.0',
        CUARENTA_JWT_SECRET: SECRET,
      })
    ).toBeNull();
  });
});

describe('dev mode', () => {
  const rig = () => {
    const games = new GameService({ store: new MemoryStore() });
    const auth = new Authenticator({ secret: SECRET, keys: new DevKeys() });
    return {
      games,
      auth,
      api: createApi({
        auth,
        games,
        lobby: new LobbyService({
          games: games,
          offers: new MemoryOfferStore(),
        }),
        extraRoutes: devRoutes(games),
      }),
    };
  };

  it('any account can log in with its public test key, and only with that one', async () => {
    const { auth } = rig();
    const { challenge } = auth.issueChallenge('whoever');
    const s = await auth.verify(
      'whoever',
      challenge,
      signMessage(challenge, devPrivateKey('whoever'))
    );
    expect(s.username).toBe('whoever');
    const c2 = auth.issueChallenge('whoever').challenge;
    await expect(
      auth.verify('whoever', c2, signMessage(c2, devPrivateKey('someone-else')))
    ).rejects.toThrow();
    expect(devPrivateKey('alice')).toEqual(devPrivateKey('alice'));
    expect(devPrivateKey('alice')).not.toEqual(devPrivateKey('bob'));
  });
  it('can start a game for two accounts', async () => {
    const { api, games } = rig();
    const out = await api({
      method: 'POST',
      path: '/dev/games',
      headers: {},
      body: { a: 'alice', b: 'bob' },
      ip: '1',
    });
    expect(out.status).toBe(200);
    expect(games.list('alice')).toHaveLength(1);
    const bad = await api({
      method: 'POST',
      path: '/dev/games',
      headers: {},
      body: { a: 'alice', b: 'alice' },
      ip: '1',
    });
    expect(bad.status).toBe(400);
    expect(
      (
        await api({
          method: 'POST',
          path: '/dev/games',
          headers: {},
          body: { a: 1 },
          ip: '1',
        })
      ).status
    ).toBe(400);
  });
  it('the production API has no /dev routes at all', async () => {
    const games = new GameService({ store: new MemoryStore() });
    const auth = new Authenticator({ secret: SECRET, keys: new DevKeys() });
    const api = createApi({
      auth,
      games,
      lobby: new LobbyService({ games: games, offers: new MemoryOfferStore() }),
    });
    expect(api.routes().some((r) => r.path.startsWith('/dev'))).toBe(false);
    const out = await api({
      method: 'POST',
      path: '/dev/games',
      headers: {},
      body: { a: 'alice', b: 'bob' },
      ip: '1',
    });
    expect(out.status).toBe(404);
  });
});
