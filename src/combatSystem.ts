/**
 * Combat system module for Volcanae.
 * Implements Polytopia-style combat formulas and resolution logic.
 * Supports both unit-vs-unit and building-vs-unit combat.
 */

import type { Unit, Building, GameState, Tile, Position } from './types';
import type { Draft } from 'immer';
import { BuildingType, Faction, GamePhase, UnitTag, UnitType, TileType, TileStatus, DestroyBehavior } from './types';
import { isHoldGroundActive } from './techAbilityRules';
import { useFloaterStore } from './floaterStore';
import type { GameEvent } from './gameEvents';
import { getTilesWithinEdgeCircleRange, isTileWithinEdgeCircleRange } from './rangeUtils';
import { UNIT_DEFINITIONS, XP, ABILITIES, MAP, BUILDING_DEFINITIONS, MAGE } from './gameConfig';
import { grantXp } from './levelSystem';
import {
  recordKhyronKill,
  recordKhyronAssimilationSource,
  snapshotKhyronBuildingSource,
  applyPendingAssimilations,
} from './khyronSystem';
import { generateId } from './mapGenerator';
import { isUnitOnCorruptedTile, isUnitTagSuppressed, applyTileStatus } from './tileStatusSystem';
import { cleanupRoostedUnits } from './buildingRemoval';
import { getBridgeAt } from './bridgeSystem';
import { resolveSlide } from './movementSystem';
import { isSpecialistEffectActive } from './specialistSystem';
import { applySpawnActionFlags, getAttackTargets, hasOpenPostAttackMove, hasPerformedAttackThisTurn, isAttackableEnemyBuilding } from './unitActions';
import { hasRecruitmentActionLock, isRecruitmentActionAllowed } from './recruitmentActionLock';
import { applyUnitDamage, getUnitDamageOutcome } from './unitDamage';
import { clearInfestedOnCreditedKill, resolveInfestedDeath } from './infestedSystem';
import { cleanupPortals, isPortalEndpoint, resolvePortalEntry } from './portalSystem';
import { cannotBeHealed } from './unitTraits';
import { applyGhoulKillHeal, isPlayerGhoul } from './ghoulSystem';
import { recordGameplayResourceTransaction } from './gameplayResourceCapture';

// Counter for generating unique gravestone building IDs within this module
let combatSystemIdCounter = 0;
function generateCombatBuildingId(): string {
  return `building_grave_${Date.now()}_${++combatSystemIdCounter}`;
}

export interface UnitAttackDamage {
  attackerDamage: number;
  defenderDamage: number;
}

export interface UnitAttackResult extends UnitAttackDamage {
  /** Primary impact outcomes, excluding displacement and death effects. */
  attackerDied: boolean;
  defenderDied: boolean;
  /** The completed melee advance, even if death effects subsequently kill the attacker. */
  advancedTo: Position | null;
}

export interface UnitBuildingAttackDamage {
  attackerDamage: number;
  buildingDamage: number;
}

/**
 * Returns true if the given tile is a valid spawn location for a Gravestone.
 * The tile must be free of buildings, units, ruin flags, impassable terrain,
 * and lava. Forests, water, and canyons are explicitly excluded.
 */
function isValidGravestoneTile(tile: Tile): boolean {
  return (
    !tile.buildingId &&
    !tile.unitId &&
    !tile.isRuin &&
    !tile.isStrongholdRuin &&
    !tile.isLava &&
    tile.terrainType !== TileType.FOREST &&
    tile.terrainType !== TileType.MOUNTAIN &&
    (tile.terrainType !== TileType.WATER || tile.status === TileStatus.FROZEN) &&
    tile.terrainType !== TileType.CANYON
  );
}

/**
 * Returns true iff a Gravestone should be created on a unit's tile when
 * that unit dies.
 *
 * A unit qualifies when it is a player unit (not SUMMONED, not NO_GRAVESTONE)
 * and carries the LEAVES_GRAVESTONE tag granted by the Necromancer tech tree.
 *
 * @param unit     - Faction and tags of the dying unit.
 * @param options  - `defaultOn`: if true, any otherwise-eligible unit qualifies.
 */
export function shouldLeaveGravestone(
  unit: Pick<Unit, 'faction' | 'tags'>,
  options: { defaultOn: boolean; killedByPlayerGhoul?: boolean },
): boolean {
  if (options.killedByPlayerGhoul) return !unit.tags.includes(UnitTag.NO_GRAVESTONE);
  if (unit.tags.includes(UnitTag.GRAVE_MARKED)) return true;
  if (unit.faction !== Faction.PLAYER) return false;
  if (cannotBeHealed(unit)) return false;
  if (unit.tags.includes(UnitTag.NO_GRAVESTONE)) return false;
  if (unit.tags.includes(UnitTag.DEATHLESS)) return true;
  if (options.defaultOn) return true;
  return unit.tags.includes(UnitTag.LEAVES_GRAVESTONE);
}

/**
 * Creates a Gravestone at a position if the tile is valid.
 */
export function createGravestoneAt(
  state: Draft<GameState>,
  position: { x: number; y: number },
  gravesUnitType: UnitType | null,
): string | null {
  if (isPortalEndpoint(state, position)) return null;
  const tile = state.grid[position.y]?.[position.x];
  if (!tile || !isValidGravestoneTile(tile)) return null;
  const graveId = generateCombatBuildingId();
  state.buildings[graveId] = {
    id: graveId,
    type: BuildingType.GRAVESTONE,
    faction: Faction.PLAYER,
    position: { x: position.x, y: position.y },
    hp: BUILDING_DEFINITIONS.GRAVESTONE.maxHp!,
    maxHp: BUILDING_DEFINITIONS.GRAVESTONE.maxHp!,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: BUILDING_DEFINITIONS.GRAVESTONE.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: BUILDING_DEFINITIONS.GRAVESTONE.destroyBehavior,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    gravesUnitType,
  };
  tile.buildingId = graveId;
  return graveId;
}

/** Creates the eligible player's Gravestone, or a marked enemy's player Gravestone. */
export function tryLeaveGravestone(
  state: Draft<GameState>,
  deceased: Pick<Unit, 'faction' | 'tags' | 'type'>,
  position: { x: number; y: number },
  options?: { killedByPlayerGhoul?: boolean },
): string | null {
  if (!shouldLeaveGravestone(deceased, { defaultOn: false, ...options })) return null;
  return createGravestoneAt(
    state,
    position,
    deceased.faction === Faction.PLAYER ? deceased.type : null,
  );
}

export function getGravestoneDefensePenalty(state: GameState | Draft<GameState>, unit: Unit): number {
  if (unit.faction === Faction.PLAYER) return 0;
  const buildingId = state.grid[unit.position.y]?.[unit.position.x]?.buildingId;
  const building = buildingId ? state.buildings[buildingId] : undefined;
  return building?.type === BuildingType.GRAVESTONE && building.faction === Faction.PLAYER
    ? ABILITIES.GRAVESTONE_CURSE_DEFENSE_PENALTY : 0;
}

/**
 * Handles the death of a BRANDMARKED player unit.
 * Stage 1: sets HP to 0 (un-targetable) and queues the unit for a
 * deferred demon-spawn in `pendingBrandmarkTransforms`. The actual unit
 * removal and Ember Demon spawn happen via `finalizeBrandmarkTransforms`
 * once the TRANSFORM_TO_DEMON animation completes.
 *
 * Called both from the per-turn brandmark tick (gameStore.ts) and from
 * combat kill paths when a BRANDMARKED unit is killed by an enemy.
 */
export function handleBrandmarkedUnitDeath(
  state: Draft<GameState>,
  unit: Unit,
): void {
  const pos = { x: unit.position.x, y: unit.position.y };
  const unitId = unit.id;

  // Stage 1: set HP to 0 so the unit is un-targetable, but keep it in state
  // for the transform animation. The caller must NOT delete the unit.
  unit.stats.currentHp = 0;

  // Push to deferred transform queue (guard against duplicates)
  const alreadyQueued = state.pendingBrandmarkTransforms.some(
    (t) => t.unitId === unitId,
  );
  if (!alreadyQueued) {
    state.pendingBrandmarkTransforms.push({ unitId, position: { ...pos } });
  }
}

/**
 * Finds the best available spawn position for an Ember Demon near `origin`.
 * Tries the origin tile first, then the four cardinal adjacent tiles.
 * Returns `null` if no free tile is found.
 */
export function findEmberDemonSpawnPos(
  state: Draft<GameState>,
  origin: Position,
  blockedPositions: Position[] = [],
): { x: number; y: number } | null {
  const isBlocked = (pos: Position): boolean =>
    blockedPositions.some((blocked) => blocked.x === pos.x && blocked.y === pos.y);
  const originTile = state.grid[origin.y]?.[origin.x];
  if (originTile && !originTile.unitId && !originTile.isLava && !isBlocked(origin)) {
    return { ...origin };
  }
  const adjacents = [
    { x: origin.x - 1, y: origin.y },
    { x: origin.x + 1, y: origin.y },
    { x: origin.x, y: origin.y - 1 },
    { x: origin.x, y: origin.y + 1 },
  ];
  for (const adj of adjacents) {
    if (adj.x < 0 || adj.y < 0 || adj.x >= (state.grid[0]?.length ?? 0) || adj.y >= state.grid.length) continue;
    const t = state.grid[adj.y]?.[adj.x];
    if (t && !t.unitId && !t.isLava && !isBlocked(adj)) return adj;
  }
  return null;
}

export function detectBrandmarkSpawnPos(
  state: GameState,
  previousState: GameState,
  origin: Position,
): Position | null {
  const candidates: Position[] = [
    { ...origin },
    { x: origin.x - 1, y: origin.y },
    { x: origin.x + 1, y: origin.y },
    { x: origin.x, y: origin.y - 1 },
    { x: origin.x, y: origin.y + 1 },
  ];
  for (const candidate of candidates) {
    if (
      candidate.x < 0 ||
      candidate.y < 0 ||
      candidate.x >= (state.grid[0]?.length ?? 0) ||
      candidate.y >= state.grid.length
    ) {
      continue;
    }
    const unitId = state.grid[candidate.y]?.[candidate.x]?.unitId;
    if (!unitId) continue;
    const unit = state.units[unitId];
    if (!unit || unit.type !== UnitType.EMBER_DEMON || unit.faction !== Faction.ENEMY) continue;
    const previousUnitId = previousState.grid[candidate.y]?.[candidate.x]?.unitId ?? null;
    if (previousUnitId !== unitId) return candidate;
  }
  return null;
}

/**
 * Spawns a hostile (enemy-faction) Ember Demon at `spawnPos`.
 * The demon starts with all actions spent (exhausted for this turn).
 */
export function spawnEnemyEmberDemon(
  state: Draft<GameState>,
  spawnPos: { x: number; y: number },
): void {
  const newId = generateId('unit_demon');
  const spawnedUnit: Unit = {
    id: newId,
    type: UnitType.EMBER_DEMON,
    faction: Faction.ENEMY,
    position: { x: spawnPos.x, y: spawnPos.y },
    stats: {
      currentHp: UNIT_DEFINITIONS.EMBER_DEMON.maxHp,
      maxHp: UNIT_DEFINITIONS.EMBER_DEMON.maxHp,
      attack: UNIT_DEFINITIONS.EMBER_DEMON.attack,
      defense: UNIT_DEFINITIONS.EMBER_DEMON.defense,
      moveRange: UNIT_DEFINITIONS.EMBER_DEMON.moveRange,
      attackRange: UNIT_DEFINITIONS.EMBER_DEMON.attackRange,
      discoverRadius: UNIT_DEFINITIONS.EMBER_DEMON.discoverRadius,
      triggerRange: UNIT_DEFINITIONS.EMBER_DEMON.triggerRange,
      movementActions: 1,
    },
    tags: [UnitTag.LAVA],
    controllerMageId: null,
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    spellsCastThisTurn: 0,
    bloodlustAttackAvailable: false,
    pinnedUntilTurn: 0,
    xp: 0,
    level: 1,
    lastMovedTurn: state.turn,
    distractionDefPenalty: 0,
  };
  state.units[newId] = applySpawnActionFlags(spawnedUnit);
  state.grid[spawnPos.y][spawnPos.x].unitId = newId;
}

/**
 * Immediately removes a dead BRANDMARKED player unit and spawns a hostile Ember Demon.
 * Used during combat resolution (enemy attacks, building attacks) so that the fully
 * resolved state has the demon already placed — avoiding 0-HP zombie units surviving
 * in the resolved state and an incorrectly-timed transform animation.
 *
 * The demon is placed on the original tile if free, otherwise tries the four cardinal
 * adjacent tiles. If no free tile can be found, the demon is not spawned.
 */
export function completeBrandmarkTransformInPlace(
  state: Draft<GameState>,
  unitId: string,
  position: Position,
  blockedPositions: Position[] = [],
): void {
  const tile = state.grid[position.y]?.[position.x];
  if (tile && tile.unitId === unitId) tile.unitId = null;
  delete state.units[unitId];
  state.gameStats.unitsLost += 1;

  const spawnPos = findEmberDemonSpawnPos(state, position, blockedPositions);
  if (spawnPos) spawnEnemyEmberDemon(state, spawnPos);
}

export interface CombatResult {
  /** HP lost by the attacker (from counterattack) */
  attackerHpLost: number;
  /** HP lost by the defender */
  defenderHpLost: number;
}

// ============================================================================
// COMBATANT ABSTRACTION
// ============================================================================

/**
 * A combatant represents a unit or a building that can participate in combat.
 * This unifies the combat interface so both units and attacking buildings
 * can use the same combat formula.
 */
export interface Combatant {
  currentHp: number;
  maxHp: number;
  baseMaxHp: number;
  attack: number;
  defense: number;
  attackRange: number;
  positionX: number;
  positionY: number;
  faction: Faction;
  tags: UnitTag[];
}

/** Extracts combatant stats from a Unit. */
export function unitToCombatant(unit: Unit): Combatant {
  const baseMaxHp = (UNIT_DEFINITIONS[unit.type as keyof typeof UNIT_DEFINITIONS] as { maxHp: number } | undefined)?.maxHp ?? unit.stats.maxHp;
  return {
    currentHp: unit.stats.currentHp,
    maxHp: unit.stats.maxHp,
    baseMaxHp,
    attack: unit.stats.attack,
    defense: unit.stats.defense,
    attackRange: unit.stats.attackRange,
    positionX: unit.position.x,
    positionY: unit.position.y,
    faction: unit.faction,
    tags: unit.tags,
  };
}

/** Extracts combatant stats from a Building with combat stats. */
export function buildingToCombatant(building: Building): Combatant | null {
  if (!building.combatStats || !building.faction) return null;
  return {
    currentHp: building.hp,
    maxHp: building.maxHp,
    baseMaxHp: building.maxHp,
    attack: building.combatStats.attack,
    defense: building.combatStats.defense,
    attackRange: building.combatStats.attackRange,
    positionX: building.position.x,
    positionY: building.position.y,
    faction: building.faction,
    tags: building.tags,
  };
}

// ============================================================================
// PHALANX BONUS HELPERS
// ============================================================================

/**
 * Applies the RELOAD DEF penalty to an effective defense value.
 * Returns the penalised defense if the unit has the RELOAD tag and has already
 * attacked this turn; otherwise returns the value unchanged.
 */
export function isReloadPenaltyActive(unit: Unit, turn: number): boolean {
  return unit.tags.includes(UnitTag.RELOAD) && hasPerformedAttackThisTurn(unit, turn);
}

function applyReloadPenalty(unit: Unit, effectiveDefense: number, turn: number): number {
  if (isReloadPenaltyActive(unit, turn)) {
    return Math.floor(effectiveDefense * (1 - ABILITIES.RELOAD_DEF_PENALTY_PCT / 100));
  }
  return effectiveDefense;
}

/**
 * Returns the total PHALANX defense bonus for a unit.
 * Counts all adjacent friendly units (Chebyshev distance 1) that carry the PHALANX tag
 * and sums ABILITIES.PHALANX_DEFENSE_BONUS_PER_CARRIER for each.
 */
export function getPhalanxDefenseBonus(state: GameState | Draft<GameState>, unit: Unit): number {
  let bonus = 0;
  const { x, y } = unit.position;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
      const tile = state.grid[ny]?.[nx];
      if (!tile?.unitId) continue;
      const other = state.units[tile.unitId];
      if (!other) continue;
      if (other.faction !== unit.faction) continue;
      if (isUnitOnCorruptedTile(state, other.id)) continue;
      if (other.tags.includes(UnitTag.PHALANX)
        && !isUnitTagSuppressed(state, other, UnitTag.PHALANX)) {
        bonus += ABILITIES.PHALANX_DEFENSE_BONUS_PER_CARRIER;
      }
    }
  }
  return bonus;
}

/**
 * Returns the total PHALANX attack bonus for a unit that carries the PHALANX tag.
 * Counts all adjacent friendly units (Chebyshev distance 1) regardless of their tags
 * and returns count × the respective bonus per ally.
 * Returns 0 if the unit does not have PHALANX.
 */
