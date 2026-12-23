import {
  type Card,
  type Rank,
  RANKS,
  createDeck,
  rankIndex,
  sameCard,
  shuffle,
  sumValue,
} from './cards';

/**
 * Two-player Cuarenta, one round (one pass through the 40-card deck).
 * See RULES.md for the exact variant. This module is pure: no rendering, no I/O.
 */

export type Seat = 0 | 1;
export const WIN_SCORE = 40;
/** At this score only a plain caída wins the game ("38 que no juega"). */
export const HARD_SCORE = 38;
export const HAND_SIZE = 5;
export const CAIDA_POINTS = 2;
export const LIMPIA_POINTS = 2;
export const RONDA_POINTS = 2;
export const MAJORITY_POINTS = 6;

export interface Move {
  card: Card;
  /**
   * The table cards to capture, exactly. Omit (or leave empty) to drop the card without
   * capturing. Captures are optional and so is the run: you choose how much to take.
   */
  take?: Card[];
}

/** Claim the cards the opponent missed with their last play. Free, and your turn continues. */
export interface SoploClaim {
  soplo: true;
}

/**
 * Announce a ronda: three or four cards of one rank in the hand just dealt. Only before the
 * first card of that deal is played. Free, and your turn continues.
 */
export interface RondaClaim {
  ronda: true;
}

/** What a player can do on their turn. */
export type Action = Move | SoploClaim | RondaClaim;
export const isSoplo = (a: Action): a is SoploClaim => 'soplo' in a;
export const isRonda = (a: Action): a is RondaClaim => 'ronda' in a;

export type RoundEvent =
  | { type: 'deal' }
  | { type: 'drop'; player: Seat; card: Card }
  | {
      type: 'capture';
      player: Seat;
      card: Card;
      captured: Card[];
      by: 'pair' | 'sum';
    }
  | { type: 'soplo'; player: Seat; cards: Card[] }
  | { type: 'caida'; player: Seat; points: number }
  | { type: 'limpia'; player: Seat; points: number }
  | { type: 'ronda'; player: Seat; points: number }
  /** The opponent of an announced ronda took one of its cards by caída: they win the game. */
  | { type: 'rondaCaida'; player: Seat }
  /** Points the player would have scored but cannot, because they are on 38. */
  | { type: 'blocked'; player: Seat; points: number }
  | {
      type: 'roundEnd';
      cardCounts: [number, number];
      majorityWinner: Seat | null;
    }
  | { type: 'gameOver'; winner: Seat };

export interface RoundState {
  deck: Card[];
  hands: [Card[], Card[]];
  table: Card[];
  captured: [Card[], Card[]];
  /** Points in the match so far (including this round). */
  scores: [number, number];
  current: Seat;
  /** 1 for the first round of a match, then counting up. */
  round: number;
  /** Deals this round. The other seat moves first, and the deal alternates every round. */
  dealer: Seat;
  /** The previous play, used to detect a caída. */
  lastPlay: { player: Seat; card: Card; dropped: boolean } | null;
  lastCapturer: Seat | null;
  /**
   * Cards on the table that the last play could have captured but did not. The player to move
   * may claim them with a soplo before playing; playing a card makes the chance expire.
   */
  soplo: Card[];
  /**
   * The rank each player announced a ronda of in the current deal, or null. Secret: only the fact
   * that a ronda was announced is shown to the opponent, never its rank.
   */
  ronda: [Rank | null, Rank | null];
  phase: 'playing' | 'roundOver' | 'gameOver';
  winner: Seat | null;
}

export interface NewRoundOptions {
  rng?: () => number;
  /** Seat that deals. The other seat moves first. Default: seat 1, so seat 0 moves first. */
  dealer?: Seat;
  /** Seat that moves first; overrides `dealer`'s default. */
  first?: Seat;
  /** Round number within the match. Default 1. */
  round?: number;
  /** Carry-over match scores. Default [0, 0]. */
  scores?: [number, number];
}

export function newRound(opts: NewRoundOptions = {}): RoundState {
  const rng = opts.rng ?? Math.random;
  const first: Seat =
    opts.first ?? (opts.dealer === undefined ? 0 : other(opts.dealer));
  const deck = shuffle(createDeck(), rng);
  return dealFrom({
    deck,
    hands: [[], []],
    table: [],
    captured: [[], []],
    scores: opts.scores ?? [0, 0],
    current: first,
    round: opts.round ?? 1,
    dealer: opts.dealer ?? other(first),
    lastPlay: null,
    lastCapturer: null,
    soplo: [],
    ronda: [null, null],
    phase: 'playing',
    winner: null,
  });
}

