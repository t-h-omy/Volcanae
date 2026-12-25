/**
 * unitActions.ts — Single source of truth for player unit action availability.
 *
 * This file exposes two layers per action type:
 *   1. Capability check — Can this unit perform this action at all this turn?
 *      Based on turn-state flags, unit tags, and optional state-derived budgets.
 *   2. Target check — Is there a valid target for this action right now?
 *      Requires full game state. Returns the target(s) or an empty result.
 *
 * ── ADDING A NEW UNIT TAG THAT AFFECTS ACTION AVAILABILITY ──────────────────
 * Add the rule ONLY inside the relevant canUnit* function(s) below.
 * Do NOT add tag checks anywhere else in the codebase for this purpose.
 * Example: PREP prevents attacking after moving → rule is only in canUnitAttack.
 *
 * ── ADDING A NEW ACTION TYPE ────────────────────────────────────────────────
 * 1. Add a flag to the Unit interface in types.ts (e.g. hasHealedThisTurn).
 * 2. Add a canUnit* function here with the blocking rules.
 * 3. Add a target function here if applicable.
 * 4. Update hasUnitActed() to include the new flag.
 * 5. Update all OTHER canUnit* functions to block on the new flag if appropriate.
 * 6. Set the flag only in the action's own system file.
 * 7. Reset it in end-of-turn resets in gameStore.ts and enemySystem.ts.
 * 8. Initialize the new field on all unit creation sites.
 *
 * Current action flags: hasMovedThisTurn, hasAttackedThisTurn,
 *   hasCapturedThisTurn, hasConstructedThisTurn, hasDestroyedThisTurn,
 *   hasConsumedGravestoneThisTurn, spellsCastThisTurn.
 *
 * ── CROSS-BLOCKING RULES ────────────────────────────────────────────────────
 * Move does not block attack (move → attack is the normal sequence).
 * Any non-move action blocks everything, including further movement.
 * Attack additionally blocks if PREP tag + already moved (must attack before moving).
 */

import type { GameState } from './types';
import type { Draft } from 'immer';
import { Faction, GamePhase, UnitTag, BuildingType, UnitType, TileType, TileStatus } from './types';
import type { Unit, Building, Tile, TechId } from './types';
import { getReachableTiles } from './movementSystem';
import {
  getConstructionOptionsForTile,
  getConstructionMenuOptionsForTile,
  canUnitConvertBuilding,
  getConversionTargetsForTile,
} from './constructionSystem';
import type { ConstructionOption, ConstructionMenuOption } from './constructionSystem';
import { getUnitConstructionUnlockTechId } from './techSystem';
import { canCapture } from './captureSystem';
import { isTileWithinEdgeCircleRange } from './rangeUtils';
import { MAP, MAGE, GHOUL, ABILITIES, BUILDING_DEFINITIONS, MARKET } from './gameConfig';
import { cannotBeHealed, cannotReceiveHealing, cannotTrade, hasArrivedThisTurn, hasBuildAndCapture, isMageUnit, isMech } from './unitTraits';
import {
  canUnitCast,
  getMageCastBudget,
  getCastableSpellIds,
  getValidSpellTargets,
  isTransposeTerrainLegal,
} from './spellSystem';
import { isUnitTagSuppressed } from './tileStatusSystem';
import { getBridgeAt } from './bridgeSystem';
import { getActiveEffectParams, isSpecialistEffectActive } from './specialistSystem';
import type { TextRef } from './i18n/i18n';
import { hasRecruitmentActionLock, isRecruitmentActionAllowed } from './recruitmentActionLock';
export { canUnitCast, getMageCastBudget } from './spellSystem';

function canAffordConstruction(state: GameState | Draft<GameState>, cost: { iron: number; wood: number }): boolean {
  return state.resources.iron >= cost.iron && state.resources.wood >= cost.wood;
}

function hasAffordableMarketTrade(state: GameState | Draft<GameState>, unit: Unit): boolean {
  if (!canUnitTrade(unit, state.turn)) return false;
  const market = getTradeMarket(unit, state);
  if (!market) return false;
  if ((market.marketResourceSlots ?? []).some((offer) => {
    if (!offer) return false;
    if (offer.give.currency === 'IRON') return state.resources.iron >= offer.give.amount;
    if (offer.give.currency === 'WOOD') return state.resources.wood >= offer.give.amount;
    return state.arcaneCrystals >= offer.give.amount;
  })) return true;

  const hasAffordableSpecialist = state.arcaneCrystals >= MARKET.SPECIALIST_PRICE_CRYSTAL
    && (market.marketSpecialistSlots ?? []).some((specialistId) => specialistId !== null)
    && (
      state.globalSpecialistStorage.length < state.specialistSlotCap
      || state.globalSpecialistStorage.length > 0
    );
  return hasAffordableSpecialist;
}

function hasAffordableConstruction(
  state: GameState | Draft<GameState>,
  unit: Unit,
): boolean {
  if (!canUnitConstruct(unit)) return false;
  const options = getConstructionOptionsForTile(state, unit.position);
  if (options.some((option) => canAffordConstruction(state, option.cost))) return true;

  if (!canUnitConvertBuilding(state, unit.id)) return false;
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  const building = tile?.buildingId ? state.buildings[tile.buildingId] : undefined;
  return !!building && getConversionTargetsForTile(state, unit.position, building.type)
    .some((option) => canAffordConstruction(state, option.cost));
}

function hasExtinguishableTile(state: GameState | Draft<GameState>, unit: Unit): boolean {
  const radius = ABILITIES.EXTINGUISH_RADIUS;
  const { x, y } = unit.position;
  for (let ty = Math.max(0, y - radius); ty <= Math.min(state.grid.length - 1, y + radius); ty++) {
    for (let tx = Math.max(0, x - radius); tx <= Math.min((state.grid[ty]?.length ?? 0) - 1, x + radius); tx++) {
      if (!isTileWithinEdgeCircleRange(x, y, tx, ty, radius)) continue;
      const status = state.grid[ty][tx].status;
      if (status === TileStatus.BURNING || status === TileStatus.CORRUPTED) return true;
    }
  }
  return false;
}