export function getPhalanxAttackBonus(state: GameState | Draft<GameState>, unit: Unit): number {
  if (!unit.tags.includes(UnitTag.PHALANX)
    || isUnitTagSuppressed(state, unit, UnitTag.PHALANX)) return 0;
  let count = 0;
  const { x, y } = unit.position;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
      const tile = state.grid[ny]?.[nx];
      if (!tile?.unitId) continue;
      const other = state.units[tile.unitId];
      if (!other) continue;
      if (other.faction !== unit.faction) continue;
      if (isUnitOnCorruptedTile(state, other.id)) continue;
      count++;
    }
  }
  return count * ABILITIES.PHALANX_ATTACK_BONUS_PER_ALLY;
}

/**
 * Returns the total BATTERY attack bonus for a unit that carries the BATTERY tag.
 * Counts adjacent friendly units in the 8-neighbourhood and applies the per-unit
 * bonus up to the configured cap. The bonus is derived at attack time only and
 * is suppressed while the attacker stands on a CORRUPTED tile.
 */
export function getBatteryAttackBonus(state: GameState | Draft<GameState>, unit: Unit): number {
  if (!unit.tags.includes(UnitTag.BATTERY)
    || isUnitTagSuppressed(state, unit, UnitTag.BATTERY)) return 0;

  let adjacentFriendlyCount = 0;
  const { x, y } = unit.position;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
      const tile = state.grid[ny]?.[nx];
      if (!tile?.unitId) continue;
      const other = state.units[tile.unitId];
      if (!other) continue;
      if (other.faction !== unit.faction) continue;
      if (isUnitOnCorruptedTile(state, other.id)) continue;
      adjacentFriendlyCount++;
    }
  }

  return Math.min(adjacentFriendlyCount, ABILITIES.SIEGE_BATTERY_CAP)
    * ABILITIES.SIEGE_BATTERY_ATK_PER_ADJACENT;
}

/** Returns the Lance Charge attack bonus while the unit has not moved and is not corrupted. */
export function getLanceChargeAttackBonus(state: GameState | Draft<GameState>, unit: Unit): number {
  if (!unit.tags.includes(UnitTag.LANCE_CHARGE) || unit.hasMovedThisTurn) return 0;
  if (isUnitTagSuppressed(state, unit, UnitTag.LANCE_CHARGE)) return 0;
  return ABILITIES.LANCE_CHARGE_ATTACK_BONUS;
}

/** Returns whether an Assassin can currently attack any full-health target. */
export function hasAssassinDamageBonusTarget(state: GameState | Draft<GameState>, unit: Unit): boolean {
  if (!unit.tags.includes(UnitTag.ASSASSIN) || isUnitOnCorruptedTile(state, unit.id)) return false;

  for (const key of getAttackTargets(unit, state.units, state.buildings, state.grid, state)) {
    const [x, y] = key.split(',').map(Number);
    const tile = state.grid[y]?.[x];
    const targetUnit = tile?.unitId ? state.units[tile.unitId] : undefined;
    if (targetUnit && targetUnit.stats.currentHp === targetUnit.stats.maxHp) return true;
    const targetBuilding = tile?.buildingId ? state.buildings[tile.buildingId] : undefined;
    if (targetBuilding && targetBuilding.hp === targetBuilding.maxHp) return true;
  }

  return false;
}

/**
 * Returns the current RAGE attack bonus and raw adjacent-enemy count for a unit.
 * The suppression check intentionally delegates to `isUnitOnCorruptedTile` so
 * HUD and combat stay aligned with the same corruption semantics.
 */
export function getRageAttackContext(
  state: GameState | Draft<GameState>,
  unit: Unit,
): { rageBonus: number; rageAdjacentCount: number } {
  if (!unit.tags.includes(UnitTag.RAGE)) return { rageBonus: 0, rageAdjacentCount: 0 };
  if (isUnitTagSuppressed(state, unit, UnitTag.RAGE)) return { rageBonus: 0, rageAdjacentCount: 0 };

  let rageAdjacentCount = 0;
  for (const otherId of Object.keys(state.units)) {
    const other = state.units[otherId];
    if (!other || other.faction === unit.faction) continue;
    if (!isTileWithinEdgeCircleRange(unit.position.x, unit.position.y, other.position.x, other.position.y, 1)) continue;
    rageAdjacentCount++;
  }

  return {
    rageBonus: Math.min(rageAdjacentCount, ABILITIES.RAGE_MAX_ADJACENT_COUNT) * ABILITIES.RAGE_ATK_PER_ADJACENT,
    rageAdjacentCount,
  };
}

/**
 * Returns the multiplicative BERSERK attack modifier for a unit.
 * Activates once HP first drops strictly below the configured threshold and
 * then stays active for that unit.
 */
export function isBerserkActive(unit: Pick<Unit, 'tags' | 'berserkActivated' | 'stats'>): boolean {
  if (!unit.tags.includes(UnitTag.BERSERK)) return false;
  if (unit.berserkActivated === true) return true;
  if (unit.stats.maxHp <= 0) return false;
  return (unit.stats.currentHp / unit.stats.maxHp) < (ABILITIES.BERSERK_HP_THRESHOLD_PCT / 100);
}

export function updateBerserkLatch(unit: Unit): void {
  if (!unit.tags.includes(UnitTag.BERSERK)) return;
  if (unit.berserkActivated === true) return;
  if (unit.stats.maxHp <= 0) return;
  if ((unit.stats.currentHp / unit.stats.maxHp) < (ABILITIES.BERSERK_HP_THRESHOLD_PCT / 100)) {
    unit.berserkActivated = true;
  }
}

export function getBerserkAttackMultiplier(unit: Unit): number {
  return isBerserkActive(unit) ? (1 + ABILITIES.BERSERK_ATTACK_PCT / 100) : 1;
}

/**
 * Mirrors the combat-time BERSERK multiplier as a flat HUD bonus.
 *
 * The HUD passes the already-displayed standing attack total before BERSERK:
 * base/applied ATK plus the contextual attack layers the panel already shows
 * (currently PHALANX, RAGE, and BATTERY). This intentionally excludes
 * action-specific transient attack states that are not displayed as standing
 * stat modifiers (for example BLOODLUST's second-strike halving).
 */
export function getBerserkDisplayBonus(
  unit: Pick<Unit, 'tags' | 'berserkActivated' | 'stats'>,
  effectiveAttackBeforeBerserk: number,
): number {
  if (!isBerserkActive(unit)) return 0;
  return Math.round(effectiveAttackBeforeBerserk * ABILITIES.BERSERK_ATTACK_PCT / 100);
}

/** Returns whether a conditional tag's live activation condition is currently met. */
export function isTagConditionActive(
  state: GameState | Draft<GameState>,
  unit: Unit,
  tag: UnitTag,
): boolean {
  switch (tag) {
    case UnitTag.BERSERK:
      return isBerserkActive(unit);
    case UnitTag.RAGE:
      return getRageAttackContext(state, unit).rageBonus > 0;
    case UnitTag.LANCE_CHARGE:
      return getLanceChargeAttackBonus(state, unit) > 0;
    case UnitTag.ASSASSIN:
      return hasAssassinDamageBonusTarget(state, unit);
    case UnitTag.BLOODLUST:
      return unit.bloodlustAttackAvailable;
    case UnitTag.RESONANCE:
      return unit.type === UnitType.CRYSTAL_KHYRON && !!unit.resonanceActive;
    case UnitTag.PREP:
      return unit.faction === Faction.PLAYER
        && unit.hasMovedThisTurn
        && unit.lastMovedTurn === state.turn
        && !unit.hasAttackedThisTurn;
    case UnitTag.BATTERY:
      return getBatteryAttackBonus(state, unit) > 0;
    case UnitTag.PHALANX:
      return getPhalanxAttackBonus(state, unit) > 0;
    case UnitTag.HIT_AND_RUN:
      return hasOpenPostAttackMove(unit, state);
    default:
      return false;
  }
}

// ============================================================================
// COMBAT CALCULATIONS
// ============================================================================

/**
 * Calculates the combat result between an attacker and defender.
 * Uses Polytopia-style combat formula:
 * - Effective attack = attack × (0.5 + 0.5 × (currentHp / maxHp))
 * - Effective defense = defense × (0.5 + 0.5 × (currentHp / maxHp))
 * - Damage to defender = effectiveAttack × (effectiveAttack / (effectiveAttack + effectiveDefense))
 * - Counter-damage to attacker = effectiveDefense × (effectiveDefense / (effectiveDefense + effectiveAttack))
 *
 * @param attacker - The attacking unit
 * @param defender - The defending unit
 * @returns Combat result with HP lost by both units
 */
export function canUnitRetaliate(
  defender: Unit,
  attackerPosition: Position,
  effectiveDefense = defender.stats.defense,
  incomingDamage = 0,
): boolean {
  return effectiveDefense > 0 && !getUnitDamageOutcome(defender, incomingDamage).died && isTileWithinEdgeCircleRange(
    defender.position.x, defender.position.y,
    attackerPosition.x, attackerPosition.y,
    Math.max(1, defender.stats.attackRange),
  );
}

export function calculateCombat(attacker: Unit, defender: Unit, state?: GameState | Draft<GameState>): CombatResult {
  const attackerCombatant = unitToCombatant(attacker);
  const defenderCombatant = unitToCombatant(defender);
  const attackerOnCorrupted = !!state && isUnitOnCorruptedTile(state, attacker.id);
  if (state) {
    if (isHoldGroundActive(state, defender)) {
      defenderCombatant.defense += ABILITIES.HOLD_GROUND_DEFENSE_BONUS;
    }
    attackerCombatant.attack += getLanceChargeAttackBonus(state, attacker);
  }
  if (attackerOnCorrupted) {
    attackerCombatant.tags = attackerCombatant.tags.filter(tag => tag !== UnitTag.ASSASSIN);
  }
  if (attacker.bloodlustAttackAvailable) {
    attackerCombatant.attack = Math.floor(attackerCombatant.attack / 2);
  }
  if (state) {
    attackerCombatant.attack += getPhalanxAttackBonus(state, attacker);
    defenderCombatant.defense += getPhalanxDefenseBonus(state, defender);
    defenderCombatant.defense = Math.max(0, defenderCombatant.defense - getGravestoneDefensePenalty(state, defender));
    if (attacker.tags.includes(UnitTag.RAGE) && !isUnitTagSuppressed(state, attacker, UnitTag.RAGE)) {
      attackerCombatant.attack += getRageAttackContext(state, attacker).rageBonus;
    }
    attackerCombatant.attack += getBatteryAttackBonus(state, attacker);
    attackerCombatant.attack *= getBerserkAttackMultiplier(attacker);
    if (attacker.tags.includes(UnitTag.PUNCTURE) && !isUnitTagSuppressed(state, attacker, UnitTag.PUNCTURE)) {
      defenderCombatant.defense = Math.max(0, defender.stats.defense - getGravestoneDefensePenalty(state, defender));
    }
    defenderCombatant.defense = applyReloadPenalty(defender, defenderCombatant.defense, state.turn);
  }
  const result = calculateCombatFromStats(attackerCombatant, defenderCombatant);
  if (state && attacker.tags.includes(UnitTag.PIERCE) && !isUnitTagSuppressed(state, attacker, UnitTag.PIERCE)) {
    result.defenderHpLost = Math.floor(result.defenderHpLost * ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER);
  }
  if (state && defender.tags.includes(UnitTag.BLOCK) && !isUnitTagSuppressed(state, defender, UnitTag.BLOCK) && attacker.stats.attackRange === 1) {
    result.defenderHpLost = Math.floor(result.defenderHpLost * ABILITIES.BLOCK_MELEE_DAMAGE_MULTIPLIER);
  }
  if (state && defender.tags.includes(UnitTag.IRONBLOOD) && !isUnitTagSuppressed(state, defender, UnitTag.IRONBLOOD) && attacker.tags.includes(UnitTag.SUMMONED)) {
    result.defenderHpLost = Math.floor(result.defenderHpLost * ABILITIES.IRONBLOOD_SUMMONED_DAMAGE_MULTIPLIER);
  }
  if (state && attacker.type === UnitType.GRIMBEAK && defender.tags.includes(UnitTag.SUMMONED)) {
    result.defenderHpLost = Math.floor(result.defenderHpLost * ABILITIES.GRIMBEAK_SUMMONED_DAMAGE_MULTIPLIER);
  }
  if (state && defender.tags.includes(UnitTag.FLYING) && attacker.tags.includes(UnitTag.RANGED) && !attacker.tags.includes(UnitTag.FLYING)) {
    result.defenderHpLost = Math.round(result.defenderHpLost * ABILITIES.FLYING_RANGED_DAMAGE_TAKEN_MULTIPLIER);
  }
  if (
    !canUnitRetaliate(defender, attacker.position, defenderCombatant.defense, result.defenderHpLost) ||
    attacker.bloodlustAttackAvailable ||
    attacker.tags.includes(UnitTag.NUMB) ||
    (attacker.tags.includes(UnitTag.COVER) && defender.stats.attackRange > 1) ||
    (attacker.tags.includes(UnitTag.ASSASSIN) && !attackerOnCorrupted && defender.stats.currentHp === defender.stats.maxHp)
  ) {
    result.attackerHpLost = 0;
  }
  return result;
}

/** Projects the primary hit and any retaliation from a combat building. */
export function calculateBuildingCombat(
  attacker: Unit,
  building: Building,
  state: GameState | Draft<GameState>,
): CombatResult | null {
  const buildingCombatant = buildingToCombatant(building);
  if (!buildingCombatant) return null;

  const attackerCombatant = unitToCombatant(attacker);
  const attackerOnCorrupted = isUnitOnCorruptedTile(state, attacker.id);
  if (attackerOnCorrupted) {
    attackerCombatant.tags = attackerCombatant.tags.filter(tag => tag !== UnitTag.ASSASSIN);
  }
  attackerCombatant.attack += getPhalanxAttackBonus(state, attacker);
  attackerCombatant.attack += getLanceChargeAttackBonus(state, attacker);
  if (attacker.tags.includes(UnitTag.RAGE) && !isUnitTagSuppressed(state, attacker, UnitTag.RAGE)) {
    attackerCombatant.attack += getRageAttackContext(state, attacker).rageBonus;
  }
  attackerCombatant.attack += getBatteryAttackBonus(state, attacker);
  attackerCombatant.attack *= getBerserkAttackMultiplier(attacker);

  const result = calculateCombatFromStats(attackerCombatant, buildingCombatant);
  if (
    attacker.type === UnitType.ARCHER &&
    building.faction === Faction.ENEMY &&
    isSpecialistEffectActive(state, 'ARCHER_VS_STRUCTURE')
  ) {
    result.defenderHpLost = Math.round(result.defenderHpLost * (1 + ABILITIES.ARCHER_STRUCTURE_DMG_PCT / 100));
  }
  if (attacker.tags.includes(UnitTag.PIERCE) && !isUnitTagSuppressed(state, attacker, UnitTag.PIERCE)) {
    result.defenderHpLost = Math.floor(result.defenderHpLost * ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER);
  }

  if (
    building.hp <= result.defenderHpLost ||
    !isTileWithinEdgeCircleRange(building.position.x, building.position.y, attacker.position.x, attacker.position.y, buildingCombatant.attackRange) ||
    (attacker.tags.includes(UnitTag.ASSASSIN) && !attackerOnCorrupted && building.hp === building.maxHp) ||
    attacker.bloodlustAttackAvailable ||
    attacker.tags.includes(UnitTag.NUMB) ||
    (attacker.tags.includes(UnitTag.COVER) && buildingCombatant.attackRange > 1)
  ) {
    result.attackerHpLost = 0;
  }
  return result;
}

/**
 * General combat calculation using Combatant stats (works for both units and buildings).
 */
export function calculateCombatFromStats(attacker: Combatant, defender: Combatant): CombatResult {
  // Calculate effective attack based on attacker's current HP ratio (vs base level-1 maxHp)
  const attackerBaseHp = attacker.baseMaxHp > 0 ? attacker.baseMaxHp : attacker.maxHp;
  const attackerHpRatio = attacker.currentHp / attackerBaseHp;
  const effectiveAttack = attacker.attack * (0.5 + 0.5 * attackerHpRatio);

  // Calculate effective defense based on defender's current HP ratio (vs base level-1 maxHp)
  const defenderBaseHp = defender.baseMaxHp > 0 ? defender.baseMaxHp : defender.maxHp;
  const defenderHpRatio = defender.currentHp / defenderBaseHp;
  const effectiveDefense =
    defender.defense * (0.5 + 0.5 * defenderHpRatio);

  // Calculate damage dealt to defender
  const totalPower = effectiveAttack + effectiveDefense;
  let damageToDefender =
    attacker.attack * (effectiveAttack / totalPower);

  // ASSASSIN: multiply final damage when attacking a full-HP target.
  // The multiplier is applied to the finished damage value so it reliably
  // delivers ASSASSIN_DAMAGE_MULTIPLIER × the normal output, regardless of
  // the ratio-based combat formula.
  if (attacker.tags.includes(UnitTag.ASSASSIN) && defender.currentHp === defender.maxHp) {
    damageToDefender *= ABILITIES.ASSASSIN_DAMAGE_MULTIPLIER;
  }

  // Calculate counter-damage dealt to attacker
  const counterDamageToAttacker =
    defender.defense * (effectiveDefense / totalPower);

  return {
    attackerHpLost: Math.round(counterDamageToAttacker),
    defenderHpLost: Math.round(damageToDefender),
  };
}

