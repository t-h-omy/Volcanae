import { describe, expect, it } from 'vitest';
import { UNIT_DEFINITIONS } from '../gameConfig';
import { getProjectileVariantForBuilding, getProjectileVariantForUnit } from '../projectilePresentation';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { BuildingType, UnitTag, UnitType } from '../types';

describe('weapon-specific projectile presentation', () => {
  it('uses deliberate visual variants for the current ranged roster', () => {
    expect(getProjectileVariantForUnit(UnitType.ARCHER)).toBe('ARROW');
    expect(getProjectileVariantForUnit(UnitType.LAVA_ARCHER)).toBe('FIRE_ARROW');
    expect(getProjectileVariantForUnit(UnitType.CROSSBOWMAN)).toBe('CROSSBOW_BOLT');
    expect(getProjectileVariantForUnit(UnitType.SIEGE)).toBe('SIEGE_STONE');
    expect(getProjectileVariantForUnit(UnitType.LAVA_SIEGE)).toBe('MOLTEN_BOULDER');
    expect(getProjectileVariantForUnit(UnitType.CRYSTAL_DRAKE)).toBe('CRYSTAL_ORB');
    expect(getProjectileVariantForUnit(UnitType.CORRUPTED_QORK)).toBe('CORRUPT_GLOB');
    expect(getProjectileVariantForUnit(UnitType.GARGOYLE)).toBe('GARGOYLE_SLASH');
  });

  it('provides a visible non-generic fallback for specialist-granted or inherited RANGED tags', () => {
    const rangedTypes = Object.entries(UNIT_DEFINITIONS)
      .filter(([, definition]) => definition.tags.includes(UnitTag.RANGED))
      .map(([type]) => type);
    const registeredVariants = new Set([
      'ARROW',
      'FIRE_ARROW',
      'CROSSBOW_BOLT',
      'SIEGE_STONE',
      'MOLTEN_BOULDER',
      'CRYSTAL_ORB',
      'CORRUPT_GLOB',
      'GARGOYLE_SLASH',
      'IRON_DART',
    ]);

    expect(rangedTypes.length).toBeGreaterThan(0);
    for (const type of rangedTypes) {
      expect(registeredVariants.has(getProjectileVariantForUnit(type))).toBe(true);
    }
    expect(getProjectileVariantForUnit(UnitType.SCOUT)).toBe('IRON_DART');
    expect(getProjectileVariantForUnit('UNKNOWN_RANGED_UNIT')).toBe('IRON_DART');
  });

  it('uses material-appropriate shots for combat buildings', () => {
    expect(getProjectileVariantForBuilding(BuildingType.WATCHTOWER)).toBe('SIEGE_STONE');
    expect(getProjectileVariantForBuilding(BuildingType.MAGMASPYR)).toBe('MOLTEN_BOULDER');
    expect(getProjectileVariantForBuilding(BuildingType.CRYSTAL_TOWER)).toBe('CRYSTAL_ORB');
    expect(getProjectileVariantForBuilding('UNKNOWN_COMBAT_BUILDING')).toBe('SIEGE_STONE');
  });

  it('keeps simultaneous projectile entries independent during removal', () => {
    useCombatAnimationStore.setState({ projectiles: [] });
    const first = {
      id: 'arrow-shot',
      fromPx: { x: 0, y: 0 },
      toPx: { x: 1, y: 1 },
      variant: 'ARROW' as const,
      rotationDeg: 45,
      durationMs: 200,
    };
    const second = { ...first, id: 'crystal-shot', variant: 'CRYSTAL_ORB' as const };
    const store = useCombatAnimationStore.getState();

    store.addProjectile(first);
    store.addProjectile(second);
    store.removeProjectile(first.id);

    expect(useCombatAnimationStore.getState().projectiles).toEqual([second]);
    useCombatAnimationStore.setState({ projectiles: [] });
  });
});
