import type { Side, Snapshot } from '../game';

/** What the server sends. These mirror `server/README.md`; times are epoch milliseconds. */

export type EndReason = 'score' | 'resign' | 'timeout';

export interface GameView {
  id: string;
  /** The other player's Hive account. */
  opponent: string;
  status: 'active' | 'finished';
  winner: Side | null;
  endReason: EndReason | null;
  yourTurn: boolean;
  /** When the player to move forfeits; null once finished. */
  deadline: number | null;
  updatedAt: number;
  /** The newest position, from this player's seat. */
  snapshot: Snapshot;
}

export interface GameUpdates {
  /** Snapshots after the requested `seq`, oldest first. */
  snapshots: Snapshot[];
  game: GameView;
}

export interface OfferView {
  id: string;
  createdAt: number;
  expiresAt: number;
}
export interface ChallengeView extends OfferView {
  /** The other account: who challenged you, or whom you challenged. */
  with: string;
}
export interface CodeView {
  code: string;
  createdAt: number;
  expiresAt: number;
}
export interface LobbyView {
  seek: OfferView | null;
  incoming: ChallengeView[];
  outgoing: ChallengeView[];
  codes: CodeView[];
}

export type Matched = { status: 'matched'; game: GameView };
export type SeekResult = Matched | { status: 'waiting'; seek: OfferView };
export type ChallengeResult =
  Matched | { status: 'sent'; challenge: ChallengeView };