/** Calculates ranged spell damage using the combat formula and defender bonuses. */
export function calculateCrystalLightningDamage(
  state: GameState | Draft<GameState>,
  defender: Unit,
  attackPower: number,
): number {
  const attacker: Combatant = {
    currentHp: 1,
    maxHp: 1,
    baseMaxHp: 1,
    attack: attackPower,
    defense: 0,
    attackRange: 2,
    positionX: defender.position.x,
    positionY: defender.position.y,
    faction: Faction.PLAYER,
    tags: [UnitTag.RANGED],
  };
  const defenderCombatant = unitToCombatant(defender);
  defenderCombatant.defense += getPhalanxDefenseBonus(state, defender);
  defenderCombatant.defense = Math.max(0, defenderCombatant.defense - getGravestoneDefensePenalty(state, defender));
  defenderCombatant.defense = applyReloadPenalty(defender, defenderCombatant.defense, state.turn);

  const damage = calculateCombatFromStats(attacker, defenderCombatant).defenderHpLost;
  if (defender.tags.includes(UnitTag.FLYING)) {
    return Math.round(damage * ABILITIES.FLYING_RANGED_DAMAGE_TAKEN_MULTIPLIER);
  }
  return damage;
}

// ============================================================================
// ATTACK RESOLUTION
// ============================================================================

/**
 * Returns true if a BLOODLUST unit at (fromX, fromY) can reach any valid
 * attack target (hostile unit or hostile combat-capable building) within
 * `range` tiles. Used to detect a dangling bloodlust charge when no targets
 * are reachable so the charge can be cleared immediately.
 *
 * Underground tunnel units (DIGGING_IN / UNDERGROUND / EMERGING) are skipped
 * because they cannot be targeted directly.
 */
function anyBloodlustTargetExists(
  state: GameState | Draft<GameState>,
  attacker: Unit,
  discoveryPosition: Position,
  range: number,
): boolean {
  const newlyDiscoverable = new Set(
    getTilesWithinEdgeCircleRange(
      discoveryPosition.x,
      discoveryPosition.y,
      attacker.stats.discoverRadius,
      MAP.GRID_WIDTH,
      MAP.GRID_HEIGHT,
    ).map(({ x, y }) => `${x},${y}`),
  );
  const projectedGrid = state.grid.map((row, y) => row.map((tile, x) =>
    !tile.isRevealed && newlyDiscoverable.has(`${x},${y}`)
      ? { ...tile, isRevealed: true }
      : tile));
  const projectedAttacker = {
    ...attacker,
    position: { ...discoveryPosition },
  };
  return getAttackTargets(
    projectedAttacker,
    state.units,
    state.buildings,
    projectedGrid,
    state,
    range,
  ).size > 0;
}

/**
 * Applies KNOCKBACK displacement to the defender after a KNOCKBACK-tagged
 * attacker's normal attack.  Called from `resolveAttack` when the defender
 * survives the primary hit.
 *
 * Push rules (attacker→defender direction, 1 tile):
 *  - Off-map / occupied unit / non-walkable building → stay (no move)
 *  - LAVA                                            → all die (FLYING included)
 *  - CANYON (non-FLYING, no bridge)                  → dies
 *  - WATER (non-FLYING, or enemy on any water)       → drowns
 *  - FROZEN (non-FLYING)                             → lands there, then ice-slides (resolveSlide)
 *  - Any other passable tile                         → unit moves there
 *
 * Kill credit goes to the attacker when displacement kills the defender.
 */
