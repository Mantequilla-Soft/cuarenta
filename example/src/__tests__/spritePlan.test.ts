import { describe, expect, it } from '@jest/globals';
import { planChange } from '../spritePlan';

const t = (id: string, x = 0, y = 0, opacity = 1) => ({ id, x, y, opacity });

describe('planChange', () => {
  it('everything enters on the first layout', () => {
    const plan = planChange(new Set(), [t('a'), t('b')]);
    expect(plan.enter.map((x) => x.id)).toEqual(['a', 'b']);
    expect(plan.move).toEqual([]);
    expect(plan.exit).toEqual([]);
  });
  it('a sprite that stays is moved, not recreated', () => {
    const plan = planChange(new Set(['a']), [t('a', 5, 6)]);
    expect(plan.move).toEqual([t('a', 5, 6)]);
    expect(plan.enter).toEqual([]);
    expect(plan.exit).toEqual([]);
  });
  it('a sprite that disappears exits', () => {
    const plan = planChange(new Set(['a', 'b']), [t('a')]);
    expect(plan.exit).toEqual(['b']);
  });
  it('a card going hand -> table keeps one sprite (same id, so it moves)', () => {
    // The id is the card, wherever it is: moving zones is just a new target.
    const before = new Set(['clubs_3', 'opp0']);
    const plan = planChange(before, [t('clubs_3', 100, 200), t('opp0')]);
    expect(plan.move.map((x) => x.id).sort()).toEqual(['clubs_3', 'opp0']);
    expect(plan.enter).toEqual([]);
  });
  it('partitions the union of both sets', () => {
    const plan = planChange(new Set(['a', 'b', 'c']), [t('b'), t('c'), t('d')]);
    expect(plan.enter.map((x) => x.id)).toEqual(['d']);
    expect(plan.move.map((x) => x.id)).toEqual(['b', 'c']);
    expect(plan.exit).toEqual(['a']);
  });
});
