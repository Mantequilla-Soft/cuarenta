export const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
export type Suit = (typeof SUITS)[number];

/** Cuarenta uses a 40-card deck: no 8, 9 or 10. Order is the run (arrastre) order. */
export const RANKS = [
  'A',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  'J',
  'Q',
  'K',
] as const;
export type Rank = (typeof RANKS)[number];

export interface Card {
  suit: Suit;
  rank: Rank;
}

export const cardId = (c: Card): string => `${c.suit}_${c.rank}`;

/** Inverse of cardId. Throws on anything that is not one of the 40 cards. */
export function cardFromId(id: string): Card {
  const [suit, rank] = id.split('_');
  const card = createDeck().find((c) => c.suit === suit && c.rank === rank);
  if (!card) throw new Error(`invalid card id: ${id}`);
  return card;
}

export const sameCard = (a: Card, b: Card): boolean =>
  a.suit === b.suit && a.rank === b.rank;

/** Position in the run order: A=0 … 7=6, J=7, Q=8, K=9. */
export const rankIndex = (r: Rank): number => RANKS.indexOf(r);

/** Numeric value used for sum captures; J/Q/K have none. */
export function sumValue(r: Rank): number | null {
  if (r === 'A') return 1;
  const n = Number(r);
  return Number.isInteger(n) ? n : null;
}

/** Base name of the bundled PNG (ios/Resources/Cards/<name>.png). */
export function cardAssetName(c: Card): string {
  const rank = /^[2-7]$/.test(c.rank) ? `0${c.rank}` : c.rank;
  return `card_${c.suit}_${rank}`;
}

export function createDeck(): Card[] {
  return SUITS.flatMap((suit) => RANKS.map((rank) => ({ suit, rank })));
}

/** Small seedable PRNG (mulberry32) so rounds are reproducible in tests/replays. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
