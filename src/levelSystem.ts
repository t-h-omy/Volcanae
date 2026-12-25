/**
 * Level system for Volcanae.
 * Handles XP grants, level-up application, and deferred enemy level-up processing.
 */

import type { Draft } from 'immer';
import type { GameState, Unit } from './types';
import { Faction, UnitTag, UnitType } from './types';
import type { GameEvent } from './gameEvents';
import { CRYSTAL_KHYRON, UNIT_DEFINITIONS, XP } from './gameConfig';
import { ANIMATION } from '../config/animation';
import { useFloaterStore } from './floaterStore';
import { t } from './i18n/i18n';
import { useCombatAnimationStore } from './combatAnimationStore';
import { filterTransferableTags, usesAssimilationProgression } from './khyronSystem';

type ProgressionUnit = Pick<Unit, 'type'> & { tags?: readonly UnitTag[] };

export function usesGravestoneProgression(unit: string | ProgressionUnit): boolean {
  const tags = typeof unit === 'string'
    ? UNIT_DEFINITIONS[unit as UnitType]?.tags
    : unit.tags ?? UNIT_DEFINITIONS[unit.type as UnitType]?.tags;
  return !!tags?.includes(UnitTag.GRAVE_CONSUME);
}

export function usesNonXpProgression(unit: string | ProgressionUnit): boolean {
  const unitType = typeof unit === 'string' ? unit : unit.type;
  return usesAssimilationProgression(unitType) || usesGravestoneProgression(unit);
}

/**
 * Returns the target level for a unit based on its current XP.
 * Never exceeds XP.MAX_LEVEL.
 */
export function computeLevelFromXp(unitType: string, xp: number): number {
  if (usesNonXpProgression(unitType)) return 1;
  const levelDefs = UNIT_DEFINITIONS[unitType as UnitType]?.levelUp;
  if (!levelDefs || levelDefs.length === 0) return 1;

  let targetLevel = 1;
  for (let i = 0; i < levelDefs.length; i++) {
    if (xp >= levelDefs[i].xpRequired) {
      targetLevel = i + 2; // level-up definitions start at level 2
    }
  }

  return Math.min(targetLevel, XP.MAX_LEVEL);
}

/** Shared readiness calculation for the level-up action, unit panel and map indicator. */
export function getUnitTargetLevel(
  unit: Pick<Unit, 'type' | 'faction' | 'level' | 'xp' | 'earnedAssimilationTags' | 'earnedAssimilationLevels' | 'tags'>,
): number {
  if (usesAssimilationProgression(unit.type)) {
    return unit.earnedAssimilationTags !== undefined
      ? Math.min(CRYSTAL_KHYRON.MAX_LEVEL, unit.level + (unit.earnedAssimilationLevels ?? 1))
      : unit.level;
  }
  if (usesGravestoneProgression(unit)) return unit.level;
  return computeLevelFromXp(unit.type, unit.xp);
}

/** Emits level-up effects after the updated unit has been committed to the store. */
export function emitLevelUpEffects(unit: Unit, totalHeal: number): void {
  const { x, y } = unit.position;
  if (totalHeal > 0) {
    useFloaterStore.getState().addFloater({
      value: totalHeal,
      x,
      y,
      isEnemy: unit.faction === Faction.ENEMY,
      floaterType: 'heal',
    });
  }
  useFloaterStore.getState().addFloater({
    value: 0,
    label: `⬆️ ${t('floater.levelUp', { level: unit.level })}`,
    x,
    y,
    isEnemy: false,
    floaterType: 'levelup',
  });
  useCombatAnimationStore.getState().setUnitAnimation(unit.id, { type: 'LEVEL_UP' });
  setTimeout(() => {
    useCombatAnimationStore.getState().setUnitAnimation(unit.id, null);
  }, ANIMATION.LEVEL_UP_ANIM_DURATION_MS);
}

/**
 * Returns true if a unit with the given type and current XP would receive XP
 * from a grantXp call (i.e. the unit does not already qualify for MAX_LEVEL).
 * Use this at event-emit sites to avoid putting non-zero attackerXpGained /
 * defenderXpGained on events when grantXp would have silently refused the XP.
 */
