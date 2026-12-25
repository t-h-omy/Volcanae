/**
 * Movement system module for Volcanae.
 * Implements unit movement logic with reachability calculation.
 */

import type { GameState, Position, Unit } from './types';
import type { Draft } from 'immer';
import { BuildingType, Faction, TileType, TileStatus, UnitTag } from './types';
import { isToTheFrontActive } from './techAbilityRules';
import { MAP, ABILITIES } from './gameConfig';
import { getTilesWithinEdgeCircleRange } from './rangeUtils';
import { useFloaterStore } from './floaterStore';
import { t } from './i18n/i18n';
import { cleanupRoostedUnits } from './buildingRemoval';
import { getBridgeAt, canTraverseEdge } from './bridgeSystem';
import type { GameEvent } from './gameEvents';
import { tryLeaveGravestone, updateBerserkLatch } from './combatSystem';
import { applyUnitDamage } from './unitDamage';
import { resolveInfestedDeath } from './infestedSystem';
import { cleanupPortals, getMagePortalAtPosition, isMagePortalExitAvailable, resolvePortalEntry } from './portalSystem';
import { isUnitTagSuppressed } from './tileStatusSystem';
import { isRecruitmentActionAllowed } from './recruitmentActionLock';

// ============================================================================
// MOVEMENT CALCULATIONS
// ============================================================================

// 8-directional movement vectors shared by getReachableTiles and other helpers.
const MOVE_DIRECTIONS: [number, number][] = [
  [-1, -1], [0, -1], [1, -1],
  [-1,  0],          [1,  0],
  [-1,  1], [0,  1], [1,  1],
];

/**
 * Returns true if `unit` may legally STAND on tile (x, y) under the terrain
 * occupancy rules. This models final-tile occupancy only — not pathing,
 * bridge direction rules, fog, lava, unit/building occupancy, or portals.
 *
 * Rules:
 *  - FLYING units may occupy CANYON and WATER tiles.
 *  - Non-flying units may occupy CANYON only when a BRIDGE stands on it.
 *  - Non-flying player units may occupy WATER only when it is FROZEN.
 *  - Non-flying enemy units may never occupy WATER (frozen or not).
 */
export function canUnitOccupyTerrain(
  state: GameState | Draft<GameState>,
  unit: Pick<Unit, 'faction' | 'tags'>,
  x: number,
  y: number,
): boolean {
  const tile = state.grid[y]?.[x];
  if (!tile) return false;
  if (unit.tags.includes(UnitTag.FLYING)) return true;
  if (tile.terrainType === TileType.CANYON) {
    return getBridgeAt(state, x, y) !== null;
  }
  if (tile.terrainType === TileType.WATER) {
    if (tile.status !== TileStatus.FROZEN) return false;
    if (unit.faction === Faction.ENEMY) return false;
  }
  return true;
}

/**
 * Gets all tiles that a unit can reach from its current position.
 *
 * Two independent checks are applied; a tile must pass both to be shown as
 * a valid movement destination:
 *
 * 1. GEOMETRIC RANGE (edge-circle):
 *    The tile must be within the unit's movement range as computed by the
 *    edge-circle system. This defines the movement-range shape independently
 *    of any blocking terrain — i.e., the visual "footprint" of the range.
 *
 * 2. PATH REACHABILITY (BFS flood-fill):
 *    A valid path must exist from the unit's current position to the tile,
 *    where every tile along the path satisfies:
 *    - Not a CANYON or WATER tile (blocks traversal for all units)
 *    - Not an undiscovered tile (player units only)
 *    - Not a lava tile (player units only — enemy units may enter lava)
 *    - Not occupied by another unit
 *    - Not occupied by a combat building, except neutral watchtowers
 *
 *    The BFS is step-limited to moveRange so that detour paths consuming
 *    more movement points than the unit possesses are rejected. The BFS
 *    explores freely (not bounded to inRangeSet) so that intermediate steps
 *    that go "outside" the geometric range shape are permitted as waypoints
 *    for paths that end inside it.
 *
 * The unit must also not have already moved this turn.
 *
 * @param state - Current game state
 * @param unitId - ID of the unit to check movement for
 * @returns Array of positions that are valid destinations
 */