function dealFrom(state: RoundState): RoundState {
  const deck = state.deck.slice();
  const hands: [Card[], Card[]] = [
    deck.splice(0, HAND_SIZE),
    deck.splice(0, HAND_SIZE),
  ];
  // A new deal: any ronda announced for the old hands is over.
  return { ...state, deck, hands, ronda: [null, null] };
}

export const other = (p: Seat): Seat => (p === 0 ? 1 : 0);

/**
 * The round after a finished one: a fresh deck, the match scores carried over, and the deal
 * passes to the other player. The player who did not deal moves first, so whoever moved first
 * last round deals now.
 */
export function nextRound(
  done: RoundState,
  rng: () => number = Math.random
): RoundState {
  const dealer = other(done.dealer);
  return newRound({ rng, scores: done.scores, dealer, round: done.round + 1 });
}

interface CaptureOption {
  by: 'pair' | 'sum';
  base: Card[];
}

function captureOptions(table: Card[], card: Card): CaptureOption[] {
  const options: CaptureOption[] = [];
  const pair = table.filter((t) => t.rank === card.rank);
  if (pair.length > 0) options.push({ by: 'pair', base: pair });

  const target = sumValue(card.rank);
  if (target !== null) {
    const numeric = table.filter((t) => sumValue(t.rank) !== null);
    // Subsets of 2+ numeric table cards summing to the played value. Table is small.
    const n = numeric.length;
    for (let mask = 1; mask < 1 << n; mask++) {
      const subset = numeric.filter((_, i) => mask & (1 << i));
      if (subset.length < 2) continue;
      if (subset.reduce((s, c) => s + sumValue(c.rank)!, 0) === target) {
        options.push({ by: 'sum', base: subset });
      }
    }
  }
  return options;
}

/**
 * The run above `card`: for each consecutive ascending rank present on the table (and not part
 * of `base`), the cards of that rank. Stops at the first missing rank.
 */
function runGroups(table: Card[], card: Card, base: Card[]): Card[][] {
  const groups: Card[][] = [];
  for (let i = rankIndex(card.rank) + 1; i < RANKS.length; i++) {
    const found = table.filter(
      (t) => t.rank === RANKS[i] && !base.some((x) => sameCard(x, t))
    );
    if (found.length === 0) break;
    groups.push(found);
  }
  return groups;
}

const sameSet = (a: Card[], b: Card[]) =>
  a.length === b.length && a.every((x) => b.some((y) => sameCard(x, y)));

interface LegalTake {
  take: Card[];
  by: 'pair' | 'sum';
}

/**
 * Every capture the card can legally make: a base (pair, or a sum) plus any prefix of the run,
 * from "just the base" to "the whole run". Not capturing at all (a drop) is always legal too.
 */
function legalTakes(table: Card[], card: Card): LegalTake[] {
  const out: LegalTake[] = [];
  for (const o of captureOptions(table, card)) {
    const groups = runGroups(table, card, o.base);
    for (let k = 0; k <= groups.length; k++) {
      const take = [...o.base, ...groups.slice(0, k).flat()];
      if (!out.some((x) => sameSet(x.take, take))) out.push({ take, by: o.by });
    }
  }
  return out;
}

/**
 * Cards the play could have captured but did not, which the opponent may claim with a soplo.
 *
 * - If the player captured, only what they could have added to the same capture counts: the
 *   rest of the run they stopped short of. A different way of capturing (the pair instead of a
 *   sum, one sum instead of another) is an alternative they chose between, not a card they missed.
 * - If they just dropped the card, every card it could have captured counts.
 */
function missedCards(table: Card[], card: Card, take: Card[]): Card[] {
  const inTake = (c: Card) => take.some((x) => sameCard(x, c));
  const options = captureOptions(table, card);
  // The options this capture is part of (a drop is part of none, so every option counts).
  const mine =
    take.length === 0
      ? options
      : options.filter((o) => o.base.every((c) => inTake(c)));
  const missed: Card[] = [];
  for (const o of mine) {
    for (const c of [...o.base, ...runGroups(table, card, o.base).flat()]) {
      if (!inTake(c) && !missed.some((x) => sameCard(x, c))) missed.push(c);
    }
  }
  return missed;
}

export function legalMoves(state: RoundState): Move[] {
  if (state.phase !== 'playing') return [];
  const moves: Move[] = [];
  for (const card of state.hands[state.current]) {
    moves.push({ card }); // dropping is always allowed
    for (const t of legalTakes(state.table, card)) {
      moves.push({ card, take: t.take });
    }
  }
  return moves;
}

/** Cards a move would capture from `table`; empty for a drop or an invalid capture. */
export function previewCapture(table: Card[], move: Move): Card[] {
  if (!move.take || move.take.length === 0) return [];
  const legal = legalTakes(table, move.card).find((t) =>
    sameSet(t.take, move.take!)
  );
  return legal ? legal.take : [];
}