function hasExecutableSpellTarget(state: GameState | Draft<GameState>, unit: Unit): boolean {
  return getCastableSpellIds(state, unit).some((spellId) => {
    const targets = getValidSpellTargets(state, unit.id, spellId);
    if (targets.length === 0) return false;

    if (spellId === 'PORTAL' && !state.pendingMagePortalFirstPos) {
      return targets.some((first, index) =>
        targets.slice(index + 1).some((second) => first.y === second.y));
    }

    if (spellId === 'TRANSPOSE' && !state.pendingTransposeFirstUnitId) {
      const candidates = targets
        .map((target) => Object.values(state.units).find((candidate) =>
          candidate.position.x === target.x && candidate.position.y === target.y))
        .filter((candidate): candidate is Unit => !!candidate);
      return candidates.some((first, index) =>
        candidates.slice(index + 1).some((second) =>
          first.faction === second.faction && isTransposeTerrainLegal(state, first, second)));
    }

    return true;
  });
}

/** Returns whether a living player unit has a legal, affordable action left this turn. */
export function canUnitPerformRemainingAction(
  state: GameState | Draft<GameState>,
  unit: Unit,
): boolean {
  if (state.phase !== GamePhase.PLAYER_TURN || unit.faction !== Faction.PLAYER || unit.stats.currentHp <= 0) return false;

  if (getMovableTiles(unit, state).size > 0) return true;
  if (getAttackTargets(unit, state.units, state.buildings, state.grid, state).size > 0) return true;
  if (getCaptureTarget(unit, state)) return true;
  if (hasAffordableConstruction(state, unit)) return true;
  if (
    canUnitBuildBridge(unit, state)
    && getBridgeBuildTargets(unit, state).length > 0
    && canAffordConstruction(state, BUILDING_DEFINITIONS[BuildingType.BRIDGE].constructionCost)
  ) return true;
  if (canUnitHeal(unit) && !isHealSuppressedByCorruption(state, unit.id) && getHealTargets(state, unit.id).length > 0) return true;
  if (hasAffordableMarketTrade(state, unit)) return true;
  if (
    canUnitSetTrap(unit, state)
    && state.resources.wood >= ABILITIES.SCOUT_TRAP_WOOD_COST
    && state.resources.iron >= ABILITIES.SCOUT_TRAP_IRON_COST
    && getTrapPlacementTargets(unit, state).length > 0
  ) return true;
  if (canUnitConsumeGravestone(unit, state)) return true;

  if (canUnitFieldwork(unit)) {
    const tile = state.grid[unit.position.y]?.[unit.position.x];
    const cost = BUILDING_DEFINITIONS[BuildingType.OUTPOST].constructionCost;
    if (
      tile
      && tile.buildingId === null
      && !tile.isRuin
      && !tile.isStrongholdRuin
      && tile.terrainType !== TileType.FOREST
      && tile.terrainType !== TileType.MOUNTAIN
      && canAffordConstruction(state, cost)
    ) return true;
  }
  if (canUnitExtinguish(unit, state) && hasExtinguishableTile(state, unit)) return true;

  if (
    canUnitCast(unit, state)
    && state.arcaneCrystals >= MAGE.SPELL_CAST_CRYSTAL_COST
    && hasExecutableSpellTarget(state, unit)
  ) return true;
  return false;
}

/** Living player units with at least one currently executable action, northmost first. */
export function getActionablePlayerUnits(state: GameState | Draft<GameState>): Unit[] {
  if (state.phase !== GamePhase.PLAYER_TURN) return [];
  return Object.values(state.units)
    .filter((unit) => canUnitPerformRemainingAction(state, unit))
    .sort((a, b) =>
      a.position.y - b.position.y
      || a.position.x - b.position.x
      || a.id.localeCompare(b.id));
}

export interface ActionableUnitCursor {
  unitId: string;
  position: Unit['position'];
}

/** Returns the next eligible unit after a saved cycle cursor, wrapping at the end. */
export function getNextActionablePlayerUnit(
  state: GameState | Draft<GameState>,
  cursor: ActionableUnitCursor | string | null,
): Unit | null {
  const units = getActionablePlayerUnits(state);
  if (units.length === 0) return null;
  if (cursor === null) return units[0];

  const unitId = typeof cursor === 'string' ? cursor : cursor.unitId;
  const currentUnit = state.units[unitId];
  const position = currentUnit?.position ?? (typeof cursor === 'string' ? null : cursor.position);
  if (!position) return units[0];

  const nextUnit = units.find((unit) =>
    unit.position.y > position.y
    || (unit.position.y === position.y && unit.position.x > position.x)
    || (
      unit.position.y === position.y
      && unit.position.x === position.x
      && unit.id.localeCompare(unitId) > 0
    ));
  return nextUnit ?? units[0];
}

// ── HELPER ───────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit has performed any non-movement action this turn.
 * Use this wherever code previously checked hasActedThisTurn on a unit.
 * For the enemy system's "is this unit done?" check, prefer this over
 * reading individual flags directly.
 */
function hasSpentMageCastBudget(
  unit: Unit,
  state?: GameState | Draft<GameState>,
): boolean {
  if (!isMageUnit(unit)) return false;
  const budget = state
    ? getMageCastBudget(state, unit)
    : Math.min(
      MAGE.MAX_CASTS_PER_TURN,
      MAGE.SPELLS_PER_TURN + (unit.concentrationCastsThisTurn ?? 0) + (unit.concentrationCharges ?? 0),
    );
  return (unit.spellsCastThisTurn ?? 0) >= budget;
}

export function hasUnitActed(
  unit: Unit,
  state?: GameState | Draft<GameState>,
): boolean {
  // A pending bloodlust charge means the unit can still attack — it has not
  // fully spent its turn, even though hasCapturedThisTurn (and similar flags)
  // are set to block non-attack actions.
  if (unit.bloodlustAttackAvailable) return false;
  return (
    unit.hasAttackedThisTurn ||
    unit.hasCapturedThisTurn ||
    unit.hasTradedThisTurn ||
    unit.hasConstructedThisTurn ||
    unit.hasDestroyedThisTurn ||
    unit.hasConsumedGravestoneThisTurn ||
    hasSpentMageCastBudget(unit, state)
  );
}

