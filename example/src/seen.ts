/**
 * How far into each game this device has watched, so reopening a game animates what happened
 * meanwhile. In memory only for now: it resets when the app restarts, and then a game simply
 * opens at its current position. Persisting it (AsyncStorage) is a small follow-up.
 */
const seen = new Map<string, number>();

export const lastSeen = (gameId: string): number | undefined =>
  seen.get(gameId);

export function rememberSeen(gameId: string, seq: number) {
  if (seq > (seen.get(gameId) ?? -1)) seen.set(gameId, seq);
}