export function getReachableTiles(
  state: GameState | Draft<GameState>,
  unitId: string
): Position[] {
  const unit = state.units[unitId];

  // Unit doesn't exist → nothing to do
  if (!unit) return [];

  // HIT_AND_RUN: allow a second move after attacking (post-attack move slot),
  // even though hasMovedThisTurn is true from the pre-attack move.
  const isHitAndRunPostAttack =
    unit.tags.includes(UnitTag.HIT_AND_RUN) &&
    unit.hasAttackedThisTurn &&
    !unit.hasUsedPostAttackMoveThisTurn;

  // All other units: blocked once they have moved this turn
  if (unit.hasMovedThisTurn && !isHitAndRunPostAttack) {
    return [];
  }

  const unitPosition = unit.position;
  let moveRange = unit.stats.moveRange;

  // SKIRMISHER / OUTRIDER tags: bonus movement range
  if (unit.faction === Faction.PLAYER) {
    if (unit.tags.includes(UnitTag.SKIRMISHER)) {
      moveRange += ABILITIES.SKIRMISHER_MOVE_BONUS;
    } else if (unit.tags.includes(UnitTag.OUTRIDER)) {
      moveRange += ABILITIES.OUTRIDER_MOVE_BONUS;
    }
  }

  // TO_THE_FRONT tech: player units >N tiles south of the northmost player unit
  // get a movement bonus.
  if (isToTheFrontActive(state, unit)) {
    moveRange += ABILITIES.TO_THE_FRONT_MOVE_BONUS;
  }

  // HIT_AND_RUN post-attack move: cap range to the configured post-attack value.
  if (isHitAndRunPostAttack) {
    moveRange = Math.min(moveRange, ABILITIES.HIT_AND_RUN_POST_ATTACK_MOVE_RANGE);
  }

  // ── Check 1: geometric range ─────────────────────────────────────────────
  // Build the set of tile keys that fall within the edge-circle range.
  // This is computed without any knowledge of terrain or occupancy — it
  // represents the raw movement-range shape.
  const rangeCoords = getTilesWithinEdgeCircleRange(
    unitPosition.x,
    unitPosition.y,
    moveRange,
    MAP.GRID_WIDTH,
    MAP.GRID_HEIGHT,
  );
  const inRangeSet = new Set<string>();
  for (const { x, y } of rangeCoords) {
    if (x !== unitPosition.x || y !== unitPosition.y) {
      inRangeSet.add(`${x},${y}`);
    }
  }

  // ── Check 2: BFS path reachability ───────────────────────────────────────
  // Flood-fill from the unit's position, restricted to tiles that are also in
  // inRangeSet — the BFS may only use tiles within the geometric range as
  // waypoints. CANYON/WATER tiles block traversal entirely so a unit cannot
  // "jump" over them even when the destination lies within the geometric range.
  const visited = new Set<string>();
  const queue: Array<{ x: number; y: number; steps: number }> = [
    { x: unitPosition.x, y: unitPosition.y, steps: 0 },
  ];
  visited.add(`${unitPosition.x},${unitPosition.y}`);
  let head = 0;

  const bfsReachable: Position[] = [];

  while (head < queue.length) {
    const { x, y, steps } = queue[head++];
    if (steps >= moveRange) continue;
    if ((x !== unitPosition.x || y !== unitPosition.y) && getMagePortalAtPosition(state, { x, y })) {
      continue;
    }

    for (const [dx, dy] of MOVE_DIRECTIONS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;

      const nkey = `${nx},${ny}`;
      if (visited.has(nkey)) continue;
      // Only traverse tiles that are within the geometric movement range.
      if (!inRangeSet.has(nkey)) continue;
      visited.add(nkey);

      const tile = state.grid[ny][nx];

      // FLYING units bypass the canyon/water terrain gates entirely — they
      // soar over those tiles. LAVA is NOT bypassed (handled below): even
      // a flying unit takes the heat and burns.
      const isFlying = unit.tags.includes(UnitTag.FLYING);

      // Final-tile terrain occupancy (canyon needs a bridge, water must be
      // frozen and the unit must not be an enemy) — shared with Transpose.
      if (!canUnitOccupyTerrain(state, unit, nx, ny)) continue;
      // Bridge direction rules gate both entering a bridged canyon tile and
      // leaving a bridge tile (canTraverseEdge handles both).
      if (!isFlying && !canTraverseEdge(state, x, y, nx, ny, false)) continue;

      // Cannot enter undiscovered tiles (player units only)
      if (!tile.isRevealed && unit.faction === Faction.PLAYER) continue;

      // Cannot enter lava tiles (player units only — enemy units may enter lava)
      if (tile.isLava && unit.faction === Faction.PLAYER) continue;

      // Cannot enter tiles occupied by another unit
      if (tile.unitId !== null) continue;

      // Cannot enter tiles occupied by a building that has combat stats,
      // except for neutral watchtowers which can be moved onto (to capture them).
      // Owned watchtowers (player or enemy) block movement like other combat buildings.
      if (tile.buildingId !== null) {
        const tileBuilding = state.buildings[tile.buildingId];
        if (tileBuilding && tileBuilding.combatStats !== null) {
          const isNeutralWatchtower =
            tileBuilding.type === BuildingType.WATCHTOWER && tileBuilding.faction === null;
          if (!isNeutralWatchtower) continue;
        }
      }

      const portalAtDestination = Object.values(state.portals).find((portal) =>
        (portal.entrancePos.x === nx && portal.entrancePos.y === ny)
        || (portal.exitPos.x === nx && portal.exitPos.y === ny));
      if (portalAtDestination) {
        if (portalAtDestination.kind !== 'MAGE' && unit.faction !== Faction.PLAYER) continue;
        if (portalAtDestination.kind === 'MAGE' && !isMagePortalExitAvailable(state, { x: nx, y: ny }, unit)) continue;
      }

      bfsReachable.push({ x: nx, y: ny });
      queue.push({ x: nx, y: ny, steps: steps + 1 });
    }
  }

  // ── Result ───────────────────────────────────────────────────────────────
  // Every tile in bfsReachable is already within the geometric range (BFS was
  // constrained to inRangeSet) AND reachable via a valid terrain path.
  return bfsReachable;
}

