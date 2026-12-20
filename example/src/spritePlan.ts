/**
 * Pure planning for a persistent sprite pool. Given which sprites are currently on screen and
 * where each should be next, decide what enters, moves and leaves. No Reanimated or Skia here,
 * so it can be unit tested.
 */
export interface SpriteTarget {
  id: string;
  /** Centre of the sprite's image square (which is also the centre of the visible card art). */
  x: number;
  y: number;
  opacity: number;
}

export interface ChangePlan {
  /** Not on screen before: appear at the target. */
  enter: SpriteTarget[];
  /** On screen before and still wanted: glide to the target. */
  move: SpriteTarget[];
  /** On screen before, no longer wanted: fade out. */
  exit: string[];
}

export function planChange(
  active: ReadonlySet<string>,
  next: readonly SpriteTarget[]
): ChangePlan {
  const wanted = new Set(next.map((t) => t.id));
  return {
    enter: next.filter((t) => !active.has(t.id)),
    move: next.filter((t) => active.has(t.id)),
    exit: [...active].filter((id) => !wanted.has(id)),
  };
}