export function hasPerformedAttackThisTurn(unit: Unit, turn: number): boolean {
  return unit.hasAttackedThisTurn && unit.lastAttackTurn === turn;
}

export function tookNoActionThisTurn(unit: Unit): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  return (
    !unit.hasMovedThisTurn &&
    !unit.hasAttackedThisTurn &&
    !unit.hasCapturedThisTurn &&
    !unit.hasTradedThisTurn &&
    !unit.hasConstructedThisTurn &&
    !unit.hasDestroyedThisTurn &&
    (unit.spellsCastThisTurn ?? 0) === 0
  );
}

export function hasOpenPostAttackMove(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  return unit.faction === Faction.PLAYER
    && unit.tags.includes(UnitTag.HIT_AND_RUN)
    && hasPerformedAttackThisTurn(unit, state.turn)
    && canUnitMove(unit, state);
}

export function getRemainingActions(
  state: GameState | Draft<GameState>,
  unit: Unit,
): { move: boolean; attack: boolean; capture: boolean; construct: boolean; cast: boolean; trade: boolean } {
  const castBudget = getMageCastBudget(state, unit);
  const remaining = {
    move: !unit.hasMovedThisTurn,
    attack: !unit.hasAttackedThisTurn && canUnitAttack(unit, state),
    capture: hasBuildAndCapture(unit) && !unit.hasCapturedThisTurn,
    construct: hasBuildAndCapture(unit) && !unit.hasConstructedThisTurn,
    cast: isMageUnit(unit) && (unit.spellsCastThisTurn ?? 0) < castBudget,
    trade: canUnitTrade(unit, state.turn),
  };
  const grants = unit.recruitmentActionGrants;
  if (unit.faction !== Faction.PLAYER || !grants) return remaining;

  const allowed = new Set(grants.actions);
  return {
    move: remaining.move && allowed.has('move'),
    attack: remaining.attack && allowed.has('attack'),
    capture: remaining.capture && allowed.has('capture'),
    construct: remaining.construct && allowed.has('construct'),
    cast: remaining.cast && allowed.has('cast'),
    trade: remaining.trade && allowed.has('trade'),
  };
}

export function isUnitDisplayExhausted(unit: Unit, state: GameState): boolean {
  if (
    hasRecruitmentActionLock(unit)
    && unit.recruitmentActionGrants?.turn === state.turn
  ) return !canUnitPerformRemainingAction(state, unit);

  const isRecruitedThisTurn = (unit.recruitedOnTurn ?? 0) === state.turn && state.turn > 0;
  if (isRecruitedThisTurn && !unit.tags.includes(UnitTag.READY)) return true;
  if (canUnitConsumeGravestone(unit, state)) return false;

  // HIT_AND_RUN remains active while its post-attack move is available, even
  // when no destination is currently open because another unit may move away.
  if (hasOpenPostAttackMove(unit, state)) {
    return false;
  }

  const noAttackTargets = (() => {
    if (unit.faction !== Faction.PLAYER) return false;
    if (hasUnitActed(unit, state)) return false;
    if (isMageUnit(unit) && canUnitCast(unit, state) && state.arcaneCrystals >= 1) return false;
    if (
      canUnitSetTrap(unit, state) &&
      state.resources.wood >= ABILITIES.SCOUT_TRAP_WOOD_COST &&
      state.resources.iron >= ABILITIES.SCOUT_TRAP_IRON_COST &&
      getTrapPlacementTargets(unit, state).length > 0
    ) return false;
    if (!unit.hasMovedThisTurn && !unit.bloodlustAttackAvailable) return false;
    return getAttackTargets(unit, state.units, state.buildings, state.grid, state).size === 0;
  })();

  return hasUnitActed(unit, state) || noAttackTargets;
}

export function applySpawnActionFlags(unit: Unit): Unit {
  const startsReady = unit.tags.includes(UnitTag.READY);
  const spent = !startsReady;
  unit.hasMovedThisTurn = spent;
  unit.hasAttackedThisTurn = spent;
  unit.hasCapturedThisTurn = spent;
  unit.hasTradedThisTurn = spent;
  unit.hasConstructedThisTurn = spent;
  unit.hasDestroyedThisTurn = spent;
  unit.hasConsumedGravestoneThisTurn = spent;
  return unit;
}

/** Whether this Ghoul may consume the Gravestone on its current tile this turn. */
export function canUnitConsumeGravestone(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (state.phase !== GamePhase.PLAYER_TURN) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  const canProgress = unit.tags.includes(UnitTag.GRAVE_CONSUME) && unit.level < GHOUL.MAX_LEVEL;
  const canHeal = unit.tags.includes(UnitTag.GRAVE_HEAL) && !unit.tags.includes(UnitTag.BRANDMARKED);
  if (!canProgress && !canHeal) return false;
  if (unit.pinnedUntilTurn > 0 || unit.bloodlustAttackAvailable) return false;
  if (unit.hasConsumedGravestoneThisTurn || hasUnitActed(unit, state)) return false;
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  if (!tile?.buildingId) return false;
  const building = state.buildings[tile.buildingId];
  return building?.type === BuildingType.GRAVESTONE && building.faction === Faction.PLAYER;
}

// ── MOVE ─────────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to move this turn.
 * Does NOT check whether any reachable tiles exist.
 *
 * Blocking rules:
 *   - hasMovedThisTurn: already moved
 *   - any non-move action flag: non-move actions end the unit's turn entirely
 *     EXCEPTION: HIT_AND_RUN — a unit with HIT_AND_RUN may move before AND after attacking
 *
 * Tag rules: STONE_SKIN prevents voluntary movement.
 * To add a tag that restricts movement, add it here and only here.
 */
export function canUnitMove(
  unit: Unit,
  _state?: GameState | Draft<GameState>,
): boolean {
  if (!isRecruitmentActionAllowed(unit, 'move')) return false;
  if (unit.tags.includes(UnitTag.STONE_SKIN)) return false;
  if (unit.pinnedUntilTurn > 0) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  // HIT_AND_RUN: can move before attacking (if not yet moved) OR after attacking (post-attack move, once per turn)
  if (unit.tags.includes(UnitTag.HIT_AND_RUN)) {
    if ((unit.spellsCastThisTurn ?? 0) >= 1) return false;
    if (unit.hasUsedPostAttackMoveThisTurn) return false;
    if (unit.hasAttackedThisTurn) return true; // post-attack move available
    if (unit.hasMovedThisTurn) return false;   // pre-attack move already used
    return true;
  }
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if ((unit.spellsCastThisTurn ?? 0) >= 1) return false;
  return true;
}