export function sameMove(a: Move, b: Move): boolean {
  return sameCard(a.card, b.card) && sameSet(a.take ?? [], b.take ?? []);
}

export const canSoplo = (state: RoundState): boolean =>
  state.phase === 'playing' && state.soplo.length > 0;

/** The rank held three or more times in a hand, if any (a hand of five holds at most one). */
export function rondaRank(hand: Card[]): Rank | null {
  for (const rank of RANKS) {
    if (hand.filter((c) => c.rank === rank).length >= 3) return rank;
  }
  return null;
}

/** A ronda can be announced by the player to move, holding a full new hand, once per deal. */
export const canRonda = (state: RoundState): boolean =>
  state.phase === 'playing' &&
  state.hands[state.current].length === HAND_SIZE &&
  state.ronda[state.current] === null &&
  rondaRank(state.hands[state.current]) !== null;

export class IllegalMoveError extends Error {}

export function applyMove(
  state: RoundState,
  move: Move
): { state: RoundState; events: RoundEvent[] } {
  if (state.phase !== 'playing') throw new IllegalMoveError('round is over');
  const player = state.current;
  const hand = state.hands[player];
  const idx = hand.findIndex((c) => sameCard(c, move.card));
  if (idx < 0) throw new IllegalMoveError('card not in hand');

  const take = move.take ?? [];
  let option: LegalTake | undefined;
  if (take.length > 0) {
    option = legalTakes(state.table, move.card).find((t) =>
      sameSet(t.take, take)
    );
    if (!option) throw new IllegalMoveError('that is not a legal capture');
  }

  const events: RoundEvent[] = [];
  const newHands: [Card[], Card[]] = [
    state.hands[0].slice(),
    state.hands[1].slice(),
  ];
  newHands[player].splice(idx, 1);
  const scores: [number, number] = [state.scores[0], state.scores[1]];
  const captured: [Card[], Card[]] = [
    state.captured[0].slice(),
    state.captured[1].slice(),
  ];
  let table = state.table.slice();
  let lastCapturer = state.lastCapturer;

  const roundOverAfter =
    state.deck.length === 0 &&
    newHands[0].length === 0 &&
    newHands[1].length === 0;

  let rondaWin = false;
  if (!option) {
    table.push(move.card);
    events.push({ type: 'drop', player, card: move.card });
  } else {
    const taken = option.take;
    table = table.filter((t) => !taken.some((x) => sameCard(x, t)));
    captured[player].push(move.card, ...taken);
    lastCapturer = player;
    events.push({
      type: 'capture',
      player,
      card: move.card,
      captured: taken,
      by: option.by,
    });

    const last = state.lastPlay;
    const caida =
      option.by === 'pair' &&
      !!last &&
      last.dropped &&
      last.player !== player &&
      last.card.rank === move.card.rank &&
      taken.some((c) => sameCard(c, last.card));
    // A clean sweep on the very last play of the round does not score.
    const limpia = table.length === 0 && !roundOverAfter;
    const worth = (caida ? CAIDA_POINTS : 0) + (limpia ? LIMPIA_POINTS : 0);
    // A caída on a card of a ronda the opponent announced wins the game outright. It is a caída,
    // so it works even for a player on 38.
    rondaWin = caida && state.ronda[last!.player] === last!.card.rank;

    if (rondaWin) {
      // the game ends below; no points are needed
    } else if (state.scores[player] === HARD_SCORE && (limpia || !caida)) {
      // On 38 only a plain caída counts; a limpia (alone or with a caída) scores nothing.
      if (worth > 0) events.push({ type: 'blocked', player, points: worth });
    } else {
      if (caida) {
        scores[player] += CAIDA_POINTS;
        events.push({ type: 'caida', player, points: CAIDA_POINTS });
      }
      if (limpia) {
        scores[player] += LIMPIA_POINTS;
        events.push({ type: 'limpia', player, points: LIMPIA_POINTS });
      }
    }
  }

  let next: RoundState = {
    ...state,
    hands: newHands,
    table,
    captured,
    scores,
    lastCapturer,
    // What this play left behind can be claimed by the opponent, on their turn only.
    soplo: missedCards(state.table, move.card, take),
    lastPlay: { player, card: move.card, dropped: !option },
    current: other(player),
  };

  if (rondaWin) {
    events.push({ type: 'rondaCaida', player });
    events.push({ type: 'gameOver', winner: player });
    next = { ...next, soplo: [], phase: 'gameOver', winner: player };
    return { state: next, events };
  }

  next = checkGameOver(next, events);
  if (next.phase !== 'playing') return { state: next, events };

  if (roundOverAfter) {
    return { state: finishRound(next, events), events };
  }
  if (newHands[0].length === 0 && newHands[1].length === 0) {
    next = dealFrom(next);
    events.push({ type: 'deal' });
  }
  return { state: next, events };
}