// ============================================================================
// MOVEMENT RESOLUTION
// ============================================================================

export function triggerOccupiedGraveTraps(state: Draft<GameState>, events: GameEvent[]): void {
  const trapIds = Object.values(state.buildings)
    .filter((building) => building.type === BuildingType.GRAVE_TRAP)
    .map((building) => building.id)
    .sort();
  for (const id of trapIds) {
    const trap = state.buildings[id];
    if (!trap) continue;
    const unitId = state.grid[trap.position.y]?.[trap.position.x]?.unitId;
    if (unitId && state.units[unitId]?.faction !== Faction.PLAYER) {
      checkGraveTrapTrigger(state, unitId, events);
    }
  }
}

/**
 * Checks whether the tile a unit just entered contains a GRAVE_TRAP building.
 * If it does, stuns the triggering unit and all enemy units in the 8-tile AOE
 * around the trap, then destroys the trap.
 *
 * When `events` is provided (enemy turn path), presentation is emitted as
 * a grouped GRAVE_TRAP_TRIGGERED event instead of direct floaters.
 */
export function checkGraveTrapTrigger(
  state: Draft<GameState>,
  unitId: string,
  events?: GameEvent[],
): void {
  const unit = state.units[unitId];
  if (!unit) return;
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  if (!tile || !tile.buildingId) return;
  const building = state.buildings[tile.buildingId];
  if (!building || building.type !== BuildingType.GRAVE_TRAP) return;

  // Only enemy (non-player) units trigger the trap.
  if (unit.faction === Faction.PLAYER) return;

  const trapPos = { x: unit.position.x, y: unit.position.y };
  const trapBuildingId = tile.buildingId;
  const stunTurns = building.trapStunTurns ?? 1;
  const stunned: Extract<GameEvent, { type: 'GRAVE_TRAP_TRIGGERED' }>['stunned'] = [];
  const immune: Extract<GameEvent, { type: 'GRAVE_TRAP_TRIGGERED' }>['immune'] = [];

  // Stun the triggering unit (ALERT-tagged units are immune).
  if (!unit.tags.includes(UnitTag.ALERT) || isUnitTagSuppressed(state, unit, UnitTag.ALERT)) {
    unit.pinnedUntilTurn = state.turn + stunTurns - 1;
    if (events) {
      stunned.push({ unitId, position: { ...trapPos }, pinnedUntilTurn: unit.pinnedUntilTurn });
    } else {
      useFloaterStore.getState().addFloater({
        value: 0,
        label: `💫 ${t('floater.stunned')}`,
        x: trapPos.x,
        y: trapPos.y,
        isEnemy: true,
        floaterType: 'revive',
      });
    }
  } else if (events) {
    immune.push({ unitId, position: { ...trapPos } });
  }

  // AOE: stun all enemy (non-player) units in the 8 adjacent tiles.
  for (const [dx, dy] of MOVE_DIRECTIONS) {
    const nx = trapPos.x + dx;
    const ny = trapPos.y + dy;
    if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
    const adjTile = state.grid[ny]?.[nx];
    if (!adjTile?.unitId) continue;
    const adjUnit = state.units[adjTile.unitId];
    if (!adjUnit || adjUnit.faction === Faction.PLAYER) continue;
    // ALERT-tagged units are immune to stun.
    if (adjUnit.tags.includes(UnitTag.ALERT) && !isUnitTagSuppressed(state, adjUnit, UnitTag.ALERT)) {
      if (events) immune.push({ unitId: adjTile.unitId, position: { x: nx, y: ny } });
      continue;
    }
    adjUnit.pinnedUntilTurn = state.turn + stunTurns - 1;
    if (events) {
      stunned.push({ unitId: adjTile.unitId, position: { x: nx, y: ny }, pinnedUntilTurn: adjUnit.pinnedUntilTurn });
    } else {
      useFloaterStore.getState().addFloater({
        value: 0,
        label: `💫 ${t('floater.stunned')}`,
        x: nx,
        y: ny,
        isEnemy: true,
        floaterType: 'revive',
      });
    }
  }

  cleanupRoostedUnits(state, trapBuildingId);
  delete state.buildings[trapBuildingId];
  tile.buildingId = null;

  if (events) {
    events.push({ type: 'GRAVE_TRAP_TRIGGERED', buildingId: trapBuildingId, position: { ...trapPos }, triggerUnitId: unitId, stunned, immune });
  }
}