/**
 * Returns the set of tile keys ("x,y") the unit can legally move to.
 * Returns an empty set if canUnitMove is false.
 */
export function getMovableTiles(
  unit: Unit,
  state: GameState | Draft<GameState>,
): Set<string> {
  if (!canUnitMove(unit, state)) return new Set();
  const positions = getReachableTiles(state, unit.id);
  const keys = new Set<string>();
  for (const pos of positions) {
    keys.add(`${pos.x},${pos.y}`);
  }
  return keys;
}

// ── ATTACK ───────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to attack this turn.
 * Does NOT check whether any attack targets are in range.
 *
 * Blocking rules:
 *   - hasAttackedThisTurn: already attacked
 *   - any other non-move action flag: unit is spent
 *
 * Tag rules:
 *   PREP — cannot attack after moving (attack must come before or instead of move)
 *
 * To add a tag that restricts attack, add it here and only here.
 */
export function canUnitAttack(
  unit: Unit,
  state?: GameState | Draft<GameState>,
): boolean {
  if (!isRecruitmentActionAllowed(unit, 'attack')) return false;
  if (unit.pinnedUntilTurn > 0) return false;
  // A pending bloodlust second-attack bypasses the "spent" flags that were
  // intentionally set by the bloodlust logic to block all non-attack actions
  // after the kill. hasAttackedThisTurn was already reset to false.
  if (unit.bloodlustAttackAvailable) return true;
  if (unit.hasAttackedThisTurn) return false;
  if (hasSpentMageCastBudget(unit, state)) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  if (unit.hasMovedThisTurn && unit.tags.includes(UnitTag.PREP)) return false;
  if (unit.tags.includes(UnitTag.PASSIVE)) return false;
  return true;
}

/** Returns the unit's effective attack range, including derived specialist bonuses. */
export function getUnitAttackRange(
  unit: Unit,
  state?: GameState | Draft<GameState>,
): number {
  let attackRange = unit.stats.attackRange;
  if (state && unit.faction === Faction.PLAYER && unit.type === UnitType.SCOUT) {
    const params = getActiveEffectParams(state, 'SCOUT_RANGE_BONUS');
    attackRange += Number(params?.bonus ?? 0);
  }
  return attackRange;
}

export function isAttackableEnemyUnit(
  target: Unit,
  attackerFaction: Faction,
  grid: Tile[][],
): boolean {
  if (target.faction === attackerFaction) return false;
  const ts = target.tunnelState;
  if (ts === 'DIGGING_IN' || ts === 'UNDERGROUND' || ts === 'EMERGING') return false;
  if (!grid[target.position.y]?.[target.position.x]?.isRevealed) return false;
  return true;
}

/** Return the legally attackable hostile unit candidates before Taunt filtering. */
export function getAttackableUnitTargets(
  unit: Unit,
  units: Record<string, Unit>,
  grid: Tile[][],
  state?: GameState | Draft<GameState>,
  attackRangeOverride?: number,
): Unit[] {
  if (!canUnitAttack(unit, state)) return [];
  const attackRange = attackRangeOverride ?? getUnitAttackRange(unit, state);
  return Object.values(units).filter((other) =>
    isAttackableEnemyUnit(other, unit.faction, grid)
    && isTileWithinEdgeCircleRange(
      unit.position.x, unit.position.y,
      other.position.x, other.position.y,
      attackRange,
    ));
}

/** Apply the shared, faction-agnostic Taunt restriction to legal unit targets. */
export function getTauntRestrictedAttackTargets<T extends Pick<Unit, 'tags'>>(
  legalTargets: T[],
  fallbackTargets: T[] = legalTargets,
): T[] {
  if (!legalTargets.some((target) => target.tags.includes(UnitTag.TAUNT))) return fallbackTargets;
  return legalTargets.filter((target) => target.tags.includes(UnitTag.TAUNT));
}

/** Return legal hostile unit targets for a building attack, applying Taunt after range and visibility checks. */
export function getBuildingAttackableUnitTargets(
  building: Building,
  units: Record<string, Unit>,
  grid: Tile[][],
  excludedUnitIds: ReadonlySet<string> = new Set(),
): Unit[] {
  if (!building.combatStats || !building.faction) return [];
  const faction = building.faction;
  const attackRange = building.combatStats.attackRange;
  const legalTargets = Object.values(units).filter((unit) =>
    !excludedUnitIds.has(unit.id)
    && isAttackableEnemyUnit(unit, faction, grid)
    && isTileWithinEdgeCircleRange(
      building.position.x,
      building.position.y,
      unit.position.x,
      unit.position.y,
      attackRange,
    ));
  return getTauntRestrictedAttackTargets(legalTargets);
}

/** Tile keys for legal hostile unit targets excluded only by another legal Taunt target. */
export function getTauntBlockedAttackTargetKeys(
  attacker: Unit,
  units: Record<string, Unit>,
  grid: Tile[][],
  state?: GameState | Draft<GameState>,
): Set<string> {
  const legalTargets = getAttackableUnitTargets(attacker, units, grid, state);
  const restrictedTargets = new Set(getTauntRestrictedAttackTargets(legalTargets));
  return new Set(
    legalTargets
      .filter((target) => !restrictedTargets.has(target))
      .map((target) => `${target.position.x},${target.position.y}`),
  );
}

const ATTACK_TARGET_REASONS = {
  TAUNT_REQUIRED: { key: 'reason.attack.tauntRequired' },
} satisfies Record<string, TextRef>;

/** Explain why an otherwise legal unit target is blocked by another legal Taunt target. */
export function explainInvalidAttackTarget(
  attacker: Unit,
  units: Record<string, Unit>,
  grid: Tile[][],
  state: GameState | Draft<GameState>,
  position: { x: number; y: number },
): TextRef | null {
  const legalTargets = getAttackableUnitTargets(attacker, units, grid, state);
  const target = legalTargets.find((candidate) =>
    candidate.position.x === position.x && candidate.position.y === position.y);
  if (!target || target.tags.includes(UnitTag.TAUNT)) return null;
  return getTauntRestrictedAttackTargets(legalTargets).length < legalTargets.length
    ? ATTACK_TARGET_REASONS.TAUNT_REQUIRED
    : null;
}

