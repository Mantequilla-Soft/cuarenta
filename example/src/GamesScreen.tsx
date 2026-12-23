import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CuarentaClient, GameView } from '@mantequilla-soft/cuarenta';
import { Button, colors, timeLeft, usePoll } from './ui';

/** Your games: the ones waiting for you first, finished ones last (the server orders them). */
export default function GamesScreen({
  client,
  onOpen,
  onFindMatch,
}: {
  client: CuarentaClient;
  onOpen: (id: string) => void;
  onFindMatch: () => void;
}) {
  const { data, error, reload } = usePoll(() => client.games(), 5000);

  return (
    <ScrollView contentContainerStyle={styles.wrap} refreshControl={undefined}>
      {error && (
        <Text style={styles.error} onPress={reload}>
          {error} (tap to retry)
        </Text>
      )}
      {data && data.length === 0 && (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No games yet.</Text>
          <Button title="Find a match" onPress={onFindMatch} />
        </View>
      )}
      {data?.map((g) => (
        <GameRow key={g.id} game={g} onPress={() => onOpen(g.id)} />
      ))}
    </ScrollView>
  );
}

function GameRow({ game, onPress }: { game: GameView; onPress: () => void }) {
  const s = game.snapshot.scores;
  const finished = game.status === 'finished';
  const result = finished
    ? game.winner === 'me'
      ? 'You won'
      : 'You lost'
    : null;
  const detail = finished
    ? `${result}${game.endReason && game.endReason !== 'score' ? ` (${game.endReason})` : ''}`
    : game.yourTurn
      ? `Your move · due ${timeLeft(game.deadline)}`
      : `Waiting for ${game.opponent}`;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.row, game.yourTurn && !finished && styles.rowTurn]}
    >
      <View style={styles.rowMain}>
        <Text style={styles.opp}>vs {game.opponent}</Text>
        <Text
          style={[styles.detail, game.yourTurn && !finished && styles.turn]}
        >
          {detail}
        </Text>
      </View>
      <Text style={styles.score}>
        {s.me}–{s.opp}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 10 },
  error: { color: colors.warn },
  empty: { alignItems: 'center', gap: 12, paddingVertical: 40 },
  emptyText: { color: colors.mute },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    borderRadius: 10,
    backgroundColor: colors.card,
  },
  rowTurn: { borderWidth: 2, borderColor: colors.accent },
  rowMain: { flex: 1, gap: 2 },
  opp: { fontSize: 16, fontWeight: '600' },
  detail: { color: colors.mute },
  turn: { color: colors.accent, fontWeight: '600' },
  score: { fontSize: 18, fontWeight: '700' },
});
