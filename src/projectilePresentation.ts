import { BuildingType, UnitType } from './types';
import type { BuildingType as BuildingTypeValue, UnitType as UnitTypeValue } from './types';

export type ProjectileVariant =
  | 'ARROW'
  | 'FIRE_ARROW'
  | 'CROSSBOW_BOLT'
  | 'SIEGE_STONE'
  | 'MOLTEN_BOULDER'
  | 'CRYSTAL_ORB'
  | 'CORRUPT_GLOB'
  | 'GARGOYLE_SLASH'
  | 'IRON_DART';

const UNIT_PROJECTILES: Partial<Record<UnitTypeValue, ProjectileVariant>> = {
  [UnitType.ARCHER]: 'ARROW',
  [UnitType.LAVA_ARCHER]: 'FIRE_ARROW',
  [UnitType.CROSSBOWMAN]: 'CROSSBOW_BOLT',
  [UnitType.SIEGE]: 'SIEGE_STONE',
  [UnitType.LAVA_SIEGE]: 'MOLTEN_BOULDER',
  [UnitType.CRYSTAL_DRAKE]: 'CRYSTAL_ORB',
  [UnitType.CORRUPTED_QORK]: 'CORRUPT_GLOB',
  [UnitType.GARGOYLE]: 'GARGOYLE_SLASH',
};

const BUILDING_PROJECTILES: Partial<Record<BuildingTypeValue, ProjectileVariant>> = {
  [BuildingType.WATCHTOWER]: 'SIEGE_STONE',
  [BuildingType.OUTPOST]: 'SIEGE_STONE',
  [BuildingType.MAGMASPYR]: 'MOLTEN_BOULDER',
  [BuildingType.CRYSTAL_TOWER]: 'CRYSTAL_ORB',
};

/** Every ranged unit without a dedicated weapon uses a visible iron dart, never a generic dot. */
export function getProjectileVariantForUnit(unitType: string): ProjectileVariant {
  return UNIT_PROJECTILES[unitType as UnitTypeValue] ?? 'IRON_DART';
}

/** Combat buildings without a dedicated weapon use the same legible stone shot as a Watchtower. */
export function getProjectileVariantForBuilding(buildingType: string): ProjectileVariant {
  return BUILDING_PROJECTILES[buildingType as BuildingTypeValue] ?? 'SIEGE_STONE';
}
