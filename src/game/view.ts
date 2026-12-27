import { type Card, cardFromId, cardId } from './cards';
import {
  type Move,
  type RoundEvent,
  type RoundState,
  type Seat,
  canRonda,
  legalMoves,
} from './round';

/**
 * Information hiding. Everything a player or a renderer sees is derived from
 * the engine state through these functions, and none of it contains the
 * opponent's hand. The same idea serves three consumers:
 *   - PlayerView: what a Player implementation (human, computer, remote) decides from
 *   - Snapshot:   what a Renderer draws (PlayerView as plain JSON + animation events)
 *   - the wire:   what a future RemotePlayer would be sent
 */

/** Seats are relative to whoever is looking: `me` is the viewer, `opp` the other seat. */
export type Side = 'me' | 'opp';

export const sideOf = (seat: Seat, viewer: Seat): Side =>
  seat === viewer ? 'me' : 'opp';

export interface PlayerView {
  seat: Seat;
  hand: Card[];
  opponentHandCount: number;
  table: Card[];
  deckCount: number;
  captured: Record<Side, number>;
  scores: Record<Side, number>;
  turn: Side;
  /** Round within the match (1, 2, ...) and who deals it. */
  round: number;
  dealer: Side;
  phase: RoundState['phase'];
  winner: Side | null;
  lastPlay: { by: Side; card: Card; dropped: boolean } | null;
  /** Legal moves for this player; empty unless it is their turn. */
  legalMoves: Move[];
  /** Table cards I may claim with a soplo right now (my turn only). */
  soplo: Card[];
  /** I hold a ronda and may announce it now. */
  ronda: boolean;
  /** Who has announced a ronda in this deal. The rank is never shown. */
  rondaCalled: Record<Side, boolean>;
}

export function toPlayerView(state: RoundState, seat: Seat): PlayerView {
  const opp: Seat = seat === 0 ? 1 : 0;
  return {
    seat,
    hand: state.hands[seat].slice(),
    opponentHandCount: state.hands[opp].length,
    table: state.table.slice(),
    deckCount: state.deck.length,
    captured: {
      me: state.captured[seat].length,
      opp: state.captured[opp].length,
    },
    scores: { me: state.scores[seat], opp: state.scores[opp] },
    turn: sideOf(state.current, seat),
    round: state.round,
    dealer: sideOf(state.dealer, seat),
    phase: state.phase,
    winner: state.winner === null ? null : sideOf(state.winner, seat),
    lastPlay: state.lastPlay
      ? {
          by: sideOf(state.lastPlay.player, seat),
          card: state.lastPlay.card,
          dropped: state.lastPlay.dropped,
        }
      : null,
    legalMoves: state.current === seat ? legalMoves(state) : [],
    soplo: state.current === seat ? state.soplo.slice() : [],
    ronda: state.current === seat && canRonda(state),
    rondaCalled: {
      me: state.ronda[seat] !== null,
      opp: state.ronda[opp] !== null,
    },
  };
}

// ---------------------------------------------------------------------------
// Renderer-facing snapshot. Plain JSON: strings, numbers, arrays, objects.
// ---------------------------------------------------------------------------

/** A move expressed in card ids (what crosses the renderer boundary). */
export interface MoveIds {
  card: string;
  take?: string[];
}

export type SnapshotEvent =
  | { type: 'deal' }
  | { type: 'drop'; by: Side; card: string }
  | {
      type: 'capture';
      by: Side;
      card: string;
      captured: string[];
      via: 'pair' | 'sum';
    }
  | { type: 'soplo'; by: Side; cards: string[] }
  | { type: 'caida'; by: Side; points: number }
  | { type: 'limpia'; by: Side; points: number }
  | { type: 'ronda'; by: Side; points: number }
  /** `by` took a card of the other side's announced ronda by caída and wins the game. */
  | { type: 'rondaCaida'; by: Side }
  /** Points not awarded because that side is on 38. */
  | { type: 'blocked'; by: Side; points: number }
  | {
      type: 'roundEnd';
      cardCounts: Record<Side, number>;
      majorityWinner: Side | null;
    }
  | { type: 'gameOver'; winner: Side };

export interface Snapshot {
  /** Increases by one per applied move. A gap means the renderer missed updates and should catch up. */
  seq: number;
  turn: Side;
  round: number;
  dealer: Side;
  phase: RoundState['phase'];
  winner: Side | null;
  table: string[];
  /** My hand; `moves` is empty when the card cannot be played right now. */
  hand: { id: string; moves: { take?: string[] }[] }[];
  opponentHandCount: number;
  deckCount: number;
  captured: Record<Side, number>;
  scores: Record<Side, number>;
  /** Table cards I can claim with a soplo now; empty if none. */
  soplo: string[];
  /** I hold a ronda and may announce it now. */
  ronda: boolean;
  /** Who has announced a ronda in this deal (the rank stays secret). */
  rondaCalled: Record<Side, boolean>;
  /** What just happened, to animate. Empty for a plain re-sync. */
  events: SnapshotEvent[];
}

export interface SessionUpdate {
  state: RoundState;
  events: RoundEvent[];
  seq: number;
}

export function toSnapshotEvents(
  events: RoundEvent[],
  viewer: Seat
): SnapshotEvent[] {
  return events.map((e): SnapshotEvent => {
    switch (e.type) {
      case 'deal':
        return { type: 'deal' };
      case 'drop':
        return {
          type: 'drop',
          by: sideOf(e.player, viewer),
          card: cardId(e.card),
        };
      case 'capture':
        return {
          type: 'capture',
          by: sideOf(e.player, viewer),
          card: cardId(e.card),
          captured: e.captured.map(cardId),
          via: e.by,
        };
      case 'soplo':
        return {
          type: 'soplo',
          by: sideOf(e.player, viewer),
          cards: e.cards.map(cardId),
        };
      case 'caida':
      case 'limpia':
      case 'ronda':
      case 'blocked':
        return { type: e.type, by: sideOf(e.player, viewer), points: e.points };
      case 'roundEnd':
        return {
          type: 'roundEnd',
          cardCounts: {
            me: e.cardCounts[viewer],
            opp: e.cardCounts[viewer === 0 ? 1 : 0],
          },
          majorityWinner:
            e.majorityWinner === null ? null : sideOf(e.majorityWinner, viewer),
        };
      case 'rondaCaida':
        return { type: 'rondaCaida', by: sideOf(e.player, viewer) };
      case 'gameOver':
        return { type: 'gameOver', winner: sideOf(e.winner, viewer) };
    }
  });
}

export function toSnapshot(update: SessionUpdate, viewer: Seat): Snapshot {
  const view = toPlayerView(update.state, viewer);
  return {
    seq: update.seq,
    turn: view.turn,
    round: view.round,
    dealer: view.dealer,
    phase: view.phase,
    winner: view.winner,
    table: view.table.map(cardId),
    hand: view.hand.map((card) => ({
      id: cardId(card),
      moves: view.legalMoves
        .filter((m) => m.card.suit === card.suit && m.card.rank === card.rank)
        .map((m) => (m.take ? { take: m.take.map(cardId) } : {})),
    })),
    opponentHandCount: view.opponentHandCount,
    deckCount: view.deckCount,
    captured: view.captured,
    scores: view.scores,
    soplo: view.soplo.map(cardId),
    ronda: view.ronda,
    rondaCalled: view.rondaCalled,
    events: toSnapshotEvents(update.events, viewer),
  };
}

export function moveFromIds(m: MoveIds): Move {
  return {
    card: cardFromId(m.card),
    ...(m.take ? { take: m.take.map(cardFromId) } : {}),
  };
}
