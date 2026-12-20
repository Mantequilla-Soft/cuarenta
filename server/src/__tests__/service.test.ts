import { describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mulberry32, type Snapshot } from '../../../src/game';
import { Match, roundRng, type WireAction } from '../match';
import {
  GameService,
  ServiceError,
  type GameView,
  type ServiceOptions,
} from '../service';
import { type GameStore, MemoryStore, SqliteStore } from '../store';

const HOUR = 3_600_000;

function setup(
  store: GameStore = new MemoryStore(),
  seed = 1,
  over: Partial<ServiceOptions> = {}
) {
  const clock = { t: 1_700_000_000_000 };
  const rng = mulberry32(seed);
  let n = 0;
  const service = new GameService({
    store,
    now: () => clock.t,
    random: rng,
    newId: () => `g${seed}-${n++}`,
    ...over,
  });
  return { service, store, clock };
}

type Picker = (s: Snapshot) => WireAction;

/** What a real client would do with only its own snapshot: bigger captures first. */
const greedy: Picker = (s) => {
  if (s.soplo.length > 0) return { soplo: true };
  let best: { card: string; take?: string[] } | null = null;
  let bestSize = -1;
  for (const c of s.hand) {
    for (const m of c.moves) {
      const size = m.take?.length ?? 0;
      if (size > bestSize) {
        bestSize = size;
        best = { card: c.id, ...(m.take ? { take: m.take } : {}) };
      }
    }
  }
  return best!;
};

/** Never captures: drops a card whenever it can, and claims any soplo. */
const dropper: Picker = (s) => {
  if (s.soplo.length > 0) return { soplo: true };
  const c = s.hand.find((h) => h.moves.some((m) => !m.take))!;
  return { card: c.id };
};

/** Plays the game out through the service. Returns the number of actions played. */
function playOut(
  service: GameService,
  id: string,
  a: string,
  b: string,
  pickA: Picker = greedy,
  pickB: Picker = greedy,
  stop?: (mover: string, s: Snapshot) => boolean
): number {
  let moves = 0;
  for (let guard = 0; guard < 5000; guard++) {
    const view = service.get(id, a);
    if (view.status !== 'active') return moves;
    const mover = view.yourTurn ? a : b;
    const snap = service.updates(id, mover).snapshots[0]!;
    if (stop?.(mover, snap)) return moves;
    service.submit(id, mover, (mover === a ? pickA : pickB)(snap));
    moves += 1;
  }
  throw new Error('game did not finish');
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ServiceError) return e.code;
    throw e;
  }
  return 'no error';
};

const stores: [string, () => GameStore][] = [
  ['memory', () => new MemoryStore()],
  ['sqlite', () => new SqliteStore(':memory:')],
];