export function isAttackableEnemyBuilding(
  target: Building,
  attackerFaction: Faction,
  grid: Tile[][],
): boolean {
  if (target.faction === null || target.faction === attackerFaction) return false;
  if (target.maxHp <= 0 || target.combatStats === null) return false;
  if (target.type === BuildingType.INFERNALSANCTUM) return false;
  if (!grid[target.position.y]?.[target.position.x]?.isRevealed) return false;
  return true;
}

export function anyAttackableEnemyTargetInRange(
  units: Record<string, Unit>,
  buildings: Record<string, Building>,
  grid: Tile[][],
  fromX: number,
  fromY: number,
  range: number,
  attackerFaction: Faction,
): boolean {
  for (const unit of Object.values(units)) {
    if (!unit) continue;
    if (!isAttackableEnemyUnit(unit, attackerFaction, grid)) continue;
    if (isTileWithinEdgeCircleRange(fromX, fromY, unit.position.x, unit.position.y, range)) {
      return true;
    }
  }
  for (const building of Object.values(buildings)) {
    if (!building) continue;
    if (!isAttackableEnemyBuilding(building, attackerFaction, grid)) continue;
    if (isTileWithinEdgeCircleRange(fromX, fromY, building.position.x, building.position.y, range)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the set of tile keys ("x,y") containing valid attack targets.
 * Includes revealed enemy units and revealed enemy buildings with combat stats.
 * Returns an empty set if canUnitAttack is false.
 */
export function getAttackTargets(
  unit: Unit,
  units: Record<string, Unit>,
  buildings: Record<string, Building>,
  grid: Tile[][],
  state?: GameState | Draft<GameState>,
  attackRangeOverride?: number,
): Set<string> {
  const keys = new Set<string>();
  if (!canUnitAttack(unit, state)) return keys;
  const attackRange = attackRangeOverride ?? getUnitAttackRange(unit, state);

  const legalUnitTargets = getAttackableUnitTargets(unit, units, grid, state, attackRange);
  const allLegalUnitTargetKeys = new Set(legalUnitTargets.map((other) => `${other.position.x},${other.position.y}`));
  for (const other of getTauntRestrictedAttackTargets(legalUnitTargets)) {
    keys.add(`${other.position.x},${other.position.y}`);
  }

  // Enemy buildings with combat stats on revealed tiles (skip tiles already
  // covered by an enemy unit — the unit takes priority as the attack target).
  // INFERNALSANCTUM is capture-only and cannot be directly attacked.
  for (const b of Object.values(buildings)) {
    if (!isAttackableEnemyBuilding(b, unit.faction, grid)) continue;
    const key = `${b.position.x},${b.position.y}`;
    if (allLegalUnitTargetKeys.has(key) || keys.has(key)) continue;
    const inRange = isTileWithinEdgeCircleRange(
      unit.position.x, unit.position.y,
      b.position.x, b.position.y,
      attackRange,
    );
    if (inRange) {
      keys.add(key);
    }
  }

  return keys;
}

// ── CAPTURE ──────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to capture a building this turn.
 * Does NOT check whether a capturable building is on the unit's tile.
 *
 * Blocking rules:
 *   - hasCapturedThisTurn: already captured
 *   - hasMovedThisTurn: move blocks capture
 *   - arrival on the current tile this turn blocks capture
 *   - any other non-move action flag: unit is spent
 *
 * Tag rules:
 *   BUILDANDCAPTURE — only units with this tag can capture.
 *
 * To add a tag that restricts capture, add it here and only here.
 */
export function canUnitCapture(unit: Unit, turn: number): boolean {
  if (!isRecruitmentActionAllowed(unit, 'capture')) return false;
  if (unit.pinnedUntilTurn > 0) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasMovedThisTurn) return false;
  if (hasArrivedThisTurn(unit, turn)) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  if (!hasBuildAndCapture(unit)) return false;
  return true;
}

/**
 * Returns the capturable building on the unit's tile, or null if none.
 * Uses captureSystem.canCapture for the full precondition check (same tile,
 * faction mismatch, etc.).
 */
export function getCaptureTarget(
  unit: Unit,
  state: GameState | Draft<GameState>,
): Building | null {
  if (!canUnitCapture(unit, state.turn)) return null;
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  if (!tile?.buildingId) return null;
  const building = state.buildings[tile.buildingId];
  if (!building) return null;
  if (!canCapture(state, unit.id, building.id)) return null;
  return building;
}

// ── TRADE ─────────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit may open the Market Trade panel this turn.
 *
 * Blocking rules (mirror capture):
 *   - ENEMY faction: only player units may trade
 *   - SUMMONED and MECH tags: these units may not trade
 *   - hasMovedThisTurn: must not have moved this turn
 *   - arrival on the current tile this turn blocks trade
 *   - hasTradedThisTurn: already completed a trade this turn
 *
 * Does NOT check whether the unit is standing on a Market tile.
 * Use getTradeMarket for that.
 */
export function canUnitTrade(unit: Unit, turn: number): boolean {
  if (!isRecruitmentActionAllowed(unit, 'trade')) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  if (cannotTrade(unit)) return false;
  if (unit.hasMovedThisTurn) return false;
  if (hasArrivedThisTurn(unit, turn)) return false;
  if (unit.hasTradedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  return true;
}

/**
 * Returns the Market building on the unit's tile, or null if none is present.
 * Does NOT check canUnitTrade — callers may call this independently.
 */
export function getTradeMarket(
  unit: Unit,
  state: GameState | Draft<GameState>,
): Building | null {
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  if (!tile?.buildingId) return null;
  const building = state.buildings[tile.buildingId];
  if (!building) return null;
  if (building.type !== BuildingType.MARKET) return null;
  return building;
}

// ── CONSTRUCT ────────────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to construct a building this turn.
 * Does NOT check whether the unit's tile supports construction.
 *
 * Blocking rules:
 *   - hasConstructedThisTurn: already constructed
 *   - hasMovedThisTurn: move blocks construct
 *   - any other non-move action flag: unit is spent
 *
 * Tag rules:
 *   BUILDANDCAPTURE — only units with this tag can construct.
 *
 * To add a tag that restricts construction, add it here and only here.
 */
export function canUnitConstruct(unit: Unit): boolean {
  if (!isRecruitmentActionAllowed(unit, 'construct')) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  if (!hasBuildAndCapture(unit)) return false;
  return true;
}

/** Display-only eligibility; never use this to authorize construction. */
export function canUnitPreviewConstruction(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (unit.faction !== Faction.PLAYER) return false;
  const hasConstructionTag = hasBuildAndCapture(unit);
  if (!hasConstructionTag && getUnitConstructionUnlockTechId(state, unit.type) === null) return false;
  const previewUnit = hasConstructionTag
    ? unit
    : { ...unit, tags: [...unit.tags, UnitTag.BUILDANDCAPTURE] };
  return canUnitConstruct(previewUnit)
    && getConstructionMenuOptionsForTile(state, unit.position).length > 0;
}

/** Unit capability locks take precedence over building locks in the display menu. */
export function getConstructionMenuUnlockTechId(
  state: Pick<GameState, 'techNodes'>,
  unit: Unit,
  option: ConstructionMenuOption,
): TechId | null {
  if (!hasBuildAndCapture(unit)) {
    const unitUnlockTechId = getUnitConstructionUnlockTechId(state, unit.type);
    if (unitUnlockTechId !== null) return unitUnlockTechId;
  }
  return option.buildingUnlocked ? null : option.buildingUnlockTechId;
}

/** Display-only stable partition; keep the tile's fixed order within each group. */
export function sortConstructionMenuOptions(
  state: Pick<GameState, 'techNodes' | 'resources'>,
  unit: Unit,
  options: readonly ConstructionMenuOption[],
): ConstructionMenuOption[] {
  const buildable: ConstructionMenuOption[] = [];
  const unavailable: ConstructionMenuOption[] = [];
  for (const option of options) {
    const canBuild = canUnitConstruct(unit)
      && option.buildingUnlocked
      && getConstructionMenuUnlockTechId(state, unit, option) === null
      && state.resources.iron >= option.cost.iron
      && state.resources.wood >= option.cost.wood;
    (canBuild ? buildable : unavailable).push(option);
  }
  return [...buildable, ...unavailable];
}

/**
 * Returns the list of buildings the unit can construct on its current tile.
 * Returns an empty array if canUnitConstruct is false or the tile has no options.
 */
export function getConstructionTargets(
  unit: Unit,
  state: GameState | Draft<GameState>,
): ConstructionOption[] {
  if (!canUnitConstruct(unit)) return [];
  return getConstructionOptionsForTile(state, unit.position);
}

// ── HEAL (PATCHUP) ─────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to heal an adjacent unit this turn.
 *
 * Blocking rules:
 *   - hasMovedThisTurn: must not have moved
 *   - hasAttackedThisTurn: must not have attacked (heal uses the attack slot)
 *   - any other non-move action flag: unit is spent
 *
 * Tag rules:
 *   PATCHUP — only units with this tag can heal.
 */
export function canUnitHeal(unit: Unit): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (cannotBeHealed(unit)) return false;
  if (!unit.tags.includes(UnitTag.PATCHUP)) return false;
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  return true;
}

export function isHealSuppressedByCorruption(
  state: GameState | Draft<GameState>,
  unitId: string,
): boolean {
  const unit = state.units[unitId];
  if (!unit || !canUnitHeal(unit)) return false;
  return isUnitTagSuppressed(state, unit, UnitTag.PATCHUP);
}

const ABILITY_TARGET_REASONS: Record<string, TextRef> = {
  HEAL_BRANDMARKED: { key: 'reason.heal.brandmarked' },
  HEAL_SUMMONED: { key: 'reason.heal.summoned' },
  HEAL_MECH: { key: 'reason.heal.mech' },
  BRIDGE_ENDPOINTS: { key: 'reason.bridge.endpoints' },
  TRAP_OUT_OF_RANGE: { key: 'reason.trap.outOfRange' },
  TRAP_UNIT_ON_TILE: { key: 'reason.trap.unitOnTile' },
  TRAP_BUILDING_ON_TILE: { key: 'reason.trap.buildingOnTile' },
  TRAP_RUIN: { key: 'reason.trap.ruin' },
  TRAP_TERRAIN: { key: 'reason.trap.terrain' },
  TRAP_LAVA: { key: 'reason.trap.lava' },
} as const;

/**
 * Returns the IDs of adjacent (distance = 1, orthogonal + diagonal) friendly
 * units whose currentHp < maxHp.
 * Keep this rule set aligned with explainInvalidHealTarget.
 */
export function getHealTargets(
  state: GameState | Draft<GameState>,
  unitId: string,
): string[] {
  const unit = state.units[unitId];
  if (!unit) return [];
  const targets: string[] = [];
  const { x, y } = unit.position;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
      const tile = state.grid[ny][nx];
      if (!tile.unitId) continue;
      const other = state.units[tile.unitId];
      if (!other) continue;
      if (other.faction !== unit.faction) continue;
      if (other.stats.currentHp <= 0 || cannotReceiveHealing(other)) continue;
      if (other.stats.currentHp >= other.stats.maxHp) continue;
      targets.push(other.id);
    }
  }
  return targets;
}

