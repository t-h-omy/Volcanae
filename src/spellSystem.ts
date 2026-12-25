/**
 * spellSystem.ts — Spell casting infrastructure for the Mage unit.
 *
 * Owns:
 *   - Range computation   (getMageSpellRange)
 *   - Unlock query        (isSpellUnlocked)
 *   - Cast eligibility    (canUnitCast)
 *   - Target enumeration  (getValidSpellTargets)
 *   - Cast dispatch       (castSpell)
 *
 * Spell handlers for individual spells are filled in by MS-05 through MS-07.
 */

import type { Draft } from 'immer';
import type { GameState, Position, RecruitmentAction, Unit } from './types';
import type { SpellId } from './types';
import { Faction, UnitTag, BuildingType, TileType, TileStatus, UnitType, GraveZone } from './types';
import { MAGE, BUILDING_DEFINITIONS, ABILITIES, MAP, UNIT_DEFINITIONS, XP, SPELL_DEFINITIONS, CRYSTALLINE_OFFSETS } from './gameConfig';
import { edgeCircleDistance, isTileWithinEdgeCircleRange } from './rangeUtils';
import { generateId } from './mapGenerator';
import { useFloaterStore } from './floaterStore';
import { useCombatAnimationStore } from './combatAnimationStore';
import { isStatusAllowedOnTerrain, applyTileStatus, clearTileStatus } from './tileStatusSystem';
import {
  tryLeaveGravestone,
  updateBerserkLatch,
  calculateCrystalLightningDamage,
} from './combatSystem';
import { applyTagStatEffects } from './techSystem';
import { cleanupRoostedUnits, removeCrystalCaveForDrakeDeath, removeGravestone } from './buildingRemoval';
import { syncOvercapacityTags } from './resourceSystem';
import { getTagsFromActiveSpecialistsForSourceTag } from './specialistSystem';
import { canUnitOccupyTerrain } from './movementSystem';
import type { TextRef } from './i18n/i18n';
import { t } from './i18n/i18n';
import { spellName } from './i18n/entityText';
import { applyUnitDamage } from './unitDamage';
import { getUnitDamageOutcome } from './unitDamage';
import { grantXp } from './levelSystem';
import { ANIMATION } from '../config/animation';
import { clearInfestedOnCreditedKill, resolveInfestedDeath } from './infestedSystem';
import type { GameEvent } from './gameEvents';
import { castMagePortalPair, cleanupPortals, isPortalEndpoint, resolvePortalEntry } from './portalSystem';
import { cannotBeHealed, cannotTrade, hasBuildAndCapture, isMageUnit, isMech } from './unitTraits';
import { getRemainingActions } from './unitActions';
import { recordGameplayResourceTransaction } from './gameplayResourceCapture';
import { applyGraveZone } from './graveZoneSystem';
import { isRecruitmentActionAllowed } from './recruitmentActionLock';

const BLOOD_RUSH_ADJACENT_OFFSETS: readonly [number, number][] = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

export function getDeathsDoorAttackBonus(unitType: UnitType): number {
  return Math.round(UNIT_DEFINITIONS[unitType].attack * MAGE.DEATHS_DOOR_ATTACK_BONUS_PERCENT / 100);
}

/** Returns the effective spell range for a mage (its attack range). */
export function getMageSpellRange(
  mage: Unit | Draft<Unit>,
): number {
  return mage.stats.attackRange;
}

/** True iff `spellId` has been unlocked by tech. */
export function isSpellUnlocked(
  state: GameState | Draft<GameState>,
  spellId: SpellId,
): boolean {
  return state.unlockedSpells.includes(spellId);
}

/** True iff the spell is unlocked and this Mage's path owns it. */
export function canUnitCastSpell(
  state: GameState | Draft<GameState>,
  unit: Unit,
  spellId: SpellId,
): boolean {
  return isSpellUnlocked(state, spellId)
    && SPELL_DEFINITIONS[spellId].casters.includes(unit.type);
}

/** Returns the unlocked spells owned by this Mage, preserving unlock order. */
export function getCastableSpellIds(
  state: GameState | Draft<GameState>,
  unit: Unit,
): SpellId[] {
  return state.unlockedSpells.filter((spellId) => canUnitCastSpell(state, unit, spellId));
}

/** Returns the effective per-turn spell budget for Mages. */
export function getMageCastBudget(
  state: GameState | Draft<GameState>,
  unit: Unit,
): number {
  let budget = MAGE.SPELLS_PER_TURN;
  const activeSpecialists = Array.isArray(state.globalSpecialistStorage)
    ? state.globalSpecialistStorage
    : [];
  for (const specId of activeSpecialists) {
    const specialist = state.specialists?.[specId];
    if (!specialist || specialist.dormant) continue;
    for (const effect of specialist.effects) {
      if (effect.type === 'MAGE_CAST_BUDGET_MOD') {
        budget += Number(effect.params.amount ?? 0);
      }
    }
  }
  return Math.min(
    MAGE.MAX_CASTS_PER_TURN,
    budget + (unit.concentrationCastsThisTurn ?? 0) + (unit.concentrationCharges ?? 0),
  );
}

/** Registers one committed cast, spending a Concentration charge before base budget. */
export function registerSpellCast(unit: Unit): void {
  const charges = unit.concentrationCharges ?? 0;
  if (charges > 0) {
    unit.concentrationCharges = charges - 1;
    unit.concentrationCastsThisTurn = (unit.concentrationCastsThisTurn ?? 0) + 1;
  }
  unit.spellsCastThisTurn = (unit.spellsCastThisTurn ?? 0) + 1;
  unit.tags = unit.concentrationCharges
    ? [...unit.tags.filter((tag) => tag !== UnitTag.CONCENTRATED), UnitTag.CONCENTRATED]
    : unit.tags.filter((tag) => tag !== UnitTag.CONCENTRATED);
}

/**
 * True iff the unit is a Mage that can currently cast.
 * Mirrors canUnitAttack exactly, with one additional tag rule (PREP).
 *
 * Blocking rules:
 *   - spent spell budget / hasAttackedThisTurn / hasCapturedThisTurn /
 *     hasTradedThisTurn / hasConstructedThisTurn / hasDestroyedThisTurn:
 *     unit is spent on non-move actions
 *   - hasMovedThisTurn AND PREP tag: cannot cast after moving, except for a
 *     cast action restored by Blood Rush during the current turn
 *
 * Note the deliberate asymmetry with the move flag: a unit that has only
 * MOVED (no other action) can still cast UNLESS it carries PREP or Blood Rush
 * restored its cast action during the current turn.
 *
 * Note that canUnitCast does NOT, on its own, prevent moving after casting.
 * That symmetry is enforced inside canUnitMove and canUnitAttack, which
 * each treat an exhausted spell budget as a turn-ending flag the same way they
 * already treat hasAttackedThisTurn.
 */
export function canUnitCast(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (!isMageUnit(unit)) return false;
  if (!isRecruitmentActionAllowed(unit, 'cast')) return false;
  if ((unit.spellsCastThisTurn ?? 0) >= getMageCastBudget(state, unit)) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  // PREP semantics extended to spell-casting: cannot cast after moving.
  // Mages carry PREP by default in each mage unit definition, so for a
  // standard Mage the move-then-cast path is closed. A non-PREP Mage
  // (e.g. via a future tech) would be allowed to move and then cast.
  if (
    unit.hasMovedThisTurn
    && unit.tags.includes(UnitTag.PREP)
    && unit.bloodRushCastReadyTurn !== state.turn
  ) return false;
  return true;
}

/**
 * Returns true if `tile` is within `range` of `mage`'s position.
 * Delegates to isTileWithinEdgeCircleRange — never write distance math inline.
 */
export function isTileInSpellRange(
  state: GameState | Draft<GameState>,
  mage: Unit | Draft<Unit>,
  tile: Position,
  range: number,
): boolean {
  const fromMage = isTileWithinEdgeCircleRange(
    mage.position.x, mage.position.y,
    tile.x, tile.y,
    range,
  );
  if (fromMage) return true;
  const linkedUnit = getAmplifiedUnitForMage(state, mage.id);
  return !!linkedUnit && isTileWithinEdgeCircleRange(
    linkedUnit.position.x, linkedUnit.position.y,
    tile.x, tile.y,
    range,
  );
}

/** Returns the unit currently carrying this Mage's Amplification link. */
export function getAmplifiedUnitForMage(
  state: GameState | Draft<GameState>,
  mageId: string,
): (Unit | Draft<Unit>) | null {
  for (const unit of Object.values(state.units)) {
    if (unit.amplifierMageId === mageId) return unit;
  }
  return null;
}

const SPELL_TARGET_REASONS: Record<string, TextRef> = {
  AMPLIFICATION_SELF: { key: 'reason.spell.amplificationSelf' },
  AMPLIFICATION_SUMMONED: { key: 'reason.spell.amplificationSummoned' },
  TRANSPOSE_SECOND_PICK_FACTION: { key: 'reason.spell.transposeSecondPickFaction' },
  TRANSPOSE_TERRAIN: { key: 'reason.spell.transposeTerrain' },
  BRANDMARK_ALREADY_BRANDMARKED: { key: 'reason.spell.brandmarkAlreadyBrandmarked' },
  TAUNT_ALREADY_TAUNTED: { key: 'reason.spell.tauntAlreadyTaunted' },
  INFESTED_ALREADY: { key: 'reason.spell.infestedAlready' },
  GRAVE_MARK_ALREADY_MARKED: { key: 'reason.spell.graveMarkAlreadyMarked' },
  GRAVE_ZONE_ALREADY: { key: 'reason.spell.graveZoneAlready' },
  DEATHS_DOOR_ALREADY: { key: 'reason.spell.deathsDoorAlready' },
  DEATHS_DOOR_MAGE: { key: 'reason.spell.deathsDoorMage' },
  DEATHS_DOOR_SUMMONED: { key: 'reason.spell.deathsDoorSummoned' },
  DEATHS_DOOR_MECH: { key: 'reason.spell.deathsDoorMech' },
  EMBALM_MAGE: { key: 'reason.spell.embalmMage' },
  EMBALM_SUMMONED: { key: 'reason.spell.embalmSummoned' },
  EMBALM_MECH: { key: 'reason.spell.embalmMech' },
  STONE_SKIN_ALREADY_ACTIVE: { key: 'reason.spell.stoneSkinAlreadyActive' },
  STONE_SKIN_MECH: { key: 'reason.spell.stoneSkinMech' },
  BRANDMARK_SUMMONED: { key: 'reason.spell.brandmarkSummoned' },
  BRANDMARK_MECH: { key: 'reason.spell.brandmarkMech' },
  BRANDMARK_SELF: { key: 'reason.spell.brandmarkSelf' },
  BLOOD_FRENZY_MAGE: { key: 'reason.spell.bloodFrenzyMage' },
  BLOOD_FRENZY_ALREADY_BERSERK: { key: 'reason.spell.bloodFrenzyAlreadyBerserk' },
  BLOOD_RUSH_SELF: { key: 'reason.spell.bloodRushSelf' },
  BLOOD_RUSH_SUMMONED: { key: 'reason.spell.bloodRushSummoned' },
  BLOOD_RUSH_MECH: { key: 'reason.spell.bloodRushMech' },
  BLOOD_RUSH_NO_ACTION: { key: 'reason.spell.bloodRushNoAction' },
  EXPLODE_MAGE: { key: 'reason.spell.explodeMage' },
  SACRIFICE_BRANDMARKED: { key: 'reason.spell.sacrificeBrandmarked' },
  FROSTCRAFT_TERRAIN: { key: 'reason.spell.frostcraftTerrain' },
  OCCUPIED: { key: 'reason.spell.occupied' },
  PORTAL_BLOCKED: { key: 'reason.spell.portalBlocked' },
  CORRUPTED_QORK_SPAWN: { key: 'reason.spell.corruptedQorkSpawn' },
  CRYSTALLIZE_TERRAIN: { key: 'reason.spell.crystallizeTerrain' },
} as const;