/**
 * Checks whether the tile a unit just entered contains a SCOUT_TRAP building.
 * If it does, deals damage to the triggering enemy unit (and stuns it unless
 * it is ALERT-tagged). The trap is then destroyed. FLYING units do not trigger
 * it. Single-target only (no AOE, unlike GRAVE_TRAP).
 *
 * When `events` is provided (enemy turn path), presentation is emitted as
 * TILE_DAMAGE / STUN_APPLIED or STUN_BLOCKED / TRAP_TRIGGERED events instead of direct floaters.
 */
export function checkScoutTrapTrigger(
  state: Draft<GameState>,
  unitId: string,
  events?: GameEvent[],
): void {
  const unit = state.units[unitId];
  if (!unit) return;
  const tile = state.grid[unit.position.y]?.[unit.position.x];
  if (!tile || !tile.buildingId) return;
  const building = state.buildings[tile.buildingId];
  if (!building || building.type !== BuildingType.SCOUT_TRAP) return;

  // Only enemy (non-player) units trigger the trap.
  if (unit.faction === Faction.PLAYER) return;

  // FLYING units do not trigger scout traps.
  if (unit.tags.includes(UnitTag.FLYING)) return;

  const trapPos = { x: unit.position.x, y: unit.position.y };
  const trapBuildingId = tile.buildingId;
  const stunTurns = building.trapStunTurns ?? ABILITIES.SCOUT_TRAP_STUN_TURNS;
  const damage = building.trapDamage ?? ABILITIES.SCOUT_TRAP_DAMAGE;

  // Deal damage to the triggering unit.
  const damageOutcome = applyUnitDamage(unit, damage);
  updateBerserkLatch(unit);

  if (events) {
    events.push({
      type: 'TILE_DAMAGE',
      unitId,
      position: { ...trapPos },
      amount: damage,
      damageSource: 'TRAP',
    });
  } else {
    useFloaterStore.getState().addFloater({
      value: -damage,
      label: undefined,
      x: trapPos.x,
      y: trapPos.y,
      isEnemy: true,
      floaterType: 'damage',
    });
  }

  // If the unit is killed by the trap damage, remove it and the building.
  if (damageOutcome.died) {
    tile.unitId = null;
    state.gameStats.unitsKilled += 1;
    delete state.units[unitId];
    tryLeaveGravestone(state, unit, trapPos);
    events?.push({ type: 'UNIT_DEATH', unitId, position: { ...trapPos }, faction: unit.faction });
    resolveInfestedDeath(state, unit, events);
    cleanupRoostedUnits(state, trapBuildingId);
    delete state.buildings[trapBuildingId];
    tile.buildingId = null;
    events?.push({ type: 'TRAP_TRIGGERED', buildingId: trapBuildingId, position: { ...trapPos } });
    return;
  }

  // Stun the triggering unit (ALERT-tagged units are immune to stun).
  if (!unit.tags.includes(UnitTag.ALERT) || isUnitTagSuppressed(state, unit, UnitTag.ALERT)) {
    unit.pinnedUntilTurn = state.turn + stunTurns - 1;
    if (events) {
      events.push({ type: 'STUN_APPLIED', unitId, position: { ...trapPos }, pinnedUntilTurn: unit.pinnedUntilTurn });
    } else {
      useFloaterStore.getState().addFloater({
        value: 0,
        label: `💫 ${t('floater.stunned')}`,
        x: trapPos.x,
        y: trapPos.y,
        isEnemy: true,
        floaterType: 'revive',
      });
    }
  } else if (events) {
    events.push({ type: 'STUN_BLOCKED', unitId, position: { ...trapPos }, source: 'SCOUT_TRAP', reason: 'ALERT' });
  }

  cleanupRoostedUnits(state, trapBuildingId);
  delete state.buildings[trapBuildingId];
  tile.buildingId = null;

  if (events) {
    events.push({ type: 'TRAP_TRIGGERED', buildingId: trapBuildingId, position: { ...trapPos } });
  }
}