/** Returns a curated invalid-target reason for heal mode. Keep this rule set aligned with getHealTargets. */
export function explainInvalidHealTarget(
  state: GameState | Draft<GameState>,
  healerId: string,
  pos: { x: number; y: number },
): TextRef | null {
  const healer = state.units[healerId];
  if (!healer) return null;
  if (!isTileWithinEdgeCircleRange(healer.position.x, healer.position.y, pos.x, pos.y, 1)) {
    return null;
  }
  const tile = state.grid[pos.y]?.[pos.x];
  if (!tile?.unitId) return null;
  const target = state.units[tile.unitId];
  if (!target) return null;
  if (target.faction !== healer.faction) return null;
  if (target.stats.currentHp > 0 && target.tags.includes(UnitTag.BRANDMARKED)) {
    return ABILITY_TARGET_REASONS.HEAL_BRANDMARKED;
  }
  if (isMech(target)) {
    return ABILITY_TARGET_REASONS.HEAL_MECH;
  }
  if (target.stats.currentHp > 0 && cannotBeHealed(target)) {
    return ABILITY_TARGET_REASONS.HEAL_SUMMONED;
  }
  return null;
}

// ── FIELDWORK ───────────────────────────────────────────────────────────────

/**
 * Returns true if the unit is allowed to perform the fieldwork action this turn.
 * Fieldwork sacrifices the unit to build an Outpost at its position.
 *
 * Blocking rules:
 *   - hasMovedThisTurn: must not have moved
 *   - hasAttackedThisTurn: must not have attacked
 *   - hasConstructedThisTurn: must not have constructed
 *   - any other non-move action flag: unit is spent
 *
 * Tag rules:
 *   FIELDWORK — only units with this tag can fieldwork.
 */