function isValidCorruptedQorkSpawnTile(
  state: GameState | Draft<GameState>,
  mage: Unit | Draft<Unit>,
  pos: Position,
): boolean {
  const tile = state.grid[pos.y]?.[pos.x];
  return !!tile
    && tile.status === TileStatus.CORRUPTED
    && tile.unitId === null
    && tile.buildingId === null
    && !tile.isLava
    && !tile.isRuin
    && !tile.isStrongholdRuin
    && !isPortalEndpoint(state, pos)
    && isTileInSpellRange(state, mage, pos, getMageSpellRange(mage))
    && canUnitOccupyTerrain(state, {
      faction: Faction.PLAYER,
      tags: UNIT_DEFINITIONS.CORRUPTED_QORK.tags,
    }, pos.x, pos.y);
}

function isValidMagePortalEndpoint(
  state: GameState | Draft<GameState>,
  mage: Unit | Draft<Unit>,
  pos: Position,
): boolean {
  const tile = state.grid[pos.y]?.[pos.x];
  return !!tile
    && isTileInSpellRange(state, mage, pos, getMageSpellRange(mage))
    && !tile.isLava
    && tile.buildingId === null
    && tile.unitId === null
    && !tile.isRuin
    && !tile.isStrongholdRuin
    && !isPortalEndpoint(state, pos)
    && canUnitOccupyTerrain(state, mage, pos.x, pos.y);
}

/**
 * True iff swapping units `a` and `b` leaves each on terrain it may legally
 * occupy. The swap is simultaneous, so the other unit is not a blocker.
 */
export function isTransposeTerrainLegal(
  state: GameState | Draft<GameState>,
  a: Unit | Draft<Unit>,
  b: Unit | Draft<Unit>,
): boolean {
  return (
    canUnitOccupyTerrain(state, a, b.position.x, b.position.y) &&
    canUnitOccupyTerrain(state, b, a.position.x, a.position.y)
  );
}

/**
 * Returns the Transpose first pick and every second-pick candidate that passes
 * all non-terrain rules (different unit, not the Mage, same faction, in range).
 */
function getTransposeSecondPickCandidates(
  state: GameState | Draft<GameState>,
  mageId: string,
): { first: Unit | Draft<Unit>; candidates: (Unit | Draft<Unit>)[] } | null {
  const mage = state.units[mageId];
  const firstId = state.pendingTransposeFirstUnitId;
  if (!mage || !firstId) return null;
  const first = state.units[firstId];
  if (!first) return null;
  const range = getMageSpellRange(mage);
  const candidates: (Unit | Draft<Unit>)[] = [];
  for (const unit of Object.values(state.units)) {
    if (unit.id === firstId || unit.id === mageId) continue;
    if (unit.faction !== first.faction) continue;
    if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
    candidates.push(unit);
  }
  return { first, candidates };
}

/**
 * Returns Transpose second-pick tiles that pass every rule except the
 * destination-terrain check. Used by the UI to mark blocked swaps before the
 * player clicks them.
 */
export function getTransposeTerrainBlockedTargets(
  state: GameState | Draft<GameState>,
  mageId: string,
): Position[] {
  const result = getTransposeSecondPickCandidates(state, mageId);
  if (!result) return [];
  return result.candidates
    .filter((unit) => !isTransposeTerrainLegal(state, result.first, unit))
    .map((unit) => ({ ...unit.position }));
}

export function getGraveMarkCandidates(state: GameState | Draft<GameState>, center: Position): Unit[] {
  return Object.values(state.units).filter((unit) =>
    unit.faction === Faction.ENEMY
    && !unit.tags.includes(UnitTag.GRAVE_MARKED)
    && !!state.grid[unit.position.y]?.[unit.position.x]?.isRevealed
    && state.grid[unit.position.y]?.[unit.position.x]?.unitId === unit.id
    && isTileWithinEdgeCircleRange(center.x, center.y, unit.position.x, unit.position.y, MAGE.GRAVE_MARK_RADIUS));
}

