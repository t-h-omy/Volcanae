import { UNIT_DEFINITIONS } from './gameConfig';
import { isSpecialistEffectActive } from './specialistSystem';
import { isHoldGroundActive, isToTheFrontActive } from './techAbilityRules';
import { AbilityTag, Faction, TechFlag, UnitTag, UnitType, type GameState, type Unit } from './types';
import { tookNoActionThisTurn } from './unitActions';
import { cannotReceiveHealing, isMageUnit } from './unitTraits';

function getEligibleAbilities(state: GameState, unit: Pick<Unit, 'type' | 'tags'>): AbilityTag[] {
  const abilities: AbilityTag[] = [];
  const hasTech = (flag: TechFlag) => state.techFlags.includes(flag);
  const hasEffect = (effect: string) => isSpecialistEffectActive(state, effect);

  if (hasTech(TechFlag.HOLD_GROUND)) abilities.push(AbilityTag.HOLD_GROUND);
  if (hasTech(TechFlag.TO_THE_FRONT)) abilities.push(AbilityTag.TO_THE_FRONT);
  if (!cannotReceiveHealing(unit) && hasEffect('IDLE_HEAL')) abilities.push(AbilityTag.FIELD_CHIRURGEON);
  if (isMageUnit(unit)) {
    if (hasTech(TechFlag.ARCANE_SHIELD)) abilities.push(AbilityTag.ARCANE_SHIELD);
    if (hasTech(TechFlag.CONCENTRATION) && !unit.tags.includes(UnitTag.CONCENTRATED)) {
      abilities.push(AbilityTag.CONCENTRATION);
    }
    if (hasEffect('MAGE_CAST_BUDGET_MOD')) abilities.push(AbilityTag.ARCHMAGE);
  }
  if (unit.type === UnitType.SCOUT) {
    if (hasEffect('SCOUT_SET_TRAP')) abilities.push(AbilityTag.TRAPSMITH);
    if (hasEffect('SCOUT_EXTINGUISH')) abilities.push(AbilityTag.CINDER_WARDEN);
    if (hasEffect('SCOUT_RANGE_BONUS')) abilities.push(AbilityTag.FARSIGHT_MARSHAL);
  }
  if (unit.type === UnitType.ARCHER && hasEffect('ARCHER_VS_STRUCTURE')) abilities.push(AbilityTag.WALLBREAKER);
  return abilities;
}

export function getUnitAbilityTags(state: GameState, unit: Unit): { ability: AbilityTag; active: boolean }[] {
  if (unit.faction !== Faction.PLAYER) return [];
  return getEligibleAbilities(state, unit).map((ability) => {
    switch (ability) {
      case AbilityTag.HOLD_GROUND:
        return { ability, active: isHoldGroundActive(state, unit) };
      case AbilityTag.TO_THE_FRONT:
        return { ability, active: isToTheFrontActive(state, unit) };
      case AbilityTag.FIELD_CHIRURGEON:
        return { ability, active: unit.stats.currentHp < unit.stats.maxHp && tookNoActionThisTurn(unit) };
      default:
        return { ability, active: false };
    }
  });
}

export function getRecruitAbilityTags(state: GameState, unitType: UnitType): AbilityTag[] {
  return getEligibleAbilities(state, { type: unitType, tags: UNIT_DEFINITIONS[unitType].tags });
}
