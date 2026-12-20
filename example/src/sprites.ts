import {
  Easing,
  type SharedValue,
  cancelAnimation,
  makeMutable,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {
  cardAssetName,
  cardFromId,
  cardId,
  createDeck,
} from '@mantequilla-soft/cuarenta';
import type { Ease, Op } from './choreography';
import type { SpriteTarget } from './spritePlan';

/**
 * A sprite is one card that keeps its identity for the whole game. Its visual state lives in
 * Reanimated shared values, so animations run on the UI thread and the sprite can be moved
 * between hand, table and piles without being recreated.
 */
export interface Sprite {
  id: string;
  /** PNG base name of the face, e.g. `card_spades_A`. Anonymous sprites only have a back. */
  asset: string;
  x: SharedValue<number>;
  y: SharedValue<number>;
  rotation: SharedValue<number>;
  scale: SharedValue<number>;
  opacity: SharedValue<number>;
  /** 0 = back showing, 1 = face showing. */
  flip: SharedValue<number>;
}

/** Hidden cards (the opponent's hand, the deck, capture piles) are anonymous backs. */
export const OPP_IDS = Array.from({ length: 5 }, (_, i) => `opp${i}`);
export const DECK_IDS = Array.from({ length: 3 }, (_, i) => `deck${i}`);
export const PILE_IDS = ['pileme', 'pileopp'];
export const FACE_IDS = createDeck().map(cardId);

const isAnonymous = (id: string) => /^(opp|deck|pile)/.test(id);
const assetFor = (id: string) =>
  isAnonymous(id) ? 'card_back' : cardAssetName(cardFromId(id));

const EASING: Record<Ease, (t: number) => number> = {
  in: Easing.in(Easing.cubic),
  out: Easing.out(Easing.cubic),
  inOut: Easing.inOut(Easing.cubic),
};

export interface SpriteStore {
  sprites: Sprite[];
  get(id: string): Sprite;
  /** Run one operation on a sprite (jump to `from`, then tween to the target values). */
  run(op: Op): void;
  /** Put every sprite exactly at its target, instantly; anything else disappears. */
  snapTo(targets: readonly SpriteTarget[]): void;
  dispose(): void;
}

export function createSpriteStore(
  ids: string[] = [...FACE_IDS, ...OPP_IDS, ...DECK_IDS, ...PILE_IDS]
): SpriteStore {
  const sprites = ids.map((id): Sprite => ({
    id,
    asset: assetFor(id),
    x: makeMutable(0),
    y: makeMutable(0),
    rotation: makeMutable(0),
    scale: makeMutable(1),
    opacity: makeMutable(0),
    flip: makeMutable(isAnonymous(id) ? 0 : 1),
  }));
  const byId = new Map(sprites.map((s) => [s.id, s]));
  const get = (id: string) => {
    const s = byId.get(id);
    if (!s) throw new Error(`unknown sprite ${id}`);
    return s;
  };

  return {
    sprites,
    get,
    run(op) {
      const s = get(op.id);
      if (op.from) {
        for (const v of [s.x, s.y, s.opacity, s.flip]) cancelAnimation(v);
        s.x.value = op.from.x;
        s.y.value = op.from.y;
        if (op.from.opacity !== undefined) s.opacity.value = op.from.opacity;
        if (op.from.flip !== undefined) s.flip.value = op.from.flip;
      }
      const set = (v: SharedValue<number>, to: number | undefined) => {
        if (to === undefined) return;
        if (op.ms === 0 && !op.delay) {
          cancelAnimation(v);
          v.value = to;
          return;
        }
        const tween = withTiming(to, {
          duration: op.ms,
          easing: EASING[op.ease ?? 'out'],
        });
        v.value = op.delay ? withDelay(op.delay, tween) : tween;
      };
      set(s.x, op.x);
      set(s.y, op.y);
      set(s.opacity, op.opacity);
      set(s.flip, op.flip);
      if (op.pulse) {
        const half = Math.max(1, op.ms / 2);
        s.scale.value = withDelay(
          op.delay ?? 0,
          withSequence(
            withTiming(op.pulse, { duration: half }),
            withTiming(1, { duration: half })
          )
        );
      }
    },
    snapTo(targets) {
      const wanted = new Map(targets.map((t) => [t.id, t]));
      for (const s of sprites) {
        for (const v of [s.x, s.y, s.opacity, s.scale, s.flip])
          cancelAnimation(v);
        const t = wanted.get(s.id);
        s.scale.value = 1;
        s.flip.value = isAnonymous(s.id) ? 0 : 1;
        if (t) {
          s.x.value = t.x;
          s.y.value = t.y;
          s.opacity.value = t.opacity;
        } else {
          s.opacity.value = 0;
        }
      }
    },
    dispose() {
      for (const s of sprites) {
        for (const v of [s.x, s.y, s.rotation, s.scale, s.opacity, s.flip]) {
          cancelAnimation(v);
        }
      }
    },
  };
}