function resolveKnockback(
  state: Draft<GameState>,
  attackerId: string,
  defenderId: string,
  deathEffects: Unit[],
  creditedKillIds: Set<string>,
  outEvents?: GameEvent[],
  // Pre-captured attacker state: the attacker may be deleted by a counter-kill
  // before this function runs, so we accept its last-known position and faction.
  attackerPositionOverride?: { x: number; y: number },
  attackerFactionOverride?: Faction,
  killHealPositionOverride?: { x: number; y: number },
): void {
  const attacker = state.units[attackerId];
  const defender = state.units[defenderId];
  if (!defender) return;
  const victimTags = [...defender.tags];
  const victimHpBeforeHit = defender.stats.currentHp;

  // Use live attacker data when available; fall back to pre-captured values.
  const attackerPos = attacker?.position ?? attackerPositionOverride;
  const attackerFaction = attacker?.faction ?? attackerFactionOverride;
  if (!attackerPos || attackerFaction === undefined) return;

  const rawDx = defender.position.x - attackerPos.x;
  const rawDy = defender.position.y - attackerPos.y;
  // Same-tile attacks have no direction and are not valid displacement inputs.
  if (rawDx === 0 && rawDy === 0) return;

  const dx = Math.sign(rawDx);
  const dy = Math.sign(rawDy);
  const fromPosition = { x: defender.position.x, y: defender.position.y };
  const destX = fromPosition.x + dx;
  const destY = fromPosition.y + dy;

  // ── Off-map → blocked ──────────────────────────────────────────────────────
  if (destX < 0 || destX >= MAP.GRID_WIDTH || destY < 0 || destY >= MAP.GRID_HEIGHT) return;

  const destTile = state.grid[destY]?.[destX];
  if (!destTile) return;

  // ── Occupied by another unit → blocked ────────────────────────────────────
  if (destTile.unitId !== null) return;

  // ── Non-walkable building → blocked ───────────────────────────────────────
  // Resource buildings (MINE, WOODCUTTER, etc.) and neutral Watchtowers do NOT block.
  if (destTile.buildingId !== null) {
    const bld = state.buildings[destTile.buildingId];
    if (bld?.combatStats !== null) {
      const isNeutralWatchtower =
        bld?.type === BuildingType.WATCHTOWER && bld?.faction === null;
      if (!isNeutralWatchtower) return;
    }
  }

  const isFlying = defender.tags.includes(UnitTag.FLYING);
  const defenderFaction = defender.faction;
  const fromTile = state.grid[fromPosition.y][fromPosition.x];

  // ── LAVA → unit dies (FLYING included) ────────────────────────────────────
  if (destTile.isLava) {
    if (fromTile.unitId === defenderId) fromTile.unitId = null;
    if (defenderFaction === Faction.ENEMY) state.ember += 1;
    else state.gameStats.unitsLost += 1;
    if (attackerFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY)
      state.gameStats.unitsKilled += 1;
    recordKhyronKill(state, attackerId, defenderFaction, victimTags, defender.stats.attackRange);
    grantXp(state, attackerId, XP.KILL_UNIT, true);
    delete state.units[defenderId];
    outEvents?.push({
      type: 'UNIT_KNOCKBACK',
      unitId: defenderId,
      fromPosition,
      toPosition: { x: destX, y: destY },
      isEnemy: defenderFaction === Faction.ENEMY,
      faction: defenderFaction,
    });
    outEvents?.push({
      type: 'UNIT_DEATH',
      unitId: defenderId,
      position: { x: destX, y: destY },
      faction: defenderFaction,
    });
    applyGhoulKillHeal(state, attackerId, victimHpBeforeHit, outEvents, killHealPositionOverride);
    creditedKillIds.add(attackerId);
    deathEffects.push(defender);
    return;
  }

  // ── CANYON → non-FLYING dies (bridge catches the unit) ────────────────────
  if (destTile.terrainType === TileType.CANYON && !isFlying) {
    if (!getBridgeAt(state, destX, destY)) {
      if (fromTile.unitId === defenderId) fromTile.unitId = null;
      if (defenderFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
      else if (attackerFaction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
      recordKhyronKill(state, attackerId, defenderFaction, victimTags, defender.stats.attackRange);
      grantXp(state, attackerId, XP.KILL_UNIT, true);
      delete state.units[defenderId];
      outEvents?.push({
        type: 'UNIT_KNOCKBACK',
        unitId: defenderId,
        fromPosition,
        toPosition: { x: destX, y: destY },
        isEnemy: defenderFaction === Faction.ENEMY,
        faction: defenderFaction,
      });
      outEvents?.push({
        type: 'UNIT_DEATH',
        unitId: defenderId,
        position: { x: destX, y: destY },
        faction: defenderFaction,
      });
      applyGhoulKillHeal(state, attackerId, victimHpBeforeHit, outEvents, killHealPositionOverride);
      creditedKillIds.add(attackerId);
      deathEffects.push(defender);
      return;
    }
    // Has bridge → fall through to normal knockback below.
  }

  // ── WATER → non-FLYING drowns (enemies drown on frozen water too) ─────────
  if (
    destTile.terrainType === TileType.WATER &&
    (destTile.status !== TileStatus.FROZEN || defenderFaction === Faction.ENEMY) &&
    !isFlying
  ) {
    if (fromTile.unitId === defenderId) fromTile.unitId = null;
    if (defenderFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
    else if (attackerFaction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
    recordKhyronKill(state, attackerId, defenderFaction, victimTags, defender.stats.attackRange);
    grantXp(state, attackerId, XP.KILL_UNIT, true);
    delete state.units[defenderId];
    outEvents?.push({
      type: 'UNIT_KNOCKBACK',
      unitId: defenderId,
      fromPosition,
      toPosition: { x: destX, y: destY },
      isEnemy: defenderFaction === Faction.ENEMY,
      faction: defenderFaction,
    });
    outEvents?.push({
      type: 'UNIT_DEATH',
      unitId: defenderId,
      position: { x: destX, y: destY },
      faction: defenderFaction,
    });
    applyGhoulKillHeal(state, attackerId, victimHpBeforeHit, outEvents, killHealPositionOverride);
    creditedKillIds.add(attackerId);
    deathEffects.push(defender);
    return;
  }

  // ── Normal knockback: move unit one tile ───────────────────────────────────
  if (fromTile.unitId === defenderId) fromTile.unitId = null;
  destTile.unitId = defenderId;
  defender.position.x = destX;
  defender.position.y = destY;
  const teleported = resolvePortalEntry(state, defenderId, { x: destX, y: destY }, outEvents);

  // FROZEN destination + non-FLYING → ice-slide (same axis, one more tile).
  // resolveSlide may move the unit further, keep it on the frozen tile, or kill it.
  if (!teleported && destTile.status === TileStatus.FROZEN && !isFlying) {
    // Pre-compute slide destination so we can emit correct events if the slide kills.
    const slideDest = { x: destX + dx, y: destY + dy };
    resolveSlide(state, defenderId, dx, dy, outEvents);

    const unitAfterSlide = state.units[defenderId];
    if (!unitAfterSlide) {
      // The ice-slide killed the unit.
      // resolveSlide already updated unitsLost / ember; add kill credit here.
      if (attackerFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY)
        state.gameStats.unitsKilled += 1;
      recordKhyronKill(state, attackerId, defenderFaction, victimTags, defender.stats.attackRange);
      grantXp(state, attackerId, XP.KILL_UNIT, true);
      const slidedInBounds =
        slideDest.x >= 0 && slideDest.x < MAP.GRID_WIDTH &&
        slideDest.y >= 0 && slideDest.y < MAP.GRID_HEIGHT;
      const deathPos = slidedInBounds ? slideDest : { x: destX, y: destY };
      outEvents?.push({
        type: 'UNIT_KNOCKBACK',
        unitId: defenderId,
        fromPosition,
        toPosition: deathPos,
        isEnemy: defenderFaction === Faction.ENEMY,
        faction: defenderFaction,
      });
      outEvents?.push({
        type: 'UNIT_DEATH',
        unitId: defenderId,
        position: deathPos,
        faction: defenderFaction,
      });
      applyGhoulKillHeal(state, attackerId, victimHpBeforeHit, outEvents, killHealPositionOverride);
      creditedKillIds.add(attackerId);
      deathEffects.push(defender);
      return;
    }
    // Slide moved or kept the unit; emit knockback to its final position.
    outEvents?.push({
      type: 'UNIT_KNOCKBACK',
      unitId: defenderId,
      fromPosition,
      toPosition: { x: unitAfterSlide.position.x, y: unitAfterSlide.position.y },
      isEnemy: defenderFaction === Faction.ENEMY,
      faction: defenderFaction,
    });
    return;
  }

  // Non-FROZEN destination — emit knockback to the one-tile destination.
  outEvents?.push({
    type: 'UNIT_KNOCKBACK',
    unitId: defenderId,
    fromPosition,
    toPosition: { ...defender.position },
    isEnemy: defenderFaction === Faction.ENEMY,
    faction: defenderFaction,
  });
}

/** Removes residual combat deaths before deferred assimilation bookkeeping. */
function removeUnresolvedCombatDeaths(
  state: Draft<GameState>,
  preexistingDeadIds: Set<string>,
  sourceFaction: Faction | undefined,
  outEvents?: GameEvent[],
): void {
  for (;;) {
    const deceased = Object.values(state.units).find((unit) =>
      unit.stats.currentHp <= 0
      && !state.pendingBrandmarkTransforms.some((pending) => pending.unitId === unit.id),
    );
    if (!deceased) break;
    const position = { ...deceased.position };
    const tile = state.grid[position.y]?.[position.x];
    if (tile?.unitId === deceased.id) tile.unitId = null;
    delete state.units[deceased.id];
    if (deceased.faction === Faction.PLAYER) {
      state.gameStats.unitsLost += 1;
    } else if (sourceFaction === Faction.PLAYER && !preexistingDeadIds.has(deceased.id)) {
      state.gameStats.unitsKilled += 1;
    }
    tryLeaveGravestone(state, deceased, position);
    if (deceased.type === UnitType.CAVE_MONSTER) {
      state.activeCaveEncounters = state.activeCaveEncounters.filter(
        (encounter) => encounter.monsterId !== deceased.id,
      );
    }
    outEvents?.push({
      type: 'UNIT_DEATH',
      unitId: deceased.id,
      position,
      faction: deceased.faction,
    });
    if (deceased.type === UnitType.CAVE_MONSTER) {
      outEvents?.push({ type: 'CAVE_MONSTER_KILLED', monsterId: deceased.id });
    }
    resolveInfestedDeath(state, deceased, outEvents);
  }
}

/**
 * Resolves a unit-vs-unit attack. Any Resonant Assimilation earned during the
 * attack (Crystal Khyron) is applied only after the whole attack has resolved.
 */
export function resolveAttack(
  state: Draft<GameState>,
  attackerId: string,
  defenderId: string,
  suppressFloaters?: boolean,
  outEvents?: GameEvent[],
): UnitAttackResult | undefined {
  const attacker = state.units[attackerId];
  if (
    state.phase === GamePhase.PLAYER_TURN
    && attacker?.faction === Faction.PLAYER
    && !isRecruitmentActionAllowed(attacker, 'attack')
  ) return undefined;
  const sourceFaction = state.units[attackerId]?.faction;
  const preexistingDeadIds = new Set(
    Object.values(state.units).filter((unit) => unit.stats.currentHp <= 0).map((unit) => unit.id),
  );
  const damage = resolveAttackInner(state, attackerId, defenderId, suppressFloaters, outEvents);
  removeUnresolvedCombatDeaths(state, preexistingDeadIds, sourceFaction, outEvents);
  applyPendingAssimilations(state);
  cleanupPortals(state, outEvents);
  return damage;
}

function resolveAttackInner(
  state: Draft<GameState>,
  attackerId: string,
  defenderId: string,
  suppressFloaters?: boolean,
  outEvents?: GameEvent[],
): UnitAttackResult | undefined {
  // Action availability rules live in unitActions.ts -> canUnitAttack.
  const attacker = state.units[attackerId];
  const defender = state.units[defenderId];

  // Validate units exist
  if (!attacker || !defender) {
    return undefined;
  }
  attacker.lastAttackTurn = state.turn;

  // Capture factions before mutations
  const attackerFaction = attacker.faction;
  const defenderFaction = defender.faction;

  // Capture positions before they are potentially mutated by melee-advance or unit removal
  const attackerPosition = { x: attacker.position.x, y: attacker.position.y };
  const defenderPosition = { x: defender.position.x, y: defender.position.y };

  // Calculate combat result (with HOLD_GROUND defense bonus if applicable)
  const attackerCombatant = unitToCombatant(attacker);
  const defenderCombatant = unitToCombatant(defender);

  // Compute once: whether the attacker is standing on a CORRUPTED tile.
  // Used to suppress specific tag effects below (see §5.1).
  const attackerOnCorrupted = isUnitOnCorruptedTile(state, attackerId);
  // Capture KNOCKBACK flag before any mutations (attacker may be deleted by counter-kill).
  const attackerHasKnockback = attacker.tags.includes(UnitTag.KNOCKBACK);

  if (isHoldGroundActive(state, defender)) {
    defenderCombatant.defense += ABILITIES.HOLD_GROUND_DEFENSE_BONUS;
  }

  // LANCE_CHARGE: attacker gains attack bonus when it has not yet moved this turn.
  // Suppressed on CORRUPTED tile.
  const lanceChargeBonus = getLanceChargeAttackBonus(state, attacker);
  if (lanceChargeBonus > 0) {
    attackerCombatant.attack += lanceChargeBonus;
  }

  // ASSASSIN: bonus damage vs. full-HP targets is suppressed on CORRUPTED tile.
  // Strip the tag from the combatant so `calculateCombatFromStats` does not apply the multiplier.
  if (attackerOnCorrupted) {
    attackerCombatant.tags = attackerCombatant.tags.filter(t => t !== UnitTag.ASSASSIN);
  }

  // BLOODLUST: second attack uses half the normal attack value and deals no retaliation.
  // Applied before PHALANX bonuses intentionally — PHALANX bonus is added to the
  // already-halved value, keeping the second attack weaker than full PHALANX output.
  const isBloodlustAttack = !!attacker.bloodlustAttackAvailable;
  if (isBloodlustAttack) {
    attackerCombatant.attack = Math.floor(attackerCombatant.attack / 2);
  }

  // PHALANX: attacker gains attack bonus, defender gains defense bonus
  attackerCombatant.attack += getPhalanxAttackBonus(state, attacker);
  defenderCombatant.defense += getPhalanxDefenseBonus(state, defender);
  const defenseBeforeCurse = defenderCombatant.defense;
  defenderCombatant.defense = Math.max(0, defenderCombatant.defense - getGravestoneDefensePenalty(state, defender));

  // RAGE: attacker gains +ATK per adjacent enemy unit, capped at ABILITIES.RAGE_MAX_ADJACENT_COUNT.
  // Suppressed on CORRUPTED tile.
  if (attacker.tags.includes(UnitTag.RAGE) && !isUnitTagSuppressed(state, attacker, UnitTag.RAGE)) {
    attackerCombatant.attack += getRageAttackContext(state, attacker).rageBonus;
  }

  attackerCombatant.attack += getBatteryAttackBonus(state, attacker);
  attackerCombatant.attack *= getBerserkAttackMultiplier(attacker);

  // PUNCTURE: bypass all defensive bonuses — reset defender's effective defense to
  // the raw base stat, ignoring PHALANX, HOLD_GROUND, and any other bonuses added above.
  // Suppressed on CORRUPTED tile.
  if (attacker.tags.includes(UnitTag.PUNCTURE) && !isUnitTagSuppressed(state, attacker, UnitTag.PUNCTURE)) {
    const bonusPresent = defenseBeforeCurse > defender.stats.defense;
    defenderCombatant.defense = Math.max(0, defender.stats.defense - getGravestoneDefensePenalty(state, defender));
    if (bonusPresent) {
      outEvents?.push({
        type: 'DEFENSE_BONUS_IGNORED',
        attackerId: attacker.id,
        defenderId: defender.id,
        defenderPosition: { x: defender.position.x, y: defender.position.y },
      });
    }
  }

  // RELOAD: a unit that has already fired this turn defends at reduced DEF until its next turn.
  defenderCombatant.defense = applyReloadPenalty(defender, defenderCombatant.defense, state.turn);

  const combatResult = calculateCombatFromStats(attackerCombatant, defenderCombatant);

  // ASSASSIN: no retaliation damage when ability is activated (defender at full HP).
  // The ability is already suppressed on CORRUPTED tile (tag stripped from combatant above).
  if (attacker.tags.includes(UnitTag.ASSASSIN) && !attackerOnCorrupted && defender.stats.currentHp === defender.stats.maxHp) {
    combatResult.attackerHpLost = 0;
  }

  // COVER: attacker never suffers counter-damage from ranged defenders (attackRange > 1)
  if (attacker.tags.includes(UnitTag.COVER) && defender.stats.attackRange > 1) {
    combatResult.attackerHpLost = 0;
  }

  if (attacker.tags.includes(UnitTag.NUMB)) {
    combatResult.attackerHpLost = 0;
  }

  // BLOODLUST second attack: never triggers retaliation
  if (isBloodlustAttack) {
    combatResult.attackerHpLost = 0;
  }

  // PIERCE: store full (pre-multiplier) primary damage for the rear-unit hit, then
  // reduce damage to the primary defender by ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER.
  // Suppressed on CORRUPTED tile.
  const fullPrimaryDamage = combatResult.defenderHpLost;
  if (attacker.tags.includes(UnitTag.PIERCE) && !isUnitTagSuppressed(state, attacker, UnitTag.PIERCE)) {
    combatResult.defenderHpLost = Math.floor(combatResult.defenderHpLost * ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER);
  }

  // BLOCK: defender takes halved damage from melee attackers (attackRange === 1).
  // NOT suppressed on corrupted tiles — defensive self-property.
  if (defender.tags.includes(UnitTag.BLOCK) && !isUnitTagSuppressed(state, defender, UnitTag.BLOCK) && attacker.stats.attackRange === 1) {
    combatResult.defenderHpLost = Math.floor(combatResult.defenderHpLost * ABILITIES.BLOCK_MELEE_DAMAGE_MULTIPLIER);
  }

  // IRONBLOOD: defender takes reduced damage from SUMMONED attackers.
  // NOT suppressed on corrupted tiles — defensive self-property.
  if (defender.tags.includes(UnitTag.IRONBLOOD) && !isUnitTagSuppressed(state, defender, UnitTag.IRONBLOOD) && attacker.tags.includes(UnitTag.SUMMONED)) {
    combatResult.defenderHpLost = Math.floor(combatResult.defenderHpLost * ABILITIES.IRONBLOOD_SUMMONED_DAMAGE_MULTIPLIER);
  }

  // GRIMBEAK: deals bonus damage to SUMMONED defenders.
  if (attacker.type === UnitType.GRIMBEAK && defender.tags.includes(UnitTag.SUMMONED)) {
    combatResult.defenderHpLost = Math.floor(combatResult.defenderHpLost * ABILITIES.GRIMBEAK_SUMMONED_DAMAGE_MULTIPLIER);
  }

  // FLYING: flying defenders take extra damage from non-flying RANGED attackers.
  // NOT suppressed on corrupted tiles — defensive property of the flyer.
  if (
    defender.tags.includes(UnitTag.FLYING) &&
    attacker.tags.includes(UnitTag.RANGED) &&
    !attacker.tags.includes(UnitTag.FLYING)
  ) {
    combatResult.defenderHpLost = Math.round(combatResult.defenderHpLost * ABILITIES.FLYING_RANGED_DAMAGE_TAKEN_MULTIPLIER);
  }

  // Apply damage to defender
  const defenderHpBeforeHit = defender.stats.currentHp;
  const attackerHpBeforeHit = attacker.stats.currentHp;
  const defenderDamageOutcome = getUnitDamageOutcome(defender, combatResult.defenderHpLost);
  const defenderDead = defenderDamageOutcome.died;

  // Defenders can retaliate at melee range even when they cannot initiate attacks.
  const defenderCanCounterAttack = canUnitRetaliate(defender, attacker.position, defenderCombatant.defense, combatResult.defenderHpLost);
  const attackerTakesCounterDamage = !defenderDead && defenderCanCounterAttack;
  const attackerDamageOutcome = attackerTakesCounterDamage
    ? getUnitDamageOutcome(attacker, combatResult.attackerHpLost)
    : getUnitDamageOutcome(attacker, 0);
  const attackerDead = attackerDamageOutcome.died;
  const attackerWillAdvanceToDefenderTile =
    defenderDead &&
    !attackerDead &&
    !(attackerFaction === Faction.ENEMY && defenderFaction === Faction.PLAYER && defender.tags.includes(UnitTag.BRANDMARKED)) &&
    !attacker.tags.includes(UnitTag.STONE_SKIN) &&
    !attacker.tags.includes(UnitTag.RANGED) &&
    (state.grid[defender.position.y][defender.position.x].terrainType !== TileType.CANYON ||
      !!getBridgeAt(state, defender.position.x, defender.position.y)) &&
    state.grid[defender.position.y][defender.position.x].terrainType !== TileType.WATER;

  const primaryDeathEffects: Unit[] = [];
  const pierceDeathEffects: Unit[] = [];
  const cleaveDeathEffects: Unit[] = [];
  const knockbackDeathEffects: Unit[] = [];
  const creditedKillIds = new Set<string>();
  const secondaryDeathBookkeeping: (() => void)[] = [];
  const secondaryImpactEventGroups: GameEvent[][] = [];
  let advancedTo: Position | null = null;

  // Every impact lands before any death bookkeeping, rewards, or death effects.
  applyUnitDamage(defender, combatResult.defenderHpLost);
  applyUnitDamage(attacker, attackerTakesCounterDamage ? combatResult.attackerHpLost : 0);
  resolvePierceImpact();
  resolveCleaveImpact();

  // Update game stats
  if (attackerFaction === Faction.PLAYER) {
    state.gameStats.damageDealt += combatResult.defenderHpLost;
  } else if (defenderFaction === Faction.PLAYER) {
    state.gameStats.damageReceived += combatResult.defenderHpLost;
  }
  if (attackerTakesCounterDamage) {
    if (defenderFaction === Faction.PLAYER) {
      state.gameStats.damageDealt += combatResult.attackerHpLost;
    } else if (attackerFaction === Faction.PLAYER) {
      state.gameStats.damageReceived += combatResult.attackerHpLost;
    }
  }

  // Trigger damage floaters (visual only)
  if (!suppressFloaters) {
    const { addFloater } = useFloaterStore.getState();
    if (combatResult.defenderHpLost > 0) {
      addFloater({
        value: combatResult.defenderHpLost,
        x: defender.position.x,
        y: defender.position.y,
        isEnemy: defender.faction === Faction.ENEMY,
      });
    }
    if (attackerTakesCounterDamage && combatResult.attackerHpLost > 0) {
      addFloater({
        value: combatResult.attackerHpLost,
        x: attacker.position.x,
        y: attacker.position.y,
        isEnemy: attacker.faction === Faction.ENEMY,
      });
    }
  }

  // Update attacker
  if (attackerDead) {
    // Capture tags and position before removal (for BRANDMARKED and GRAVESTONE checks)
    const attackerTags = [...attacker.tags];
    const attackerType = attacker.type;
    const attackerPos = { x: attacker.position.x, y: attacker.position.y };
    // A resonating Khyron defender killing its attacker (counterattack) counts as a credited kill.
    recordKhyronKill(state, defenderId, attackerFaction, attackerTags, attacker.stats.attackRange);
    applyGhoulKillHeal(state, defenderId, attackerHpBeforeHit, outEvents);
    if (attackerTags.includes(UnitTag.BRANDMARKED)) {
      // BRANDMARKED: immediately complete the transform so the resolved state is clean.
      completeBrandmarkTransformInPlace(state, attackerId, attackerPos);
    } else {
      // Remove attacker from grid
      const attackerTile = state.grid[attackerPos.y][attackerPos.x];
      if (attackerTile.unitId === attackerId) {
        attackerTile.unitId = null;
      }
      // Remove attacker from units
      delete state.units[attackerId];
      // Update kill/loss stats
      if (attackerFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
      else if (defenderFaction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
      // When a player unit with the right conditions dies from a counter-attack,
      // leave a Gravestone on their tile.
      tryLeaveGravestone(state, { faction: attackerFaction, tags: attackerTags, type: attackerType }, attackerPos);
    }
    creditedKillIds.add(defenderId);
    primaryDeathEffects.push(attacker);
    // Grant XP to defender for killing the attacker (regardless of BRANDMARKED)
    grantXp(state, defenderId, XP.KILL_UNIT, suppressFloaters);
  } else {
    // Mark the surviving attacker as acted.
    updateBerserkLatch(attacker);
    attacker.hasAttackedThisTurn = true;

    // BLOODLUST: clear the pending second-attack flag after it is used.
    // Also clear the artificial non-attack locks set when the charge was
    // granted — hasAttackedThisTurn = true (set just above) already prevents
    // capture/construct/heal, so they are no longer needed. Clearing them
    // restores the HIT_AND_RUN post-attack move for units that have both tags.
    if (isBloodlustAttack) {
      attacker.bloodlustAttackAvailable = false;
      attacker.hasCapturedThisTurn = false;
      attacker.hasConstructedThisTurn = false;
      attacker.hasDestroyedThisTurn = false;
    }
  }

  // Update defender
  if (defenderDead) {
    // Capture the defender's type and tags before removal for BLOODLUST and BRANDMARKED checks
    const defenderType = defender.type;
    const defenderTags = [...defender.tags];

    if (defenderTags.includes(UnitTag.BRANDMARKED)) {
      // BRANDMARKED: immediately complete the transform so the resolved state is clean.
      completeBrandmarkTransformInPlace(
        state,
        defenderId,
        { x: defender.position.x, y: defender.position.y },
        attackerWillAdvanceToDefenderTile ? [{ ...defenderPosition }] : [],
      );
    } else {
      // Remove defender from grid
      const defenderTile = state.grid[defender.position.y][defender.position.x];
      if (defenderTile.unitId === defenderId) {
        defenderTile.unitId = null;
      }
      // Remove defender from units
      delete state.units[defenderId];
      // Update kill/loss stats
      if (defenderFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
      else if (attackerFaction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
    }
    primaryDeathEffects.push(defender);

    // Grant XP to attacker for killing the defender (regardless of BRANDMARKED)
    if (!attackerDead) {
      creditedKillIds.add(attackerId);
      recordKhyronKill(state, attackerId, defenderFaction, defenderTags, defender.stats.attackRange);
      applyGhoulKillHeal(
        state,
        attackerId,
        defenderHpBeforeHit,
        outEvents,
        attackerWillAdvanceToDefenderTile ? defenderPosition : undefined,
      );
      grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
    }
    // EMBER_DEMON kill: grant crystal reward when player kills a hostile Ember Demon
    if (attackerFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY && defenderType === UnitType.EMBER_DEMON) {
      state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
        source: 'EMBER_DEMON_KILL',
        entityId: defenderId,
        entityKind: 'unit',
      }, undefined, outEvents);
    }

    // When a player unit with the right conditions dies, leave a Gravestone on their tile.
    // Summoned and NO_GRAVESTONE units never leave gravestones.
    // BRANDMARKED units are handled separately above (deferred via pendingBrandmarkTransforms).
    if (!defenderTags.includes(UnitTag.BRANDMARKED)) {
      tryLeaveGravestone(state, { faction: defenderFaction, tags: defenderTags, type: defenderType }, defenderPosition, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
      cleanupPortals(state);
    }

    // If the defender was standing on an enemy building that the player attacker
    // just conquered (melee advance), destroy/neutralize the building only for
    // applicable building types. Spawner buildings (LAVALAIR, INFERNALSANCTUM)
    // remain untouched — they can only be taken through the capture mechanic.
    if (!attackerDead && attackerFaction === Faction.PLAYER) {
      const tileOfDead = state.grid[defenderPosition.y][defenderPosition.x];
      if (tileOfDead.buildingId) {
        const bld = state.buildings[tileOfDead.buildingId];
        if (bld && bld.faction === Faction.ENEMY) {
          const assimilationSource = snapshotKhyronBuildingSource(bld);
          if (bld.type === BuildingType.WATCHTOWER) {
            // Watchtower goes neutral so it can be captured
            bld.hp = bld.maxHp;
            bld.faction = null;
            bld.hasAttackedThisTurn = false;
            bld.specialistSlot = null;
            bld.turnCapturedByPlayer = null;
            bld.wasEnemyOwnedBeforeCapture = false;
            recordKhyronAssimilationSource(state, attackerId, assimilationSource);
            grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
          } else if (
            bld.type !== BuildingType.LAVALAIR &&
            bld.type !== BuildingType.INFERNALSANCTUM &&
            bld.type !== BuildingType.EMBERNEST
          ) {
            // Other enemy buildings (but NOT spawners or corrupted terrain) are destroyed
            const destroyBehavior = bld.destroyBehavior;
            const bldId = tileOfDead.buildingId!;
            cleanupRoostedUnits(state, bldId);
            delete state.buildings[bldId];
            tileOfDead.buildingId = null;
            if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
              tileOfDead.isStrongholdRuin = true;
            } else if (destroyBehavior === DestroyBehavior.RUIN) {
              tileOfDead.isRuin = true;
            }
            // DestroyBehavior.NONE / DestroyBehavior.RESOURCE: no ruin — terrain is restored naturally
            state.gameStats.enemyBuildingsDestroyed += 1;
            recordKhyronAssimilationSource(state, attackerId, assimilationSource);
            grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
          }
          // LAVALAIR / INFERNALSANCTUM / EMBERNEST: remain as enemy buildings.
          // Set a spawn cooldown so the building skips one spawn cycle,
          // giving the player a turn to move onto the tile and capture.
          if (bld.type === BuildingType.LAVALAIR || bld.type === BuildingType.INFERNALSANCTUM || bld.type === BuildingType.EMBERNEST) {
            bld.spawnCooldownRemaining = 1;
          }
        }
      }
    }
  } else {
    updateBerserkLatch(defender);

    // DISTRACTION: permanently reduce defender's DEF on each hit.
    // Suppressed on CORRUPTED tile.
    if (attacker.tags.includes(UnitTag.DISTRACTION) && !attackerOnCorrupted) {
      const reduction = Math.min(ABILITIES.DISTRACTION_DEF_REDUCTION, defender.stats.defense);
      defender.stats.defense -= reduction;
      defender.distractionDefPenalty += reduction;
    }

    // PIN_DOWN: stun the defender with a configurable chance (prevents move + attack).
    // Suppressed on CORRUPTED tile. ALERT-tagged units are immune to stun.
    if (attacker.tags.includes(UnitTag.PIN_DOWN) && !attackerOnCorrupted && Math.random() < ABILITIES.PIN_DOWN_STUN_CHANCE) {
      if (!defender.tags.includes(UnitTag.ALERT) || isUnitTagSuppressed(state, defender, UnitTag.ALERT)) {
        defender.pinnedUntilTurn = state.turn;
      } else {
        outEvents?.push({
          type: 'STUN_BLOCKED',
          unitId: defender.id,
          position: { x: defender.position.x, y: defender.position.y },
          source: 'PIN_DOWN',
          reason: 'ALERT',
        });
      }
    }

    // PUNCTURE: stun the defender for ABILITIES.PUNCTURE_STUN_DURATION turns when its base DEF
    // exceeds ABILITIES.PUNCTURE_STUN_BASE_DEF_THRESHOLD. Uses raw stats.defense (base value),
    // consistent with the DEF-bypass above. ALERT defenders are immune to the stun
    // but still receive the DEF-bypass damage reduction.
    // Suppressed on CORRUPTED tile.
    if (
      attacker.tags.includes(UnitTag.PUNCTURE) &&
      !isUnitTagSuppressed(state, attacker, UnitTag.PUNCTURE) &&
      defender.stats.defense > ABILITIES.PUNCTURE_STUN_BASE_DEF_THRESHOLD
    ) {
      if (!defender.tags.includes(UnitTag.ALERT) || isUnitTagSuppressed(state, defender, UnitTag.ALERT)) {
        defender.pinnedUntilTurn = state.turn + ABILITIES.PUNCTURE_STUN_DURATION - 1;
      } else {
        outEvents?.push({
          type: 'STUN_BLOCKED',
          unitId: defender.id,
          position: { x: defender.position.x, y: defender.position.y },
          source: 'PUNCTURE',
          reason: 'ALERT',
        });
      }
    }
  }

  for (const bookkeepDeath of secondaryDeathBookkeeping) bookkeepDeath();
  for (const impactEvents of secondaryImpactEventGroups) outEvents?.push(...impactEvents);

  // KNOCKBACK: when attacker has KNOCKBACK tag and defender survived the primary attack,
  // push defender one tile along the attacker→defender axis.
  // Suppressed on CORRUPTED tile (consistent with other offensive tags).
  // Only applies on normal attack (the attacker is always the KNOCKBACK-tagged unit here;
  // counter-attack retaliation does not have a separate resolveAttack call).
  if (!defenderDead && !attackerOnCorrupted && attackerHasKnockback) {
    resolveKnockback(
      state, attackerId, defenderId, knockbackDeathEffects, creditedKillIds,
      outEvents, attackerPosition, attackerFaction,
      attackerWillAdvanceToDefenderTile ? defenderPosition : undefined,
    );
  }

  // Melee attacker advances onto the tile the defeated defender occupied
  // (unless the tile is impassable — canyon / water)
  if (attackerWillAdvanceToDefenderTile) {
    const attackerUnit = state.units[attackerId];
    if (attackerUnit) {
      const fromTile = state.grid[attackerUnit.position.y][attackerUnit.position.x];
      if (fromTile.unitId === attackerId) {
        fromTile.unitId = null;
      }
      const toTile = state.grid[defenderPosition.y][defenderPosition.x];
      toTile.unitId = attackerId;
      attackerUnit.position.x = defenderPosition.x;
      attackerUnit.position.y = defenderPosition.y;
      advancedTo = { ...defenderPosition };
      // Mark the attacker as having moved this turn so the cave-popup eligibility
      // check in selectUnit / the HUD useEffect treats this as "just arrived" and
      // does not open the popup on the same turn as the melee advance.
      if (attackerFaction === Faction.PLAYER) {
        attackerUnit.lastMovedTurn = state.turn;
      }
    }
  }

  for (const deceased of [
    ...primaryDeathEffects, ...pierceDeathEffects, ...cleaveDeathEffects, ...knockbackDeathEffects,
  ]) {
    resolveInfestedDeath(state, deceased, outEvents);
  }

  // Death effects can kill the attacker or corrupt its actual post-advance tile.
  const survivingAttacker = state.units[attackerId];
  if (
    defenderDead &&
    survivingAttacker && survivingAttacker.stats.currentHp > 0 &&
    !isBloodlustAttack &&
    survivingAttacker.tags.includes(UnitTag.BLOODLUST) &&
    !isUnitOnCorruptedTile(state, attackerId) &&
    defenderFaction === Faction.ENEMY &&
    attackerFaction === Faction.PLAYER
  ) {
    survivingAttacker.hasAttackedThisTurn = false;
    survivingAttacker.bloodlustAttackAvailable = true;
    survivingAttacker.hasCapturedThisTurn = true;
    survivingAttacker.hasConstructedThisTurn = true;
    survivingAttacker.hasDestroyedThisTurn = true;
    const hitAndRunBonus = survivingAttacker.tags.includes(UnitTag.HIT_AND_RUN)
      ? ABILITIES.HIT_AND_RUN_POST_ATTACK_MOVE_RANGE
      : 0;
    const effectiveRange = survivingAttacker.stats.attackRange + hitAndRunBonus;
    if (!anyBloodlustTargetExists(state, survivingAttacker, survivingAttacker.position, effectiveRange)) {
      survivingAttacker.bloodlustAttackAvailable = false;
      survivingAttacker.hasAttackedThisTurn = true;
      survivingAttacker.hasCapturedThisTurn = false;
      survivingAttacker.hasConstructedThisTurn = false;
      survivingAttacker.hasDestroyedThisTurn = false;
    }
  }

  // SPLASH: player siege unit deals 25% of dealt damage to all surrounding enemy units.
  // Suppressed on CORRUPTED tile.
  if (
    !attackerDead &&
    !attackerOnCorrupted &&
    attackerFaction === Faction.PLAYER &&
    attacker.tags.includes(UnitTag.SPLASH) &&
    combatResult.defenderHpLost > 0
  ) {
    const splashDamage = Math.max(1, Math.round(combatResult.defenderHpLost * ABILITIES.SPLASH_DAMAGE_RATIO));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue; // skip the primary target tile
        const nx = defenderPosition.x + dx;
        const ny = defenderPosition.y + dy;
        if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
        const splashTile = state.grid[ny]?.[nx];
        if (!splashTile?.unitId) continue;
        const splashTarget = state.units[splashTile.unitId];
        if (!splashTarget || splashTarget.faction !== Faction.ENEMY) continue;
        const splashTargetId = splashTile.unitId;
        const splashDamageOutcome = getUnitDamageOutcome(splashTarget, splashDamage);
        const splashTargetHpBeforeHit = splashTarget.stats.currentHp;
        if (!suppressFloaters && splashTile.isRevealed) {
          const { addFloater } = useFloaterStore.getState();
          addFloater({ value: splashDamage, x: nx, y: ny, isEnemy: true });
        }
        outEvents?.push({
          type: 'SPLASH_DAMAGE',
          unitId: splashTargetId,
          position: { x: nx, y: ny },
          amount: splashDamage,
          isEnemy: true,
        });
        if (splashDamageOutcome.died) {
          applyUnitDamage(splashTarget, splashDamage);
          splashTile.unitId = null;
          recordKhyronKill(state, attackerId, splashTarget.faction, splashTarget.tags, splashTarget.stats.attackRange);
          delete state.units[splashTargetId];
          tryLeaveGravestone(state, splashTarget, { x: nx, y: ny }, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
          grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
          state.gameStats.unitsKilled += 1;
          outEvents?.push({
            type: 'UNIT_DEATH',
            unitId: splashTargetId,
            position: { x: nx, y: ny },
            faction: splashTarget.faction,
          });
          applyGhoulKillHeal(
            state,
            attackerId,
            splashTargetHpBeforeHit,
            outEvents,
            attackerWillAdvanceToDefenderTile ? defenderPosition : undefined,
          );
          creditedKillIds.add(attackerId);
          resolveInfestedDeath(state, splashTarget, outEvents);
        } else {
          applyUnitDamage(splashTarget, splashDamage);
          updateBerserkLatch(splashTarget);
        }
      }
    }
  }

  function resolveCleaveImpact(): void {
    // CLEAVE uses primary damage directly on tiles adjacent to both combatants.
    if (
      attackerDead ||
      isUnitTagSuppressed(state, attacker, UnitTag.CLEAVE) ||
      !attacker.tags.includes(UnitTag.CLEAVE) ||
      combatResult.defenderHpLost <= 0
    ) return;
    const cleaveDamage = Math.floor(combatResult.defenderHpLost * ABILITIES.CLEAVE_DAMAGE_MULTIPLIER);
    if (cleaveDamage <= 0) return;
    for (let cy = 0; cy < state.grid.length; cy++) {
      for (let cx = 0; cx < state.grid[cy].length; cx++) {
        if (cx === attackerPosition.x && cy === attackerPosition.y) continue;
        if (cx === defenderPosition.x && cy === defenderPosition.y) continue;
        if (!isTileWithinEdgeCircleRange(attackerPosition.x, attackerPosition.y, cx, cy, 1)) continue;
        if (!isTileWithinEdgeCircleRange(defenderPosition.x, defenderPosition.y, cx, cy, 1)) continue;
        const cleaveTile = state.grid[cy]?.[cx];
        if (!cleaveTile?.unitId) continue;
        const cleaveTargetId = cleaveTile.unitId;
        const cleaveTarget = state.units[cleaveTargetId];
        if (!cleaveTarget || cleaveTarget.faction === attacker.faction) continue;
        const cleaveEvents: GameEvent[] | undefined = outEvents ? [] : undefined;
        if (cleaveEvents) secondaryImpactEventGroups.push(cleaveEvents);
        const finalCleaveDamage = Math.max(1, cleaveDamage);
        const cleaveDamageOutcome = getUnitDamageOutcome(cleaveTarget, finalCleaveDamage);
        const cleaveTargetHpBeforeHit = cleaveTarget.stats.currentHp;
        applyUnitDamage(cleaveTarget, finalCleaveDamage);
        if (!suppressFloaters) {
          const { addFloater } = useFloaterStore.getState();
          addFloater({ value: finalCleaveDamage, x: cx, y: cy, isEnemy: cleaveTarget.faction === Faction.ENEMY });
        }
        cleaveEvents?.push({
          type: 'CLEAVE_DAMAGE',
          unitId: cleaveTargetId,
          position: { x: cx, y: cy },
          amount: finalCleaveDamage,
          isEnemy: cleaveTarget.faction === Faction.ENEMY,
          attackerPosition: { ...attackerPosition },
        });
        if (cleaveDamageOutcome.died) {
          secondaryDeathBookkeeping.push(() => {
            recordKhyronKill(state, attackerId, cleaveTarget.faction, cleaveTarget.tags, cleaveTarget.stats.attackRange);
            if (cleaveTarget.tags.includes(UnitTag.BRANDMARKED)) {
              completeBrandmarkTransformInPlace(
                state, cleaveTargetId, { x: cx, y: cy },
                attackerWillAdvanceToDefenderTile ? [{ ...defenderPosition }] : [],
              );
            } else {
              cleaveTile.unitId = null;
              delete state.units[cleaveTargetId];
              if (cleaveTarget.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;
              else if (attacker.faction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
              tryLeaveGravestone(state, cleaveTarget, { x: cx, y: cy }, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
              cleanupPortals(state);
            }
            creditedKillIds.add(attackerId);
            cleaveDeathEffects.push(cleaveTarget);
            grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
            if (
              attackerFaction === Faction.PLAYER &&
              cleaveTarget.faction === Faction.ENEMY &&
              cleaveTarget.type === UnitType.EMBER_DEMON
            ) {
              state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
              recordGameplayResourceTransaction({
                resource: 'CRYSTALS',
                amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
                source: 'EMBER_DEMON_KILL',
                entityId: cleaveTargetId,
                entityKind: 'unit',
              }, undefined, cleaveEvents);
            }
            cleaveEvents?.push({
              type: 'UNIT_DEATH',
              unitId: cleaveTargetId,
              position: { x: cx, y: cy },
              faction: cleaveTarget.faction,
            });
            applyGhoulKillHeal(
              state,
              attackerId,
              cleaveTargetHpBeforeHit,
              cleaveEvents,
              attackerWillAdvanceToDefenderTile ? defenderPosition : undefined,
            );
          });
        } else {
          updateBerserkLatch(cleaveTarget);
        }
      }
    }
  }

  function resolvePierceImpact(): void {
    // PIERCE uses pre-reduction primary damage, with no second defense reduction.
    if (attackerDead || isUnitTagSuppressed(state, attacker, UnitTag.PIERCE) || !attacker.tags.includes(UnitTag.PIERCE)) return;
    const pierceEvents: GameEvent[] | undefined = outEvents ? [] : undefined;
    if (pierceEvents) secondaryImpactEventGroups.push(pierceEvents);
    const dx = defenderPosition.x - attackerPosition.x;
    const dy = defenderPosition.y - attackerPosition.y;
    const behindPos = { x: defenderPosition.x + dx, y: defenderPosition.y + dy };
    const behindInBounds =
      behindPos.y >= 0 && behindPos.y < state.grid.length &&
      behindPos.x >= 0 && behindPos.x < (state.grid[0]?.length ?? 0);
    if (behindInBounds) {
      const behindTile = state.grid[behindPos.y][behindPos.x];
      if (behindTile.unitId) {
        const rearUnit = state.units[behindTile.unitId];
        if (rearUnit) {
          const rearUnitId = behindTile.unitId;
          // Friendly rear units still receive the lance VFX, but take no damage.
          const isHostileRear = rearUnit.faction !== attackerFaction;
          if (isHostileRear) {
            const finalPierceDamage = Math.max(1, Math.round(fullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER));
            const pierceDamageOutcome = getUnitDamageOutcome(rearUnit, finalPierceDamage);
            const rearUnitHpBeforeHit = rearUnit.stats.currentHp;
            applyUnitDamage(rearUnit, finalPierceDamage);
            if (!suppressFloaters) {
              const { addFloater } = useFloaterStore.getState();
              addFloater({ value: finalPierceDamage, x: behindPos.x, y: behindPos.y, isEnemy: rearUnit.faction === Faction.ENEMY });
            }
            pierceEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: rearUnitId,
              buildingId: null,
              position: { ...behindPos },
              amount: finalPierceDamage,
              isEnemy: rearUnit.faction === Faction.ENEMY,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...defenderPosition },
            });
            if (pierceDamageOutcome.died) {
              secondaryDeathBookkeeping.push(() => {
                recordKhyronKill(state, attackerId, rearUnit.faction, rearUnit.tags, rearUnit.stats.attackRange);
                if (rearUnit.tags.includes(UnitTag.BRANDMARKED)) {
                  completeBrandmarkTransformInPlace(
                    state, rearUnitId, behindPos,
                    attackerWillAdvanceToDefenderTile ? [{ ...defenderPosition }] : [],
                  );
                } else {
                  behindTile.unitId = null;
                  delete state.units[rearUnitId];
                  if (rearUnit.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;
                  else if (attacker.faction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
                  tryLeaveGravestone(state, rearUnit, behindPos, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
                  cleanupPortals(state);
                }
                grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
                if (
                  attackerFaction === Faction.PLAYER &&
                  rearUnit.faction === Faction.ENEMY &&
                  rearUnit.type === UnitType.EMBER_DEMON
                ) {
                  state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
                  recordGameplayResourceTransaction({
                    resource: 'CRYSTALS',
                    amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
                    source: 'EMBER_DEMON_KILL',
                    entityId: rearUnitId,
                    entityKind: 'unit',
                  }, undefined, pierceEvents);
                }
                pierceEvents?.push({
                  type: 'UNIT_DEATH',
                  unitId: rearUnitId,
                  position: { ...behindPos },
                  faction: rearUnit.faction,
                });
                applyGhoulKillHeal(
                  state,
                  attackerId,
                  rearUnitHpBeforeHit,
                  pierceEvents,
                  attackerWillAdvanceToDefenderTile ? defenderPosition : undefined,
                );
                creditedKillIds.add(attackerId);
                pierceDeathEffects.push(rearUnit);
              });
            } else {
              updateBerserkLatch(rearUnit);
            }
          } else {
            // Friendly rear unit: no damage, but emit VFX-only so the lance renders through.
            pierceEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: rearUnitId,
              buildingId: null,
              position: { ...behindPos },
              amount: 0,
              isEnemy: false,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...defenderPosition },
            });
          }
        }
      } else if (behindTile.buildingId) {
        const rearBuilding = state.buildings[behindTile.buildingId];
        if (rearBuilding) {
          // PIERCE only damages buildings that are valid unit-attack targets.
          // Protected buildings still receive the lance VFX.
          const isHostileRearBuilding = isAttackableEnemyBuilding(rearBuilding, attackerFaction, state.grid);
          if (isHostileRearBuilding) {
            const finalPierceBuildingDamage = Math.max(1, Math.round(fullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER));
            if (!suppressFloaters) {
              const { addFloater } = useFloaterStore.getState();
              addFloater({ value: finalPierceBuildingDamage, x: behindPos.x, y: behindPos.y, isEnemy: rearBuilding.faction === Faction.ENEMY });
            }
            pierceEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: null,
              buildingId: rearBuilding.id,
              position: { ...behindPos },
              amount: finalPierceBuildingDamage,
              isEnemy: rearBuilding.faction === Faction.ENEMY,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...defenderPosition },
            });
            applyPierceBuildingDamage(
              state,
              rearBuilding,
              finalPierceBuildingDamage,
              attackerId,
              attackerFaction,
              suppressFloaters,
            );
          } else {
            // Friendly rear building: no damage, but emit VFX-only so the lance renders through.
            pierceEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: null,
              buildingId: rearBuilding.id,
              position: { ...behindPos },
              amount: 0,
              isEnemy: false,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...defenderPosition },
            });
          }
        }
      } else {
        // Empty tile behind the defender: emit VFX-only event (no damage).
        pierceEvents?.push({
          type: 'PIERCE_DAMAGE',
          unitId: null,
          buildingId: null,
          position: { ...behindPos },
          amount: 0,
          isEnemy: false,
          attackerPosition: { ...attackerPosition },
          primaryDefenderPosition: { ...defenderPosition },
        });
      }
    } else {
      // Behind tile is out of bounds: still emit VFX using the extrapolated position.
      pierceEvents?.push({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId: null,
        position: { ...behindPos },
        amount: 0,
        isEnemy: false,
        attackerPosition: { ...attackerPosition },
        primaryDefenderPosition: { ...defenderPosition },
      });
    }
  }

  // BURN: apply BURNING status to the tile the defender occupied.
  // applyTileStatus enforces the whitelist, so non-combustible terrain (WATER, CANYON, etc.)
  // will not receive BURNING. It also clears any existing status first (e.g. FROZEN).
  // Suppressed on CORRUPTED tile.
  if (!attackerDead && attacker.tags.includes(UnitTag.BURN) && !isUnitTagSuppressed(state, attacker, UnitTag.BURN)) {
    applyTileStatus(state, defenderPosition, TileStatus.BURNING);
  }
  for (const killerId of creditedKillIds) clearInfestedOnCreditedKill(state, killerId);
  return {
    attackerDamage: attackerTakesCounterDamage ? combatResult.attackerHpLost : 0,
    defenderDamage: combatResult.defenderHpLost,
    attackerDied: attackerDead,
    defenderDied: defenderDead,
    advancedTo,
  };
}

