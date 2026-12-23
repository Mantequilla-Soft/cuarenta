import { describe, expect, it } from '@jest/globals';
import {
  type Move,
  type Player,
  type SessionUpdate,
  applyRonda,
  canRonda,
  createComputerPlayer,
  createHumanPlayer,
  createSession,
  greedyStrategy,
  legalMoves,
  mulberry32,
  newRound,
  randomStrategy,
  toPlayerView,
  cardFromId,
  isRonda,
  isSoplo,
} from '..';

const computers = (
  seed: number,
  strategy = greedyStrategy
): [Player, Player] => [
  createComputerPlayer({ rng: mulberry32(seed + 1), strategy }),
  createComputerPlayer({ rng: mulberry32(seed + 2), strategy }),
];

describe('computer player', () => {
  it('always returns a legal move', async () => {
    const ac = new AbortController();
    for (let seed = 1; seed <= 50; seed++) {
      const s = newRound({ rng: mulberry32(seed) });
      for (const strategy of [greedyStrategy, randomStrategy]) {
        const p = createComputerPlayer({ rng: mulberry32(seed), strategy });
        let state = s;
        let action = await p.choose(toPlayerView(state, 0), ac.signal);
        if (isRonda(action)) {
          // a ronda is announced first, then the player is asked again for a card
          expect(canRonda(state)).toBe(true);
          state = applyRonda(state).state;
          action = await p.choose(toPlayerView(state, 0), ac.signal);
        }
        const move = action as Move;
        expect(isSoplo(move)).toBe(false);
        expect(legalMoves(state)).toContainEqual(move);
      }
    }
  });
  it('greedy takes the bigger capture', async () => {
    const view = {
      ...toPlayerView(newRound({ rng: mulberry32(1) }), 0),
      table: [
        cardFromId('clubs_3'),
        cardFromId('hearts_4'),
        cardFromId('spades_K'),
      ],
      hand: [cardFromId('clubs_A'), cardFromId('diamonds_3')],
      legalMoves: [
        { card: cardFromId('clubs_A') }, // drop
        { card: cardFromId('diamonds_3') }, // drop
        { card: cardFromId('diamonds_3'), take: [cardFromId('clubs_3')] },
        {
          card: cardFromId('diamonds_3'),
          take: [cardFromId('clubs_3'), cardFromId('hearts_4')],
        },
      ] as Move[],
      lastPlay: null,
      soplo: [],
      ronda: false,
      rondaCalled: { me: false, opp: false },
    };
    const action = await createComputerPlayer().choose(
      view,
      new AbortController().signal
    );
    expect(isSoplo(action)).toBe(false);
    expect((action as Move).take).toHaveLength(2); // pair + the run
  });
  it('claims a soplo whenever one is offered', async () => {
    const view = {
      ...toPlayerView(newRound({ rng: mulberry32(1) }), 0),
      soplo: [cardFromId('hearts_4')],
    };
    const action = await createComputerPlayer().choose(
      view,
      new AbortController().signal
    );
    expect(action).toEqual({ soplo: true });
  });
  it('can be aborted while thinking', async () => {
    const ac = new AbortController();
    const p = createComputerPlayer({ delayMs: 10_000 });
    const pending = p.choose(
      toPlayerView(newRound({ rng: mulberry32(1) }), 0),
      ac.signal
    );
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('human player', () => {
  const view = toPlayerView(newRound({ rng: mulberry32(3) }), 0);
  it('resolves on a legal submit and rejects an illegal one', async () => {
    const h = createHumanPlayer();
    const pending = h.choose(view, new AbortController().signal);
    expect(h.waiting).toBe(true);
    expect(
      h.submit({ card: cardFromId('clubs_A'), take: [cardFromId('clubs_2')] })
    ).toBe(false);
    expect(h.waiting).toBe(true);
    const legal = view.legalMoves[0]!;
    expect(h.submit(legal)).toBe(true);
    await expect(pending).resolves.toEqual(legal);
    expect(h.waiting).toBe(false);
  });
  it('accepts a soplo only when one is on offer', async () => {
    const h = createHumanPlayer();
    const none = h.choose(view, new AbortController().signal);
    expect(h.submit({ soplo: true })).toBe(false);
    expect(h.waiting).toBe(true);
    h.submit(view.legalMoves[0]!);
    await none;

    const offered = { ...view, soplo: [cardFromId('hearts_4')] };
    const pending = h.choose(offered, new AbortController().signal);
    expect(h.submit({ soplo: true })).toBe(true);
    await expect(pending).resolves.toEqual({ soplo: true });
  });
  it('ignores submits when nothing is pending', () => {
    expect(createHumanPlayer().submit(view.legalMoves[0]!)).toBe(false);
  });
  it('rejects with AbortError when cancelled', async () => {
    const h = createHumanPlayer();
    const ac = new AbortController();
    const pending = h.choose(view, ac.signal);
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.waiting).toBe(false);
  });
});

describe('session', () => {
  it('plays computer vs computer to the end of a round, deterministically', async () => {
    const run = async () => {
      const s = createSession({ players: computers(5), rng: mulberry32(5) });
      return s.run();
    };
    const a = await run();
    const b = await run();
    expect(a).toEqual(b);
    expect(a.phase === 'roundOver' || a.phase === 'gameOver').toBe(true);
    if (a.phase === 'roundOver') {
      expect(a.captured[0].length + a.captured[1].length).toBe(40);
    }
  });
  it('plays many full rounds without an illegal move', async () => {
    for (let seed = 1; seed <= 100; seed++) {
      const session = createSession({
        players: computers(seed, seed % 2 ? greedyStrategy : randomStrategy),
        rng: mulberry32(seed),
      });
      await session.run();
    }
  });
  it('publishes an initial deal and one update per move with increasing seq', async () => {
    const session = createSession({
      players: computers(9),
      rng: mulberry32(9),
    });
    const seen: SessionUpdate[] = [];
    session.subscribe((u) => seen.push(u));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ seq: 0, events: [{ type: 'deal' }] });
    await session.run();
    seen.slice(1).forEach((u, i) => expect(u.seq).toBe(i + 1));
    expect(session.seq).toBe(seen.length - 1);
  });
  it('late subscribers get the current state; unsubscribe stops updates', async () => {
    const session = createSession({
      players: computers(2),
      rng: mulberry32(2),
    });
    let calls = 0;
    const off = session.subscribe(() => calls++);
    off();
    await session.run();
    expect(calls).toBe(1);
    let late: SessionUpdate | undefined;
    session.subscribe((u) => (late = u));
    expect(late!.seq).toBe(session.seq);
  });
  it('drives a human through the same interface', async () => {
    const human = createHumanPlayer();
    const session = createSession({
      players: [human, createComputerPlayer({ rng: mulberry32(4) })],
      rng: mulberry32(4),
    });
    let humanMoves = 0;
    session.subscribe(() => {
      // Answer as soon as the loop is waiting for us.
      queueMicrotask(function answer() {
        if (!human.waiting) return;
        const mv = toPlayerView(session.state, 0).legalMoves[0]!;
        if (human.submit(mv)) humanMoves++;
      });
    });
    const end = await session.run();
    expect(humanMoves).toBeGreaterThan(0);
    expect(end.phase === 'roundOver' || end.phase === 'gameOver').toBe(true);
  });
  it('a soplo is its own update, keeps the turn, and the claimant is asked again', async () => {
    const base = newRound({ rng: mulberry32(1) });
    const initial = {
      ...base,
      deck: [],
      hands: [
        [cardFromId('clubs_3'), cardFromId('clubs_K')],
        [cardFromId('hearts_2'), cardFromId('hearts_6')],
      ] as typeof base.hands,
      table: [cardFromId('spades_3'), cardFromId('diamonds_4')],
    };
    const asked: { seat: number; soplo: number }[] = [];
    const p0: Player = {
      // Take the 3 and leave the 4 behind.
      choose: async (v) => {
        asked.push({ seat: 0, soplo: v.soplo.length });
        return v.hand.some((c) => c.rank === '3') &&
          v.table.some((c) => c.rank === '3')
          ? { card: cardFromId('clubs_3'), take: [cardFromId('spades_3')] }
          : v.legalMoves[0]!;
      },
    };
    const p1: Player = {
      choose: async (v) => {
        asked.push({ seat: 1, soplo: v.soplo.length });
        return v.soplo.length > 0 ? { soplo: true } : v.legalMoves[0]!;
      },
    };
    const session = createSession({ players: [p0, p1], initial });
    const updates: SessionUpdate[] = [];
    session.subscribe((u) => updates.push(u));
    await session.run();

    const kinds = updates.map((u) => u.events.map((e) => e.type)[0]);
    expect(kinds.slice(0, 4)).toEqual(['deal', 'capture', 'soplo', 'drop']);
    // seat 1 was asked twice in a row: first with the soplo on offer, then without
    const seat1 = asked.filter((a) => a.seat === 1);
    expect(seat1[0]!.soplo).toBe(1);
    expect(seat1[1]!.soplo).toBe(0);
    expect(updates.map((u) => u.seq)).toEqual(updates.map((_, i) => i));
    // the claimed card really changed hands
    expect(updates[2]!.state.captured[1]).toEqual([cardFromId('diamonds_4')]);
  });
  it('abort rejects run() with an AbortError and stops the loop', async () => {
    const human = createHumanPlayer();
    const session = createSession({
      players: [human, createComputerPlayer()],
      rng: mulberry32(1),
    });
    const running = session.run();
    await Promise.resolve();
    session.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(human.waiting).toBe(false);
  });
  it('surfaces a player that returns an illegal move', async () => {
    const cheater: Player = {
      choose: async () => ({ card: cardFromId('clubs_A') }),
    };
    const session = createSession({
      players: [cheater, cheater],
      rng: mulberry32(8),
    });
    // Whether or not clubs_A is in hand, the second attempt (card already gone) must throw.
    await expect(session.run()).rejects.toThrow();
  });
});

/** Calls `fn` for the first update of each round (re-deals inside a round don't count). */
function onRoundStart(
  s: { subscribe: (l: (u: SessionUpdate) => void) => unknown },
  fn: (u: SessionUpdate) => void
) {
  let last = 0;
  s.subscribe((u) => {
    if (u.state.round !== last) {
      last = u.state.round;
      fn(u);
    }
  });
}

describe('a match', () => {
  const play = (
    opts: Partial<Parameters<typeof createSession>[0]> = {},
    seed = 1
  ) =>
    createSession({
      players: computers(seed),
      rng: mulberry32(seed),
      ...opts,
    });

  it('without match, run() stops after one round', async () => {
    const final = await play().run();
    expect(['roundOver', 'gameOver']).toContain(final.phase);
    expect(final.round).toBe(1);
  });

  it('plays rounds until someone reaches 40, carrying scores over', async () => {
    const s = play({ match: true }, 4);
    const rounds: { round: number; scores: [number, number] }[] = [];
    onRoundStart(s, (u) => {
      rounds.push({ round: u.state.round, scores: u.state.scores });
    });
    const final = await s.run();
    expect(final.phase).toBe('gameOver');
    expect(Math.max(...final.scores)).toBeGreaterThanOrEqual(40);
    expect(final.winner).not.toBeNull();
    // every round is announced in order and starts from the previous total
    expect(rounds.map((r) => r.round)).toEqual(rounds.map((_, i) => i + 1));
    for (let i = 1; i < rounds.length; i++) {
      expect(rounds[i]!.scores[0]).toBeGreaterThanOrEqual(
        rounds[i - 1]!.scores[0]
      );
      expect(rounds[i]!.scores[1]).toBeGreaterThanOrEqual(
        rounds[i - 1]!.scores[1]
      );
    }
    expect(rounds.length).toBeGreaterThan(1);
  });

  it('the deal alternates every round, and the other player moves first', async () => {
    const s = play({ match: true }, 7);
    const dealers: number[] = [];
    const openers: number[] = [];
    onRoundStart(s, (u) => {
      dealers.push(u.state.dealer);
      openers.push(u.state.current);
    });
    await s.run();
    expect(dealers.length).toBeGreaterThan(1);
    dealers.forEach((d, i) => {
      if (i > 0) expect(d).not.toBe(dealers[i - 1]);
      expect(openers[i]).not.toBe(d);
    });
  });

  it('waits in betweenRounds before dealing the next round', async () => {
    let release: () => void = () => {};
    let waiting: RoundStateLike | null = null;
    const s = play(
      {
        match: true,
        betweenRounds: (finished) =>
          new Promise<void>((resolve) => {
            waiting = finished;
            release = resolve;
          }),
      },
      4
    );
    const dealt: number[] = [];
    onRoundStart(s, (u) => dealt.push(u.state.round));
    const done = s.run();
    for (let i = 0; i < 50 && !waiting; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(waiting).not.toBeNull();
    expect(waiting!.phase).toBe('roundOver');
    expect(dealt).toEqual([1]); // round 2 is not dealt yet
    release();
    for (let i = 0; i < 50 && dealt.length < 2; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(dealt.slice(0, 2)).toEqual([1, 2]);
    s.abort();
    release();
    await done.catch(() => {});
  });

  it('the first dealer is random but a seeded game is reproducible, and the deck does not depend on it', () => {
    const dealers = new Set<number>();
    for (let seed = 1; seed <= 30; seed++)
      dealers.add(play({}, seed).state.dealer);
    expect(dealers.size).toBe(2);
    expect(play({}, 3).state).toEqual(play({}, 3).state);
    expect(play({}, 3).state.hands).toEqual(
      newRound({ rng: mulberry32(3) }).hands
    );
  });
  it('an explicit dealer is respected', () => {
    expect(play({ dealer: 0 }).state.current).toBe(1);
    expect(play({ dealer: 1 }).state.current).toBe(0);
  });
});

type RoundStateLike = ReturnType<typeof newRound>;
