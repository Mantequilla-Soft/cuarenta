import { describe, expect, it } from '@jest/globals';
import { LobbyService } from '../lobby';
import { MemoryOfferStore, type OfferStore, SqliteOfferStore } from '../offers';
import { GameService, ServiceError } from '../service';
import { MemoryStore } from '../store';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe.each<[string, () => OfferStore]>([
  ['memory', () => new MemoryOfferStore()],
  ['sqlite', () => new SqliteOfferStore()],
])('lobby (%s store)', (_name, makeStore) => {
  function setup(opts: Record<string, unknown> = {}) {
    const clock = { t: 1_700_000_000_000 };
    let n = 0;
    const games = new GameService({
      store: new MemoryStore(),
      now: () => clock.t,
      newId: () => `g${n++}`,
    });
    const lobby = new LobbyService({
      games,
      offers: makeStore(),
      now: () => clock.t,
      newId: () => `o${n++}`,
      ...opts,
    });
    return { lobby, games, clock };
  }
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      if (e instanceof ServiceError) return e.code;
      throw e;
    }
    return 'no error';
  };

  describe('random matchmaking', () => {
    it('pairs a seeker with the one waiting, who is then no longer waiting', () => {
      const { lobby, games } = setup();
      expect(lobby.seek('alice').status).toBe('waiting');
      expect(lobby.seek('bob').status).toBe('matched');
      expect(games.list('alice')).toHaveLength(1);
      expect(games.list('bob')).toHaveLength(1);
      expect(lobby.view('alice').seek).toBeNull();
      // the next seeker waits for a new opponent rather than joining that pair
      expect(lobby.seek('carol').status).toBe('waiting');
      expect(lobby.view('carol').seek).not.toBeNull();
    });

    it('seeking twice does not queue twice, and you never match yourself', () => {
      const { lobby } = setup();
      const a = lobby.seek('alice');
      const b = lobby.seek('Alice');
      expect(a.status).toBe('waiting');
      expect(b).toEqual(a);
    });

    it('a cancelled or expired seek matches nobody', () => {
      const { lobby, clock } = setup({ seekMs: HOUR });
      lobby.seek('alice');
      lobby.cancelSeek('alice');
      expect(lobby.seek('bob').status).toBe('waiting');
      lobby.cancelSeek('bob');
      lobby.seek('carol');
      clock.t += 2 * HOUR;
      expect(lobby.view('carol').seek).toBeNull();
      expect(lobby.seek('dave').status).toBe('waiting');
      expect(lobby.sweep()).toBeGreaterThanOrEqual(1);
    });
  });

  describe('challenges', () => {
    it('shows up for both players; accepting starts a game and removes it', () => {
      const { lobby, games } = setup();
      const sent = lobby.challenge('alice', 'Bob');
      if (sent.status !== 'sent') throw new Error('expected sent');
      expect(lobby.view('bob').incoming).toMatchObject([
        { id: sent.challenge.id, with: 'alice' },
      ]);
      expect(lobby.view('alice').outgoing).toMatchObject([{ with: 'bob' }]);
      const m = lobby.accept('bob', sent.challenge.id);
      expect(m.game.opponent).toBe('alice');
      expect(games.list('alice')).toHaveLength(1);
      expect(lobby.view('bob').incoming).toEqual([]);
      expect(code(() => lobby.accept('bob', sent.challenge.id))).toBe(
        'not_found'
      );
    });

    it('only the right person can answer or withdraw', () => {
      const { lobby } = setup();
      const s = lobby.challenge('alice', 'bob');
      if (s.status !== 'sent') throw new Error('expected sent');
      const id = s.challenge.id;
      expect(code(() => lobby.accept('alice', id))).toBe('not_found');
      expect(code(() => lobby.accept('carol', id))).toBe('not_found');
      expect(code(() => lobby.decline('alice', id))).toBe('not_found');
      expect(code(() => lobby.cancelChallenge('bob', id))).toBe('not_found');
      lobby.decline('bob', id);
      expect(code(() => lobby.accept('bob', id))).toBe('not_found');
      const s2 = lobby.challenge('alice', 'bob');
      if (s2.status !== 'sent') throw new Error('expected sent');
      lobby.cancelChallenge('alice', s2.challenge.id);
      expect(lobby.view('bob').incoming).toEqual([]);
    });

    it('challenging the same person twice returns the first challenge', () => {
      const { lobby } = setup();
      const a = lobby.challenge('alice', 'bob');
      const b = lobby.challenge('alice', 'bob');
      expect(b).toEqual(a);
      expect(lobby.view('alice').outgoing).toHaveLength(1);
    });

    it('challenging someone who challenged you is an acceptance', () => {
      const { lobby, games } = setup();
      lobby.challenge('alice', 'bob');
      const m = lobby.challenge('bob', 'alice');
      expect(m.status).toBe('matched');
      expect(games.list('bob')).toHaveLength(1);
      expect(lobby.view('alice').outgoing).toEqual([]);
    });

    it('refuses yourself, caps open challenges, and lets them expire', () => {
      const { lobby, clock } = setup({ maxChallenges: 2, challengeMs: HOUR });
      expect(code(() => lobby.challenge('alice', '@ALICE'))).toBe(
        'same_player'
      );
      lobby.challenge('alice', 'bob');
      lobby.challenge('alice', 'carol');
      expect(code(() => lobby.challenge('alice', 'dave'))).toBe(
        'limit_reached'
      );
      clock.t += 2 * HOUR;
      expect(lobby.view('bob').incoming).toEqual([]);
      const old = lobby.challenge('alice', 'dave');
      expect(old.status).toBe('sent');
    });

    it('an expired challenge cannot be accepted', () => {
      const { lobby, clock } = setup({ challengeMs: HOUR });
      const s = lobby.challenge('alice', 'bob');
      if (s.status !== 'sent') throw new Error('expected sent');
      clock.t += 2 * HOUR;
      expect(code(() => lobby.accept('bob', s.challenge.id))).toBe('not_found');
    });
  });

  describe('private codes', () => {
    it('a code starts a game for whoever types it, in any case, once', () => {
      const { lobby, games } = setup();
      const c = lobby.createCode('alice');
      expect(c.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
      expect(lobby.view('alice').codes.map((x) => x.code)).toEqual([c.code]);
      const spaced = `${c.code.slice(0, 3)}-${c.code.slice(3)}`.toLowerCase();
      const m = lobby.joinCode('bob', spaced);
      expect(m.game.opponent).toBe('alice');
      expect(games.list('alice')).toHaveLength(1);
      expect(code(() => lobby.joinCode('carol', c.code))).toBe('not_found');
    });

    it('cannot join your own code, which stays usable', () => {
      const { lobby } = setup();
      const c = lobby.createCode('alice');
      expect(code(() => lobby.joinCode('alice', c.code))).toBe('same_player');
      expect(lobby.joinCode('bob', c.code).status).toBe('matched');
    });

    it('codes expire, are capped per player, and can be cancelled by the owner only', () => {
      const { lobby, clock } = setup({ codeMs: HOUR, maxCodes: 2 });
      const a = lobby.createCode('alice');
      lobby.createCode('alice');
      expect(code(() => lobby.createCode('alice'))).toBe('limit_reached');
      expect(code(() => lobby.cancelCode('bob', a.code))).toBe('not_found');
      lobby.cancelCode('alice', a.code);
      expect(code(() => lobby.joinCode('bob', a.code))).toBe('not_found');
      clock.t += 2 * HOUR;
      expect(lobby.view('alice').codes).toEqual([]);
      expect(lobby.createCode('alice').code).toMatch(/^[A-Z2-9]{6}$/);
    });

    it('never hands out a code that is already open', () => {
      // the first two draws collide; the third differs
      const draws = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
      let i = 0;
      const { lobby } = setup({ randomIndex: () => draws[i++] ?? 2 });
      const a = lobby.createCode('alice');
      const b = lobby.createCode('bob');
      expect(a.code).toBe('AAAAAA');
      expect(b.code).toBe('BBBBBB');
    });

    it('stops a player who keeps guessing, then lets them back in later', () => {
      const { lobby, clock } = setup({
        maxBadCodes: 3,
        joinWindowMs: 10 * MIN,
      });
      for (let i = 0; i < 3; i++)
        expect(code(() => lobby.joinCode('mallory', 'AAAAAA'))).toBe(
          'not_found'
        );
      expect(code(() => lobby.joinCode('mallory', 'AAAAAA'))).toBe(
        'rate_limited'
      );
      // even a right code is refused while blocked
      const c = lobby.createCode('alice');
      expect(code(() => lobby.joinCode('mallory', c.code))).toBe(
        'rate_limited'
      );
      // someone else is unaffected
      expect(lobby.joinCode('bob', c.code).status).toBe('matched');
      clock.t += 11 * MIN;
      expect(code(() => lobby.joinCode('mallory', 'AAAAAA'))).toBe('not_found');
    });
  });
});

describe('sqlite offers survive a reopen', () => {
  it('keeps a seek and a code in a file', () => {
    const { mkdtempSync, rmSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'cuarenta-offers-'));
    try {
      const path = join(dir, 'x.db');
      const games = new GameService({ store: new MemoryStore() });
      const first = new SqliteOfferStore(path);
      const l1 = new LobbyService({ games, offers: first });
      l1.seek('alice');
      const c = l1.createCode('alice');
      first.close();
      const l2 = new LobbyService({
        games,
        offers: new SqliteOfferStore(path),
      });
      expect(l2.view('alice').seek).not.toBeNull();
      expect(l2.joinCode('bob', c.code).status).toBe('matched');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