describe.each(stores)('GameService (%s store)', (_name, makeStore) => {
  it('plays whole games through the service, seat by seat, to 40 points', () => {
    for (const seed of [1, 2, 3]) {
      const { service } = setup(makeStore(), seed);
      const g = service.createGame('alice', 'bob');
      const moves = playOut(service, g.id, 'alice', 'bob');
      const a = service.get(g.id, 'alice');
      const b = service.get(g.id, 'bob');
      expect(a.status).toBe('finished');
      expect(a.endReason).toBe('score');
      expect(
        Math.max(a.snapshot.scores.me, a.snapshot.scores.opp)
      ).toBeGreaterThanOrEqual(40);
      // both players see the same result from their own side
      expect(a.winner).not.toBeNull();
      expect(b.winner).toBe(a.winner === 'me' ? 'opp' : 'me');
      expect(a.snapshot.scores).toEqual({
        me: b.snapshot.scores.opp,
        opp: b.snapshot.scores.me,
      });
      expect(moves).toBeGreaterThan(40);
      expect(a.deadline).toBeNull();
    }
  });

  it('seats and the first dealer are random but the same seed gives the same game', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const { service } = setup(makeStore(), seed);
      const g = service.createGame('alice', 'bob');
      seen.add(`${g.snapshot.dealer}`);
    }
    expect(seen.size).toBe(2); // both dealers occur
    const one = setup(makeStore(), 5).service.createGame('alice', 'bob');
    const two = setup(makeStore(), 5).service.createGame('alice', 'bob');
    expect(one).toEqual(two);
  });

  it('enforces whose turn it is, who is a player, and the rules', () => {
    const { service } = setup(makeStore(), 4);
    const g = service.createGame('alice', 'bob');
    const mover = g.yourTurn ? 'alice' : 'bob';
    const waiting = mover === 'alice' ? 'bob' : 'alice';
    const snap = service.updates(g.id, mover).snapshots[0]!;
    const card = snap.hand[0]!.id;

    expect(code(() => service.submit(g.id, waiting, { card }))).toBe(
      'not_your_turn'
    );
    expect(code(() => service.submit(g.id, 'mallory', { card }))).toBe(
      'not_a_player'
    );
    expect(code(() => service.get(g.id, 'mallory'))).toBe('not_a_player');
    expect(code(() => service.submit('nope', 'alice', { card }))).toBe(
      'not_found'
    );
    expect(code(() => service.submit(g.id, mover, { card: 'spades_9' }))).toBe(
      'bad_action'
    );
    // a card that is not in the mover's hand
    const other = service.updates(g.id, waiting).snapshots[0]!.hand[0]!.id;
    expect(code(() => service.submit(g.id, mover, { card: other }))).toBe(
      'illegal_move'
    );
    // an impossible capture
    expect(
      code(() => service.submit(g.id, mover, { card, take: [other] }))
    ).toBe('illegal_move');
    // and a soplo when there is nothing to claim
    expect(code(() => service.submit(g.id, mover, { soplo: true }))).toBe(
      'illegal_move'
    );

    // none of the refusals changed anything
    expect(service.get(g.id, mover).snapshot.seq).toBe(0);
    expect(service.submit(g.id, mover, { card }).snapshot.seq).toBe(1);
  });

  it('refuses the same account twice', () => {
    const { service } = setup(makeStore());
    expect(code(() => service.createGame('alice', '@Alice'))).toBe(
      'same_player'
    );
  });

  it('never tells a player what they should not know', () => {
    const store = makeStore();
    const { service } = setup(store, 6);
    const g = service.createGame('alice', 'bob');
    for (let i = 0; i < 12; i++) {
      const view = service.get(g.id, 'alice');
      const mover = view.yourTurn ? 'alice' : 'bob';
      service.submit(
        g.id,
        mover,
        greedy(service.updates(g.id, mover).snapshots[0]!)
      );

      const record = store.get(g.id)!;
      const match = Match.replay(record);
      for (const [name, seat] of [
        ['alice', 0],
        ['bob', 1],
      ] as const) {
        const real = record.players.indexOf(name);
        const theirs = match.state.hands[real === 0 ? 1 : 0].map(
          (c) => `${c.suit}_${c.rank}`
        );
        const json = JSON.stringify(service.updates(g.id, name, -1));
        for (const id of theirs) {
          // the opponent's hand cards appear nowhere in what this player is sent
          // (unless the same card is on the table, which does not happen: cards are unique)
          expect(json).not.toContain(`"${id}"`);
        }
        expect(json).not.toContain('seed');
        expect(json).not.toContain(String(record.seed));
        expect(seat).toBeDefined();
      }
    }
  });

  it('the position is rebuilt from the record: a new service sees exactly the same game', () => {
    const store = makeStore();
    const first = setup(store, 7);
    const g = first.service.createGame('alice', 'bob');
    playOut(
      first.service,
      g.id,
      'alice',
      'bob',
      greedy,
      greedy,
      (_m, s) => s.seq >= 25
    );
    const before = first.service.updates(g.id, 'alice', -1);

    const second = setup(store, 99); // different clock/random, empty cache
    expect(second.service.updates(g.id, 'alice', -1)).toEqual(before);
    // and it carries on from there
    playOut(second.service, g.id, 'alice', 'bob');
    expect(second.service.get(g.id, 'bob').status).toBe('finished');
  });

  it('catches a player up on what they missed, in order', () => {
    const { service } = setup(makeStore(), 8);
    const g = service.createGame('alice', 'bob');
    playOut(
      service,
      g.id,
      'alice',
      'bob',
      greedy,
      greedy,
      (_m, s) => s.seq >= 9
    );
    const latest = service.get(g.id, 'alice').snapshot.seq;

    expect(service.updates(g.id, 'alice').snapshots.map((s) => s.seq)).toEqual([
      latest,
    ]);
    expect(service.updates(g.id, 'alice', latest).snapshots).toEqual([]);
    const missed = service
      .updates(g.id, 'alice', 3)
      .snapshots.map((s) => s.seq);
    expect(missed).toEqual(Array.from({ length: latest - 3 }, (_, i) => 4 + i));
    // from scratch: every position the game has been in
    expect(service.updates(g.id, 'bob', -1).snapshots).toHaveLength(latest + 1);
    expect(service.updates(g.id, 'bob', -1).snapshots[0]!.events[0]).toEqual({
      type: 'deal',
    });
  });

  it('lets a soplo be claimed in a later turn, without using the turn up', () => {
    let claimed = 0;
    for (let seed = 1; seed <= 40 && claimed === 0; seed++) {
      const { service } = setup(makeStore(), seed);
      const g = service.createGame('alice', 'bob');
      // alice never captures, so bob is often offered a soplo
      playOut(
        service,
        g.id,
        'alice',
        'bob',
        dropper,
        greedy,
        (mover, s) => mover === 'bob' && s.soplo.length > 0
      );
      const bob = service.get(g.id, 'bob');
      if (bob.status !== 'active' || bob.snapshot.soplo.length === 0) continue;
      const cardsBefore = bob.snapshot.table.length;
      const after = service.submit(g.id, 'bob', { soplo: true });
      expect(after.yourTurn).toBe(true); // still bob's turn
      expect(after.snapshot.soplo).toEqual([]);
      expect(after.snapshot.table.length).toBeLessThan(cardsBefore);
      expect(after.snapshot.events[0]!.type).toBe('soplo');
      claimed += 1;
    }
    expect(claimed).toBe(1);
  });

  it('forfeits the player to move when their time runs out', () => {
    const { service, clock } = setup(makeStore(), 9, { turnMs: 48 * HOUR });
    const g = service.createGame('alice', 'bob');
    const mover = g.yourTurn ? 'alice' : 'bob';
    const waiting = mover === 'alice' ? 'bob' : 'alice';

    clock.t += 47 * HOUR;
    expect(service.sweepTimeouts()).toBe(0);
    // a move resets the clock
    service.submit(
      g.id,
      mover,
      greedy(service.updates(g.id, mover).snapshots[0]!)
    );
    clock.t += 47 * HOUR;
    expect(service.sweepTimeouts()).toBe(0);

    clock.t += 2 * HOUR; // now the player who is to move (the other one) is over time
    expect(service.sweepTimeouts()).toBe(1);
    const done = service.get(g.id, mover);
    expect(done.status).toBe('finished');
    expect(done.endReason).toBe('timeout');
    expect(done.winner).toBe('me'); // the one who moved, not the one who stalled
    expect(service.get(g.id, waiting).winner).toBe('opp');
    expect(code(() => service.submit(g.id, waiting, { card: 'clubs_A' }))).toBe(
      'game_over'
    );
    expect(service.sweepTimeouts()).toBe(0); // nothing left to do
  });

  it("resigning ends the game in the opponent's favour", () => {
    const { service } = setup(makeStore(), 10);
    const g = service.createGame('alice', 'bob');
    const r = service.resign(g.id, 'alice');
    expect(r.status).toBe('finished');
    expect(r.endReason).toBe('resign');
    expect(r.winner).toBe('opp');
    expect(service.get(g.id, 'bob').winner).toBe('me');
    expect(code(() => service.resign(g.id, 'bob'))).toBe('game_over');
    expect(code(() => service.resign(g.id, 'mallory'))).toBe('not_a_player');
  });

  it("lists a player's games with the ones waiting for them first, names normalised", () => {
    const { service, clock } = setup(makeStore(), 11);
    const g1 = service.createGame('@Alice', 'bob');
    clock.t += 1000;
    const g2 = service.createGame('carol', 'ALICE');
    clock.t += 1000;
    const g3 = service.createGame('alice', 'dave');
    service.resign(g3.id, 'dave');

    const list: GameView[] = service.list('alice');
    expect(list.map((g) => g.id).sort()).toEqual([g1.id, g2.id, g3.id].sort());
    expect(list[list.length - 1]!.status).toBe('finished'); // finished games are last
    const waiting = list.filter((g) => g.yourTurn);
    expect(list.slice(0, waiting.length).every((g) => g.yourTurn)).toBe(true);
    expect(service.list('nobody')).toEqual([]);
  });
});

