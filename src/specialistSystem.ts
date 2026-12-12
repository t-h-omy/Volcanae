/**
 * Specialist system module for Volcanae.
 * Implements global specialist storage, effect application, and upkeep.
 *
 * Rules:
 * - Specialists are global: a specialist is active as soon as it is in
 *   state.globalSpecialistStorage.
 * - No building assignment is required or used.
 * - Upkeep is deducted once per player turn; specialists that cannot pay
 *   become dormant and their effects are revoked.
 * - Zero-upkeep specialists are never dormant.
 */

import type { GameState, Position, Specialist, Unit } from './types';
import type { Draft } from 'immer';
import { Faction, BuildingType, UnitTag, UnitType, SpellId } from './types';
import { ABILITIES, MAP, SPECIALIST_DEFINITIONS, UNIT_DEFINITIONS } from './gameConfig';
import { applyTagStatEffects, getGrantedTags, revokeTagStatEffects } from './techSystem';
import type { GameplayResourceTransaction } from './aiTrace';

// ============================================================================
// INITIAL SPECIALISTS
// ============================================================================

/**
 * Creates the specialists for the game.
 * These are not yet in globalSpecialistStorage — the player must find them via cave monsters.
 */
export function createInitialSpecialists(): Record<string, Specialist> {
  const result: Record<string, Specialist> = {};
  for (const [id, def] of Object.entries(SPECIALIST_DEFINITIONS)) {
    result[id] = {
      id,
      effects: def.effects,
      assignedBuildingId: null,
      upkeepIron: def.upkeepIron ?? 0,
      upkeepWood: def.upkeepWood ?? 0,
      dormant: false,
    };
  }
  return result;
}

// ============================================================================
// EFFECT APPLICATION HELPERS
// ============================================================================

