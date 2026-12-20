import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  Canvas,
  FilterMode,
  Group,
  Image,
  MipmapMode,
  RoundedRect,
  useImage,
} from '@shopify/react-native-skia';
import {
  Easing,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

// Prototype only: the same Kenney PNGs the SpriteKit view bundles.
const FACE = require('../../ios/Resources/Cards/card_spades_A.png');

const W = 320;
const H = 320;
const CARD = 128; // 64px art at 2x
const HAND = { x: W / 2, y: H - CARD / 2 - 12 };
const TABLE = { x: W / 2, y: H / 2 - 20 };

export default function SkiaPrototype() {
  const face = useImage(FACE);
  // 0 = in hand, 1 = on the table. Runs on the UI thread via Reanimated.
  const progress = useSharedValue(0);

  const transform = useDerivedValue(() => {
    const p = progress.value;
    const x = HAND.x + (TABLE.x - HAND.x) * p;
    // Lift slightly mid-flight so the card arcs instead of sliding.
    const y = HAND.y + (TABLE.y - HAND.y) * p - Math.sin(p * Math.PI) * 24;
    return [
      { translateX: x },
      { translateY: y },
      { rotate: (-0.15 + 0.15 * p) * Math.sin(p * Math.PI) * 2 },
      { scale: 1 + 0.08 * Math.sin(p * Math.PI) },
    ];
  });

  const play = () => {
    progress.value = withTiming(1, {
      duration: 450,
      easing: Easing.out(Easing.cubic),
    });
  };
  const reset = () => {
    progress.value = withTiming(0, { duration: 300 });
  };

  return (
    <View style={styles.wrap}>
      <Pressable onPress={play}>
        <Canvas style={{ width: W, height: H }}>
          <RoundedRect
            x={0}
            y={0}
            width={W}
            height={H}
            r={12}
            color="#32a852"
          />
          {/* Table slot */}
          <RoundedRect
            x={TABLE.x - 44}
            y={TABLE.y - 60}
            width={88}
            height={120}
            r={6}
            color="rgba(255,255,255,0.18)"
          />
          {face && (
            <Group transform={transform}>
              <Image
                image={face}
                x={-CARD / 2}
                y={-CARD / 2}
                width={CARD}
                height={CARD}
                sampling={{
                  filter: FilterMode.Nearest,
                  mipmap: MipmapMode.None,
                }}
              />
            </Group>
          )}
        </Canvas>
      </Pressable>
      <View style={styles.row}>
        <Pressable style={styles.btn} onPress={play}>
          <Text style={styles.btnText}>Play card</Text>
        </Pressable>
        <Pressable style={styles.btn} onPress={reset}>
          <Text style={styles.btnText}>Reset</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  row: { flexDirection: 'row', gap: 12, marginTop: 16 },
  btn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#222',
  },
  btnText: { color: '#fff' },
});