// ============================================================================
// BUILDING ATTACK RESOLUTION
// ============================================================================

/**
 * Returns the total attack bonus a Crystal Tower gains from nearby Crystal Chambers.
 * Each player-owned Crystal Chamber within MAGE.CRYSTAL_TOWER_CHAMBER_CONNECT_RANGE of the
 * tower contributes MAGE.CRYSTAL_TOWER_CHAMBER_ATTACK_BONUS to the tower's attack.
 * Returns 0 for any non-player / non-CRYSTAL_TOWER building.
 */
export function getCrystalTowerChamberBonus(
  state: Pick<GameState, 'buildings'>,
  building: Pick<Building, 'type' | 'faction' | 'position'>,
): number {
  if (building.type !== BuildingType.CRYSTAL_TOWER || building.faction !== Faction.PLAYER) return 0;
  let count = 0;
  for (const b of Object.values(state.buildings)) {
    if (b.type === BuildingType.CRYSTAL_CHAMBER && b.faction === Faction.PLAYER) {
      if (isTileWithinEdgeCircleRange(
        building.position.x, building.position.y,
        b.position.x, b.position.y,
        MAGE.CRYSTAL_TOWER_CHAMBER_CONNECT_RANGE,
      )) {
        count += 1;
      }
    }
  }
  return count * MAGE.CRYSTAL_TOWER_CHAMBER_ATTACK_BONUS;
}