/** Returns true if any globally-owned, non-dormant specialist has the given effect type. */
export function isSpecialistEffectActive(
  state: GameState | Draft<GameState>,
  effectType: string,
  excludedSpecialistId?: string,
): boolean {
  for (const specId of state.globalSpecialistStorage) {
    if (specId === excludedSpecialistId) continue;
    const spec = state.specialists[specId];
    if (spec && !spec.dormant && spec.effects.some((e) => e.type === effectType)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the unit tags that globally-owned, non-dormant specialists grant to a given unit type.
 * Used in recruitUnit to ensure newly spawned units carry specialist-granted tags.
 */
export function getTagsFromActiveSpecialists(
  state: GameState | Draft<GameState>,
  unitType: UnitType,
): UnitTag[] {
  const tags: UnitTag[] = [];
  for (const specId of state.globalSpecialistStorage) {
    const spec = state.specialists[specId];
    if (!spec || spec.dormant) continue;
    for (const effect of spec.effects) {
      if (
        effect.type === 'GRANT_UNIT_TAG_ALL' &&
        effect.params.unitType === unitType
      ) {
        const tag = effect.params.tag as UnitTag;
        if (!tags.includes(tag)) tags.push(tag);
      }
    }
  }
  return tags;
}

/**
 * Returns the extra tags that globally-owned, non-dormant specialists grant to a unit
 * because it carries a specific `sourceTag` (via GRANT_TAG_TO_UNITS_WITH_TAG).
 * Used in the summon path to ensure newly summoned units with the source tag
 * immediately receive the derived tags.
 */
export function getTagsFromActiveSpecialistsForSourceTag(
  state: GameState | Draft<GameState>,
  sourceTag: UnitTag,
): UnitTag[] {
  const tags: UnitTag[] = [];
  for (const specId of state.globalSpecialistStorage) {
    const spec = state.specialists[specId];
    if (!spec || spec.dormant) continue;
    for (const effect of spec.effects) {
      if (
        effect.type === 'GRANT_TAG_TO_UNITS_WITH_TAG' &&
        effect.params.sourceTag === sourceTag
      ) {
        const grantTags = (effect.params.tags as string).split(',') as UnitTag[];
        for (const t of grantTags) {
          if (!tags.includes(t)) tags.push(t);
        }
      }
    }
  }
  return tags;
}

/**
 * Applies FORTIFIED_GARRISON stat bonus to a single building's combatStats.
 * No-op if the building has no combatStats.
 */
function applyFortifiedGarrisonBonus(building: Draft<GameState>['buildings'][string]): void {
  if (!building.combatStats) return;
  building.combatStats.attack += ABILITIES.FORTIFIED_GARRISON_ATTACK_BONUS;
  building.combatStats.attackRange += ABILITIES.FORTIFIED_GARRISON_RANGE_BONUS;
}

/**
 * Reverts FORTIFIED_GARRISON stat bonus from a single building's combatStats.
 * No-op if the building has no combatStats.
 */
function revertFortifiedGarrisonBonus(building: Draft<GameState>['buildings'][string]): void {
  if (!building.combatStats) return;
  building.combatStats.attack -= ABILITIES.FORTIFIED_GARRISON_ATTACK_BONUS;
  building.combatStats.attackRange -= ABILITIES.FORTIFIED_GARRISON_RANGE_BONUS;
}

/**
 * Applies or reverts the FORTIFIED_GARRISON bonus to all player-owned
 * Watchtower and Outpost buildings, then updates state.fortifiedGarrisonActive.
 */
function setFortifiedGarrisonState(state: Draft<GameState>, active: boolean): void {
  if (active === state.fortifiedGarrisonActive) return; // Already in the target state
  for (const building of Object.values(state.buildings)) {
    if (
      building.faction === Faction.PLAYER &&
      (building.type === BuildingType.WATCHTOWER || building.type === BuildingType.OUTPOST ||
       building.type === BuildingType.CRYSTAL_TOWER)
    ) {
      if (active) {
        applyFortifiedGarrisonBonus(building);
      } else {
        revertFortifiedGarrisonBonus(building);
      }
    }
  }
  state.fortifiedGarrisonActive = active;
}

/**
 * Applies GRANT_UNIT_TAG_ALL specialist effect: adds `tag` to all currently
 * existing player units of `unitType` that don't already have it.
 */
function applyUnitTagToAllUnits(
  state: Draft<GameState>,
  unitType: UnitType,
  tag: UnitTag,
): void {
  for (const unit of Object.values(state.units)) {
    if (unit.faction === Faction.PLAYER && unit.type === unitType && !unit.tags.includes(tag)) {
      unit.tags.push(tag);
      applyTagStatEffects(unit, tag);
    }
  }
}

/** Checks independent tag sources without counting the specialist being revoked. */
function isUnitTagStillGranted(
  state: Draft<GameState>,
  unit: Draft<Unit>,
  tag: UnitTag,
  excludedSpecialistId?: string,
): boolean {
  if (UNIT_DEFINITIONS[unit.type].tags.includes(tag)) return true;
  if (getGrantedTags(state, unit.type).includes(tag)) return true;
  if (unit.type === UnitType.CRYSTAL_KHYRON && unit.assimilatedTags?.includes(tag)) return true;
  return state.globalSpecialistStorage.some((specId) => {
    if (specId === excludedSpecialistId) return false;
    const specialist = state.specialists[specId];
    if (!specialist || specialist.dormant) return false;
    return specialist.effects.some((effect) =>
      (effect.type === 'GRANT_UNIT_TAG_ALL' &&
        effect.params.unitType === unit.type && effect.params.tag === tag) ||
      (effect.type === 'GRANT_TAG_TO_UNITS_WITH_TAG' &&
        unit.tags.includes(effect.params.sourceTag as UnitTag) &&
        String(effect.params.tags).split(',').includes(tag)),
    );
  });
}

/** Removes a specialist's unit-type tag only when no independent source retains it. */
function revokeUnitTagFromAllUnits(
  state: Draft<GameState>,
  unitType: UnitType,
  tag: UnitTag,
  excludedSpecialistId?: string,
): void {
  for (const unit of Object.values(state.units)) {
    if (unit.faction === Faction.PLAYER && unit.type === unitType) {
      if (isUnitTagStillGranted(state, unit, tag, excludedSpecialistId)) continue;
      const idx = unit.tags.indexOf(tag);
      if (idx !== -1) {
        unit.tags.splice(idx, 1);
        revokeTagStatEffects(unit, tag);
      }
    }
  }
}

/**
 * Applies GRANT_TAG_TO_UNITS_WITH_TAG specialist effect: adds each tag in `grantTags`
 * to every player unit whose current tags include `sourceTag`.
 */
function applyTagToUnitsWithTag(
  state: Draft<GameState>,
  sourceTag: UnitTag,
  grantTags: UnitTag[],
): void {
  for (const unit of Object.values(state.units)) {
    if (unit.faction !== Faction.PLAYER) continue;
    if (!unit.tags.includes(sourceTag)) continue;
    for (const tag of grantTags) {
      if (!unit.tags.includes(tag)) {
        unit.tags.push(tag);
        applyTagStatEffects(unit, tag);
      }
    }
  }
}

/**
 * Reverts GRANT_TAG_TO_UNITS_WITH_TAG specialist effect: removes each tag in `grantTags`
 * from every player unit that has `sourceTag`. Only removes a given tag if no other
 * active (non-dormant) specialist still grants the same tag to the same source-tag group.
 */
function revokeTagFromUnitsWithTag(
  state: Draft<GameState>,
  sourceTag: UnitTag,
  grantTags: UnitTag[],
  excludedSpecialistId?: string,
): void {
  for (const tag of grantTags) {
    for (const unit of Object.values(state.units)) {
      if (unit.faction !== Faction.PLAYER) continue;
      if (!unit.tags.includes(sourceTag)) continue;
      if (isUnitTagStillGranted(state, unit, tag, excludedSpecialistId)) continue;
      const idx = unit.tags.indexOf(tag);
      if (idx !== -1) {
        unit.tags.splice(idx, 1);
        revokeTagStatEffects(unit, tag);
      }
    }
  }
}

/**
 * Returns the params of the first active (in globalSpecialistStorage and non-dormant)
 * specialist that has an effect of the given type, or null if none is found.
 * Used by consumption sites that need to read magnitude values from derived effects.
 */
export function getActiveEffectParams(
  state: GameState | Draft<GameState>,
  effectType: string,
): Record<string, number | string> | null {
  for (const specId of state.globalSpecialistStorage) {
    const spec = state.specialists[specId];
    if (!spec || spec.dormant) continue;
    const effect = spec.effects.find((e) => e.type === effectType);
    if (effect) return effect.params;
  }
  return null;
}


// ============================================================================
// SPECIALIST ACTIONS (hire / apply / revoke for individual specialists)
// ============================================================================

/**
 * Applies the effects of a single specialist to the current game state.
 * Safe to call multiple times — all effect application is idempotent.
 * Called immediately when a specialist is added to globalSpecialistStorage.
 */
export function applyEffectsForSpecialist(
  state: Draft<GameState>,
  specialist: Specialist,
): void {
  if (specialist.dormant) return;
  for (const effect of specialist.effects) {
    if (effect.type === 'FORTIFIED_GARRISON') {
      setFortifiedGarrisonState(state, true);
    } else if (effect.type === 'GRANT_UNIT_TAG_ALL') {
      applyUnitTagToAllUnits(state, effect.params.unitType as UnitType, effect.params.tag as UnitTag);
    } else if (effect.type === 'GRANT_TAG_TO_UNITS_WITH_TAG') {
      const grantTags = (effect.params.tags as string).split(',') as UnitTag[];
      applyTagToUnitsWithTag(state, effect.params.sourceTag as UnitTag, grantTags);
    } else if (effect.type === 'RUPTURE_UNLOCK') {
      if (!state.unlockedSpells.includes(SpellId.RUPTURE)) {
        state.unlockedSpells.push(SpellId.RUPTURE);
      }
    } else if (effect.type === 'STRONGHOLD_ZONE_REVEAL') {
      // Eager one-shot: the reveal runs in constructBuilding and initiateCapture.
      // No per-apply mutation needed here.
    } else if (effect.type === 'MAGE_CAST_BUDGET_MOD') {
      // No eager mutation: the budget is read from active specialists on demand.
    } else if (effect.type === 'POP_DOUBLING_DOCTRINE') {
    // Derived: all effects read from isSpecialistEffectActive at point-of-use.
    }
  }
}

/**
 * Revokes the effects of a single specialist from the current game state.
 * Ignores the outgoing specialist even if it is still in globalSpecialistStorage.
 */
export function revokeEffectsForSpecialist(
  state: Draft<GameState>,
  specialist: Specialist,
): void {
  for (const effect of specialist.effects) {
    if (effect.type === 'FORTIFIED_GARRISON') {
      if (!isSpecialistEffectActive(state, 'FORTIFIED_GARRISON', specialist.id)) {
        setFortifiedGarrisonState(state, false);
      }
    } else if (effect.type === 'GRANT_UNIT_TAG_ALL') {
      revokeUnitTagFromAllUnits(state, effect.params.unitType as UnitType, effect.params.tag as UnitTag, specialist.id);
    } else if (effect.type === 'GRANT_TAG_TO_UNITS_WITH_TAG') {
      const grantTags = (effect.params.tags as string).split(',') as UnitTag[];
      revokeTagFromUnitsWithTag(state, effect.params.sourceTag as UnitTag, grantTags, specialist.id);
    } else if (effect.type === 'RUPTURE_UNLOCK') {
      if (!isSpecialistEffectActive(state, 'RUPTURE_UNLOCK', specialist.id)) {
        const idx = state.unlockedSpells.indexOf(SpellId.RUPTURE);
        if (idx !== -1) state.unlockedSpells.splice(idx, 1);
      }
    } else if (effect.type === 'STRONGHOLD_ZONE_REVEAL') {
      // Eager one-shot: no mutation to revert.
    } else if (effect.type === 'MAGE_CAST_BUDGET_MOD') {
      // No eager mutation to revert: the budget is derived from active specialists.
    } else if (effect.type === 'POP_DOUBLING_DOCTRINE') {
      // Derived: all effects read from isSpecialistEffectActive at point-of-use.
    }
  }
}

/**
 * Deducts upkeep costs for all globally-owned specialists at the end of each player turn.
 * Specialists whose upkeep cannot be paid are marked dormant (effects disabled).
 * Specialists with zero upkeep are never affected.
 *
 * Must be called inside an immer-draft context (Phase 6 bookkeeping in endPlayerTurn).
 *
 * @param state - Immer draft of the game state (will be mutated)
 */
export function deductSpecialistUpkeep(
  state: Draft<GameState>,
  resourceTransactions?: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>>,
): void {
  for (const specId of state.globalSpecialistStorage) {
    const spec = state.specialists[specId];
    if (!spec) continue;

    const iron = spec.upkeepIron ?? 0;
    const wood = spec.upkeepWood ?? 0;

    // No upkeep — skip entirely; dormant state is untouched
    if (iron === 0 && wood === 0) continue;

    const canPay =
      state.resources.iron >= iron && state.resources.wood >= wood;

    if (canPay) {
      state.resources.iron -= iron;
      state.resources.wood -= wood;
      spec.dormant = false;
    } else {
      // Cannot afford — mark dormant but do not push resources negative
      spec.dormant = true;
    }
    if (iron > 0) resourceTransactions?.push({
      resource: 'IRON',
      amount: canPay ? -iron : 0,
      source: 'SPECIALIST_UPKEEP',
      entityId: specId,
      entityKind: 'specialist',
      upkeepDue: iron,
      upkeepPaid: canPay ? iron : 0,
      upkeepUnpaid: canPay ? 0 : iron,
    });
    if (wood > 0) resourceTransactions?.push({
      resource: 'WOOD',
      amount: canPay ? -wood : 0,
      source: 'SPECIALIST_UPKEEP',
      entityId: specId,
      entityKind: 'specialist',
      upkeepDue: wood,
      upkeepPaid: canPay ? wood : 0,
      upkeepUnpaid: canPay ? 0 : wood,
    });
  }
}

/**
 * Applies specialist effects to the game state for all globally-owned specialists.
 * Called every turn after deductSpecialistUpkeep so that any dormancy changes are
 * immediately reflected on units.
 *
 * - Non-dormant specialists in globalSpecialistStorage: effects are applied (idempotent).
 * - Dormant specialists: effects are revoked (if no other active specialist still grants them).
 *
 * @param state - Immer draft of the game state (will be mutated)
 */
export function applySpecialistEffects(state: Draft<GameState>): void {
  for (const specId of state.globalSpecialistStorage) {
    const specialist = state.specialists[specId];
    if (!specialist) continue;

    const isDormant = !!specialist.dormant;

    for (const effect of specialist.effects) {
      if (effect.type === 'FORTIFIED_GARRISON') {
        if (!isDormant) {
          setFortifiedGarrisonState(state, true);
        } else {
          // Revert garrison bonus if no other non-dormant specialist still grants it
          if (!isSpecialistEffectActive(state, 'FORTIFIED_GARRISON')) {
            setFortifiedGarrisonState(state, false);
          }
        }
      } else if (effect.type === 'GRANT_UNIT_TAG_ALL') {
        if (!isDormant) {
          applyUnitTagToAllUnits(
            state,
            effect.params.unitType as UnitType,
            effect.params.tag as UnitTag,
          );
        } else {
          revokeUnitTagFromAllUnits(
            state,
            effect.params.unitType as UnitType,
            effect.params.tag as UnitTag,
          );
        }
      } else if (effect.type === 'GRANT_TAG_TO_UNITS_WITH_TAG') {
        const grantTags = (effect.params.tags as string).split(',') as UnitTag[];
        if (!isDormant) {
          applyTagToUnitsWithTag(state, effect.params.sourceTag as UnitTag, grantTags);
        } else {
          revokeTagFromUnitsWithTag(state, effect.params.sourceTag as UnitTag, grantTags);
        }
      } else if (effect.type === 'RUPTURE_UNLOCK') {
        if (!isDormant) {
          if (!state.unlockedSpells.includes(SpellId.RUPTURE)) {
            state.unlockedSpells.push(SpellId.RUPTURE);
          }
        } else {
          if (!isSpecialistEffectActive(state, 'RUPTURE_UNLOCK')) {
            const idx = state.unlockedSpells.indexOf(SpellId.RUPTURE);
            if (idx !== -1) state.unlockedSpells.splice(idx, 1);
          }
        }
      } else if (effect.type === 'STRONGHOLD_ZONE_REVEAL') {
        // Eager one-shot: no per-turn mutation needed.
      } else if (effect.type === 'MAGE_CAST_BUDGET_MOD') {
        // No eager mutation: spell budget is computed from currently active specialists.
      } else if (effect.type === 'POP_DOUBLING_DOCTRINE') {
        // Derived: all effects read from isSpecialistEffectActive at point-of-use.
      }
    }
  }
}

/** SP-21 Pathfinder: reveals every tile of the zone that contains the position. */
export function revealStrongholdZone(state: Draft<GameState>, position: Position): void {
  const zoneIndex = Math.floor((MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - 1 - position.y) / MAP.ZONE_HEIGHT);
  const endRow = MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - 1 - zoneIndex * MAP.ZONE_HEIGHT;
  const startRow = endRow - MAP.ZONE_HEIGHT + 1;
  for (let y = startRow; y <= endRow; y++) {
    for (let x = 0; x < MAP.GRID_WIDTH; x++) {
      const tile = state.grid[y]?.[x];
      if (tile) tile.isRevealed = true;
    }
  }
}