/**
 * Resolves a slide from a FROZEN tile.
 *
 * Called after a unit lands on a FROZEN tile. The slide moves the unit one
 * additional step in the same direction it arrived from. Chain slides are
 * intentionally not supported: landing on a second FROZEN tile after sliding
 * just moves the unit there without triggering another slide.
 *
 * Slide destination resolution (in order):
 *  - Out of bounds                → stay on FROZEN tile, no effect
 *  - Tile occupied by another unit → stay
 *  - Tile with impassable building (combatStats !== null, except neutral Watchtower) → stay
 *  - LAVA tile                    → unit dies; enemy units sacrifice to lava (ember +1)
 *  - CANYON terrain               → unit dies
 *  - WATER (not FROZEN)           → unit drowns
 *  - Any other tile (incl. MOUNTAIN, FROZEN, resource/walkable buildings) → unit moves there; no further slide
 *
 * Note: MOUNTAIN terrain is intentionally NOT a slide-stopper — units can walk
 * onto mountain tiles in normal movement, so slides must be consistent.
 */
export function resolveSlide(
  state: Draft<GameState>,
  unitId: string,
  dx: number,
  dy: number,
  events?: GameEvent[],
  portalEvents?: GameEvent[],
): void {
  const unit = state.units[unitId];
  if (!unit) return;

  const slideX = unit.position.x + dx;
  const slideY = unit.position.y + dy;

  // Out of bounds → stay
  if (slideX < 0 || slideX >= MAP.GRID_WIDTH || slideY < 0 || slideY >= MAP.GRID_HEIGHT) return;

  const slideTile = state.grid[slideY]?.[slideX];
  if (!slideTile) return;

  // Tile occupied by another unit → stay
  if (slideTile.unitId !== null) return;

  // Tile with impassable building (combat buildings) → stay.
  // Resource buildings (MINE, WOODCUTTER, etc.) and other walkable buildings
  // (combatStats === null) do NOT block slides — consistent with normal movement.
  if (slideTile.buildingId !== null) {
    const bld = state.buildings[slideTile.buildingId];
    if (bld && bld.combatStats !== null) {
      const isNeutralWatchtower = bld.type === BuildingType.WATCHTOWER && bld.faction === null;
      if (!isNeutralWatchtower) return;
    }
  }

  // ── Death cases ────────────────────────────────────────────────────────────

  const isFlying = unit.tags.includes(UnitTag.FLYING);

  // LAVA tile → unit destroyed; enemy unit sacrifices to lava (ember +1).
  // FLYING units also die in lava — flying does not protect from the heat.
  if (slideTile.isLava) {
    const currentTile = state.grid[unit.position.y][unit.position.x];
    if (currentTile.unitId === unitId) currentTile.unitId = null;
    if (unit.faction === Faction.ENEMY) {
      state.ember += 1;
    } else {
      state.gameStats.unitsLost += 1;
    }
    delete state.units[unitId];
    if (!events) resolveInfestedDeath(state, unit);
    return;
  }

  // CANYON terrain → unit destroyed. FLYING units survive — they glide over.
  if (slideTile.terrainType === TileType.CANYON && !isFlying) {
    // A bridge on this tile catches the unit — it lands safely instead of dying.
    if (getBridgeAt(state, slideX, slideY)) {
      // Fall through to the normal slide move below.
    } else {
      const currentTile = state.grid[unit.position.y][unit.position.x];
      if (currentTile.unitId === unitId) currentTile.unitId = null;
      if (unit.faction === Faction.PLAYER) {
        state.gameStats.unitsLost += 1;
      }
      delete state.units[unitId];
      if (!events) resolveInfestedDeath(state, unit);
      return;
    }
  }

  // WATER → unit drowns. FLYING units survive — they stay aloft.
  // Enemy units drown on FROZEN water too — they cannot traverse water at all.
  // Player units may stand on frozen water (Frostcraft), so the frozen exception
  // applies only to the PLAYER faction.
  if (
    slideTile.terrainType === TileType.WATER &&
    (slideTile.status !== TileStatus.FROZEN || unit.faction === Faction.ENEMY) &&
    !isFlying
  ) {
    const currentTile = state.grid[unit.position.y][unit.position.x];
    if (currentTile.unitId === unitId) currentTile.unitId = null;
    if (unit.faction === Faction.PLAYER) {
      state.gameStats.unitsLost += 1;
    }
    delete state.units[unitId];
    if (!events) resolveInfestedDeath(state, unit);
    return;
  }

  // ── Normal slide ───────────────────────────────────────────────────────────
  // Any other passable tile (including another FROZEN tile): move there.
  // No further slide is triggered (chain slides are intentionally prevented).
  const currentTile = state.grid[unit.position.y][unit.position.x];
  if (currentTile.unitId === unitId) currentTile.unitId = null;
  slideTile.unitId = unitId;
  unit.position.x = slideX;
  unit.position.y = slideY;
  resolvePortalEntry(state, unitId, { x: slideX, y: slideY }, portalEvents ?? events);
}