/**
 * Resolves an attack by a building (e.g. watchtower) against a unit.
 * Buildings always attack at range so there is no melee advance.
 * The defending unit may counter-attack if within its own range.
 * If the building's HP reaches 0, it becomes neutral instead of being destroyed.
 *
 * @param state - Immer draft of the game state (will be mutated)
 * @param buildingId - ID of the attacking building
 * @param defenderId - ID of the defending unit
 * @param suppressFloaters - Whether to suppress visual damage floaters
 */
export function resolveBuildingAttack(
  state: Draft<GameState>,
  buildingId: string,
  defenderId: string,
  suppressFloaters?: boolean,
  outEvents?: GameEvent[],
): { defenderDamage: number } | undefined {
  const building = state.buildings[buildingId];
  const defender = state.units[defenderId];

  if (!building || !building.combatStats || !building.faction || !defender) return undefined;

  const buildingFaction = building.faction;
  const defenderFaction = defender.faction;

  const buildingCombatant = buildingToCombatant(building)!;
  const defenderCombatant = unitToCombatant(defender);

  // CRYSTAL_TOWER synergy: each player-owned Crystal Chamber within attack range
  // grants a flat attack bonus to the tower.
  // CRYSTAL_TOWER synergy: each player-owned Crystal Chamber within
  // MAGE.CRYSTAL_TOWER_CHAMBER_CONNECT_RANGE grants a flat attack bonus to the tower.
  buildingCombatant.attack += getCrystalTowerChamberBonus(state, building);

  // HOLD_GROUND: if the flag is active and the defender is a player unit
  // standing on a player-owned building, add a flat defense bonus.
  if (isHoldGroundActive(state, defender)) {
    defenderCombatant.defense += ABILITIES.HOLD_GROUND_DEFENSE_BONUS;
  }

  // PHALANX: defender gains defense bonus from adjacent PHALANX allies
  defenderCombatant.defense += getPhalanxDefenseBonus(state, defender);
  defenderCombatant.defense = Math.max(0, defenderCombatant.defense - getGravestoneDefensePenalty(state, defender));

  // RELOAD: a unit that has already fired this turn defends at reduced DEF until its next turn.
  defenderCombatant.defense = applyReloadPenalty(defender, defenderCombatant.defense, state.turn);

  const combatResult = calculateCombatFromStats(buildingCombatant, defenderCombatant);
  const defenderDamage = combatResult.defenderHpLost;

  const defenderDamageOutcome = getUnitDamageOutcome(defender, combatResult.defenderHpLost);
  const defenderDead = defenderDamageOutcome.died;

  const defenderCanCounter = canUnitRetaliate(defender, building.position, defenderCombatant.defense, combatResult.defenderHpLost);
  const buildingTakesCounterDamage = !defenderDead && defenderCanCounter;
  const newBuildingHp = buildingTakesCounterDamage
    ? building.hp - combatResult.attackerHpLost
    : building.hp;
  const buildingDead = newBuildingHp <= 0;
  applyUnitDamage(defender, combatResult.defenderHpLost);

  // Update game stats
  if (buildingFaction === Faction.ENEMY && defenderFaction === Faction.PLAYER) {
    // Enemy building attacks player unit
    state.gameStats.damageReceived += combatResult.defenderHpLost;
    if (buildingTakesCounterDamage) state.gameStats.damageDealt += combatResult.attackerHpLost;
  } else if (buildingFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY) {
    // Player building attacks enemy unit
    state.gameStats.damageDealt += combatResult.defenderHpLost;
    if (buildingTakesCounterDamage) state.gameStats.damageReceived += combatResult.attackerHpLost;
  }

  // Trigger damage floaters
  if (!suppressFloaters) {
    const { addFloater } = useFloaterStore.getState();
    if (combatResult.defenderHpLost > 0) {
      addFloater({
        value: combatResult.defenderHpLost,
        x: defender.position.x,
        y: defender.position.y,
        isEnemy: defender.faction === Faction.ENEMY,
      });
    }
    if (buildingTakesCounterDamage && combatResult.attackerHpLost > 0) {
      addFloater({
        value: combatResult.attackerHpLost,
        x: building.position.x,
        y: building.position.y,
        isEnemy: building.faction === Faction.ENEMY,
      });
    }
  }

  // Update building
  if (buildingDead) {
    if (building.type === BuildingType.WATCHTOWER || buildingFaction === Faction.PLAYER) {
      // Watchtowers and player-owned buildings go neutral when destroyed so they can be
      // recaptured (same behaviour as resolveAttackOnBuilding for watchtowers).
      building.hp = building.maxHp;
      building.faction = null;
      building.hasAttackedThisTurn = false;
      building.specialistSlot = null;
      building.turnCapturedByPlayer = null;
      building.wasEnemyOwnedBeforeCapture = false;
      // Grant XP to the enemy unit that counter-killed the player building
      if (defenderFaction === Faction.ENEMY && !defenderDead) {
        grantXp(state, defenderId, XP.DESTROY_BUILDING, suppressFloaters);
      }
      if (buildingFaction === Faction.PLAYER) state.gameStats.buildingsDestroyedByEnemy += 1;
    } else {
      // Enemy buildings are fully destroyed; apply destroy behavior.
      const { x, y } = building.position;
      const destroyBehavior = building.destroyBehavior;
      cleanupRoostedUnits(state, buildingId);
      delete state.buildings[buildingId];
      const tile = state.grid[y][x];
      tile.buildingId = null;
      if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
        tile.isStrongholdRuin = true;
      } else if (destroyBehavior === DestroyBehavior.RUIN) {
        tile.isRuin = true;
      }
      // DestroyBehavior.NONE / DestroyBehavior.RESOURCE: no ruin — terrain is restored naturally
      if (defenderFaction === Faction.PLAYER) state.gameStats.enemyBuildingsDestroyed += 1;
    }
  } else {
    building.hp = newBuildingHp;
    building.hasAttackedThisTurn = true;
  }

  // Update defender
  if (defenderDead) {
    // Capture the defender's type and tags before removal for BRANDMARKED checks
    const defenderType = defender.type;
    const defenderTags = [...defender.tags];
    const defenderPos = { x: defender.position.x, y: defender.position.y };

    if (defenderTags.includes(UnitTag.BRANDMARKED)) {
      // BRANDMARKED: immediately complete the transform so the resolved state is clean.
      completeBrandmarkTransformInPlace(state, defenderId, defenderPos);
    } else {
      const defenderTile = state.grid[defender.position.y][defender.position.x];
      if (defenderTile.unitId === defenderId) {
        defenderTile.unitId = null;
      }
      delete state.units[defenderId];
      if (defenderFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
      else if (buildingFaction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
    }
    resolveInfestedDeath(state, defender);

    // CRYSTAL_TOWER: grant crystals when a Crystal Tower kills an enemy unit
    if (
      buildingFaction === Faction.PLAYER &&
      defenderFaction === Faction.ENEMY &&
      building.type === BuildingType.CRYSTAL_TOWER
    ) {
      state.arcaneCrystals += MAGE.CRYSTAL_TOWER_KILL_CRYSTAL_REWARD;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: MAGE.CRYSTAL_TOWER_KILL_CRYSTAL_REWARD,
        source: 'CRYSTAL_TOWER_KILL',
        entityId: building.id,
        entityKind: 'building',
      }, undefined, outEvents);
      // Crystal floater is emitted by the animation engine AFTER the death animation.
    }

    // EMBER_DEMON kill: grant crystal reward when player building kills a hostile Ember Demon
    if (buildingFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY && defenderType === UnitType.EMBER_DEMON) {
      state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
        source: 'EMBER_DEMON_KILL',
        entityId: defenderId,
        entityKind: 'unit',
      }, undefined, outEvents);
    }

    // If the dead defender was standing on an enemy spawner building, set a spawn
    // cooldown so the player has a window to move onto the tile and capture.
    // (defenderTile may have a new unitId if BRANDMARKED spawned a demon — use the original position)
    const defenderTileAfter = state.grid[defenderPos.y][defenderPos.x];
    if (buildingFaction === Faction.PLAYER && defenderFaction === Faction.ENEMY && defenderTileAfter.buildingId) {
      const spawner = state.buildings[defenderTileAfter.buildingId];
      if (spawner && spawner.faction === Faction.ENEMY &&
          (spawner.type === BuildingType.LAVALAIR || spawner.type === BuildingType.INFERNALSANCTUM)) {
        spawner.spawnCooldownRemaining = 1;
      }
    }

    // When a player unit with the right conditions dies, leave a Gravestone on their tile.
    // BRANDMARKED units are handled separately above (deferred via pendingBrandmarkTransforms).
    if (!defenderTags.includes(UnitTag.BRANDMARKED)) {
      tryLeaveGravestone(state, { faction: defenderFaction, tags: defenderTags, type: defenderType }, defenderPos);
    }
  } else {
    updateBerserkLatch(defender);
  }
  return { defenderDamage };
}

/**
 * Removes a destroyed building from state and applies its destroyBehavior
 * (sets ruin / stronghold-ruin flags on the tile).
 */
function applyBuildingDestroyEffect(
  state: Draft<GameState>,
  buildingId: string,
  position: Position,
  destroyBehavior: DestroyBehavior,
): void {
  cleanupRoostedUnits(state, buildingId);
  delete state.buildings[buildingId];
  const tile = state.grid[position.y][position.x];
  tile.buildingId = null;
  if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
    tile.isStrongholdRuin = true;
  } else if (destroyBehavior === DestroyBehavior.RUIN) {
    tile.isRuin = true;
  }
  // DestroyBehavior.NONE / DestroyBehavior.RESOURCE: no ruin — terrain is restored naturally
}

function applyPierceBuildingDamage(
  state: Draft<GameState>,
  building: Building,
  damage: number,
  attackerId: string,
  attackerFaction: Faction,
  suppressFloaters?: boolean,
): void {
  const previousFaction = building.faction;
  const assimilationSource = snapshotKhyronBuildingSource(building);
  const newHp = building.hp - damage;
  if (newHp > 0) {
    building.hp = newHp;
    return;
  }

  if (building.type === BuildingType.WATCHTOWER) {
    building.hp = building.maxHp;
    building.faction = null;
    building.hasAttackedThisTurn = false;
    building.specialistSlot = null;
    building.turnCapturedByPlayer = null;
    building.wasEnemyOwnedBeforeCapture = false;
    if (attackerFaction === Faction.PLAYER && previousFaction === Faction.ENEMY) {
      recordKhyronAssimilationSource(state, attackerId, assimilationSource);
      grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
      state.gameStats.enemyBuildingsDestroyed += 1;
    }
    return;
  }

  applyBuildingDestroyEffect(state, building.id, building.position, building.destroyBehavior);
  if (building.destroyBehavior === DestroyBehavior.RESOURCE) {
    const tile = state.grid[building.position.y][building.position.x];
    if (tile.status === TileStatus.CORRUPTED) tile.status = null;
  }
  if (attackerFaction === Faction.PLAYER && previousFaction === Faction.ENEMY) {
    recordKhyronAssimilationSource(state, attackerId, assimilationSource);
    grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
    state.gameStats.enemyBuildingsDestroyed += 1;
  }
}

/**
 * Resolves an attack by a unit against a building (e.g. attacking a watchtower).
 * If the building's HP reaches 0, it becomes neutral instead of being destroyed.
 * The building may counter-attack if it has combat stats and the unit is in range.
 */
export function resolveAttackOnBuilding(
  state: Draft<GameState>,
  attackerId: string,
  buildingId: string,
  suppressFloaters?: boolean,
  outEvents?: GameEvent[],
): UnitBuildingAttackDamage | undefined {
  const attacker = state.units[attackerId];
  if (
    state.phase === GamePhase.PLAYER_TURN
    && attacker?.faction === Faction.PLAYER
    && hasRecruitmentActionLock(attacker)
  ) return undefined;
  const damage = resolveAttackOnBuildingInner(state, attackerId, buildingId, suppressFloaters, outEvents);
  applyPendingAssimilations(state);
  return damage;
}

