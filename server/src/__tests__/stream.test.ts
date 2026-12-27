import { afterEach, describe, expect, it } from '@jest/globals';
import { type IncomingMessage, request } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { Authenticator } from '../auth';
import { type KeyResolver, publicKeyOf, signMessage } from '../hive';
import { type ServeOptions, createApi, serve } from '../http';
import { LobbyService } from '../lobby';
import { MemoryOfferStore } from '../offers';
import { GameService } from '../service';
import { MemoryStore } from '../store';

const keyOf = (name: string) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? name.length : 9));
const keys: KeyResolver = {
  getPostingAuthority: async (name) => ({
    threshold: 1,
    keys: { [publicKeyOf(keyOf(name))]: 1 },
  }),
};

let server: Server | undefined;
const clients: IncomingMessage[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.destroy();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
});

async function setup(opts: ServeOptions = {}) {
  const clock = { t: 1_700_000_000_000 };
  const now = () => clock.t;
  const auth = new Authenticator({
    secret: 'a-secret-that-is-comfortably-long-enough',
    keys,
    now,
  });
  const games = new GameService({ store: new MemoryStore(), now });
  const lobby = new LobbyService({ games, offers: new MemoryOfferStore() });
  const s = serve(createApi({ auth, games, lobby }), opts);
  server = s;
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;

  const login = async (name: string) => {
    const { challenge } = auth.issueChallenge(name);
    const signature = signMessage(challenge, keyOf(name));
    return (await auth.verify(name, challenge, signature)).token;
  };
  /** Opens a stream and collects what arrives. */
  const listen = (id: string, token?: string) =>
    new Promise<{ res: IncomingMessage; text: () => string }>(
      (resolve, reject) => {
        const req = request(
          {
            port,
            host: '127.0.0.1',
            path: `/games/${id}/stream`,
            headers: token ? { authorization: `Bearer ${token}` } : {},
          },
          (res) => {
            clients.push(res);
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (d) => (text += d));
            res.on('error', () => {});
            resolve({ res, text: () => text });
          }
        );
        req.on('error', reject);
        req.end();
      }
    );
  return { games, clock, login, listen };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++)
    await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};
const changes = (text: string) => text.split('data: changed\n\n').length - 1;

/** Whoever is to move plays their first legal card. */
function playOne(games: GameService, id: string) {
  const who = games.get(id, 'alice').yourTurn ? 'alice' : 'bobby';
  const card = games
    .get(id, who)
    .snapshot.hand.find((c) => c.moves.length > 0)!;
  games.submit(id, who, { card: card.id, ...card.moves[0] });
}

describe('GET /games/:id/stream', () => {
  it('tells both players when the game changes, and nothing about the cards', async () => {
    const { games, login, listen } = await setup();
    const { id } = games.createGame('alice', 'bobby');
    const a = await listen(id, await login('alice'));
    const b = await listen(id, await login('bobby'));
    expect(a.res.headers['content-type']).toBe('text/event-stream');
    expect(a.res.headers['x-accel-buffering']).toBe('no');
    await until(() => a.text() !== '' && b.text() !== '');
    playOne(games, id);
    await until(() => changes(a.text()) === 1 && changes(b.text()) === 1);
    games.resign(id, 'alice');
    await until(() => changes(b.text()) === 2);
    expect(b.text()).toBe(': connected\n\ndata: changed\n\ndata: changed\n\n');
  });

  it('tells about a game lost on time, and not about other games', async () => {
    const { games, clock, login, listen } = await setup();
    const { id } = games.createGame('alice', 'bobby');
    const other = games.createGame('alice', 'bobby').id;
    const a = await listen(id, await login('alice'));
    await until(() => a.text() !== '');
    playOne(games, other);
    clock.t += 49 * 3_600_000;
    games.sweepTimeouts();
    await until(() => changes(a.text()) > 0);
    expect(changes(a.text())).toBe(1);
  });

  it('refuses without a token, and a game you are not in looks missing', async () => {
    const { games, login, listen } = await setup();
    const { id } = games.createGame('alice', 'bobby');
    expect((await listen(id)).res.statusCode).toBe(401);
    expect((await listen(id, await login('mallory'))).res.statusCode).toBe(404);
  });

  it('limits streams per account and frees them when the client leaves', async () => {
    const { games, login, listen } = await setup();
    const { id } = games.createGame('alice', 'bobby');
    const token = await login('alice');
    const open = [];
    for (let i = 0; i < 6; i++) open.push(await listen(id, token));
    expect((await listen(id, token)).res.statusCode).toBe(409);
    open[0]!.res.destroy();
    let status = 0;
    for (let i = 0; i < 50 && status !== 200; i++) {
      await new Promise((r) => setTimeout(r, 5));
      status = (await listen(id, token)).res.statusCode!;
    }
    expect(status).toBe(200);
  });

  it('keeps a quiet stream alive and ends it after its time', async () => {
    const { games, login, listen } = await setup({
      heartbeatMs: 10,
      streamMs: 80,
    });
    const { id } = games.createGame('alice', 'bobby');
    const a = await listen(id, await login('alice'));
    await until(() => a.text().includes(': still here\n\n'));
    await until(() => a.res.complete);
  });
});
