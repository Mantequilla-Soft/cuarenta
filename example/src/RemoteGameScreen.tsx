import { useEffect } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { type CuarentaClient, useRemoteGame } from '@mantequilla-soft/cuarenta';
import SkiaRenderer from './SkiaRenderer';
import { Button, colors, timeLeft } from './ui';
import { rememberSeen, lastSeen } from './seen';

/** One game against another player, drawn by the same Skia renderer as the local game. */
export default function RemoteGameScreen({
  client,
  gameId,
  onClose,
}: {
  client: CuarentaClient;
  gameId: string;
  onClose: () => void;
}) {
  const { snapshot, game, loading, error, onGameEvent, resign, refresh } =
    useRemoteGame(client, gameId, { lastSeenSeq: lastSeen(gameId) });

  // Remember how far we have seen, so reopening later animates what happened in between.
  useEffect(() => {
    if (snapshot) rememberSeen(gameId, snapshot.seq);
  }, [gameId, snapshot]);

  const finished = game?.status === 'finished';
  const status = !game
    ? ''
    : finished
      ? game.winner === 'me'
        ? 'You won!'
        : 'You lost'
      : game.yourTurn
        ? `Your move · due ${timeLeft(game.deadline)}`
        : `${game.opponent}'s move · they forfeit ${timeLeft(game.deadline)}`;

  const confirmResign = () =>
    Alert.alert('Resign this game?', 'Your opponent wins.', [
      { text: 'Keep playing', style: 'cancel' },
      { text: 'Resign', style: 'destructive', onPress: () => void resign() },
    ]);

  return (
    <View style={styles.wrap}>
      <View style={styles.bar}>
        <Button kind="secondary" title="‹ Back" onPress={onClose} />
        <View style={styles.barText}>
          <Text style={styles.opp}>
            {game ? `vs ${game.opponent}` : 'Loading…'}
          </Text>
          <Text
            style={[styles.status, game?.yourTurn && !finished && styles.turn]}
          >
            {status}
          </Text>
        </View>
        {!finished && game && (
          <Button kind="secondary" title="Resign" onPress={confirmResign} />
        )}
      </View>

      {/* Always one line, and the footer always there, so the table never changes size. */}
      <Text
        style={error ? styles.error : styles.mute}
        numberOfLines={1}
        onPress={error ? () => void refresh() : undefined}
      >
        {error
          ? `${errorText(error)} (tap to retry)`
          : loading && !snapshot
            ? 'Loading the game…'
            : ' '}
      </Text>

      <SkiaRenderer snapshot={snapshot} onGameEvent={onGameEvent} />

      <View style={styles.footer}>
        {finished && game && (
          <>
            <Text style={styles.result}>
              {game.winner === 'me' ? 'You won' : 'You lost'}
              {game.endReason === 'resign' && ' (resignation)'}
              {game.endReason === 'timeout' && ' (out of time)'}
              {snapshot && ` · ${snapshot.scores.me}–${snapshot.scores.opp}`}
            </Text>
            <Button title="Back to games" onPress={onClose} />
          </>
        )}
      </View>
    </View>
  );
}

const errorText = (e: { code: string; message: string }) =>
  e.code === 'network'
    ? 'Connection problem.'
    : e.code === 'illegal_move'
      ? 'That move is not allowed.'
      : e.code === 'not_your_turn'
        ? 'It is not your turn.'
        : e.message || e.code;

const styles = StyleSheet.create({
  wrap: { flex: 1, alignSelf: 'stretch' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  barText: { flex: 1 },
  opp: { fontWeight: '700', fontSize: 16 },
  status: { color: colors.mute },
  turn: { color: colors.accent, fontWeight: '600' },
  error: { color: colors.warn, paddingHorizontal: 12 },
  mute: { color: colors.mute, paddingHorizontal: 12 },
  footer: { alignItems: 'center', gap: 8, paddingBottom: 24, minHeight: 96 },
  result: { fontWeight: '600', fontSize: 16 },
});
