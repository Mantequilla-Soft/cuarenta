import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useGame } from '@mantequilla-soft/cuarenta';
import SkiaRenderer from './SkiaRenderer';

/** You (seat 0) against the computer, a whole match to 40, drawn by the Skia renderer. */
export default function GameTab() {
  const { snapshot, onGameEvent, restart, nextRound, betweenRounds, result } =
    useGame({ opponentDelayMs: 900 });

  const scores = snapshot
    ? `You ${snapshot.scores.me} · Opponent ${snapshot.scores.opp}`
    : '';
  // The deal alternates: whoever deals now plays first next round.
  const firstNext = snapshot?.dealer === 'me' ? 'You' : 'Opponent';
  return (
    <View style={styles.wrap}>
      <SkiaRenderer snapshot={snapshot} onGameEvent={onGameEvent} />
      <View style={styles.footer}>
        {betweenRounds && snapshot && (
          <>
            <Text style={styles.over}>
              Round {snapshot.round} over · {scores}
            </Text>
            <Pressable style={styles.btn} onPress={nextRound}>
              <Text style={styles.btnText}>
                Deal round {snapshot.round + 1} · {firstNext} play
                {firstNext === 'You' ? '' : 's'} first
              </Text>
            </Pressable>
          </>
        )}
        {result?.phase === 'gameOver' && (
          <>
            <Text style={styles.over}>
              {result.winner === 0
                ? 'You won the game!'
                : 'Opponent won the game'}{' '}
              · {scores}
            </Text>
            <Pressable style={styles.btn} onPress={restart}>
              <Text style={styles.btnText}>New game</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignSelf: 'stretch' },
  footer: { alignItems: 'center', paddingBottom: 24, gap: 8, minHeight: 96 },
  over: { fontWeight: '600' },
  btn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#222',
  },
  btnText: { color: '#fff' },
});