export function canUnitFieldwork(unit: Unit): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (!unit.tags.includes(UnitTag.FIELDWORK)) return false;
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  return true;
}

// ── BRIDGE BUILD ─────────────────────────────────────────────────────────────

/** A valid target for the Build Bridge action. */
export interface BridgeBuildTarget {
  pos: { x: number; y: number };
  orientation: 'EW' | 'NS';
}

/**
 * Returns true if the unit is allowed to build a bridge this turn.
 * Does NOT check whether any valid bridge targets exist.
 *
 * Blocking rules (mirrors canUnitConstruct, but keyed on BRIDGE_BUILDER):
 *   - PLAYER faction required
 *   - BRIDGE_BUILDER tag required
 *   - BRIDGE must be unlocked
 *   - hasMovedThisTurn, hasAttackedThisTurn, hasConstructedThisTurn,
 *     hasCapturedThisTurn, hasDestroyedThisTurn — all block the action
 */
export function canUnitBuildBridge(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  if (!unit.tags.includes(UnitTag.BRIDGE_BUILDER)) return false;
  if (!state.unlockedBuildings.includes(BuildingType.BRIDGE)) return false;
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  return true;
}

/**
 * Returns all valid bridge-build targets for the given unit.
 *
 * For each orthogonal direction D from the unit's position:
 *   - C = unit.pos + D (the canyon tile to bridge)
 *   - Valid iff:
 *     1. C is in bounds
 *     2. C.terrainType === CANYON
 *     3. C is not lava
 *     4. No bridge already on C
 *     5. Existing bridges directly before or beyond C may be endpoints if
 *        their orientation matches; all other adjacent bridges are disallowed
 *     6. The far tile (C + D) is in bounds and is walkable or a matching bridge
 * - orientation: (D is horizontal) → 'EW', else 'NS'
 * Keep this rule set aligned with explainInvalidBridgeTarget.
 */
export function getBridgeBuildTargets(
  unit: Unit,
  state: GameState | Draft<GameState>,
): BridgeBuildTarget[] {
  const { x, y } = unit.position;
  const targets: BridgeBuildTarget[] = [];
  // Orthogonal directions only
  const orthogonals: [number, number, 'EW' | 'NS'][] = [
    [1, 0, 'EW'],
    [-1, 0, 'EW'],
    [0, 1, 'NS'],
    [0, -1, 'NS'],
  ];
  for (const [dx, dy, orientation] of orthogonals) {
    const cx = x + dx;
    const cy = y + dy;
    // C must be in bounds
    if (cx < 0 || cx >= MAP.GRID_WIDTH || cy < 0 || cy >= MAP.GRID_HEIGHT) continue;
    const cTile = state.grid[cy][cx];
    // C must be a CANYON tile
    if (cTile.terrainType !== TileType.CANYON) continue;
    // C must not be lava
    if (cTile.isLava) continue;
    // No bridge already on C
    if (getBridgeAt(state, cx, cy)) continue;
    // Bridges can only connect through aligned endpoints on either side.
    let hasAdjacentBridge = false;
    for (let ndx = -1; ndx <= 1; ndx++) {
      for (let ndy = -1; ndy <= 1 && !hasAdjacentBridge; ndy++) {
        if (ndx === 0 && ndy === 0) continue;
        const nx2 = cx + ndx;
        const ny2 = cy + ndy;
        if (nx2 < 0 || nx2 >= MAP.GRID_WIDTH || ny2 < 0 || ny2 >= MAP.GRID_HEIGHT) continue;
        const adjacentBridge = getBridgeAt(state, nx2, ny2);
        if (!adjacentBridge) continue;
        const isEndpoint = ndx === dx && ndy === dy;
        const isStart = ndx === -dx && ndy === -dy;
        if ((!isEndpoint && !isStart) || (adjacentBridge.bridgeOrientation ?? 'EW') !== orientation) {
          hasAdjacentBridge = true;
        }
      }
      if (hasAdjacentBridge) break;
    }
    if (hasAdjacentBridge) continue;
    // Far tile (C + D) must be in bounds and walkable for player units
    const fx = cx + dx;
    const fy = cy + dy;
    if (fx < 0 || fx >= MAP.GRID_WIDTH || fy < 0 || fy >= MAP.GRID_HEIGHT) continue;
    const farTile = state.grid[fy][fx];
    const farBridge = getBridgeAt(state, fx, fy);
    if (farBridge) {
      if ((farBridge.bridgeOrientation ?? 'EW') !== orientation) continue;
    } else {
      if (farTile.terrainType === TileType.CANYON) continue;
      if (farTile.terrainType === TileType.WATER && farTile.status !== TileStatus.FROZEN) continue;
    }
    targets.push({ pos: { x: cx, y: cy }, orientation });
  }
  return targets;
}

/** Returns a curated invalid-target reason for bridge mode. Keep this rule set aligned with getBridgeBuildTargets. */
export function explainInvalidBridgeTarget(
  state: GameState | Draft<GameState>,
  builderId: string,
  pos: { x: number; y: number },
): TextRef | null {
  if (!state.units[builderId]) return null;
  const tile = state.grid[pos.y]?.[pos.x];
  if (!tile) return null;
  if (tile.terrainType === TileType.CANYON || tile.terrainType === TileType.WATER) {
    return ABILITY_TARGET_REASONS.BRIDGE_ENDPOINTS;
  }
  return null;
}