function resolveAttackOnBuildingInner(
  state: Draft<GameState>,
  attackerId: string,
  buildingId: string,
  suppressFloaters?: boolean,
  outEvents?: GameEvent[],
): UnitBuildingAttackDamage | undefined {
  const attacker = state.units[attackerId];
  const building = state.buildings[buildingId];

  if (!attacker || !building) return undefined;
  attacker.lastAttackTurn = state.turn;

  // Capture factions before any mutations
  const attackerFaction = attacker.faction;
  const buildingFaction = building.faction;
  const assimilationSource = snapshotKhyronBuildingSource(building);

  // Capture attacker and building positions before any mutations
  const attackerPosition = { x: attacker.position.x, y: attacker.position.y };
  // Capture building position before any mutations (needed for melee advance)
  const buildingPosition = { x: building.position.x, y: building.position.y };

  // Only buildings with combat stats can be attacked / counter-attack
  const buildingCombatant = building.combatStats ? buildingToCombatant(building) : null;

  const attackerCombatant = unitToCombatant(attacker);

  // PHALANX: attacker gains attack bonus from adjacent friendly units
  attackerCombatant.attack += getPhalanxAttackBonus(state, attacker);

  // ASSASSIN: bonus damage vs. full-HP buildings is suppressed on CORRUPTED tile.
  const attackerOnCorrupted = isUnitOnCorruptedTile(state, attackerId);
  if (attackerOnCorrupted) {
    attackerCombatant.tags = attackerCombatant.tags.filter(t => t !== UnitTag.ASSASSIN);
  }

  // Track whether this is a BLOODLUST second attack (used later to suppress granting another charge).
  const isBloodlustAttack = !!attacker.bloodlustAttackAvailable;

  // LANCE_CHARGE: attacker gains attack bonus when it has not yet moved this turn.
  // Suppressed on CORRUPTED tile.
  const lanceChargeBonus = getLanceChargeAttackBonus(state, attacker);
  if (lanceChargeBonus > 0) {
    attackerCombatant.attack += lanceChargeBonus;
  }

  // RAGE: attacker gains +ATK per adjacent enemy unit, capped at ABILITIES.RAGE_MAX_ADJACENT_COUNT.
  // Suppressed on CORRUPTED tile.
  if (attacker.tags.includes(UnitTag.RAGE) && !isUnitTagSuppressed(state, attacker, UnitTag.RAGE)) {
    attackerCombatant.attack += getRageAttackContext(state, attacker).rageBonus;
  }

  attackerCombatant.attack += getBatteryAttackBonus(state, attacker);
  attackerCombatant.attack *= getBerserkAttackMultiplier(attacker);

  // Calculate combat - if building has combat stats use them for defense, otherwise use 0
  const defenderStats: Combatant = buildingCombatant ?? {
    currentHp: building.hp,
    maxHp: building.maxHp,
    baseMaxHp: building.maxHp,
    attack: 0,
    defense: 0,
    attackRange: 0,
    positionX: building.position.x,
    positionY: building.position.y,
    faction: building.faction ?? Faction.ENEMY,
    tags: building.tags,
  };

  const combatResult = calculateCombatFromStats(attackerCombatant, defenderStats);

  // ASSASSIN: no retaliation damage when ability is activated (building at full HP).
  // Suppressed on CORRUPTED tile (tag already stripped from combatant above).
  if (attacker.tags.includes(UnitTag.ASSASSIN) && !attackerOnCorrupted && building.hp === building.maxHp) {
    combatResult.attackerHpLost = 0;
  }

  // BLOODLUST: no retaliation damage on the second (bonus) attack. This mirrors the
  // unit-vs-unit resolveAttack behaviour and prevents the attacker from receiving tower
  // retaliation on a bloodlust follow-up hit.
  if (isBloodlustAttack) {
    combatResult.attackerHpLost = 0;
  }

  if (attacker.tags.includes(UnitTag.NUMB)) {
    combatResult.attackerHpLost = 0;
  }

  // ARCHER_VS_STRUCTURE (Wallbreaker, spec_19): a player ARCHER attacking an enemy
  // building that has combatStats (i.e. an attackable building) receives a damage bonus.
  // EMBERNEST is naturally excluded because it has no combatStats.
  if (
    attacker.type === UnitType.ARCHER &&
    building.faction === Faction.ENEMY &&
    building.combatStats !== null &&
    isSpecialistEffectActive(state, 'ARCHER_VS_STRUCTURE')
  ) {
    combatResult.defenderHpLost = Math.round(
      combatResult.defenderHpLost * (1 + ABILITIES.ARCHER_STRUCTURE_DMG_PCT / 100),
    );
  }

  // Capture full primary damage before any PIERCE reduction (used by PIERCE secondary target).
  const fullPrimaryDamage = combatResult.defenderHpLost;

  // PIERCE: reduce primary building damage by ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER;
  // the full (pre-multiplier) damage is stored in fullPrimaryDamage for the secondary target.
  // Suppressed on CORRUPTED tile.
  if (attacker.tags.includes(UnitTag.PIERCE) && !isUnitTagSuppressed(state, attacker, UnitTag.PIERCE)) {
    combatResult.defenderHpLost = Math.floor(combatResult.defenderHpLost * ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER);
  }

  const newBuildingHp = building.hp - combatResult.defenderHpLost;
  const buildingDead = newBuildingHp <= 0;

  // Building can counter if it has combat stats, survives, and attacker is in its range.
  // COVER: suppress the building counter when the attacker has COVER and the building
  // counter-attacks at range (attackRange > 1); all combat buildings have attackRange >= 2.
  const canCounterBase = !!(buildingCombatant && !buildingDead && isTileWithinEdgeCircleRange(
    building.position.x, building.position.y,
    attacker.position.x, attacker.position.y,
    buildingCombatant.attackRange,
  ));
  const canCounter = canCounterBase &&
    !(attacker.tags.includes(UnitTag.COVER) && buildingCombatant!.attackRange > 1);
  const attackerDamageOutcome = canCounter
    ? getUnitDamageOutcome(attacker, combatResult.attackerHpLost)
    : getUnitDamageOutcome(attacker, 0);
  const attackerDead = attackerDamageOutcome.died;

  // Update game stats
  if (attackerFaction === Faction.PLAYER) {
    state.gameStats.damageDealt += combatResult.defenderHpLost;
    if (canCounter) state.gameStats.damageReceived += combatResult.attackerHpLost;
  } else if (buildingFaction === Faction.PLAYER) {
    state.gameStats.damageReceived += combatResult.defenderHpLost;
    if (canCounter) state.gameStats.damageDealt += combatResult.attackerHpLost;
  }

  if (!suppressFloaters) {
    const { addFloater } = useFloaterStore.getState();
    if (combatResult.defenderHpLost > 0) {
      addFloater({
        value: combatResult.defenderHpLost,
        x: building.position.x,
        y: building.position.y,
        isEnemy: building.faction === Faction.ENEMY,
      });
    }
    if (canCounter && combatResult.attackerHpLost > 0) {
      addFloater({
        value: combatResult.attackerHpLost,
        x: attacker.position.x,
        y: attacker.position.y,
        isEnemy: attacker.faction === Faction.ENEMY,
      });
    }
  }

  // Update attacker
  if (attackerDead) {
    if (canCounter) applyUnitDamage(attacker, combatResult.attackerHpLost);
    const attackerTags = [...attacker.tags];
    const attackerType = attacker.type;
    const attackerPos = { x: attacker.position.x, y: attacker.position.y };
    if (attackerTags.includes(UnitTag.BRANDMARKED)) {
      // BRANDMARKED: defer unit removal and Ember Demon spawn to finalizeBrandmarkTransforms;
      // unitsLost is counted in finalizeBrandmarkTransforms after the animation completes.
      handleBrandmarkedUnitDeath(state, attacker);
    } else {
      const attackerTile = state.grid[attacker.position.y][attacker.position.x];
      if (attackerTile.unitId === attackerId) {
        attackerTile.unitId = null;
      }
      delete state.units[attackerId];
      if (attackerFaction === Faction.PLAYER) state.gameStats.unitsLost += 1;
      // When a player unit with the right conditions dies from a building counter-attack,
      // leave a Gravestone on their tile. `defaultOn: false` means a gravestone is only
      // created when the unit carries an explicit qualifying tag.
      tryLeaveGravestone(state, { faction: attackerFaction, tags: attackerTags, type: attackerType }, attackerPos);
    }
    resolveInfestedDeath(state, attacker);
  } else {
    if (canCounter) applyUnitDamage(attacker, combatResult.attackerHpLost);
    updateBerserkLatch(attacker);
    attacker.hasAttackedThisTurn = true;
    // BLOODLUST: clear the pending second-attack flag after it is used.
    // Also clear the artificial non-attack locks (same reason as resolveAttack).
    if (isBloodlustAttack) {
      attacker.bloodlustAttackAvailable = false;
      attacker.hasCapturedThisTurn = false;
      attacker.hasConstructedThisTurn = false;
      attacker.hasDestroyedThisTurn = false;
    }
  }

  // Update building
  if (buildingDead) {
    // Capture building faction before any mutations
    const previousBuildingFaction = buildingFaction;
    if (building.type === BuildingType.WATCHTOWER) {
      // Watchtower goes neutral at 0 HP
      building.hp = building.maxHp;
      building.faction = null;
      building.hasAttackedThisTurn = false;
      building.specialistSlot = null;
      building.turnCapturedByPlayer = null;
      building.wasEnemyOwnedBeforeCapture = false;
      // Grant XP to player attacker when enemy watchtower goes neutral
      if (!attackerDead && attackerFaction === Faction.PLAYER && previousBuildingFaction === Faction.ENEMY) {
        recordKhyronAssimilationSource(state, attackerId, assimilationSource);
        grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
        state.gameStats.enemyBuildingsDestroyed += 1;
      }
    } else if (attackerFaction === Faction.PLAYER && previousBuildingFaction === Faction.ENEMY) {
      // Enemy building destroyed by player unit: remove from state; apply destroy behavior
      applyBuildingDestroyEffect(state, buildingId, building.position, building.destroyBehavior);
      // Grant XP to player attacker for destroying enemy building
      if (!attackerDead) {
        recordKhyronAssimilationSource(state, attackerId, assimilationSource);
        grantXp(state, attackerId, XP.DESTROY_BUILDING, suppressFloaters);
      }
      state.gameStats.enemyBuildingsDestroyed += 1;
    } else if (attackerFaction === Faction.ENEMY && previousBuildingFaction === Faction.PLAYER) {
      // Player building (e.g. outpost) destroyed by enemy unit: remove from state; apply destroy behavior.
      // Player buildings with combatStats (outposts) may be attacked and must be properly removed so that
      // the melee advance below does not place the enemy unit onto an occupied building tile.
      applyBuildingDestroyEffect(state, buildingId, building.position, building.destroyBehavior);
    }

    // BLOODLUST: when a (non-bloodlust) player attack kills an enemy building, grant a second
    // attack at half power. Only one bloodlust charge per turn.
    // Fix (21): when the kill triggers a melee advance onto the building tile, use the
    // DESTINATION tile status — not the attacker's current (pre-advance) tile.
    const willMeleeAdvanceOnBuilding =
      !attacker.tags.includes(UnitTag.STONE_SKIN) &&
      !attacker.tags.includes(UnitTag.RANGED) &&
      (state.grid[buildingPosition.y][buildingPosition.x].terrainType !== TileType.CANYON ||
        !!getBridgeAt(state, buildingPosition.x, buildingPosition.y)) &&
      state.grid[buildingPosition.y][buildingPosition.x].terrainType !== TileType.WATER;
    const bloodlustSuppressedOnBuilding = willMeleeAdvanceOnBuilding
      ? state.grid[buildingPosition.y][buildingPosition.x].status === TileStatus.CORRUPTED
      : attackerOnCorrupted;
    if (
      !attackerDead &&
      !isBloodlustAttack &&
      attacker.tags.includes(UnitTag.BLOODLUST) &&
      !bloodlustSuppressedOnBuilding &&
      buildingFaction === Faction.ENEMY &&
      attackerFaction === Faction.PLAYER
    ) {
      const attackerUnit = state.units[attackerId];
      if (attackerUnit) {
        attackerUnit.hasAttackedThisTurn = false;
        attackerUnit.bloodlustAttackAvailable = true;
        attackerUnit.hasCapturedThisTurn = true;
        attackerUnit.hasConstructedThisTurn = true;
        attackerUnit.hasDestroyedThisTurn = true;
        // Fix (19): clear dangling charge when no valid target is reachable.
        const postAdvanceX = willMeleeAdvanceOnBuilding ? buildingPosition.x : attackerPosition.x;
        const postAdvanceY = willMeleeAdvanceOnBuilding ? buildingPosition.y : attackerPosition.y;
        const hitAndRunBonus = attackerUnit.tags.includes(UnitTag.HIT_AND_RUN)
          ? ABILITIES.HIT_AND_RUN_POST_ATTACK_MOVE_RANGE
          : 0;
        const effectiveRange = attackerUnit.stats.attackRange + hitAndRunBonus;
        if (!anyBloodlustTargetExists(
          state,
          attackerUnit,
          { x: postAdvanceX, y: postAdvanceY },
          effectiveRange,
        )) {
          attackerUnit.bloodlustAttackAvailable = false;
          attackerUnit.hasAttackedThisTurn = true;
          attackerUnit.hasCapturedThisTurn = false;
          attackerUnit.hasConstructedThisTurn = false;
          attackerUnit.hasDestroyedThisTurn = false;
        }
      }
    }
  } else {
    building.hp = newBuildingHp;
  }

  // Melee attacker advances onto the tile the destroyed building occupied
  // (unless the tile is impassable — canyon / water)
  if (buildingDead && !attackerDead) {
    const attackerUnit = state.units[attackerId];
    const targetTerrain = state.grid[buildingPosition.y][buildingPosition.x].terrainType;
    if (
      attackerUnit &&
      !attackerUnit.tags.includes(UnitTag.STONE_SKIN) &&
      !attackerUnit.tags.includes(UnitTag.RANGED) &&
      (targetTerrain !== TileType.CANYON || !!getBridgeAt(state, buildingPosition.x, buildingPosition.y)) &&
      targetTerrain !== TileType.WATER
    ) {
      const fromTile = state.grid[attackerUnit.position.y][attackerUnit.position.x];
      if (fromTile.unitId === attackerId) {
        fromTile.unitId = null;
      }
      const toTile = state.grid[buildingPosition.y][buildingPosition.x];
      toTile.unitId = attackerId;
      attackerUnit.position.x = buildingPosition.x;
      attackerUnit.position.y = buildingPosition.y;
      // Mark the attacker as having moved this turn so the cave-popup eligibility
      // check in selectUnit / the HUD useEffect treats this as "just arrived" and
      // does not open the popup on the same turn as the melee advance.
      if (attackerFaction === Faction.PLAYER) {
        attackerUnit.lastMovedTurn = state.turn;
      }
    }
  }

  // SPLASH: player siege unit deals splash damage to all enemy units surrounding the building.
  // Suppressed on CORRUPTED tile.
  if (
    !attackerDead &&
    !attackerOnCorrupted &&
    attackerFaction === Faction.PLAYER &&
    attacker.tags.includes(UnitTag.SPLASH) &&
    combatResult.defenderHpLost > 0
  ) {
    const splashDamage = Math.max(1, Math.round(combatResult.defenderHpLost * ABILITIES.SPLASH_DAMAGE_RATIO));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue; // skip the primary target tile (building)
        const nx = buildingPosition.x + dx;
        const ny = buildingPosition.y + dy;
        if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
        const splashTile = state.grid[ny]?.[nx];
        if (!splashTile?.unitId) continue;
        const splashTarget = state.units[splashTile.unitId];
        if (!splashTarget || splashTarget.faction !== Faction.ENEMY) continue;
        const splashTargetId = splashTile.unitId;
        const splashDamageOutcome = getUnitDamageOutcome(splashTarget, splashDamage);
        const splashTargetHpBeforeHit = splashTarget.stats.currentHp;
        if (!suppressFloaters && splashTile.isRevealed) {
          const { addFloater } = useFloaterStore.getState();
          addFloater({ value: splashDamage, x: nx, y: ny, isEnemy: true });
        }
        outEvents?.push({
          type: 'SPLASH_DAMAGE',
          unitId: splashTargetId,
          position: { x: nx, y: ny },
          amount: splashDamage,
          isEnemy: true,
        });
        if (splashDamageOutcome.died) {
          applyUnitDamage(splashTarget, splashDamage);
          splashTile.unitId = null;
          recordKhyronKill(state, attackerId, splashTarget.faction, splashTarget.tags, splashTarget.stats.attackRange);
          delete state.units[splashTargetId];
          tryLeaveGravestone(state, splashTarget, { x: nx, y: ny }, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
          grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
          state.gameStats.unitsKilled += 1;
          outEvents?.push({
            type: 'UNIT_DEATH',
            unitId: splashTargetId,
            position: { x: nx, y: ny },
            faction: splashTarget.faction,
          });
          applyGhoulKillHeal(state, attackerId, splashTargetHpBeforeHit, outEvents);
          clearInfestedOnCreditedKill(state, attackerId);
          resolveInfestedDeath(state, splashTarget, outEvents);
        } else {
          applyUnitDamage(splashTarget, splashDamage);
          updateBerserkLatch(splashTarget);
        }
      }
    }
  }

  // CLEAVE: deal AoE damage to all enemy units on tiles adjacent to BOTH attacker AND building.
  // Ignores PHALANX bonus (uses raw defense). Suppressed on CORRUPTED tile.
  if (
    !attackerDead &&
    !isUnitTagSuppressed(state, attacker, UnitTag.CLEAVE) &&
    attacker.tags.includes(UnitTag.CLEAVE) &&
    combatResult.defenderHpLost > 0
  ) {
    const cleaveDamage = Math.floor(combatResult.defenderHpLost * ABILITIES.CLEAVE_DAMAGE_MULTIPLIER);
    if (cleaveDamage > 0) {
      for (let cy = 0; cy < state.grid.length; cy++) {
        for (let cx = 0; cx < state.grid[cy].length; cx++) {
          if (cx === attackerPosition.x && cy === attackerPosition.y) continue;
          if (cx === buildingPosition.x && cy === buildingPosition.y) continue;
          if (!isTileWithinEdgeCircleRange(attackerPosition.x, attackerPosition.y, cx, cy, 1)) continue;
          if (!isTileWithinEdgeCircleRange(buildingPosition.x, buildingPosition.y, cx, cy, 1)) continue;
          const cleaveTile = state.grid[cy]?.[cx];
          if (!cleaveTile?.unitId) continue;
          const cleaveTargetId = cleaveTile.unitId;
          const cleaveTarget = state.units[cleaveTargetId];
          if (!cleaveTarget || cleaveTarget.faction === attacker.faction) continue;
          const finalCleaveDamage = Math.max(1, cleaveDamage);
          const cleaveDamageOutcome = getUnitDamageOutcome(cleaveTarget, finalCleaveDamage);
          const cleaveTargetHpBeforeHit = cleaveTarget.stats.currentHp;
          if (!suppressFloaters) {
            const { addFloater } = useFloaterStore.getState();
            addFloater({ value: finalCleaveDamage, x: cx, y: cy, isEnemy: cleaveTarget.faction === Faction.ENEMY });
          }
          outEvents?.push({
            type: 'CLEAVE_DAMAGE',
            unitId: cleaveTargetId,
            position: { x: cx, y: cy },
            amount: finalCleaveDamage,
            isEnemy: cleaveTarget.faction === Faction.ENEMY,
            attackerPosition: { ...attackerPosition },
          });
          if (cleaveDamageOutcome.died) {
            applyUnitDamage(cleaveTarget, finalCleaveDamage);
            cleaveTile.unitId = null;
            recordKhyronKill(state, attackerId, cleaveTarget.faction, cleaveTarget.tags, cleaveTarget.stats.attackRange);
            delete state.units[cleaveTargetId];
            tryLeaveGravestone(state, cleaveTarget, { x: cx, y: cy }, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
            if (cleaveTarget.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;
            else if (attacker.faction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
            grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
            outEvents?.push({
              type: 'UNIT_DEATH',
              unitId: cleaveTargetId,
              position: { x: cx, y: cy },
              faction: cleaveTarget.faction,
            });
            applyGhoulKillHeal(state, attackerId, cleaveTargetHpBeforeHit, outEvents);
            clearInfestedOnCreditedKill(state, attackerId);
            resolveInfestedDeath(state, cleaveTarget, outEvents);
          } else {
            applyUnitDamage(cleaveTarget, finalCleaveDamage);
            updateBerserkLatch(cleaveTarget);
          }
        }
      }
    }
  }

  // PIERCE secondary: deal the full (pre-multiplier) primary damage to the unit or building
  // on the tile directly behind the building (relative to the attacker).
  // Suppressed on CORRUPTED tile.
  // VFX-only PIERCE_DAMAGE (amount 0) is emitted even when no target is behind.
  if (
    !attackerDead &&
    !attackerOnCorrupted &&
    attacker.tags.includes(UnitTag.PIERCE)
  ) {
    const dx = buildingPosition.x - attackerPosition.x;
    const dy = buildingPosition.y - attackerPosition.y;
    const behindPos = { x: buildingPosition.x + dx, y: buildingPosition.y + dy };
    const behindInBounds =
      behindPos.y >= 0 && behindPos.y < state.grid.length &&
      behindPos.x >= 0 && behindPos.x < (state.grid[0]?.length ?? 0);
    if (behindInBounds) {
      const behindTile = state.grid[behindPos.y][behindPos.x];
      if (behindTile.unitId) {
        const rearUnit = state.units[behindTile.unitId];
        if (rearUnit) {
          const rearUnitId = behindTile.unitId;
          // ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER × standard attack damage (pre-reduction).
          // Same fix as the unit-vs-unit PIERCE case (Change 5): no second defense
          // subtraction. fullPrimaryDamage already has the front building's defense
          // factored in via calculateCombatFromStats.
          // Fix (12): friendly rear units take no damage; VFX-only event is still emitted.
          const isHostileRear = rearUnit.faction !== attackerFaction;
          if (isHostileRear) {
            const finalPierceDamage = Math.max(1, Math.round(fullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER));
            const pierceDamageOutcome = getUnitDamageOutcome(rearUnit, finalPierceDamage);
            const rearUnitHpBeforeHit = rearUnit.stats.currentHp;
            if (!suppressFloaters) {
              const { addFloater } = useFloaterStore.getState();
              addFloater({ value: finalPierceDamage, x: behindPos.x, y: behindPos.y, isEnemy: rearUnit.faction === Faction.ENEMY });
            }
            outEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: rearUnitId,
              buildingId: null,
              position: { ...behindPos },
              amount: finalPierceDamage,
              isEnemy: rearUnit.faction === Faction.ENEMY,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...buildingPosition },
            });
            if (pierceDamageOutcome.died) {
              applyUnitDamage(rearUnit, finalPierceDamage);
              recordKhyronKill(state, attackerId, rearUnit.faction, rearUnit.tags, rearUnit.stats.attackRange);
              if (rearUnit.tags.includes(UnitTag.BRANDMARKED)) {
                // BRANDMARKED: complete the transform so an Ember Demon spawns in the
                // resolved state. completeBrandmarkTransformInPlace handles tile clear,
                // unit removal, and unitsLost increment.
                completeBrandmarkTransformInPlace(state, rearUnitId, behindPos);
              } else {
                behindTile.unitId = null;
                delete state.units[rearUnitId];
                tryLeaveGravestone(state, rearUnit, behindPos, { killedByPlayerGhoul: isPlayerGhoul(state, attackerId) });
                if (rearUnit.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;
                else if (attacker.faction === Faction.PLAYER) state.gameStats.unitsKilled += 1;
              }
              grantXp(state, attackerId, XP.KILL_UNIT, suppressFloaters);
              outEvents?.push({
                type: 'UNIT_DEATH',
                unitId: rearUnitId,
                position: { ...behindPos },
                faction: rearUnit.faction,
              });
              applyGhoulKillHeal(state, attackerId, rearUnitHpBeforeHit, outEvents);
              clearInfestedOnCreditedKill(state, attackerId);
              resolveInfestedDeath(state, rearUnit, outEvents);
            } else {
              applyUnitDamage(rearUnit, finalPierceDamage);
              updateBerserkLatch(rearUnit);
            }
          } else {
            // Friendly rear unit: no damage, but emit VFX-only so the lance renders through.
            outEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: rearUnitId,
              buildingId: null,
              position: { ...behindPos },
              amount: 0,
              isEnemy: false,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...buildingPosition },
            });
          }
        }
      } else if (behindTile.buildingId) {
        const rearBuilding = state.buildings[behindTile.buildingId];
        if (rearBuilding) {
          // ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER × standard attack damage (pre-reduction).
          // Same fix: no building defense subtraction for the rear target.
          // Fix (12): friendly rear buildings take no damage; VFX-only event is still emitted.
          const isHostileRearBuilding = isAttackableEnemyBuilding(rearBuilding, attackerFaction, state.grid);
          if (isHostileRearBuilding) {
            const finalPierceBuildingDamage = Math.max(1, Math.round(fullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER));
            if (!suppressFloaters) {
              const { addFloater } = useFloaterStore.getState();
              addFloater({ value: finalPierceBuildingDamage, x: behindPos.x, y: behindPos.y, isEnemy: rearBuilding.faction === Faction.ENEMY });
            }
            outEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: null,
              buildingId: rearBuilding.id,
              position: { ...behindPos },
              amount: finalPierceBuildingDamage,
              isEnemy: rearBuilding.faction === Faction.ENEMY,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...buildingPosition },
            });
            applyPierceBuildingDamage(
              state,
              rearBuilding,
              finalPierceBuildingDamage,
              attackerId,
              attackerFaction,
              suppressFloaters,
            );
          } else {
            // Friendly rear building: no damage, but emit VFX-only so the lance renders through.
            outEvents?.push({
              type: 'PIERCE_DAMAGE',
              unitId: null,
              buildingId: rearBuilding.id,
              position: { ...behindPos },
              amount: 0,
              isEnemy: false,
              attackerPosition: { ...attackerPosition },
              primaryDefenderPosition: { ...buildingPosition },
            });
          }
        }
      } else {
        // Empty tile behind the building: emit VFX-only event (no damage).
        outEvents?.push({
          type: 'PIERCE_DAMAGE',
          unitId: null,
          buildingId: null,
          position: { ...behindPos },
          amount: 0,
          isEnemy: false,
          attackerPosition: { ...attackerPosition },
          primaryDefenderPosition: { ...buildingPosition },
        });
      }
    } else {
      // Behind tile is out of bounds: still emit VFX using the extrapolated position.
      outEvents?.push({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId: null,
        position: { ...behindPos },
        amount: 0,
        isEnemy: false,
        attackerPosition: { ...attackerPosition },
        primaryDefenderPosition: { ...buildingPosition },
      });
    }
  }
  return {
    attackerDamage: canCounter ? combatResult.attackerHpLost : 0,
    buildingDamage: combatResult.defenderHpLost,
  };
}