describe('Match', () => {
  it('replays the same game from the same seed and actions', () => {
    const { service, store } = setup(new MemoryStore(), 12);
    const g = service.createGame('alice', 'bob');
    playOut(service, g.id, 'alice', 'bob');
    const record = store.get(g.id)!;
    const a = Match.replay(record);
    const b = Match.replay(record);
    expect(a.state).toEqual(b.state);
    expect(a.updates.map((u) => u.seq)).toEqual(a.updates.map((_, i) => i));
  });
  it('each round has its own shuffle from the seed', () => {
    expect(roundRng(5, 1)()).not.toBe(roundRng(5, 2)());
    expect(roundRng(5, 3)()).toBe(roundRng(5, 3)());
  });
});

describe('SqliteStore', () => {
  it('survives closing and reopening the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cuarenta-'));
    const file = join(dir, 'games.db');
    try {
      const s1 = new SqliteStore(file);
      const one = setup(s1, 13);
      const g = one.service.createGame('alice', 'bob');
      playOut(
        one.service,
        g.id,
        'alice',
        'bob',
        greedy,
        greedy,
        (_m, s) => s.seq >= 15
      );
      const before = one.service.updates(g.id, 'bob', -1);
      s1.close();

      const s2 = new SqliteStore(file);
      const two = setup(s2, 14);
      expect(two.service.updates(g.id, 'bob', -1)).toEqual(before);
      expect(two.service.list('alice').map((x) => x.id)).toEqual([g.id]);
      s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
