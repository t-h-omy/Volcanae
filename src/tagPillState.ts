import { CONDITIONAL_ACTIVE_TAGS, DEBUFF_WHILE_PRESENT_TAGS } from './gameConfig';
import { isCorruptionBoundDrainActive } from './corruptedQorkSystem';
import { isReloadPenaltyActive, isTagConditionActive } from './combatSystem';
import type { GameState, Unit } from './types';
import { Faction, UnitTag } from './types';
import { getSuppressedTagsForUnit } from './tileStatusSystem';
import { getInactiveTagReason } from './unitTraits';
import { hasPerformedAttackThisTurn } from './unitActions';

export type TagPillState = 'neutral' | 'active' | 'debuff' | 'inactive';

export function getTagPillState(
  state: GameState,
  unit: Unit,
  tag: UnitTag,
): TagPillState {
  const suppressedTags = getSuppressedTagsForUnit(state, unit);
  if (getInactiveTagReason(unit, tag, suppressedTags) !== null) return 'inactive';
  if (
    DEBUFF_WHILE_PRESENT_TAGS.has(tag) ||
    (tag === UnitTag.RELOAD && isReloadPenaltyActive(unit, state.turn)) ||
    (tag === UnitTag.CORRUPTION_BOUND && isCorruptionBoundDrainActive(state, unit)) ||
    tag === UnitTag.CORRUPTED ||
    tag === UnitTag.CRYSTALLINE
  ) {
    return 'debuff';
  }
  if (CONDITIONAL_ACTIVE_TAGS.has(tag) && isTagConditionActive(state, unit, tag)) {
    return 'active';
  }
  return 'neutral';
}

export function getUnitTagPills(
  state: GameState,
  unit: Unit,
): { tag: UnitTag; state: TagPillState }[] {
  const suppressedTags = getSuppressedTagsForUnit(state, unit);
  const suppressionDisplayTag = suppressedTags && unit.tags.some((tag) => suppressedTags.has(tag))
    ? unit.faction === Faction.PLAYER ? UnitTag.CORRUPTED : UnitTag.CRYSTALLINE
    : null;
  const tags = suppressionDisplayTag ? [suppressionDisplayTag, ...unit.tags] : unit.tags;
  return tags.map((tag) => ({ tag, state: getTagPillState(state, unit, tag) }));
}

export function hasUnitDebuffMarker(state: GameState, unit: Unit): boolean {
  const suppressedTags = getSuppressedTagsForUnit(state, unit);
  const hasSuppressedTag = !!suppressedTags && unit.tags.some((tag) => suppressedTags.has(tag));
  if (unit.faction !== Faction.PLAYER) return hasSuppressedTag;
  return getUnitTagPills(state, unit).some((pill) => pill.state === 'debuff')
    || unit.pinnedUntilTurn > 0
    || hasSuppressedTag;
}

export function hasPerformedAttackForPill(unit: Unit, turn: number): boolean {
  return hasPerformedAttackThisTurn(unit, turn);
}
