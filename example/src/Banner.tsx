import { useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

/** A short flourish ("Caída +2") that fades in, drifts up and fades out. `id` retriggers it. */
export function Banner({ text, id }: { text: string | null; id: number }) {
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
    <Animated.View pointerEvents="none" style={[styles.wrap, style]}>
      <Text style={styles.text}>{text}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '40%',
    alignItems: 'center',
  },
  text: {
    color: '#fff',
    fontSize: 28,
    fontWeight: '800',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 2 },
  },
});
