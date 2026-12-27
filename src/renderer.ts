import type { StyleProp, ViewStyle } from 'react-native';
import type { MoveIds, Snapshot } from './game';

/**
 * The renderer contract. A renderer receives a Snapshot and reports what the user did.
 * It must not import the rules engine: everything it needs is in the snapshot, and
 * everything it returns is plain data. That is what keeps Skia, SpriteKit or a future
 * native engine interchangeable.
 */
export type RendererEvent =
  /** The renderer can draw. Required: `useGame` starts play only after this. */
  | { type: 'ready' }
  /** The user played a card (with `take` when choosing a sum capture). */
  | ({ type: 'play' } & MoveIds)
  /** The user claimed the missed cards (`snapshot.soplo`). */
  | { type: 'soplo' }
  /** The user announced a ronda (`snapshot.ronda`). */
  | { type: 'ronda' }
  /** The renderer finished animating the update with this `seq`. */
  | { type: 'animationsDone'; seq: number };

export interface GameRendererProps {
  snapshot: Snapshot | null;
  onGameEvent: (event: RendererEvent) => void;
  style?: StyleProp<ViewStyle>;
}

export type GameRenderer = React.ComponentType<GameRendererProps>;