/** Returns the legal target tiles for a spell. Keep this rule set aligned with explainInvalidSpellTarget. */
export function getValidSpellTargets(
  state: GameState | Draft<GameState>,
  mageId: string,
  spellId: SpellId,
): Position[] {
  const mage = state.units[mageId];
  if (!mage) return [];
  const range = getMageSpellRange(mage);

  switch (spellId) {
    case 'AMPLIFICATION': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.PLAYER) continue;
        if (unit.id === mageId) continue;
        if (unit.tags.includes(UnitTag.SUMMONED)) continue;
        if (!isTileWithinEdgeCircleRange(
          mage.position.x, mage.position.y,
          unit.position.x, unit.position.y,
          range,
        )) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    case 'TRANSPOSE': {
      const firstId = state.pendingTransposeFirstUnitId;
      if (!firstId) {
        // First pick: any tile with a unit (player or enemy) within mage range
        const targets: Position[] = [];
        for (const unit of Object.values(state.units)) {
          if (unit.id === mageId) continue;
          if (isTileInSpellRange(state, mage, unit.position, range)) {
            targets.push({ ...unit.position });
          }
        }
        return targets;
      } else {
        // Second pick: a different unit of the same faction as the first pick,
        // within mage spell range (no constraint on proximity to first unit),
        // whose swap leaves both units on terrain they may occupy.
        const result = getTransposeSecondPickCandidates(state, mageId);
        if (!result) return [];
        return result.candidates
          .filter((unit) => isTransposeTerrainLegal(state, result.first, unit))
          .map((unit) => ({ ...unit.position }));
      }
    }

    case 'EMBERBIND': {
      const targets: Position[] = [];
      for (const building of Object.values(state.buildings)) {
        if (building.type !== BuildingType.EMBERNEST) continue;
        if (!isTileInSpellRange(state, mage, building.position, range)) continue;
        const tile = state.grid[building.position.y]?.[building.position.x];
        if (tile?.unitId) continue; // occupied — not a valid target
        targets.push({ ...building.position });
      }
      return targets;
    }

    case 'BRANDMARK_HEAL': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.PLAYER) continue;
        if (unit.id === mageId) continue;
        if (cannotBeHealed(unit)) continue;
        if (unit.tags.includes(UnitTag.BRANDMARKED)) continue; // already brandmarked
        if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    case 'BLOOD_FRENZY': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.PLAYER) continue;
        if (unit.id === mageId) continue;
        if (isMageUnit(unit)) continue;
        if (unit.tags.includes(UnitTag.BERSERK)) continue;
        if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    case 'TAUNT': {
      return Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.PLAYER
          && !unit.tags.includes(UnitTag.TAUNT)
          && isTileInSpellRange(state, mage, unit.position, range))
        .map((unit) => ({ ...unit.position }));
    }

    case 'PORTAL': {
      const first = state.pendingMagePortalFirstPos;
      const targets: Position[] = [];
      for (let y = 0; y < state.grid.length; y++) {
        for (let x = 0; x < state.grid[y].length; x++) {
          const pos = { x, y };
          if (first && first.x === x && first.y === y) continue;
          if (isValidMagePortalEndpoint(state, mage, pos)) targets.push(pos);
        }
      }
      return targets;
    }

    case 'CORRUPTED_QORK': {
      const targets: Position[] = [];
      for (let y = 0; y < state.grid.length; y++) {
        for (let x = 0; x < state.grid[y].length; x++) {
          const pos = { x, y };
          if (isValidCorruptedQorkSpawnTile(state, mage, pos)) targets.push(pos);
        }
      }
      return targets;
    }

    case 'STONE_SKIN': {
      return Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.PLAYER
          && !unit.tags.includes(UnitTag.STONE_SKIN)
          && !isMech(unit)
          && isTileInSpellRange(state, mage, unit.position, range))
        .map((unit) => ({ ...unit.position }));
    }

    case 'CRYSTAL_LIGHTNING': {
      return Object.values(state.buildings)
        .filter((building) =>
          building.type === BuildingType.CRYSTAL_CHAMBER
          && building.faction === Faction.PLAYER
          && isTileInSpellRange(state, mage, building.position, range))
        .map((building) => ({ ...building.position }));
    }

    case 'CRYSTAL_TOWER': {
      // Single valid tile: the mage's own tile, no existing building, no ruin, no forest/mountain
      const tile = state.grid[mage.position.y]?.[mage.position.x];
      if (!tile) return [];
      if (tile.buildingId !== null) return [];
      if (tile.isRuin || tile.isStrongholdRuin) return [];
      if (tile.terrainType === TileType.FOREST || tile.terrainType === TileType.MOUNTAIN) return [];
      return [{ ...mage.position }];
    }

    case 'CRYSTAL_CAVE': {
      // Crystal Cave is the INVERSE of Crystal Tower's terrain rule and is
      // cast AT RANGE rather than on the mage's own tile: every mountain tile
      // in spell range that is currently free (no building, no unit, not a
      // ruin) is a valid target.
      const targets: Position[] = [];
      for (let y = 0; y < state.grid.length; y++) {
        for (let x = 0; x < state.grid[y].length; x++) {
          const tile = state.grid[y][x];
          if (tile.terrainType !== TileType.MOUNTAIN) continue;
          if (tile.buildingId !== null) continue;
          if (tile.unitId !== null) continue;
          if (tile.isRuin || tile.isStrongholdRuin) continue;
          if (!isTileInSpellRange(state, mage, { x, y }, range)) continue;
          targets.push({ x, y });
        }
      }
      return targets;
    }

    case 'LAVA_MOLD': {
      return Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.ENEMY
          && !unit.tags.includes(UnitTag.INFESTED)
          && isTileInSpellRange(state, mage, unit.position, range))
        .map((unit) => ({ ...unit.position }));
    }

    case 'GRAVE_MARK': {
      const targets: Position[] = [];
      for (const row of state.grid) {
        for (const tile of row) {
          if (tile.isRevealed && isTileInSpellRange(state, mage, tile.position, range)
            && getGraveMarkCandidates(state, tile.position).length > 0) targets.push({ ...tile.position });
        }
      }
      return targets;
    }

    case 'DEATHS_DOOR': {
      return Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.PLAYER
          && unit.id !== mage.id
          && !isMageUnit(unit)
          && !cannotBeHealed(unit)
          && !unit.tags.includes(UnitTag.DEATHLESS)
          && isTileInSpellRange(state, mage, unit.position, range))
        .map((unit) => ({ ...unit.position }));
    }

    case 'EMBALM': {
      return Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.PLAYER
          && unit.id !== mage.id
          && !isMageUnit(unit)
          && !cannotBeHealed(unit)
          && isTileInSpellRange(state, mage, unit.position, range)
          && state.grid[unit.position.y]?.[unit.position.x]?.buildingId !== null
          && (() => {
            const buildingId = state.grid[unit.position.y]?.[unit.position.x]?.buildingId;
            const building = buildingId ? state.buildings[buildingId] : null;
            return building?.type === BuildingType.GRAVESTONE
              && building.faction === Faction.PLAYER;
          })())
        .map((unit) => ({ ...unit.position }));
    }

    case 'EMBER_ROT':
    case 'GRAVE_BLESSING': {
      const zone = spellId === 'EMBER_ROT' ? GraveZone.EMBER_ROT : GraveZone.GRAVE_BLESSING;
      return Object.values(state.buildings)
        .filter((building) => building.type === BuildingType.GRAVESTONE
          && building.faction === Faction.PLAYER && building.graveZone !== zone
          && !!state.grid[building.position.y]?.[building.position.x]?.isRevealed
          && isTileInSpellRange(state, mage, building.position, range))
        .map((building) => ({ ...building.position }));
    }

    case 'RAISE_SKELETON': {
      const targets: Position[] = [];
      for (const building of Object.values(state.buildings)) {
        if (building.type !== BuildingType.GRAVESTONE) continue;
        if (!isTileInSpellRange(state, mage, building.position, range)) continue;
        const tile = state.grid[building.position.y]?.[building.position.x];
        if (!tile || tile.unitId !== null) continue;
        targets.push({ ...building.position });
      }
      return targets;
    }

    case 'SUMMON_GHOUL': {
      return Object.values(state.buildings)
        .filter((building) => {
          if (building.type !== BuildingType.GRAVESTONE || building.faction !== Faction.PLAYER) return false;
          const tile = state.grid[building.position.y]?.[building.position.x];
          return !!tile && tile.unitId === null && isTileInSpellRange(state, mage, building.position, range);
        })
        .map((building) => ({ ...building.position }));
    }

    case 'GRAVE_TRAP': {
      const targets: Position[] = [];
      for (const building of Object.values(state.buildings)) {
        if (building.type !== BuildingType.GRAVESTONE) continue;
        if (!isTileInSpellRange(state, mage, building.position, range)) continue;
        const tile = state.grid[building.position.y]?.[building.position.x];
        if (!tile) continue;
        targets.push({ ...building.position });
      }
      return targets;
    }

    case 'FROSTCRAFT': {
      const targets: Position[] = [];
      for (let y = 0; y < state.grid.length; y++) {
        for (let x = 0; x < state.grid[y].length; x++) {
          const tile = state.grid[y][x];
          if (!tile.isRevealed) continue;
          if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.FROZEN)) continue;
          if (tile.status === TileStatus.FROZEN) continue;
          if (tile.isLava) continue;
          if (!isTileInSpellRange(state, mage, { x, y }, range)) continue;
          targets.push({ x, y });
        }
      }
      return targets;
    }

    case 'CRYSTALLIZE': {
      const targets: Position[] = [];
      for (let y = 0; y < state.grid.length; y++) {
        for (let x = 0; x < state.grid[y].length; x++) {
          const tile = state.grid[y][x];
          if (!tile.isRevealed) continue;
          if (tile.status === TileStatus.CRYSTALLINE || tile.isLava) continue;
          if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.CRYSTALLINE)) continue;
          if (!isTileInSpellRange(state, mage, { x, y }, range)) continue;
          targets.push({ x, y });
        }
      }
      return targets;
    }

    case 'EXPLODE': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.PLAYER) continue;
        if (unit.id === mageId) continue;
        if (isMageUnit(unit)) continue;
        if (unit.tags.includes(UnitTag.BRANDMARKED)) continue;
        if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    case 'BLOOD_RUSH': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.PLAYER) continue;
        if (unit.id === mageId || cannotBeHealed(unit)) continue;
        if (unit.tags.includes(UnitTag.BRANDMARKED)) continue;
        if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
        if (!Object.values(getRemainingActions(state, unit)).some(Boolean)) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    case 'RUPTURE': {
      const targets: Position[] = [];
      for (const unit of Object.values(state.units)) {
        if (unit.faction !== Faction.ENEMY) continue;
        if (!isTileInSpellRange(state, mage, unit.position, range)) continue;
        targets.push({ ...unit.position });
      }
      return targets;
    }

    default:
      return [];
  }
}