// ── SCOUT SET TRAP ────────────────────────────────────────────────────────────

/**
 * Returns true if the scout unit is allowed to set a trap this turn.
 *
 * Blocking rules:
 *   - PLAYER faction required
 *   - SCOUT unit type required
 *   - SCOUT_SET_TRAP specialist effect must be active
 *   - Non-movement actions block trap placement; movement may precede it.
 *
 * Note: tile eligibility (no building, no ruin) is enforced in the action
 * handler and HUD, NOT here — consistent with how fieldworkBlocked works.
 */
export function canUnitSetTrap(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  if (unit.type !== UnitType.SCOUT) return false;
  if (!isSpecialistEffectActive(state, 'SCOUT_SET_TRAP')) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  return true;
}

// ── SCOUT EXTINGUISH ──────────────────────────────────────────────────────────

/**
 * Returns true if the scout unit is allowed to use the Extinguish action this turn.
 *
 * Blocking rules:
 *   - PLAYER faction required
 *   - SCOUT unit type required
 *   - SCOUT_EXTINGUISH specialist effect must be active
 *   - hasMovedThisTurn, hasAttackedThisTurn, hasConstructedThisTurn,
 *     hasCapturedThisTurn, hasDestroyedThisTurn — all block the action
 */
export function canUnitExtinguish(
  unit: Unit,
  state: GameState | Draft<GameState>,
): boolean {
  if (hasRecruitmentActionLock(unit)) return false;
  if (unit.faction !== Faction.PLAYER) return false;
  if (unit.type !== UnitType.SCOUT) return false;
  if (!isSpecialistEffectActive(state, 'SCOUT_EXTINGUISH')) return false;
  if (unit.hasMovedThisTurn) return false;
  if (unit.hasAttackedThisTurn) return false;
  if (unit.hasConstructedThisTurn) return false;
  if (unit.hasCapturedThisTurn) return false;
  if (unit.hasDestroyedThisTurn) return false;
  if (unit.hasConsumedGravestoneThisTurn) return false;
  if (unit.hasTradedThisTurn) return false;
  return true;
}

/**
 * Returns true if the given tile is eligible for trap placement by the Scout
 * with the given id.
 *
 * Validity rules:
 *   - Tile must be in bounds
 *   - No unit on the tile, OR the unit is the placing Scout itself
 *   - No building on the tile
 *   - Not a ruin or stronghold ruin
 *   - Terrain not CANYON, WATER, FOREST, or MOUNTAIN
 *   - Not lava
 */
export function isTrapTileClear(
  state: GameState | Draft<GameState>,
  x: number,
  y: number,
  placingUnitId: string,
): boolean {
  const tile = state.grid[y]?.[x];
  if (!tile) return false;
  if (tile.unitId !== null && tile.unitId !== placingUnitId) return false;
  if (tile.buildingId !== null) return false;
  if (tile.isRuin || tile.isStrongholdRuin) return false;
  if (
    tile.terrainType === TileType.CANYON ||
    tile.terrainType === TileType.WATER ||
    tile.terrainType === TileType.FOREST ||
    tile.terrainType === TileType.MOUNTAIN
  ) return false;
  if (tile.isLava) return false;
  return true;
}

/**
 * Returns all tile coordinates within SCOUT_TRAP_PLACE_RANGE of the Scout
 * that are valid trap placement targets (own tile included).
 */
export function getTrapPlacementTargets(
  unit: Unit,
  state: GameState | Draft<GameState>,
): Array<{ x: number; y: number }> {
  const { x, y } = unit.position;
  const mapWidth = state.grid[0]?.length ?? 0;
  const mapHeight = state.grid.length;
  const results: Array<{ x: number; y: number }> = [];
  // Include own tile (range 0) plus tiles within range
  for (let ty = Math.max(0, y - ABILITIES.SCOUT_TRAP_PLACE_RANGE); ty <= Math.min(mapHeight - 1, y + ABILITIES.SCOUT_TRAP_PLACE_RANGE); ty++) {
    for (let tx = Math.max(0, x - ABILITIES.SCOUT_TRAP_PLACE_RANGE); tx <= Math.min(mapWidth - 1, x + ABILITIES.SCOUT_TRAP_PLACE_RANGE); tx++) {
      if (!isTileWithinEdgeCircleRange(x, y, tx, ty, ABILITIES.SCOUT_TRAP_PLACE_RANGE) && !(tx === x && ty === y)) continue;
      if (isTrapTileClear(state, tx, ty, unit.id)) {
        results.push({ x: tx, y: ty });
      }
    }
  }
  return results;
}

/** Returns a curated invalid-target reason for trap placement mode. Keep aligned with isTrapTileClear. */
export function explainInvalidTrapTarget(
  state: GameState | Draft<GameState>,
  setterId: string,
  pos: { x: number; y: number },
): TextRef | null {
  const setter = state.units[setterId];
  if (!setter) return null;
  const { x, y } = pos;
  // Out of range check (own tile is always in range)
  const inRange = (x === setter.position.x && y === setter.position.y) ||
    isTileWithinEdgeCircleRange(setter.position.x, setter.position.y, x, y, ABILITIES.SCOUT_TRAP_PLACE_RANGE);
  if (!inRange) return ABILITY_TARGET_REASONS.TRAP_OUT_OF_RANGE;
  const tile = state.grid[y]?.[x];
  if (!tile) return null;
  if (tile.isLava) return ABILITY_TARGET_REASONS.TRAP_LAVA;
  if (tile.isRuin || tile.isStrongholdRuin) return ABILITY_TARGET_REASONS.TRAP_RUIN;
  if (
    tile.terrainType === TileType.CANYON ||
    tile.terrainType === TileType.WATER ||
    tile.terrainType === TileType.FOREST ||
    tile.terrainType === TileType.MOUNTAIN
  ) return ABILITY_TARGET_REASONS.TRAP_TERRAIN;
  if (tile.buildingId !== null) return ABILITY_TARGET_REASONS.TRAP_BUILDING_ON_TILE;
  if (tile.unitId !== null && tile.unitId !== setterId) return ABILITY_TARGET_REASONS.TRAP_UNIT_ON_TILE;
  return null;
}
