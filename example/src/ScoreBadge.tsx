import { useEffect, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  StyleSheet,
  Text,
  type StyleProp,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

/** Points needed to win. */
export const GOAL = 40;
/** How long points take to fly from the table to the badge; counting starts as they land. */
const FLIGHT_MS = 650;
const COUNT_MS = 110;

/** Counts up to `target` one by one, starting when the flying points land. Never counts down. */
function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const landed = useRef(false);
  useEffect(() => {
    if (shown === target) {
      landed.current = false;
      return;
    }
    if (shown > target) return setShown(target); // a new game
    const t = setTimeout(
      () => {
        landed.current = true;
        setShown((n) => n + 1);
      },
      landed.current ? COUNT_MS : FLIGHT_MS
    );
    return () => clearTimeout(t);
  }, [shown, target]);
  return shown;
}

/** One player's score: who, how many of 40, and a bar for the race. */
export function ScoreBadge({
  name,
  score,
  color,
  style,
  onLayout,
}: {
  name: string;
  score: number;
  color: string;
  style?: StyleProp<ViewStyle>;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const shown = useCountUp(score);
  const width = useSharedValue(shown / GOAL);
  const pop = useSharedValue(1);
  const before = useRef(shown);
  useEffect(() => {
    width.value = withTiming(Math.min(1, shown / GOAL), { duration: 160 });
    if (shown > before.current)
      pop.value = withSequence(
        withTiming(1.2, { duration: 60 }),
        withTiming(1, { duration: 120 })
      );
    before.current = shown;
  }, [shown, width, pop]);
  const bar = useAnimatedStyle(() => ({ width: `${width.value * 100}%` }));
  const number = useAnimatedStyle(() => ({
    transform: [{ scale: pop.value }],
  }));
  return (
    <View
      style={[styles.badge, style]}
      onLayout={onLayout}
      accessible
      accessibilityLabel={`${name}: ${score} of ${GOAL} points`}
    >
      <Text style={styles.name} numberOfLines={1}>
        {name}
      </Text>
      <View style={styles.track}>
        <Animated.View style={[styles.fill, { backgroundColor: color }, bar]} />
      </View>
      <Text style={styles.of} numberOfLines={1}>
        <Animated.Text style={[styles.score, number]}>{shown}</Animated.Text> /{' '}
        {GOAL}
      </Text>
    </View>
  );
}

/** "+2" flying from the table to a badge. A new `id` starts a new flight. */
export function FlyingPoints({
  points,
  from,
  to,
  id,
}: {
  points: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  id: number;
}) {
  const t = useSharedValue(0);
  const opacity = useSharedValue(0);
  useEffect(() => {
    if (id === 0) return;
    t.value = 0;
    t.value = withDelay(200, withTiming(1, { duration: FLIGHT_MS - 200 }));
    opacity.value = withSequence(
      withTiming(1, { duration: 80 }),
      withDelay(FLIGHT_MS - 180, withTiming(0, { duration: 100 }))
    );
  }, [id, t, opacity]);
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      { translateX: from.x + (to.x - from.x) * t.value },
      { translateY: from.y + (to.y - from.y) * t.value },
      { scale: 1.3 - 0.4 * t.value },
    ],
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.flying, style]}>
      <Text style={styles.points}>+{points}</Text>
    </Animated.View>
  );
}

const FLY = 56;
const styles = StyleSheet.create({
  badge: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#16202a',
  },
  name: { color: '#fff', fontWeight: '700', fontSize: 15, maxWidth: 110 },
  track: {
    flex: 1,
    height: 10,
    borderRadius: 5,
    overflow: 'hidden',
    backgroundColor: '#3a4754',
  },
  fill: { height: '100%', borderRadius: 5 },
  of: { color: '#c4ced8', fontSize: 14, fontVariant: ['tabular-nums'] },
  score: { color: '#fff', fontSize: 22, fontWeight: '800' },
  flying: {
    position: 'absolute',
    left: -FLY / 2,
    top: -FLY / 2,
    width: FLY,
    height: FLY,
    borderRadius: FLY / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffd54a',
  },
  points: { fontSize: 22, fontWeight: '800', color: '#222' },
});