/** Returns a curated invalid-target reason. Keep this rule set aligned with getValidSpellTargets. */
export function explainInvalidSpellTarget(
  state: GameState | Draft<GameState>,
  mageId: string,
  spellId: SpellId,
  pos: Position,
): TextRef | null {
  const mage = state.units[mageId];
  if (!mage) return null;
  const tile = state.grid[pos.y]?.[pos.x];
  if (!tile) return null;
  const range = getMageSpellRange(mage);

  switch (spellId) {
    case 'AMPLIFICATION': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit || tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileWithinEdgeCircleRange(
        mage.position.x, mage.position.y,
        tappedUnit.position.x, tappedUnit.position.y,
        range,
      )) return null;
      if (tappedUnit.id === mageId) return SPELL_TARGET_REASONS.AMPLIFICATION_SELF;
      if (tappedUnit.tags.includes(UnitTag.SUMMONED)) {
        return SPELL_TARGET_REASONS.AMPLIFICATION_SUMMONED;
      }
      return null;
    }

    case 'TRANSPOSE': {
      const firstId = state.pendingTransposeFirstUnitId;
      if (!firstId || !tile.unitId) return null;
      const first = state.units[firstId];
      const tappedUnit = state.units[tile.unitId];
      if (!first || !tappedUnit) return null;
      if (tappedUnit.id === mageId || tappedUnit.id === firstId) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.faction !== first.faction) {
        return SPELL_TARGET_REASONS.TRANSPOSE_SECOND_PICK_FACTION;
      }
      if (!isTransposeTerrainLegal(state, first, tappedUnit)) {
        return SPELL_TARGET_REASONS.TRANSPOSE_TERRAIN;
      }
      return null;
    }

    case 'GRAVE_MARK': {
      if (!tile.isRevealed || !isTileInSpellRange(state, mage, pos, range)
        || getGraveMarkCandidates(state, pos).length > 0) return null;
      return Object.values(state.units).some((unit) =>
        unit.faction === Faction.ENEMY && unit.tags.includes(UnitTag.GRAVE_MARKED)
        && !!state.grid[unit.position.y]?.[unit.position.x]?.isRevealed
        && state.grid[unit.position.y]?.[unit.position.x]?.unitId === unit.id
        && isTileWithinEdgeCircleRange(pos.x, pos.y, unit.position.x, unit.position.y, MAGE.GRAVE_MARK_RADIUS))
        ? SPELL_TARGET_REASONS.GRAVE_MARK_ALREADY_MARKED : null;
    }

    case 'EMBER_ROT':
    case 'GRAVE_BLESSING': {
      const grave = tile.buildingId ? state.buildings[tile.buildingId] : undefined;
      const zone = spellId === 'EMBER_ROT' ? GraveZone.EMBER_ROT : GraveZone.GRAVE_BLESSING;
      if (tile.isRevealed && isTileInSpellRange(state, mage, pos, range)
        && grave?.type === BuildingType.GRAVESTONE && grave.faction === Faction.PLAYER
        && grave.graveZone === zone) return SPELL_TARGET_REASONS.GRAVE_ZONE_ALREADY;
      return null;
    }

    case 'DEATHS_DOOR': {
      if (!tile.unitId) return null;
      const target = state.units[tile.unitId];
      if (!target || target.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, target.position, range)) return null;
      if (target.tags.includes(UnitTag.DEATHLESS)) return SPELL_TARGET_REASONS.DEATHS_DOOR_ALREADY;
      if (isMageUnit(target)) return SPELL_TARGET_REASONS.DEATHS_DOOR_MAGE;
      if (isMech(target)) return SPELL_TARGET_REASONS.DEATHS_DOOR_MECH;
      if (cannotBeHealed(target)) return SPELL_TARGET_REASONS.DEATHS_DOOR_SUMMONED;
      return null;
    }

    case 'EMBALM': {
      if (!tile.unitId) return null;
      const target = state.units[tile.unitId];
      if (!target || target.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, target.position, range)) return null;
      if (isMageUnit(target)) return SPELL_TARGET_REASONS.EMBALM_MAGE;
      if (isMech(target)) return SPELL_TARGET_REASONS.EMBALM_MECH;
      if (cannotBeHealed(target)) return SPELL_TARGET_REASONS.EMBALM_SUMMONED;
      return null;
    }

    case 'STONE_SKIN': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit || tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.tags.includes(UnitTag.STONE_SKIN)) {
        return SPELL_TARGET_REASONS.STONE_SKIN_ALREADY_ACTIVE;
      }
      if (isMech(tappedUnit)) {
        return SPELL_TARGET_REASONS.STONE_SKIN_MECH;
      }
      return null;
    }

    case 'CRYSTAL_LIGHTNING':
      return null;

    case 'BRANDMARK_HEAL': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit) return null;
      if (tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.tags.includes(UnitTag.BRANDMARKED)) {
        return SPELL_TARGET_REASONS.BRANDMARK_ALREADY_BRANDMARKED;
      }
      if (isMech(tappedUnit)) {
        return SPELL_TARGET_REASONS.BRANDMARK_MECH;
      }
      if (cannotBeHealed(tappedUnit)) {
        return SPELL_TARGET_REASONS.BRANDMARK_SUMMONED;
      }
      if (tappedUnit.id === mageId) {
        return SPELL_TARGET_REASONS.BRANDMARK_SELF;
      }
      return null;
    }

    case 'BLOOD_FRENZY': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit) return null;
      if (tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (isMageUnit(tappedUnit)) return SPELL_TARGET_REASONS.BLOOD_FRENZY_MAGE;
      if (tappedUnit.tags.includes(UnitTag.BERSERK)) {
        return SPELL_TARGET_REASONS.BLOOD_FRENZY_ALREADY_BERSERK;
      }
      return null;
    }

    case 'TAUNT': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit || tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.tags.includes(UnitTag.TAUNT)) {
        return SPELL_TARGET_REASONS.TAUNT_ALREADY_TAUNTED;
      }
      return null;
    }

    case 'PORTAL': {
      const first = state.pendingMagePortalFirstPos;
      if (first && first.x === pos.x && first.y === pos.y) {
        return SPELL_TARGET_REASONS.PORTAL_BLOCKED;
      }
      if (isTileInSpellRange(state, mage, pos, range) && !isValidMagePortalEndpoint(state, mage, pos)) {
        return SPELL_TARGET_REASONS.PORTAL_BLOCKED;
      }
      return null;
    }

    case 'CORRUPTED_QORK':
      if (tile.status !== TileStatus.CORRUPTED || !isTileInSpellRange(state, mage, pos, range)) return null;
      return isValidCorruptedQorkSpawnTile(state, mage, pos)
        ? null
        : SPELL_TARGET_REASONS.CORRUPTED_QORK_SPAWN;

    case 'LAVA_MOLD': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit || tappedUnit.faction !== Faction.ENEMY) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.tags.includes(UnitTag.INFESTED)) {
        return SPELL_TARGET_REASONS.INFESTED_ALREADY;
      }
      return null;
    }

    case 'EXPLODE': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit) return null;
      if (tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (isMageUnit(tappedUnit)) {
        return SPELL_TARGET_REASONS.EXPLODE_MAGE;
      }
      if (tappedUnit.tags.includes(UnitTag.BRANDMARKED)) return SPELL_TARGET_REASONS.SACRIFICE_BRANDMARKED;
      return null;
    }

    case 'BLOOD_RUSH': {
      if (!tile.unitId) return null;
      const tappedUnit = state.units[tile.unitId];
      if (!tappedUnit || tappedUnit.faction !== Faction.PLAYER) return null;
      if (!isTileInSpellRange(state, mage, tappedUnit.position, range)) return null;
      if (tappedUnit.id === mageId) return SPELL_TARGET_REASONS.BLOOD_RUSH_SELF;
      if (tappedUnit.tags.includes(UnitTag.SUMMONED)) return SPELL_TARGET_REASONS.BLOOD_RUSH_SUMMONED;
      if (isMech(tappedUnit)) return SPELL_TARGET_REASONS.BLOOD_RUSH_MECH;
      if (tappedUnit.tags.includes(UnitTag.BRANDMARKED)) return SPELL_TARGET_REASONS.SACRIFICE_BRANDMARKED;
      if (!Object.values(getRemainingActions(state, tappedUnit)).some(Boolean)) {
        return SPELL_TARGET_REASONS.BLOOD_RUSH_NO_ACTION;
      }
      return null;
    }

    case 'FROSTCRAFT': {
      if (!tile.isRevealed) return null;
      if (!isTileInSpellRange(state, mage, pos, range)) return null;
      if (tile.status === TileStatus.FROZEN) return null;
      if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.FROZEN) || tile.isLava) {
        return SPELL_TARGET_REASONS.FROSTCRAFT_TERRAIN;
      }
      return null;
    }

    case 'CRYSTALLIZE': {
      if (!tile.isRevealed) return null;
      if (!isTileInSpellRange(state, mage, pos, range)) return null;
      if (tile.status === TileStatus.CRYSTALLINE) return null;
      if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.CRYSTALLINE) || tile.isLava) {
        return SPELL_TARGET_REASONS.CRYSTALLIZE_TERRAIN;
      }
      return null;
    }

    case 'EMBERBIND': {
      if (!tile.buildingId || !tile.unitId) return null;
      if (!isTileInSpellRange(state, mage, pos, range)) return null;
      const building = state.buildings[tile.buildingId];
      if (building?.type === BuildingType.EMBERNEST) {
        return SPELL_TARGET_REASONS.OCCUPIED;
      }
      return null;
    }

    case 'RAISE_SKELETON': {
      if (!tile.buildingId || !tile.unitId) return null;
      if (!isTileInSpellRange(state, mage, pos, range)) return null;
      const building = state.buildings[tile.buildingId];
      if (building?.type === BuildingType.GRAVESTONE) {
        return SPELL_TARGET_REASONS.OCCUPIED;
      }
      return null;
    }

    case 'SUMMON_GHOUL': {
      if (!tile.buildingId || tile.unitId !== null) return null;
      if (!isTileInSpellRange(state, mage, pos, range)) return null;
      const building = state.buildings[tile.buildingId];
      if (building?.type === BuildingType.GRAVESTONE && building.faction === Faction.PLAYER) {
        return SPELL_TARGET_REASONS.OCCUPIED;
      }
      return null;
    }

    case 'GRAVE_TRAP': {
      return null;
    }

    default:
      return null;
  }
}

// ── Per-spell cast handlers ───────────────────────────────────────────────────

/** Consumes the unit's player Gravestone and turns it permanently undead. */
function handleEmbalm(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile?.buildingId) return false;
  const grave = state.buildings[tile.buildingId];
  if (!grave
    || grave.type !== BuildingType.GRAVESTONE
    || grave.faction !== Faction.PLAYER
    || tile.unitId === null) return false;
  const target = state.units[tile.unitId];
  if (!target
    || target.faction !== Faction.PLAYER
    || target.id === mage.id
    || isMageUnit(target)
    || cannotBeHealed(target)) return false;

  removeGravestone(state as unknown as GameState, grave.id);
  if (!target.tags.includes(UnitTag.SUMMONED)) target.tags.push(UnitTag.SUMMONED);
  if (!target.tags.includes(UnitTag.EMBALMED)) target.tags.push(UnitTag.EMBALMED);
  for (const tag of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
    if (!target.tags.includes(tag)) target.tags.push(tag);
  }
  syncOvercapacityTags(state);
  useCombatAnimationStore.getState().addTileVfx({
    id: crypto.randomUUID(),
    x: targetPosition.x,
    y: targetPosition.y,
    variant: 'GRAVESTONE_CONSUMED',
    durationMs: ANIMATION.GRAVESTONE_CONSUMED_MS,
  });
  return true;
}

/** Swaps two units' positions (Transpose). */
function handleTranspose(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
  outEvents?: GameEvent[],
): boolean {
  const firstId = state.pendingTransposeFirstUnitId;
  const range = getMageSpellRange(mage);

  if (!firstId) {
    // First pick: record it and return false so the mage is NOT spent yet.
    const targetTile = state.grid[targetPosition.y]?.[targetPosition.x];
    const targetUnitId = targetTile?.unitId;
    if (!targetUnitId || targetUnitId === mage.id) return false;
    const targetUnit = state.units[targetUnitId];
    if (!targetUnit) return false;
    if (!isTileInSpellRange(state, mage, targetUnit.position, range)) return false;
    state.pendingTransposeFirstUnitId = targetUnitId;
    return false; // Don't consume the spell yet
  }

  // Second pick: complete the swap
  const firstUnit = state.units[firstId];
  if (!firstUnit) {
    state.pendingTransposeFirstUnitId = null;
    return false;
  }

  const targetTile = state.grid[targetPosition.y]?.[targetPosition.x];
  const secondId = targetTile?.unitId;
  if (!secondId || secondId === firstId || secondId === mage.id) return false;
  const secondUnit = state.units[secondId];
  if (!secondUnit) return false;
  if (secondUnit.faction !== firstUnit.faction) return false;
  if (!isTileInSpellRange(state, mage, secondUnit.position, range)) return false;
  // Authoritative terrain check: keep the first pick so targeting stays active.
  if (!isTransposeTerrainLegal(state, firstUnit, secondUnit)) return false;

  // Perform the swap
  const posA = { ...firstUnit.position };
  const posB = { ...secondUnit.position };

  firstUnit.position = posB;
  secondUnit.position = posA;
  firstUnit.lastMovedTurn = state.turn;
  secondUnit.lastMovedTurn = state.turn;

  state.grid[posA.y][posA.x].unitId = secondId;
  state.grid[posB.y][posB.x].unitId = firstId;

  resolvePortalEntry(state, firstUnit.id, posB, outEvents);
  resolvePortalEntry(state, secondUnit.id, posA, outEvents);
  state.pendingTransposeFirstUnitId = null;

  const { addFloater } = useFloaterStore.getState();
  const transposeLabel = `🔄 ${spellName('TRANSPOSE')}`;
  addFloater({ value: 0, label: transposeLabel, x: posA.x, y: posA.y, isEnemy: false, floaterType: 'revive' });
  addFloater({ value: 0, label: transposeLabel, x: posB.x, y: posB.y, isEnemy: false, floaterType: 'revive' });

  return true;
}

