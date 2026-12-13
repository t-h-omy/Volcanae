import { UnitTag, type UnitType } from './types';
import type { Unit } from './types';
import { MAGE_PATH_BY_UNIT_TYPE, MAGE_UNIT_TYPES } from '../config/magic';
import type { MagicPath } from './types';
import { CORRUPTED_SUPPRESSED_TAGS, CRYSTALLINE_SUPPRESSED_TAGS } from './gameConfig';

type TaggedUnit = Pick<Unit, 'tags'>;

/** True when the unit arrived this turn by movement, Transpose, advance, or an Ember Demon spawn. */
export function hasArrivedThisTurn(unit: Pick<Unit, 'lastMovedTurn'>, turn: number): boolean {
  return unit.lastMovedTurn === turn;
}

export function isMageUnit(unit: { type: UnitType }): boolean {
  return MAGE_UNIT_TYPES.includes(unit.type);
}

export function getMagePath(unit: { type: UnitType }): MagicPath | null {
  return MAGE_PATH_BY_UNIT_TYPE[unit.type] ?? null;
}

export function isPopulationFree(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.SUMMONED) || unit.tags.includes(UnitTag.MECH);
}

export function isExcludedFromUnitLimit(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.SUMMONED);
}

export function cannotBeHealed(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.SUMMONED) || unit.tags.includes(UnitTag.MECH);
}

export function cannotReceiveHealing(unit: TaggedUnit): boolean {
  return cannotBeHealed(unit) || unit.tags.includes(UnitTag.BRANDMARKED);
}

export function cannotTrade(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.SUMMONED) || unit.tags.includes(UnitTag.MECH);
}

export function isMech(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.MECH);
}

export function hasBuildAndCapture(unit: TaggedUnit): boolean {
  return unit.tags.includes(UnitTag.BUILDANDCAPTURE)
    && !unit.tags.includes(UnitTag.EMBALMED);
}

export type InactiveTagReason = 'CORRUPTED' | 'CRYSTALLINE' | 'EMBALMED' | null;

export function getInactiveTagReason(
  unit: TaggedUnit,
  tag: UnitTag,
  suppressedTags?: ReadonlySet<UnitTag> | null,
): InactiveTagReason {
  if (tag === UnitTag.BUILDANDCAPTURE && unit.tags.includes(UnitTag.EMBALMED)) {
    return 'EMBALMED';
  }
  if (suppressedTags?.has(tag)) {
    if (suppressedTags === CORRUPTED_SUPPRESSED_TAGS) return 'CORRUPTED';
    if (suppressedTags === CRYSTALLINE_SUPPRESSED_TAGS) return 'CRYSTALLINE';
  }
  return null;
}
