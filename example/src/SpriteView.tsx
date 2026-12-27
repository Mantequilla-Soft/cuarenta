import { memo } from 'react';
import {
  FilterMode,
  Group,
  Image,
  MipmapMode,
  RoundedRect,
  type SkImage,
} from '@shopify/react-native-skia';
import { useDerivedValue } from 'react-native-reanimated';
import type { Sprite } from './sprites';

const NEAREST = { filter: FilterMode.Nearest, mipmap: MipmapMode.None };

/**
 * Draws one persistent sprite. Everything is read on the UI thread. A flip squashes the card
 * through its edge and swaps back for face halfway.
 */
export const SpriteView = memo(function SpriteView({
  sprite,
  face,
  back,
  side,
}: {
  sprite: Sprite;
  face: SkImage;
  back: SkImage;
  side: number;
}) {
  const transform = useDerivedValue(() => [
    { translateX: sprite.x.value },
    { translateY: sprite.y.value },
    { rotate: sprite.rotation.value },
    { scale: sprite.scale.value },
    {
      scaleX: Math.max(0.001, Math.abs(Math.cos(Math.PI * sprite.flip.value))),
    },
  ]);
  const faceOpacity = useDerivedValue(
    () => sprite.opacity.value * (sprite.flip.value >= 0.5 ? 1 : 0)
  );
  const backOpacity = useDerivedValue(
    () => sprite.opacity.value * (sprite.flip.value < 0.5 ? 1 : 0)
  );
  return (
    <Group transform={transform}>
      <Image
        image={face}
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        sampling={NEAREST}
        opacity={faceOpacity}
      />
      <Image
        image={back}
        x={-side / 2}
        y={-side / 2}
        width={side}
        height={side}
        sampling={NEAREST}
        opacity={backOpacity}
      />
    </Group>
  );
});

/** An outline around a sprite's card, wherever the sprite is. */
export function SpriteOutline({
  sprite,
  w,
  h,
  color,
}: {
  sprite: Sprite;
  w: number;
  h: number;
  color: string;
}) {
  const transform = useDerivedValue(() => [
    { translateX: sprite.x.value },
    { translateY: sprite.y.value },
  ]);
  return (
    <Group transform={transform}>
      <RoundedRect
        x={-w / 2 - 2}
        y={-h / 2 - 2}
        width={w + 4}
        height={h + 4}
        r={4}
        color={color}
        style="stroke"
        strokeWidth={3}
      />
    </Group>
  );
}