/** Destroys an EMBERNEST and summons an EMBER_DEMON (Emberbind). */
function handleEmberbind(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
): boolean {
  // Find the EMBERNEST at the target position
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const buildingId = tile.buildingId;
  if (!buildingId) return false;
  const building = state.buildings[buildingId];
  if (!building || building.type !== BuildingType.EMBERNEST) return false;

  if (tile.unitId) return false;
  const spawnPos = { ...targetPosition };

  // Destroy the EMBERNEST and restore forest
  cleanupRoostedUnits(state, buildingId);
  delete state.buildings[buildingId];
  tile.buildingId = null;
  tile.terrainType = TileType.FOREST;

  // Spawn EMBER_DEMON
  const demonId = generateId('unit_demon');
  const demonTags: UnitTag[] = [UnitTag.SUMMONED, UnitTag.LEASHED, UnitTag.LAVA];
  for (const t of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
    if (!demonTags.includes(t)) demonTags.push(t);
  }
  state.units[demonId] = {
    id: demonId,
    type: UnitType.EMBER_DEMON,
    faction: Faction.PLAYER,
    position: { ...spawnPos },
    stats: {
      maxHp: UNIT_DEFINITIONS.EMBER_DEMON.maxHp,
      currentHp: UNIT_DEFINITIONS.EMBER_DEMON.maxHp,
      attack: UNIT_DEFINITIONS.EMBER_DEMON.attack,
      defense: UNIT_DEFINITIONS.EMBER_DEMON.defense,
      moveRange: UNIT_DEFINITIONS.EMBER_DEMON.moveRange,
      attackRange: UNIT_DEFINITIONS.EMBER_DEMON.attackRange,
      discoverRadius: UNIT_DEFINITIONS.EMBER_DEMON.discoverRadius,
      triggerRange: UNIT_DEFINITIONS.EMBER_DEMON.triggerRange,
      movementActions: 1,
    },
    tags: demonTags,
    controllerMageId: mage.id,
    hasMovedThisTurn: true,
    hasAttackedThisTurn: true,
    hasCapturedThisTurn: true,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: true,
    hasDestroyedThisTurn: true,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
  };
  state.grid[spawnPos.y][spawnPos.x].unitId = demonId;

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `🔥 ${t('floater.bound')}`,
    x: spawnPos.x,
    y: spawnPos.y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

function handleCorruptedQork(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
  outEvents?: GameEvent[],
): boolean {
  if (!isValidCorruptedQorkSpawnTile(state, mage, targetPosition)) return false;
  const tile = state.grid[targetPosition.y][targetPosition.x];
  clearTileStatus(state, targetPosition, outEvents);

  const unitId = generateId('unit_corrupted_qork');
  const tags: UnitTag[] = [UnitTag.SUMMONED, UnitTag.LEASHED, UnitTag.READY, ...UNIT_DEFINITIONS.CORRUPTED_QORK.tags];
  for (const tag of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
    if (!tags.includes(tag)) tags.push(tag);
  }
  const definition = UNIT_DEFINITIONS.CORRUPTED_QORK;
  state.units[unitId] = {
    id: unitId,
    type: UnitType.CORRUPTED_QORK,
    faction: Faction.PLAYER,
    position: { ...targetPosition },
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      attackRange: definition.attackRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange,
      movementActions: definition.movementActions,
    },
    tags,
    controllerMageId: mage.id,
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
  };
  tile.unitId = unitId;
  useFloaterStore.getState().addFloater({
    value: 0,
    label: `🐗 ${t('floater.bound')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });
  return true;
}

/** Fully heals a player unit and adds the BRANDMARKED tag (Brandmark Heal). */
function handleBloodFrenzy(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile?.unitId) return false;
  const target = state.units[tile.unitId];
  if (!target) return false;
  if (target.faction !== Faction.PLAYER) return false;
  if (target.id === mage.id) return false;
  if (isMageUnit(target)) return false;
  if (target.tags.includes(UnitTag.BRANDMARKED)) return false;
  if (target.tags.includes(UnitTag.BERSERK)) return false;

  const oldMaxHp = target.stats.maxHp;
  const newMaxHp = Math.ceil(oldMaxHp * MAGE.BLOOD_FRENZY_MAX_HP_MULTIPLIER);
  target.stats.maxHp = newMaxHp;
  target.stats.currentHp = Math.min(target.stats.currentHp, newMaxHp);
  target.tags.push(UnitTag.BERSERK);
  target.berserkActivated = true;
  updateBerserkLatch(target);

  const lostAmount = oldMaxHp - newMaxHp;
  useFloaterStore.getState().addFloater({
    value: lostAmount,
    label: `💢 ${t('floater.maxHpLost', { amount: lostAmount })}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
  });

  return true;
}