/**
 * Moves a unit to a target position by mutating the draft state.
 * - Validates the move is legal
 * - Updates the unit's position
 * - Updates grid tile references
 * - Marks the unit as having moved this turn
 *
 * @param state - Immer draft of the game state (will be mutated)
 * @param unitId - ID of the unit to move
 * @param targetPosition - Position to move the unit to
 */
export function moveUnit(
  state: Draft<GameState>,
  unitId: string,
  targetPosition: Position,
  events?: GameEvent[],
): void {
  const unit = state.units[unitId];

  // Validate unit exists
  if (!unit) {
    return;
  }
  if (!isRecruitmentActionAllowed(unit, 'move')) return;

  // Check if the target position is reachable
  const reachableTiles = getReachableTiles(state, unitId);
  const isValidDestination = reachableTiles.some(
    (pos) => pos.x === targetPosition.x && pos.y === targetPosition.y
  );

  if (!isValidDestination) {
    return;
  }

  // Get the old and new tiles
  const oldTile = state.grid[unit.position.y][unit.position.x];
  const newTile = state.grid[targetPosition.y][targetPosition.x];

  // Compute movement direction (normalised to {-1,0,1}) before position update.
  // Stored on the unit so the slide resolver (and future systems) can reference it.
  const moveDx = Math.sign(targetPosition.x - unit.position.x);
  const moveDy = Math.sign(targetPosition.y - unit.position.y);

  // Update grid: remove unit from old tile
  if (oldTile.unitId === unitId) {
    oldTile.unitId = null;
  }

  // Update grid: add unit to new tile
  newTile.unitId = unitId;

  // Update unit position
  unit.position.x = targetPosition.x;
  unit.position.y = targetPosition.y;

  // If an enemy unit moves onto a lava tile, destroy it and increment threat
  if (newTile.isLava && unit.faction === Faction.ENEMY) {
    newTile.unitId = null;
    delete state.units[unitId];
    resolveInfestedDeath(state, unit);
    state.ember += 1;
    return;
  }

  // Mark unit as having moved this turn
  unit.hasMovedThisTurn = true;
  unit.lastMovedTurn = state.turn;
  unit.lastMovementDirection = { dx: moveDx, dy: moveDy };

  // HIT_AND_RUN: if this move happens after attacking, consume the post-attack move slot
  if (unit.hasAttackedThisTurn && unit.tags.includes(UnitTag.HIT_AND_RUN)) {
    unit.hasUsedPostAttackMoveThisTurn = true;
  }

  // GRAVE_TRAP / SCOUT_TRAP: check if the unit landed on a trap
  checkGraveTrapTrigger(state, unitId);
  checkScoutTrapTrigger(state, unitId);

  if (state.units[unitId]) {
    resolvePortalEntry(state, unitId, { ...state.units[unitId].position }, events);
  }

  // FROZEN tile: trigger the slippery slide mechanic.
  // Re-fetch the unit — it must still be alive (not killed by a trap or other effect).
  // FLYING units treat FROZEN tiles as solid ground (they are not standing on
  // the ice), so they do NOT ice-slide.
  if (
    newTile.status === TileStatus.FROZEN
    && state.units[unitId]
    && state.units[unitId].position.x === targetPosition.x
    && state.units[unitId].position.y === targetPosition.y
  ) {
    const slidUnit = state.units[unitId];
    if (!slidUnit.tags.includes(UnitTag.FLYING)) {
      resolveSlide(state, unitId, moveDx, moveDy, undefined, events);
    }
  }
  cleanupPortals(state, events);
}