/**
 * Resolves an attack by a player building (e.g. watchtower) against an enemy building.
 * The target building may counter-attack if it has combat stats and the attacker is in range.
 * If the target building's HP reaches 0, it becomes neutral (same behaviour as watchtower).
 */
export function resolveBuildingAttackOnBuilding(
  state: Draft<GameState>,
  attackingBuildingId: string,
  targetBuildingId: string,
  suppressFloaters?: boolean,
): void {
  const attackingBuilding = state.buildings[attackingBuildingId];
  const targetBuilding = state.buildings[targetBuildingId];

  if (!attackingBuilding || !attackingBuilding.combatStats || !attackingBuilding.faction) return;
  if (!targetBuilding) return;

  const attackingFaction = attackingBuilding.faction;
  const targetFaction = targetBuilding.faction;

  const attackingCombatant = buildingToCombatant(attackingBuilding)!;
  const targetCombatant: Combatant = targetBuilding.combatStats
    ? buildingToCombatant(targetBuilding)!
    : {
        currentHp: targetBuilding.hp,
        maxHp: targetBuilding.maxHp,
        baseMaxHp: targetBuilding.maxHp,
        attack: 0,
        defense: 0,
        attackRange: 0,
        positionX: targetBuilding.position.x,
        positionY: targetBuilding.position.y,
        faction: targetBuilding.faction ?? Faction.ENEMY,
        tags: targetBuilding.tags,
      };

  // CRYSTAL_TOWER synergy: apply chamber bonus to the attacking tower when it attacks a building.
  attackingCombatant.attack += getCrystalTowerChamberBonus(state, attackingBuilding);

  const combatResult = calculateCombatFromStats(attackingCombatant, targetCombatant);

  const newTargetHp = targetBuilding.hp - combatResult.defenderHpLost;
  const targetDead = newTargetHp <= 0;

  // Target building can counter-attack if it has combat stats, survives, and attacker is in range
  const canCounter = targetBuilding.combatStats && !targetDead && isTileWithinEdgeCircleRange(
    targetBuilding.position.x, targetBuilding.position.y,
    attackingBuilding.position.x, attackingBuilding.position.y,
    targetBuilding.combatStats.attackRange,
  );
  const newAttackingHp = canCounter
    ? attackingBuilding.hp - combatResult.attackerHpLost
    : attackingBuilding.hp;
  const attackingDead = newAttackingHp <= 0;

  // Update game stats
  if (attackingFaction === Faction.PLAYER && targetFaction === Faction.ENEMY) {
    state.gameStats.damageDealt += combatResult.defenderHpLost;
    if (canCounter) state.gameStats.damageReceived += combatResult.attackerHpLost;
  } else if (attackingFaction === Faction.ENEMY && targetFaction === Faction.PLAYER) {
    state.gameStats.damageReceived += combatResult.defenderHpLost;
    if (canCounter) state.gameStats.damageDealt += combatResult.attackerHpLost;
  }

  if (!suppressFloaters) {
    const { addFloater } = useFloaterStore.getState();
    if (combatResult.defenderHpLost > 0) {
      addFloater({
        value: combatResult.defenderHpLost,
        x: targetBuilding.position.x,
        y: targetBuilding.position.y,
        isEnemy: targetBuilding.faction === Faction.ENEMY,
      });
    }
    if (canCounter && combatResult.attackerHpLost > 0) {
      addFloater({
        value: combatResult.attackerHpLost,
        x: attackingBuilding.position.x,
        y: attackingBuilding.position.y,
        isEnemy: attackingBuilding.faction === Faction.ENEMY,
      });
    }
  }

  // Update attacking building
  if (attackingDead) {
    if (attackingBuilding.type === BuildingType.WATCHTOWER) {
      // Watchtower goes neutral at 0 HP (so it can be recaptured)
      attackingBuilding.hp = attackingBuilding.maxHp;
      attackingBuilding.faction = null;
      attackingBuilding.hasAttackedThisTurn = false;
      attackingBuilding.specialistSlot = null;
      attackingBuilding.turnCapturedByPlayer = null;
      attackingBuilding.wasEnemyOwnedBeforeCapture = false;
      if (attackingFaction === Faction.PLAYER) state.gameStats.buildingsDestroyedByEnemy += 1;
    } else if (attackingFaction === Faction.PLAYER && targetFaction === Faction.ENEMY) {
      // Player building destroyed by enemy building counter: remove from state; apply destroy behavior
      applyBuildingDestroyEffect(state, attackingBuildingId, attackingBuilding.position, attackingBuilding.destroyBehavior);
      state.gameStats.buildingsDestroyedByEnemy += 1;
    } else if (attackingFaction === Faction.ENEMY && targetFaction === Faction.PLAYER) {
      // Enemy building destroyed by player building counter: remove from state; apply destroy behavior
      applyBuildingDestroyEffect(state, attackingBuildingId, attackingBuilding.position, attackingBuilding.destroyBehavior);
      state.gameStats.enemyBuildingsDestroyed += 1;
    }
  } else {
    attackingBuilding.hp = newAttackingHp;
    attackingBuilding.hasAttackedThisTurn = true;
  }

  // Update target building
  if (targetDead) {
    const previousTargetFaction = targetFaction;
    if (targetBuilding.type === BuildingType.WATCHTOWER) {
      // Watchtower goes neutral at 0 HP (so it can be recaptured)
      targetBuilding.hp = targetBuilding.maxHp;
      targetBuilding.faction = null;
      targetBuilding.hasAttackedThisTurn = false;
      targetBuilding.specialistSlot = null;
      targetBuilding.turnCapturedByPlayer = null;
      targetBuilding.wasEnemyOwnedBeforeCapture = false;
      if (attackingFaction === Faction.PLAYER && previousTargetFaction === Faction.ENEMY) {
        state.gameStats.enemyBuildingsDestroyed += 1;
      }
    } else if (attackingFaction === Faction.PLAYER && previousTargetFaction === Faction.ENEMY) {
      // Enemy building destroyed by player building: remove from state; apply destroy behavior
      applyBuildingDestroyEffect(state, targetBuildingId, targetBuilding.position, targetBuilding.destroyBehavior);
      state.gameStats.enemyBuildingsDestroyed += 1;
    } else if (attackingFaction === Faction.ENEMY && previousTargetFaction === Faction.PLAYER) {
      // Player building destroyed by enemy building: remove from state; apply destroy behavior
      applyBuildingDestroyEffect(state, targetBuildingId, targetBuilding.position, targetBuilding.destroyBehavior);
      state.gameStats.buildingsDestroyedByEnemy += 1;
    }
  } else {
    targetBuilding.hp = newTargetHp;
  }
}