function handleBrandmarkHeal(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const targetId = tile.unitId;
  if (!targetId) return false;
  const target = state.units[targetId];
  if (!target) return false;
  if (target.faction !== Faction.PLAYER) return false;
  if (target.id === mage.id) return false;
  if (cannotBeHealed(target)) return false;
  if (target.tags.includes(UnitTag.BRANDMARKED)) return false; // only unbrandmarked units

  target.stats.maxHp *= MAGE.BRANDMARK_HP_MULTIPLIER;
  target.stats.currentHp = target.stats.maxHp;
  target.tags.push(UnitTag.BRANDMARKED);
  // Apply TAG_STAT_EFFECTS for BRANDMARKED (e.g. +ATK bonus) via the single source of truth
  applyTagStatEffects(target, UnitTag.BRANDMARKED);

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `🩸 ${t('floater.brandmarked')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/** Sacrifices the mage and erects a Crystal Tower (Crystal Tower). */
function handleCrystalTower(
  state: Draft<GameState>,
  mage: Unit,
  outEvents?: GameEvent[],
): boolean {
  const { x, y } = mage.position;
  const tile = state.grid[y]?.[x];
  if (!tile) return false;
  if (tile.buildingId !== null) return false;
  if (tile.isRuin || tile.isStrongholdRuin) return false;
  if (tile.terrainType === TileType.FOREST || tile.terrainType === TileType.MOUNTAIN) return false;

  const towerHp = BUILDING_DEFINITIONS.CRYSTAL_TOWER.combatStats!.maxHp;
  const towerId = generateId('building');
  const newBuilding = {
    id: towerId,
    type: BuildingType.CRYSTAL_TOWER,
    faction: Faction.PLAYER,
    position: { x, y },
    hp: towerHp,
    maxHp: towerHp,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: BUILDING_DEFINITIONS.CRYSTAL_TOWER.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: {
      attack: BUILDING_DEFINITIONS.CRYSTAL_TOWER.combatStats!.attack,
      defense: BUILDING_DEFINITIONS.CRYSTAL_TOWER.combatStats!.defense,
      attackRange: BUILDING_DEFINITIONS.CRYSTAL_TOWER.combatStats!.attackRange,
      maxHp: towerHp,
      maxAttacksPerTurn: BUILDING_DEFINITIONS.CRYSTAL_TOWER.combatStats!.maxAttacksPerTurn,
    },
    hasAttackedThisTurn: false,
    tags: [UnitTag.RANGED] as UnitTag[],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: BUILDING_DEFINITIONS.CRYSTAL_TOWER.destroyBehavior,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  };

  // Apply FORTIFIED_GARRISON bonus if active
  if (state.fortifiedGarrisonActive && newBuilding.combatStats) {
    newBuilding.combatStats.attack += ABILITIES.FORTIFIED_GARRISON_ATTACK_BONUS;
    newBuilding.combatStats.attackRange += ABILITIES.FORTIFIED_GARRISON_RANGE_BONUS;
  }

  state.buildings[towerId] = newBuilding;
  tile.buildingId = towerId;

  // Remove the mage
  tile.unitId = null;
  delete state.units[mage.id];
  resolveInfestedDeath(state, mage);
  cleanupPortals(state, outEvents);
  if (state.selectedUnitId === mage.id) {
    state.selectedUnitId = null;
  }

  state.gameStats.buildingsConstructed += 1;

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `💎 ${spellName('CRYSTAL_TOWER')}`,
    x,
    y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/**
 * Conjures a Crystal Cave on a free mountain tile within spell range.
 *
 * Targeting is validated in `getValidSpellTargets` (mountain, no building/unit,
 * not a ruin, in range). If the mountain tile carried a hidden CAVE_MONSTER
 * (`tile.hasCaveMonster`) or an awakened monster unit, both are removed
 * SILENTLY — no event, no floater, no kill credit, no reward — mirroring the
 * silent removal pattern used by `lavaSystem.advanceLava` when lava consumes
 * a cave monster's tile.
 */
function handleCrystalCave(
  state: Draft<GameState>,
  _mage: Unit,
  targetPosition: Position,
): boolean {
  const { x, y } = targetPosition;
  const tile = state.grid[y]?.[x];
  if (!tile) return false;
  // Defensive re-checks (target enumeration should have already validated):
  if (tile.terrainType !== TileType.MOUNTAIN) return false;
  if (tile.buildingId !== null) return false;
  if (tile.unitId !== null) return false;
  if (tile.isRuin || tile.isStrongholdRuin) return false;

  // ── Cave-monster handling ──────────────────────────────────────────────────
  // If there is an active encounter (the monster has been awakened and is
  // roaming the map), preserve it — the monster should be able to return to its
  // home mountain and destroy the Crystal Cave, matching the same behaviour as
  // when a Mine is built on the mountain.  Only the dormant flag is cleared
  // (no active encounter = no roaming monster; the mountain "seals up").
  const tileId = `${x},${y}`;
  const encounterIdx = state.activeCaveEncounters.findIndex(
    (e) => e.mountainTileId === tileId,
  );
  if (encounterIdx === -1) {
    // Dormant cave monster — the crystal cave seals the mountain hollow.
    if (tile.hasCaveMonster) {
      tile.hasCaveMonster = false;
    }
  }
  // If an active encounter exists, the monster is already out on the map and
  // will return home on its own.  hasCaveMonster and the encounter entry are
  // left untouched so the returning monster can destroy the cave.

  // ── Construct the Crystal Cave building ────────────────────────────────────
  const caveMaxHp = BUILDING_DEFINITIONS.CRYSTAL_CAVE.maxHp ?? 0;
  const caveId = generateId('building');
  const newBuilding = {
    id: caveId,
    type: BuildingType.CRYSTAL_CAVE,
    faction: Faction.PLAYER,
    position: { x, y },
    hp: caveMaxHp,
    maxHp: caveMaxHp,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: BUILDING_DEFINITIONS.CRYSTAL_CAVE.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: null,
    hasAttackedThisTurn: false,
    tags: [] as UnitTag[],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: BUILDING_DEFINITIONS.CRYSTAL_CAVE.destroyBehavior,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  };
  state.buildings[caveId] = newBuilding;
  tile.buildingId = caveId;
  state.gameStats.buildingsConstructed += 1;

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `🕳️ ${spellName('CRYSTAL_CAVE')}`,
    x,
    y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/** Destroys a gravestone and raises a Skeleton (Raise Skeleton). */
function handleRaiseSkeleton(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const graveId = tile.buildingId;
  if (!graveId) return false;
  const grave = state.buildings[graveId];
  if (!grave || grave.type !== BuildingType.GRAVESTONE) return false;
  if (tile.unitId !== null) return false;

  // Consume gravestone
  cleanupRoostedUnits(state, graveId);
  delete state.buildings[graveId];
  tile.buildingId = null;

  // Spawn Skeleton
  const skeletonId = generateId('unit_skeleton');
  const skeletonTags: UnitTag[] = [...new Set([UnitTag.SUMMONED, ...UNIT_DEFINITIONS.SKELETON.tags])];
  for (const t of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
    if (!skeletonTags.includes(t)) skeletonTags.push(t);
  }

  state.units[skeletonId] = {
    id: skeletonId,
    type: UnitType.SKELETON,
    faction: Faction.PLAYER,
    position: { x: targetPosition.x, y: targetPosition.y },
    stats: {
      maxHp: UNIT_DEFINITIONS.SKELETON.maxHp,
      currentHp: UNIT_DEFINITIONS.SKELETON.maxHp,
      attack: UNIT_DEFINITIONS.SKELETON.attack,
      defense: UNIT_DEFINITIONS.SKELETON.defense,
      moveRange: UNIT_DEFINITIONS.SKELETON.moveRange,
      attackRange: UNIT_DEFINITIONS.SKELETON.attackRange,
      discoverRadius: UNIT_DEFINITIONS.SKELETON.discoverRadius,
      triggerRange: 0,
      movementActions: 1,
    },
    tags: skeletonTags,
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
  };
  tile.unitId = skeletonId;

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `💀 ${t('floater.raised')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/** Consumes a player Gravestone and raises a Level 1 Ghoul. */
function handleSummonGhoul(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile || tile.unitId !== null || !tile.buildingId) return false;
  const grave = state.buildings[tile.buildingId];
  if (!grave || grave.type !== BuildingType.GRAVESTONE || grave.faction !== Faction.PLAYER) return false;

  const graveId = grave.id;
  cleanupRoostedUnits(state, graveId);
  delete state.buildings[graveId];
  tile.buildingId = null;

  const ghoulId = generateId('unit_ghoul');
  const definition = UNIT_DEFINITIONS.GHOUL;
  const ghoulTags: UnitTag[] = [...definition.tags, UnitTag.SUMMONED, UnitTag.READY];
  for (const tag of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
    if (!ghoulTags.includes(tag)) ghoulTags.push(tag);
  }
  state.units[ghoulId] = {
    id: ghoulId,
    type: UnitType.GHOUL,
    faction: Faction.PLAYER,
    position: { ...targetPosition },
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      attackRange: definition.attackRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange,
      movementActions: definition.movementActions,
    },
    tags: ghoulTags,
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
  };
  tile.unitId = ghoulId;
  useFloaterStore.getState().addFloater({
    value: 0,
    label: `🧟 ${t('floater.raised')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });
  return true;
}

/** Converts a gravestone into a Grave Trap (Grave Trap). */
function handleGraveTrap(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const graveId = tile.buildingId;
  if (!graveId) return false;
  const grave = state.buildings[graveId];
  if (!grave || grave.type !== BuildingType.GRAVESTONE) return false;
  // Replace with a GRAVE_TRAP building
  const trapId = generateId('building');
  const trap = {
    id: trapId,
    type: BuildingType.GRAVE_TRAP,
    faction: Faction.PLAYER as typeof Faction.PLAYER,
    position: { x: targetPosition.x, y: targetPosition.y },
    hp: 1,
    maxHp: 1,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: BUILDING_DEFINITIONS.GRAVE_TRAP.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: null,
    hasAttackedThisTurn: false,
    tags: [] as UnitTag[],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: BUILDING_DEFINITIONS.GRAVE_TRAP.destroyBehavior,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    trapStunTurns: MAGE.GRAVE_TRAP_STUN_TURNS,
  };

  // Remove old gravestone
  cleanupRoostedUnits(state, graveId);
  delete state.buildings[graveId];
  state.buildings[trapId] = trap;
  tile.buildingId = trapId;

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `☠️ ${t('floater.trapped')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/** Freezes a tile (Frostcraft). Works on any terrain where FROZEN is whitelisted (currently PLAINS and WATER). */
function handleFrostcraft(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.FROZEN)) return false;
  if (tile.status === TileStatus.FROZEN) return false;
  if (tile.isLava) return false;

  applyTileStatus(state, targetPosition, TileStatus.FROZEN);

  useFloaterStore.getState().addFloater({
    value: 0,
    label: `❄️ ${t('floater.frozen')}`,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: false,
    floaterType: 'revive',
  });

  return true;
}

/** Applies Crystalline to the target and its four orthogonal neighbors. */
function handleCrystallize(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  let applied = false;
  for (const [dx, dy] of CRYSTALLINE_OFFSETS) {
    const position = { x: targetPosition.x + dx, y: targetPosition.y + dy };
    const tile = state.grid[position.y]?.[position.x];
    if (!tile || tile.isLava) continue;
    if (!isStatusAllowedOnTerrain(tile.terrainType, TileStatus.CRYSTALLINE)) continue;
    if (applyTileStatus(state, position, TileStatus.CRYSTALLINE)) applied = true;
  }
  return applied;
}

/** Sacrifices a player unit and deals splash damage to adjacent enemies (Explode). */
function handleExplode(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
  outEvents?: GameEvent[],
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const targetUnitId = tile.unitId;
  if (!targetUnitId) return false;
  const target = state.units[targetUnitId];
  if (!target) return false;
  if (target.faction !== Faction.PLAYER) return false;
  if (target.id === mage.id) return false;
  if (isMageUnit(target)) return false;

  const dmg = Math.ceil(target.stats.currentHp * MAGE.EXPLODE_DAMAGE_PERCENT / 100);

  // Deal dmg to each adjacent enemy unit (bypass defense — flat damage)
  const DIRS: [number, number][] = [
    [-1, -1], [0, -1], [1, -1],
    [-1,  0],          [1,  0],
    [-1,  1], [0,  1], [1,  1],
  ];
  for (const [dx, dy] of DIRS) {
    const nx = targetPosition.x + dx;
    const ny = targetPosition.y + dy;
    if (nx < 0 || ny < 0 || nx >= MAP.GRID_WIDTH || ny >= MAP.GRID_HEIGHT) continue;
    const adjTile = state.grid[ny][nx];
    if (!adjTile.unitId) continue;
    const adjUnit = state.units[adjTile.unitId];
    if (!adjUnit || adjUnit.faction !== Faction.ENEMY) continue;

    const damageOutcome = applyUnitDamage(adjUnit, dmg);
    updateBerserkLatch(adjUnit);
    // Damage floater for each hit enemy
    useFloaterStore.getState().addFloater({
      value: dmg,
      x: nx,
      y: ny,
      isEnemy: true,
    });
    if (damageOutcome.died) {
      adjTile.unitId = null;
      delete state.units[adjUnit.id];
      tryLeaveGravestone(state, adjUnit, { x: nx, y: ny });
      state.gameStats.unitsKilled += 1;
      clearInfestedOnCreditedKill(state, mage.id);
      resolveInfestedDeath(state, adjUnit);
    }
  }

  // Handle sacrificed unit's death
  tile.unitId = null;
  delete state.units[targetUnitId];
  state.gameStats.unitsLost += 1;
  if (target.type === UnitType.CRYSTAL_DRAKE) {
    outEvents?.push({
      type: 'UNIT_DEATH',
      unitId: target.id,
      position: { ...targetPosition },
      faction: target.faction,
    });
  }
  resolveInfestedDeath(state, target, outEvents);
  const caveLoss = removeCrystalCaveForDrakeDeath(state, target);
  if (caveLoss) {
    outEvents?.push({
      type: 'CRYSTAL_CAVE_LOST',
      buildingId: caveLoss.buildingId,
      drakeId: caveLoss.drakeId,
      position: caveLoss.position,
    });
  }

  tryLeaveGravestone(state, target, targetPosition);

  // Tile flash (same duration as emberling explosion VFX)
  const flashKey = `${targetPosition.x},${targetPosition.y}`;
  useCombatAnimationStore.getState().addTileFlash(targetPosition.x, targetPosition.y, ANIMATION.EXPLOSION_TILE_FLASH_MS);
  setTimeout(() => useCombatAnimationStore.getState().removeTileFlash(flashKey), ANIMATION.EXPLOSION_TILE_FLASH_MS);

  return true;
}

function handleBloodRush(
  state: Draft<GameState>,
  mageId: string,
  targetPosition: Position,
  outRecipients?: Position[],
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile?.unitId) return false;
  const target = state.units[tile.unitId];
  if (!target || target.faction !== Faction.PLAYER || target.id === mageId) return false;
  if (cannotBeHealed(target)) return false;
  if (target.tags.includes(UnitTag.BRANDMARKED)) return false;
  const remaining = getRemainingActions(state, target);
  if (!Object.values(remaining).some(Boolean)) return false;

  const recipients: Unit[] = [];
  for (const [dx, dy] of BLOOD_RUSH_ADJACENT_OFFSETS) {
    const x = targetPosition.x + dx;
    const y = targetPosition.y + dy;
    if (x < 0 || y < 0 || x >= MAP.GRID_WIDTH || y >= MAP.GRID_HEIGHT) continue;
    const recipientTile = state.grid[y][x];
    if (!recipientTile.unitId) continue;
    const recipient = state.units[recipientTile.unitId];
    if (!recipient || recipient.faction !== Faction.PLAYER) continue;
    recipients.push(recipient);
    if (recipientTile.isRevealed) outRecipients?.push({ x, y });
  }

  for (const recipient of recipients) {
    const recruitmentGrants = recipient.recruitmentActionGrants?.turn === state.turn
      ? recipient.recruitmentActionGrants
      : undefined;
    if (recruitmentGrants) {
      const transferred: RecruitmentAction[] = [];
      if (remaining.move) transferred.push('move');
      if (remaining.attack) transferred.push('attack');
      if (remaining.capture && hasBuildAndCapture(recipient)) transferred.push('capture');
      if (remaining.construct && hasBuildAndCapture(recipient)) transferred.push('construct');
      if (remaining.cast && isMageUnit(recipient)) transferred.push('cast');
      if (remaining.trade && !cannotTrade(recipient)) transferred.push('trade');
      recruitmentGrants.actions = [...new Set([...recruitmentGrants.actions, ...transferred])];

      if (transferred.includes('move')) recipient.hasMovedThisTurn = false;
      if (transferred.includes('attack')) recipient.hasAttackedThisTurn = false;
      if (transferred.includes('capture')) recipient.hasCapturedThisTurn = false;
      if (transferred.includes('construct')) recipient.hasConstructedThisTurn = false;
      if (transferred.includes('trade')) recipient.hasTradedThisTurn = false;
      if (transferred.includes('cast')) {
        recipient.spellsCastThisTurn = 0;
        recipient.concentrationCastsThisTurn = 0;
        if (recipient.hasMovedThisTurn && recipient.tags.includes(UnitTag.PREP)) {
          recipient.bloodRushCastReadyTurn = state.turn;
        }
      }
      continue;
    }

    if (remaining.move) recipient.hasMovedThisTurn = false;
    if (remaining.attack) recipient.hasAttackedThisTurn = false;
    if (remaining.capture) recipient.hasCapturedThisTurn = false;
    if (remaining.construct) recipient.hasConstructedThisTurn = false;
    if (remaining.trade && !cannotTrade(recipient)) recipient.hasTradedThisTurn = false;
    if (remaining.cast) {
      recipient.spellsCastThisTurn = 0;
      recipient.concentrationCastsThisTurn = 0;
      if (recipient.hasMovedThisTurn && recipient.tags.includes(UnitTag.PREP)) {
        recipient.bloodRushCastReadyTurn = state.turn;
      }
    }
  }

  tile.unitId = null;
  delete state.units[target.id];
  state.gameStats.unitsLost += 1;
  resolveInfestedDeath(state, target);
  tryLeaveGravestone(state, target, targetPosition);
  return true;
}

/** Deals a percentage of the target's current HP as damage (Rupture). Cannot kill. */
function handleRupture(
  state: Draft<GameState>,
  targetPosition: Position,
): boolean {
  const tile = state.grid[targetPosition.y]?.[targetPosition.x];
  if (!tile) return false;
  const targetUnitId = tile.unitId;
  if (!targetUnitId) return false;
  const target = state.units[targetUnitId];
  if (!target) return false;
  if (target.faction !== Faction.ENEMY) return false;

  const dmg = Math.floor(target.stats.currentHp * MAGE.RUPTURE_PERCENT);
  applyUnitDamage(target, dmg);
  target.stats.currentHp = Math.max(1, target.stats.currentHp);
  updateBerserkLatch(target);

  useFloaterStore.getState().addFloater({
    value: dmg,
    x: targetPosition.x,
    y: targetPosition.y,
    isEnemy: true,
  });

  return true;
}

function handleCrystalLightning(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
  outEvents?: GameEvent[],
): boolean {
  const chamberId = state.grid[targetPosition.y]?.[targetPosition.x]?.buildingId;
  const initialChamber = chamberId ? state.buildings[chamberId] : undefined;
  if (
    !initialChamber
    || initialChamber.type !== BuildingType.CRYSTAL_CHAMBER
    || initialChamber.faction !== Faction.PLAYER
  ) return false;

  const events = outEvents ?? [];
  const visited = new Set([initialChamber.id]);
  let wave = [initialChamber];
  const radius = BUILDING_DEFINITIONS[BuildingType.CRYSTAL_CHAMBER].discoverRadius;

  while (wave.length > 0) {
    wave.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const nextWave: typeof wave = [];
    const links: Extract<GameEvent, { type: 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY' }>['links'] = [];

    for (const chamber of wave) {
      const hits: Extract<GameEvent, { type: 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY' }>['hits'] = [];
      const deathEvents: GameEvent[] = [];
      const targets = Object.values(state.units)
        .filter((unit) =>
          unit.faction === Faction.ENEMY
          && isTileWithinEdgeCircleRange(
            chamber.position.x,
            chamber.position.y,
            unit.position.x,
            unit.position.y,
            radius,
          ))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

      for (const target of targets) {
        const targetPositionSnapshot = { ...target.position };
        const damage = calculateCrystalLightningDamage(
          state,
          target,
          MAGE.CRYSTAL_LIGHTNING_ATTACK_POWER,
        );
        const outcome = getUnitDamageOutcome(target, damage);
        let mageXpGained = 0;

        if (outcome.died) {
          const xpBefore = state.units[mage.id]?.xp ?? 0;
          grantXp(state, mage.id, XP.KILL_UNIT, true);
          mageXpGained = (state.units[mage.id]?.xp ?? xpBefore) - xpBefore;
        }

        applyUnitDamage(target, damage);
        updateBerserkLatch(target);
        state.gameStats.damageDealt += damage;

        if (outcome.died) {
          const targetTile = state.grid[targetPositionSnapshot.y]?.[targetPositionSnapshot.x];
          if (targetTile?.unitId === target.id) targetTile.unitId = null;
          delete state.units[target.id];
          tryLeaveGravestone(state, target, targetPositionSnapshot);
          state.gameStats.unitsKilled += 1;
          if (target.type === UnitType.EMBER_DEMON) {
            state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
            recordGameplayResourceTransaction({
              resource: 'CRYSTALS',
              amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
              source: 'EMBER_DEMON_KILL',
              entityId: target.id,
              entityKind: 'unit',
            }, undefined, deathEvents);
          }
          if (target.type === UnitType.CAVE_MONSTER) {
            state.activeCaveEncounters = state.activeCaveEncounters.filter(
              (encounter) => encounter.monsterId !== target.id,
            );
          }
          deathEvents.push({
            type: 'UNIT_DEATH',
            unitId: target.id,
            position: targetPositionSnapshot,
            faction: target.faction,
          });
          clearInfestedOnCreditedKill(state, mage.id);
          resolveInfestedDeath(state, target, deathEvents);
          if (target.type === UnitType.CAVE_MONSTER) {
            deathEvents.push({ type: 'CAVE_MONSTER_KILLED', monsterId: target.id });
          }
        }

        hits.push({
          unitId: target.id,
          position: targetPositionSnapshot,
          damage,
          mageXpGained,
          killed: outcome.died,
        });
      }

      events.push({
        type: 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY',
        mageId: mage.id,
        magePosition: { ...mage.position },
        chamberId: chamber.id,
        chamberPosition: { ...chamber.position },
        hits,
      });
      events.push(...deathEvents);

      if (!(chamber.resonanceTurnsRemaining > 0)) continue;
      const discovered = Object.values(state.buildings)
        .filter((candidate) =>
          candidate.type === BuildingType.CRYSTAL_CHAMBER
          && candidate.faction === Faction.PLAYER
          && candidate.resonanceTurnsRemaining > 0
          && !visited.has(candidate.id)
          && isTileWithinEdgeCircleRange(
            chamber.position.x,
            chamber.position.y,
            candidate.position.x,
            candidate.position.y,
            radius,
          ))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      for (const candidate of discovered) {
        visited.add(candidate.id);
        nextWave.push(candidate);
        links.push({
          fromChamberId: chamber.id,
          fromPosition: { ...chamber.position },
          toChamberId: candidate.id,
          toPosition: { ...candidate.position },
        });
      }
    }

    if (links.length > 0) {
      events.push({ type: 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY', links });
    }
    wave = nextWave;
  }

  return true;
}

/** Links a Mage to an own unit, replacing the Mage and target's prior links. */
export function handleAmplification(
  state: Draft<GameState>,
  mage: Unit,
  targetPosition: Position,
): boolean {
  const targetTile = state.grid[targetPosition.y]?.[targetPosition.x];
  const target = targetTile?.unitId ? state.units[targetTile.unitId] : undefined;
  if (!target || target.id === mage.id || target.faction !== Faction.PLAYER) return false;
  if (target.tags.includes(UnitTag.SUMMONED)) return false;

  for (const unit of Object.values(state.units)) {
    if (unit.amplifierMageId === mage.id) {
      unit.amplifierMageId = undefined;
      unit.tags = unit.tags.filter((tag) => tag !== UnitTag.AMPLIFIED);
    }
  }
  if (target.amplifierMageId) {
    const previousMage = state.units[target.amplifierMageId];
    if (previousMage) {
      target.amplifierMageId = undefined;
    }
  }
  target.tags = target.tags.filter((tag) => tag !== UnitTag.AMPLIFIED);
  target.tags.push(UnitTag.AMPLIFIED);
  target.amplifierMageId = mage.id;
  return true;
}

/** Validates and applies a spell. Returns true on success. */
export function castSpell(
  state: Draft<GameState>,
  mageId: string,
  spellId: SpellId,
  targetPosition: Position,
  outEvents?: GameEvent[],
  outBloodRushRecipients?: Position[],
): boolean {
  const mage = state.units[mageId];
  if (!mage) return false;
  if (mage.faction !== Faction.PLAYER) return false;
  if (!isMageUnit(mage)) return false;
  if (!canUnitCast(mage, state)) return false;
  if (!canUnitCastSpell(state, mage, spellId)) return false;

  // All spells cost MAGE.SPELL_CAST_CRYSTAL_COST arcane crystals
  if (state.arcaneCrystals < MAGE.SPELL_CAST_CRYSTAL_COST) return false;

  // TRANSPOSE is special: first click selects the first unit (no cast yet),
  // second click performs the swap. Deduct crystal only on the actual swap.
  if (spellId === 'TRANSPOSE') {
    const result = handleTranspose(state, mage, targetPosition, outEvents);
    if (result) {
      state.arcaneCrystals -= MAGE.SPELL_CAST_CRYSTAL_COST;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: -MAGE.SPELL_CAST_CRYSTAL_COST,
        source: 'SPELL_CAST',
        entityId: mage.id,
        entityKind: 'unit',
      }, undefined, outEvents);
    }
    return result;
  }

  if (spellId === 'PORTAL') {
    const first = state.pendingMagePortalFirstPos;
    if (!first) {
      if (!isValidMagePortalEndpoint(state, mage, targetPosition)) return false;
      state.pendingMagePortalFirstPos = { ...targetPosition };
      return false;
    }
    if ((targetPosition.x === first.x && targetPosition.y === first.y)
      || !isValidMagePortalEndpoint(state, mage, first)
      || !isValidMagePortalEndpoint(state, mage, targetPosition)) return false;
    const created = castMagePortalPair(state, mageId, first, targetPosition, outEvents);
    if (created) {
      state.arcaneCrystals -= MAGE.SPELL_CAST_CRYSTAL_COST;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: -MAGE.SPELL_CAST_CRYSTAL_COST,
        source: 'SPELL_CAST',
        entityId: mage.id,
        entityKind: 'unit',
      }, undefined, outEvents);
      state.pendingMagePortalFirstPos = null;
    }
    return created;
  }

  // For all other spells, validate target is in getValidSpellTargets
  const validTargets = getValidSpellTargets(state, mageId, spellId);
  const isValidTarget = validTargets.some(
    (p) => p.x === targetPosition.x && p.y === targetPosition.y,
  );
  if (!isValidTarget) return false;

  let success = false;
  switch (spellId) {
    case 'AMPLIFICATION':
      success = handleAmplification(state, mage, targetPosition); break;
    case 'EMBERBIND':
      success = handleEmberbind(state, mage, targetPosition); break;
    case 'CORRUPTED_QORK':
      success = handleCorruptedQork(state, mage, targetPosition, outEvents); break;
    case 'BRANDMARK_HEAL':
      success = handleBrandmarkHeal(state, mage, targetPosition); break;
    case 'BLOOD_FRENZY':
      success = handleBloodFrenzy(state, mage, targetPosition); break;
    case 'TAUNT': {
      const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
      const target = targetId ? state.units[targetId] : undefined;
      if (!target || target.faction !== Faction.PLAYER || target.tags.includes(UnitTag.TAUNT)) return false;
      target.tags.push(UnitTag.TAUNT);
      success = true;
      break;
    }
    case 'GRAVE_MARK': {
      const targets = getGraveMarkCandidates(state, targetPosition);
      if (targets.length === 0) return false;
      for (const target of targets) {
        target.tags.push(UnitTag.GRAVE_MARKED);
        target.graveMarkedByUnitId = mage.id;
      }
      success = true;
      break;
    }
    case 'EMBER_ROT':
    case 'GRAVE_BLESSING': {
      const graveId = state.grid[targetPosition.y]?.[targetPosition.x]?.buildingId;
      success = !!graveId && applyGraveZone(state, graveId,
        spellId === 'EMBER_ROT' ? GraveZone.EMBER_ROT : GraveZone.GRAVE_BLESSING);
      break;
    }
    case 'DEATHS_DOOR': {
      const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
      const target = targetId ? state.units[targetId] : undefined;
      if (!target
        || target.faction !== Faction.PLAYER
        || target.id === mage.id
        || isMageUnit(target)
        || cannotBeHealed(target)
        || target.tags.includes(UnitTag.DEATHLESS)) return false;
      target.tags.push(UnitTag.DEATHLESS);
      target.stats.attack += getDeathsDoorAttackBonus(target.type);
      target.deathlessUntilTurn = state.turn + MAGE.DEATHS_DOOR_DURATION_TURNS;
      success = true;
      break;
    }
    case 'EMBALM':
      success = handleEmbalm(state, mage, targetPosition);
      break;

    case 'STONE_SKIN': {
      const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
      const target = targetId ? state.units[targetId] : undefined;
      if (!target || target.faction !== Faction.PLAYER || target.tags.includes(UnitTag.STONE_SKIN) || isMech(target)) return false;
      target.tags.push(UnitTag.STONE_SKIN);
      target.stoneSkinHp = MAGE.STONE_SKIN_HP;
      success = true;
      break;
    }
    case 'LAVA_MOLD': {
      const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
      const target = targetId ? state.units[targetId] : undefined;
      if (!target || target.faction !== Faction.ENEMY || target.tags.includes(UnitTag.INFESTED)) return false;
      target.tags.push(UnitTag.INFESTED);
      target.infestedByMageId = mage.id;
      target.infestedDeathEffectResolved = false;
      success = true;
      break;
    }
    case 'CRYSTAL_LIGHTNING':
      success = handleCrystalLightning(state, mage, targetPosition, outEvents);
      break;
    case 'CRYSTAL_TOWER':
      success = handleCrystalTower(state, mage, outEvents); break;
    case 'CRYSTAL_CAVE':
      success = handleCrystalCave(state, mage, targetPosition); break;
    case 'RAISE_SKELETON':
      success = handleRaiseSkeleton(state, targetPosition); break;
    case 'SUMMON_GHOUL':
      success = handleSummonGhoul(state, targetPosition); break;
    case 'GRAVE_TRAP':
      success = handleGraveTrap(state, targetPosition); break;
    case 'FROSTCRAFT':
      success = handleFrostcraft(state, targetPosition); break;
    case 'CRYSTALLIZE':
      success = handleCrystallize(state, targetPosition); break;
    case 'EXPLODE':
      success = handleExplode(state, mage, targetPosition, outEvents); break;
    case 'BLOOD_RUSH':
      success = handleBloodRush(state, mage.id, targetPosition, outBloodRushRecipients); break;
    case 'RUPTURE':
      success = handleRupture(state, targetPosition); break;
    default:
      return false;
  }
  if (success) {
    state.arcaneCrystals -= MAGE.SPELL_CAST_CRYSTAL_COST;
    recordGameplayResourceTransaction({
      resource: 'CRYSTALS',
      amount: -MAGE.SPELL_CAST_CRYSTAL_COST,
      source: 'SPELL_CAST',
      entityId: mage.id,
      entityKind: 'unit',
    }, undefined, outEvents);
  }
  return success;
}

// ============================================================================
// LEASH HELPERS (MS-21)
// ============================================================================

export interface LeashAnchorSelection {
  mage: Unit | Draft<Unit>;
  amplifiedUnit?: Unit | Draft<Unit>;
  route: 'direct' | 'amplified';
}

/** Returns the nearest valid Mage or Amplification anchor for a leashed unit. */
export function getLeashAnchorSelection(
  state: GameState | Draft<GameState>,
  unit: Unit | Draft<Unit>,
): LeashAnchorSelection | null {
  if (unit.faction !== Faction.PLAYER) return null;
  const mage = unit.controllerMageId ? state.units[unit.controllerMageId] : null;
  if (!mage || mage.faction !== Faction.PLAYER) return null;

  const range = mage.stats.attackRange;
  const directLegal = isTileWithinEdgeCircleRange(
    mage.position.x, mage.position.y,
    unit.position.x, unit.position.y,
    range,
  );
  const linkedUnit = getAmplifiedUnitForMage(state, mage.id);
  const amplifiedLegal = !!linkedUnit
    && isTileWithinEdgeCircleRange(
      linkedUnit.position.x, linkedUnit.position.y,
      unit.position.x, unit.position.y,
      range,
    );

  if (!directLegal && !amplifiedLegal) return null;
  if (!directLegal && linkedUnit && amplifiedLegal) {
    return { mage, amplifiedUnit: linkedUnit, route: 'amplified' };
  }
  if (directLegal && linkedUnit && amplifiedLegal) {
    const directDistance = edgeCircleDistance(
      mage.position.x, mage.position.y,
      unit.position.x, unit.position.y,
    );
    const amplifiedDistance = edgeCircleDistance(
      linkedUnit.position.x, linkedUnit.position.y,
      unit.position.x, unit.position.y,
    );
    if (amplifiedDistance < directDistance) {
      return { mage, amplifiedUnit: linkedUnit, route: 'amplified' };
    }
  }
  return { mage, route: 'direct' };
}

/** Returns whether a leashed creature remains anchored to its Mage. */
export function isLeashAnchored(
  state: GameState | Draft<GameState>,
  unit: Unit | Draft<Unit>,
): boolean {
  return getLeashAnchorSelection(state, unit) !== null;
}

/** Removes amplification links whose Mage or unit no longer exists or moved out of Mage range. */
export function sweepAmplifications(
  state: Draft<GameState>,
): Array<{ unitId: string; mageId: string; unitPos: Position; magePos: Position }> {
  const broken: Array<{ unitId: string; mageId: string; unitPos: Position; magePos: Position }> = [];
  for (const unit of Object.values(state.units)) {
    if (!unit.tags.includes(UnitTag.AMPLIFIED) || !unit.amplifierMageId) continue;
    const mageId = unit.amplifierMageId;
    const mage = state.units[mageId];
    const outsideRange = mage
      ? !isTileWithinEdgeCircleRange(
        mage.position.x, mage.position.y,
        unit.position.x, unit.position.y,
        mage.stats.attackRange,
      )
      : true;
    if (!outsideRange) continue;
    broken.push({
      unitId: unit.id,
      mageId,
      unitPos: { ...unit.position },
      magePos: mage ? { ...mage.position } : { ...unit.position },
    });
    unit.tags = unit.tags.filter((tag) => tag !== UnitTag.AMPLIFIED);
    unit.amplifierMageId = undefined;
  }
  return broken;
}

/**
 * Defects a player-faction unit that has lost its leash. Mutates state.
 * Returns true if the unit defected.
 */
export function checkAndDefectLeash(
  state: Draft<GameState>,
  unitId: string,
): boolean {
  const unit = state.units[unitId];
  if (!unit) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  if (!unit.tags.includes(UnitTag.LEASHED)) return false;

  if (isLeashAnchored(state, unit)) return false;

  unit.faction = Faction.ENEMY;
  unit.controllerMageId = null;
  unit.tags = unit.tags.filter((t) => t !== UnitTag.LEASHED && t !== UnitTag.SUMMONED);
  return true;
}

/** Scans every leashed unit and defects those out of range / orphaned. */
export function sweepLeashes(state: Draft<GameState>): string[] {
  const defectedIds: string[] = [];
  for (const u of Object.values(state.units)) {
    if (u.tags.includes(UnitTag.LEASHED) && checkAndDefectLeash(state, u.id)) {
      defectedIds.push(u.id);
    }
  }
  return defectedIds;
}

/** Returns all summoned units visibly bound to a Mage through the shared LEASHED state. */
export function getLeashedUnitsForMage(units: Record<string, Unit>, mageId: string): Unit[] {
  return Object.values(units).filter(
    (unit) => unit.tags.includes(UnitTag.LEASHED) && unit.controllerMageId === mageId,
  );
}
