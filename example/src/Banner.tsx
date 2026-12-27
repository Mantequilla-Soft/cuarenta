import { useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import type { Side } from '@mantequilla-soft/cuarenta';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

/**
 * A short flourish ("Caída +2") that fades in, drifts up and fades out. `id` retriggers it. It
 * sits over the hand of the side it is about, so it never hides the cards being taken.
 */
export function Banner({
  text,
  id,
  by,
}: {
  text: string | null;
  id: number;
  by?: Side | undefined;
}) {
  const opacity = useSharedValue(0);
  const lift = useSharedValue(0);
  useEffect(() => {
    if (!text) return;
    lift.value = 8;
    opacity.value = 0;
    opacity.value = withSequence(
      withTiming(1, { duration: 140 }),
      withDelay(750, withTiming(0, { duration: 260 }))
    );
    lift.value = withTiming(-16, { duration: 1150 });
  }, [id, text, opacity, lift]);
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: lift.value }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.wrap,
        by === 'opp' ? styles.opp : by === 'me' ? styles.me : styles.centre,
        style,
      ]}
    >
      {text && <Text style={styles.text}>{text}</Text>}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  opp: { top: 34 },
  me: { bottom: 24 },
  centre: { top: '40%' },
  text: {
    color: '#fff',
    fontSize: 24,
    fontWeight: '800',
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: 'rgba(22,32,42,0.9)',
  },
});