export function canGrantXp(unitType: string, currentXp: number, tags?: readonly UnitTag[]): boolean {
  if (usesNonXpProgression({ type: unitType as UnitType, tags })) return false;
  return computeLevelFromXp(unitType, currentXp) < XP.MAX_LEVEL;
}

/**
 * Applies level-up stat changes to a unit, upgrading from its current level
 * to targetLevel. Restores HP to the new maxHp on each level gained.
 * Uses base stats from UNITS[unitType] for percent calculations.
 * Mutates the immer draft directly.
 *
 * @param suppressEffects - When true, skips all visual side-effects (floaters,
 *   animations). Use when calling from inside an immer produce callback so that
 *   stale-state re-renders don't cause the HP bar to briefly reappear.
 */
export function applyLevelUps(
  state: Draft<GameState>,
  unitId: string,
  targetLevel: number,
  suppressEffects?: boolean,
): void {
  const unit = state.units[unitId];
  if (!unit || unit.stats.currentHp <= 0) return;
  const isAssimilation = usesAssimilationProgression(unit.type);
  if (isAssimilation) {
    const readyLevel = getUnitTargetLevel(unit);
    if (readyLevel <= unit.level || targetLevel !== readyLevel) return;
  }

  const levelDefs = UNIT_DEFINITIONS[unit.type as UnitType]?.levelUp;
  if (!levelDefs) return;

  const baseStats = UNIT_DEFINITIONS[unit.type as UnitType];
  const startLevel = unit.level;
  let totalHeal = 0;

  // Fix (1): preserve pending bloodlust charge across level-up so the second attack
  // is not silently dropped when the player clicks Level Up immediately after a kill.
  const hadBloodlustCharge = !!unit.bloodlustAttackAvailable;
  const hadAttackedThisTurn = !!unit.hasAttackedThisTurn;

  for (let newLevel = unit.level + 1; newLevel <= targetLevel; newLevel++) {
    const levelDef = levelDefs[newLevel - 2]; // index 0 = level 2
    if (!levelDef) continue;

    for (const boost of levelDef.boosts) {
      const stat = boost.stat;
      if (boost.mode === 'add') {
        (unit.stats[stat] as number) += boost.value;
      } else if (boost.mode === 'percent') {
        const baseValue = (baseStats as unknown as Record<string, number>)[stat] ?? unit.stats[stat];
        (unit.stats[stat] as number) += Math.round((baseValue as number) * boost.value / 100);
      }
    }

    // Accumulate heal amount before restoring HP
    const healAmount = unit.stats.maxHp - unit.stats.currentHp;
    if (healAmount > 0) totalHeal += healAmount;

    // Restore HP to new maxHp after applying boosts for this level
    unit.stats.currentHp = unit.stats.maxHp;
    unit.level = newLevel;
  }

  if (isAssimilation && unit.level > startLevel) {
    const inheritedTags = unit.assimilatedTags ?? [];
    for (const tag of filterTransferableTags(unit.earnedAssimilationTags!)) {
      if (!unit.tags.includes(tag)) unit.tags.push(tag);
      if (!inheritedTags.includes(tag)) inheritedTags.push(tag);
    }
    unit.assimilatedTags = inheritedTags;
    if (unit.earnedAssimilationTags?.includes(UnitTag.RANGED)
      && unit.earnedAssimilationAttackRange !== undefined) {
      unit.stats.attackRange = Math.max(unit.stats.attackRange, unit.earnedAssimilationAttackRange);
    }
    delete unit.earnedAssimilationTags;
    delete unit.earnedAssimilationLevels;
    delete unit.earnedAssimilationAttackRange;
    delete unit.pendingAssimilationTags;
    delete unit.pendingAssimilationAttackRange;
  }

  // Restore bloodlust charge if it was active before the level-up so the
  // second attack survives clicking Level Up after a bloodlust kill.
  if (hadBloodlustCharge) {
    unit.bloodlustAttackAvailable = true;
    unit.hasAttackedThisTurn = hadAttackedThisTurn;
  }

  // Fire visual effects if unit actually levelled up and effects are not suppressed.
  // Suppressing is required when applyLevelUps is called inside an immer produce
  // callback (e.g. processEnemyLevelUps) because the side-effects fire against the
  // live stores before the draft is committed, causing UnitBadge to re-render with
  // the LEVEL_UP animation while the HP bar still reflects the pre-level-up HP.
  if (unit.level > startLevel && !suppressEffects) {
    emitLevelUpEffects(unit, totalHeal);
  }
}