/** Claim the cards missed by the previous play. The claimant still plays a card afterwards. */
export function applySoplo(state: RoundState): {
  state: RoundState;
  events: RoundEvent[];
} {
  if (!canSoplo(state)) throw new IllegalMoveError('nothing to claim');
  const player = state.current;
  const cards = state.soplo.filter((c) =>
    state.table.some((t) => sameCard(t, c))
  );
  const captured: [Card[], Card[]] = [
    state.captured[0].slice(),
    state.captured[1].slice(),
  ];
  captured[player].push(...cards);
  const table = state.table.filter((t) => !cards.some((c) => sameCard(c, t)));
  const events: RoundEvent[] = [{ type: 'soplo', player, cards }];
  const scores: [number, number] = [state.scores[0], state.scores[1]];

  // A soplo that sweeps the table is a limpia. (The claimant still holds the card they are about
  // to play, so this can never be the last play of the round.) On 38 it is blocked as ever.
  if (table.length === 0) {
    if (scores[player] === HARD_SCORE) {
      events.push({ type: 'blocked', player, points: LIMPIA_POINTS });
    } else {
      scores[player] += LIMPIA_POINTS;
      events.push({ type: 'limpia', player, points: LIMPIA_POINTS });
    }
  }

  const next = checkGameOver(
    {
      ...state,
      table,
      captured,
      scores,
      lastCapturer: player,
      soplo: [],
    },
    events
  );
  return { state: next, events };
}

/** Announce a ronda: +2 (nothing on 38), and the rank is remembered for a caída against it. */
export function applyRonda(state: RoundState): {
  state: RoundState;
  events: RoundEvent[];
} {
  if (!canRonda(state)) throw new IllegalMoveError('no ronda to announce');
  const player = state.current;
  const rank = rondaRank(state.hands[player])!;
  const ronda: [Rank | null, Rank | null] = [state.ronda[0], state.ronda[1]];
  ronda[player] = rank;
  const scores: [number, number] = [state.scores[0], state.scores[1]];
  const events: RoundEvent[] = [];
  if (scores[player] === HARD_SCORE) {
    events.push({ type: 'blocked', player, points: RONDA_POINTS });
  } else {
    scores[player] += RONDA_POINTS;
    events.push({ type: 'ronda', player, points: RONDA_POINTS });
  }
  const next = checkGameOver({ ...state, ronda, scores }, events);
  return { state: next, events };
}

/** Apply whatever the player chose: a card, a soplo claim or a ronda announcement. */
export function applyAction(
  state: RoundState,
  action: Action
): { state: RoundState; events: RoundEvent[] } {
  if (isSoplo(action)) return applySoplo(state);
  if (isRonda(action)) return applyRonda(state);
  return applyMove(state, action);
}

function checkGameOver(state: RoundState, events: RoundEvent[]): RoundState {
  const [a, b] = state.scores;
  if (a < WIN_SCORE && b < WIN_SCORE) return state;
  const winner: Seat = a >= b ? 0 : 1;
  events.push({ type: 'gameOver', winner });
  return { ...state, soplo: [], phase: 'gameOver', winner };
}

function finishRound(state: RoundState, events: RoundEvent[]): RoundState {
  const captured: [Card[], Card[]] = [
    state.captured[0].slice(),
    state.captured[1].slice(),
  ];
  // Cards left on the table go to whoever made the last capture.
  if (state.lastCapturer !== null)
    captured[state.lastCapturer].push(...state.table);
  const counts: [number, number] = [captured[0].length, captured[1].length];
  const majorityWinner: Seat | null =
    counts[0] > 20 ? 0 : counts[1] > 20 ? 1 : null;
  const scores: [number, number] = [state.scores[0], state.scores[1]];
  if (majorityWinner !== null) {
    if (state.scores[majorityWinner] === HARD_SCORE) {
      // On 38 the cards cannot win the game.
      events.push({
        type: 'blocked',
        player: majorityWinner,
        points: MAJORITY_POINTS,
      });
    } else {
      scores[majorityWinner] += MAJORITY_POINTS;
    }
  }
  events.push({ type: 'roundEnd', cardCounts: counts, majorityWinner });

  let done: RoundState = {
    ...state,
    captured,
    table: [],
    soplo: [],
    scores,
    phase: 'roundOver',
  };
  done = checkGameOver(done, events);
  return done;
}
