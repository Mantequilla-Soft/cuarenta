import { StyleSheet, Text, View } from 'react-native';
import type { Tally } from './choreography';

/** What the round was worth, shown over the empty table until the next deal. */
export function RoundTally({ tally }: { tally: Tally }) {
  const plus = (n: number) => (n > 0 ? `+${n}` : '–');
  const rows: [string, string | number, string | number][] = [
    ['Cards taken', tally.cards.me, tally.cards.opp],
    ['Most cards', plus(tally.bonus.me), plus(tally.bonus.opp)],
    ...(tally.added
      ? [
          ['This round', plus(tally.added.me), plus(tally.added.opp)] as [
            string,
            string,
            string,
          ],
        ]
      : []),
    ['Score', tally.scores.me, tally.scores.opp],
  ];
  return (
    <View style={styles.wrap} pointerEvents="none">
      <View style={styles.card}>
        <Text style={styles.title}>Round over</Text>
        <View style={styles.row}>
          <Text style={styles.label} />
          <Text style={styles.head}>You</Text>
          <Text style={styles.head}>Opponent</Text>
        </View>
        {rows.map(([label, me, opp]) => (
          <View key={label} style={styles.row}>
            <Text style={styles.label}>{label}</Text>
            <Text style={[styles.cell, label === 'Score' && styles.total]}>
              {me}
            </Text>
            <Text style={[styles.cell, label === 'Score' && styles.total]}>
              {opp}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(22,32,42,0.94)',
    gap: 6,
  },
  title: {
    color: '#fff',
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  label: { width: 104, color: '#c4ced8', fontSize: 15 },
  head: { width: 80, color: '#c4ced8', fontSize: 13, textAlign: 'center' },
  cell: {
    width: 80,
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  total: { fontSize: 22, fontWeight: '800' },
});