/**
 * Grants XP to a living unit and banks it. Player units retain manual
 * progression. Enemy levels are applied separately at a turn-start or
 * post-action simulation boundary.
 * Mutates the immer draft directly.
 */
export function grantXp(
  state: Draft<GameState>,
  unitId: string,
  amount: number,
  suppressEffects?: boolean,
): void {
  const unit = state.units[unitId];
  if (!unit || unit.stats.currentHp <= 0) return;

  // Crystal Khyron progresses only through Resonant Assimilation, never XP
  if (usesNonXpProgression(unit)) return;

  // Do not grant XP when the unit already qualifies for MAX_LEVEL
  if (computeLevelFromXp(unit.type, unit.xp) >= XP.MAX_LEVEL) return;

  unit.xp += amount;

  // XP grants only bank progression. Applying a level is a separate simulation
  // step so it can happen after the whole action, including its deaths, resolves.
  if (suppressEffects) return;

  // Always show a ⭐ floater so the player/enemy can see XP being earned.
  // Uses its own 'xp' type so it gets distinct styling.
  useFloaterStore.getState().addFloater({
    value: amount,
    label: `⭐ +${amount}`,
    x: unit.position.x,
    y: unit.position.y,
    isEnemy: unit.faction === Faction.ENEMY,
    floaterType: 'xp',
  });

  useCombatAnimationStore.getState().setUnitAnimation(unitId, { type: 'XP_GAIN' });
  setTimeout(() => {
    useCombatAnimationStore.getState().setUnitAnimation(unitId, null);
  }, ANIMATION.XP_GAIN_ANIM_DURATION_MS);
}

/**
 * Applies banked levels to living enemy units. This mutates only the supplied
 * draft and is safe to call at a simulation boundary.
 */
function applyPendingEnemyLevelUp(
  state: Draft<GameState>,
  unitId: string,
  events?: GameEvent[],
): void {
  const unit = state.units[unitId];
  if (!unit || unit.faction !== Faction.ENEMY || unit.stats.currentHp <= 0) return;
  if (usesNonXpProgression(unit)) return;
  const targetLevel = computeLevelFromXp(unit.type, unit.xp);
  while (unit.level < targetLevel) {
    const previousLevel = unit.level;
    const previousHp = unit.stats.currentHp;
    applyLevelUps(state, unitId, previousLevel + 1, true);
    if (unit.level === previousLevel) break;
    events?.push({
      type: 'UNIT_LEVEL_UP',
      unitId: unit.id,
      position: { ...unit.position },
      level: unit.level,
      xp: unit.xp,
      stats: { ...unit.stats },
      hpRestored: Math.max(0, unit.stats.currentHp - previousHp),
    });
  }
}

/**
 * Applies pending levels at the start of the enemy turn, before its first action.
 */
export function processEnemyLevelUps(state: Draft<GameState>, events?: GameEvent[]): void {
  for (const unit of Object.values(state.units)) {
    applyPendingEnemyLevelUp(state, unit.id, events);
  }
}

/**
 * Applies pending levels earned during an enemy action. Call only after all
 * damage, death prevention, secondary effects, and deaths from that action
 * have resolved. This remains a separate entry point so callers cannot make
 * progression depend on whether XP presentation effects are suppressed.
 * Enemy-turn action handlers collect living enemy recipients after direct and
 * secondary damage, deaths, and the action's remaining effects resolve.
 */
export function processEnemyLevelUpsAtActionBoundary(
  state: Draft<GameState>,
  recipientIds: readonly string[],
  events?: GameEvent[],
): void {
  for (const unitId of new Set(recipientIds)) {
    applyPendingEnemyLevelUp(state, unitId, events);
  }
}
