/**
 * Animation engine hook for Volcanae.
 * Processes the event queue with timing, camera movement, combat animations,
 * and state application. Used once at the top level of App.tsx.
 */

import { useEffect } from 'react';
import { produce } from 'immer';
import { useAnimationStore } from './animationStore';
import { hasQueuedQorkBurst, useGameStore } from './gameStore';
import { useCombatAnimationStore } from './combatAnimationStore';
import { getShockwaveFinalScale, useShockwaveStore } from './shockwaveStore';
import { useZoneClearedStore } from './zoneClearedStore';
import { useSpecialistHireStore } from './specialistHireStore';
import type { CaveSpecialistRewardOutcome } from './specialistHireStore';
import { useFloaterStore } from './floaterStore';
import { t } from './i18n/i18n';
import { buildingName } from './i18n/entityText';
import { ANIMATION } from '../config/animation';
import { MAP, MAGE } from './gameConfig';
import { RENDER } from '../config/render';
import { BuildingType, Faction, MagicPath, UnitTag, UnitType } from './types';
import type { GameEvent } from './gameEvents';
import type { GameState, Position, Unit } from './types';
import { tryTriggerHint } from './hintSystem';
import { selectPortalUsedCameraEndpoint } from './portalAnimation';
import { useEmberDisplayStore } from './emberDisplayStore';
import { canKhyronResonate } from './khyronSystem';
import { edgeCircleDistance } from './rangeUtils';
import { isReducedMotion } from './graphicsOptionsStore';
import { resolveUnitPresentationPosition } from './unitPresentation';
import { getProjectileVariantForBuilding, getProjectileVariantForUnit } from './projectilePresentation';
import { useTerrainTransitionStore } from './terrain/terrainTransitionStore';
import {
  collectLavaVictims,
  getChamberHealingFocus,
  getLavaAdvanceHoldMs,
  getRevealedCentroid,
  shouldHoldOverviewAfterLava,
} from './lavaPresentation';

export function applyCaveSpecialistReward(drawn: string, outcome: CaveSpecialistRewardOutcome): void {
  const game = useGameStore.getState();
  switch (outcome.type) {
    case 'hire':
      game.hireSpecialist(drawn);
      break;
    case 'swap':
      game.swapSpecialist(outcome.outgoingId, drawn);
      break;
    case 'rob':
      game.grantCaveSpecialistRobReward();
      break;
  }
}

export type CaveRewardRecord = { drawn: string; outcome: CaveSpecialistRewardOutcome };

/**
 * Applies the resolved state at queue end, then every queue-end store mutation,
 * then writes exactly one autosave of the live store.
 * Every store mutation that must survive setGameState(resolvedState) belongs in
 * finishQueueResolution before the autosave.
 */
export function finishQueueResolution(
  resolvedState: GameState | null,
  caveRewards: readonly CaveRewardRecord[],
  animatedBrandmarkSpawns: ReadonlyMap<string, Position | null> = new Map(),
): void {
  if (resolvedState) {
    const liveState = useGameStore.getState();
    const reconciledState = animatedBrandmarkSpawns.size > 0
      ? produce(resolvedState, (draft) => {
        const completedIds = new Set<string>();
        for (const [unitId, spawnPosition] of animatedBrandmarkSpawns) {
          const pending = draft.pendingBrandmarkTransforms.find((transform) => transform.unitId === unitId);
          const original = pending && draft.units[unitId];
          if (!pending || !original) continue;
          const tile = draft.grid[pending.position.y]?.[pending.position.x];
          if (tile?.unitId === unitId) tile.unitId = null;
          delete draft.units[unitId];
          if (original.faction === Faction.PLAYER) draft.gameStats.unitsLost += 1;
          if (spawnPosition) {
            const liveTile = liveState.grid[spawnPosition.y]?.[spawnPosition.x];
            const demon = liveTile?.unitId ? liveState.units[liveTile.unitId] : undefined;
            if (demon?.type === UnitType.EMBER_DEMON && demon.faction === Faction.ENEMY) {
              draft.units[demon.id] = { ...demon, position: { ...demon.position }, stats: { ...demon.stats }, tags: [...demon.tags] };
              draft.grid[spawnPosition.y][spawnPosition.x].unitId = demon.id;
            }
          }
          completedIds.add(unitId);
        }
        draft.pendingBrandmarkTransforms = draft.pendingBrandmarkTransforms.filter(
          (transform) => !completedIds.has(transform.unitId),
        );
      })
      : resolvedState;
    useGameStore.getState().setGameState(reconciledState, {
      deferAutosave: true,
      gameplayAlreadyRecorded: true,
    });
  }
  // Finalize any pending Brandmark transforms (deferred demon spawn + unit removal).
  // Idempotent: no-ops on empty queue. Must run after setGameState so the
  // resolved pendingBrandmarkTransforms list is in the live store.
  useGameStore.getState().finalizeBrandmarkTransforms();
  if (!resolvedState) return;
  // Reapply rewards after setGameState(resolvedState) so the final snapshot
  // does not overwrite decisions made during the blocking modal.
  for (const { drawn, outcome } of caveRewards) {
    applyCaveSpecialistReward(drawn, outcome);
  }
  useGameStore.getState().autosaveGame();
}

// ============================================================================
// HELPERS
// ============================================================================

type DeathEvent = Extract<GameEvent, { type: 'UNIT_DEATH' }>;

function addDyingUnitGhost(unit: Unit): void {
  useCombatAnimationStore.getState().addSlideKillGhost({
    id: unit.id, unitType: unit.type, faction: unit.faction,
    deathTileX: unit.position.x, deathTileY: unit.position.y,
    variant: 'dying-in-place', phase: 'dying',
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function samePosition(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

function isPierceFromAttack(
  event: Extract<GameEvent, { type: 'PIERCE_DAMAGE' }>,
  attackerPosition: Position,
  primaryDefenderPosition: Position,
): boolean {
  return samePosition(event.attackerPosition, attackerPosition)
    && samePosition(event.primaryDefenderPosition, primaryDefenderPosition);
}


/**
 * Sound effect keys for spell actions.
 * Trigger implementation lives in soundOptionsStore.ts (triggerSpellSfx).
 */

/**
 * Returns the Position the camera should center on for each event type.
 */
function eventPosition(event: GameEvent): Position {
  switch (event.type) {
    case 'GAMEPLAY_RESOURCE_TRANSACTION':
      return useAnimationStore.getState().cameraTarget;
    case 'ENEMY_SPAWN':
      return event.position;
    case 'ENEMY_MOVE':
      return event.to;
    case 'ENEMY_ATTACK':
      // Pan to the cave monster (attacker) so the player can see it strike
      if (useGameStore.getState().units[event.attackerId]?.type === UnitType.CAVE_MONSTER) {
        return event.attackerPosition;
      }
      return event.defenderPosition;
    case 'PLAYER_ATTACK':
      return event.defenderPosition;
    case 'BUILDING_ATTACK':
      return event.buildingPosition;
    case 'BUILDING_ATTACK_BUILDING':
      return event.targetBuildingPosition;
    case 'UNIT_ATTACK_BUILDING':
      return event.buildingPosition;
    case 'UNIT_DEATH':
      return event.position;
    case 'CRYSTAL_CAVE_LOST':
      return event.position;
    case 'UNIT_LEVEL_UP':
      return resolveUnitPresentationPosition(useGameStore.getState().units, event.unitId, event.position);
    case 'BUILDING_CAPTURE':
      return event.position;
    case 'EXPLOSION':
      return event.position;
    case 'LAVA_ADVANCE':
      return { x: Math.floor(MAP.GRID_WIDTH / 2), y: event.newLavaRow };
    case 'RESONANCE_TRIGGERED':
      return event.sources[0]?.position ?? { x: 0, y: 0 };
    case 'SANCTUM_COLLAPSE':
      return event.sanctumPosition;
    case 'ZONE_CLEARED':
      return event.sanctumPosition;
    case 'CAVE_MONSTER_KILLED':
      // No camera position needed — handled as a blocking modal, not a spatial event.
      return { x: Math.floor(MAP.GRID_WIDTH / 2), y: Math.floor(MAP.GRID_HEIGHT / 2) };
    case 'EMBER_LEVEL_UP':
      return event.position ?? useAnimationStore.getState().cameraTarget;
    case 'TILE_DAMAGE':
      return event.position;
    case 'UNIT_HEAL':
      return resolveUnitPresentationPosition(useGameStore.getState().units, event.unitId, event.position);
    case 'CHAMBER_HEALING':
      return getChamberHealingFocus(
        event,
        isTileRevealed,
        useAnimationStore.getState().cameraTarget,
      );
    case 'EMBER_ROT_TICK':
      return getRevealedCentroid(event.hits.map(({ position }) => position), isTileRevealed, useAnimationStore.getState().cameraTarget);
    case 'GRAVE_BLESSING_HEALING':
      return getRevealedCentroid(event.heals.map(({ position }) => position), isTileRevealed, useAnimationStore.getState().cameraTarget);
    case 'CLEAVE_DAMAGE':
      return event.position;
    case 'PIERCE_DAMAGE':
      return event.position;
    case 'SPLASH_DAMAGE':
      return event.position;
    case 'TILE_CORRUPTED':
      return event.position;
    case 'STUN_APPLIED':
      return event.position;
    case 'TUNNEL_DIG_IN':
      return event.position;
    case 'TUNNEL_EMERGE_WARNING':
      return event.position;
    case 'TUNNEL_EMERGE':
      return event.position;
    case 'PORTAL_CREATED':
      return event.entrancePos;
    case 'PORTAL_USED':
      return selectPortalUsedCameraEndpoint(
        event.fromPos,
        event.toPos,
        isTileRevealed(event.fromPos),
        isTileRevealed(event.toPos),
      );
    case 'PORTAL_CLOSED':
      return event.entrancePos;
    case 'PORTAL_BLOCKED':
      return event.position;
    case 'STUN_BLOCKED':
      return event.position;
    case 'DEFENSE_BONUS_IGNORED':
      return event.defenderPosition;
    case 'CORRUPTION_APPLIED':
      return event.position;
    case 'CORRUPTION_FIZZLE':
      return event.position;
    case 'QORK_DEATH_BURST':
      return event.position;
    case 'CAVE_MONSTER_RETREAT':
      return event.position;
    case 'CONCENTRATION_CHARGED':
      return event.units[0]?.position ?? useAnimationStore.getState().cameraTarget;
    case 'AMPLIFICATION_BROKEN':
      return event.unitPos;
    case 'LEASH_DEFECT':
      return event.demonPos;
    case 'UNIT_KNOCKBACK':
      return event.toPosition;
    case 'GRAVE_TRAP_TRIGGERED':
    case 'TRAP_TRIGGERED':
      return event.position;
    case 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY':
      return event.chamberPosition;
    case 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY':
      return event.links[0]?.fromPosition ?? { x: 0, y: 0 };
  }
}
function isTileRevealed(pos: Position): boolean {
  const grid = useGameStore.getState().grid;
  if (grid.length === 0 || pos.y < 0 || pos.y >= grid.length) return false;
  if (pos.x < 0 || pos.x >= grid[0].length) return false;
  return grid[pos.y][pos.x].isRevealed;
}

function isUnitUnderground(unit: Unit | undefined): boolean {
  return unit?.tunnelState === 'DIGGING_IN' || unit?.tunnelState === 'UNDERGROUND' || unit?.tunnelState === 'EMERGING';
}

export function buildCaveSpecialistExclusionSet(
  state: Pick<GameState, 'globalSpecialistStorage' | 'buildings'>,
): Set<string> {
  const excluded = new Set(state.globalSpecialistStorage);
  for (const building of Object.values(state.buildings)) {
    if (building.type !== BuildingType.MARKET) continue;
    for (const specialistId of building.marketSpecialistSlots ?? []) {
      if (specialistId !== null) excluded.add(specialistId);
    }
  }
  return excluded;
}

/**
 * Determines whether an event takes place on any discovered tile.
 * Only visible events get the full animation treatment (camera pan + delays).
 */
function isEventVisible(event: GameEvent): boolean {
  switch (event.type) {
    case 'GAMEPLAY_RESOURCE_TRANSACTION':
      return false;
    case 'ENEMY_SPAWN':
      return isTileRevealed(event.position);
    case 'ENEMY_MOVE': {
      if (isTileRevealed(event.from) || isTileRevealed(event.to)) return true;
      // Cave monsters should always be tracked by the camera even when on unrevealed tiles
      const movedUnit = useGameStore.getState().units[event.unitId];
      return movedUnit?.type === UnitType.CAVE_MONSTER;
    }
    case 'ENEMY_ATTACK':
      // Cave monster attacks are always visible so the camera always pans to them
      if (useGameStore.getState().units[event.attackerId]?.type === UnitType.CAVE_MONSTER) {
        return true;
      }
      return isTileRevealed(event.attackerPosition) || isTileRevealed(event.defenderPosition);
    case 'PLAYER_ATTACK':
      return isTileRevealed(event.attackerPosition) || isTileRevealed(event.defenderPosition);
    case 'BUILDING_ATTACK':
      return isTileRevealed(event.buildingPosition) || isTileRevealed(event.defenderPosition);
    case 'BUILDING_ATTACK_BUILDING':
      return isTileRevealed(event.attackingBuildingPosition) || isTileRevealed(event.targetBuildingPosition);
    case 'UNIT_ATTACK_BUILDING':
      return isTileRevealed(event.attackerPosition) || isTileRevealed(event.buildingPosition);
    case 'UNIT_DEATH':
      return !isUnitUnderground(useGameStore.getState().units[event.unitId]) && isTileRevealed(event.position);
    case 'CRYSTAL_CAVE_LOST':
      return isTileRevealed(event.position);
    case 'UNIT_LEVEL_UP': {
      const unit = useGameStore.getState().units[event.unitId];
      return unit?.faction === Faction.ENEMY && unit.stats.currentHp > 0
        && unit.level < event.level && !isUnitUnderground(unit)
        && isTileRevealed(unit.position);
    }
    case 'BUILDING_CAPTURE':
      return isTileRevealed(event.position);
    case 'EXPLOSION':
      return isTileRevealed(event.position);
    case 'LAVA_ADVANCE':
      // Always focus on lava advances — the camera should track the lava front
      // regardless of whether any tiles on the new row have been revealed yet.
      return true;
    case 'RESONANCE_TRIGGERED':
      return event.sources.some((source) => isTileRevealed(source.position)) ||
        event.reachedNodes.some((node) => isTileRevealed(node.position)) ||
        (event.survivingKhyronIds ?? []).some((id) => {
          const unit = useGameStore.getState().units[id];
          return unit !== undefined && isTileRevealed(unit.position);
        });
    case 'SANCTUM_COLLAPSE':
      return isTileRevealed(event.sanctumPosition);
    case 'ZONE_CLEARED':
      return isTileRevealed(event.sanctumPosition);
    case 'CAVE_MONSTER_KILLED':
      // Always show the modal regardless of tile visibility.
      return true;
    case 'EMBER_LEVEL_UP':
      return !event.position || isTileRevealed(event.position);
    case 'TILE_DAMAGE':
      if (useGameStore.getState().units[event.unitId]?.faction === Faction.PLAYER) {
        return true;
      }
      return isTileRevealed(event.position);
    case 'UNIT_HEAL':
      return true;
    case 'CHAMBER_HEALING':
      return event.chambers.some(({ position }) => isTileRevealed(position))
        || event.heals.some(({ position }) => isTileRevealed(position));
    case 'EMBER_ROT_TICK':
      return event.hits.some(({ position }) => isTileRevealed(position));
    case 'GRAVE_BLESSING_HEALING':
      return event.heals.some(({ position }) => isTileRevealed(position));
    case 'CLEAVE_DAMAGE':
      return isTileRevealed(event.position);
    case 'PIERCE_DAMAGE':
      return isTileRevealed(event.position);
    case 'SPLASH_DAMAGE':
      return isTileRevealed(event.position);
    case 'TILE_CORRUPTED':
      return isTileRevealed(event.position);
    case 'STUN_APPLIED':
      return isTileRevealed(event.position);
    case 'TUNNEL_DIG_IN':
      return isTileRevealed(event.position);
    case 'TUNNEL_EMERGE_WARNING':
      return isTileRevealed(event.position);
    case 'TUNNEL_EMERGE':
      return isTileRevealed(event.position);
    case 'PORTAL_CREATED':
      return isTileRevealed(event.entrancePos) || isTileRevealed(event.exitPos);
    case 'PORTAL_USED':
      return isTileRevealed(event.fromPos) || isTileRevealed(event.toPos);
    case 'PORTAL_CLOSED':
      return isTileRevealed(event.entrancePos) || isTileRevealed(event.exitPos);
    case 'PORTAL_BLOCKED':
      return isTileRevealed(event.position);
    case 'STUN_BLOCKED':
      return isTileRevealed(event.position);
    case 'DEFENSE_BONUS_IGNORED':
      return isTileRevealed(event.defenderPosition);
    case 'CORRUPTION_APPLIED':
      return isTileRevealed(event.position);
    case 'CORRUPTION_FIZZLE':
      return isTileRevealed(event.position);
    case 'QORK_DEATH_BURST':
      return isTileRevealed(event.position)
        || event.damagedUnitIds.some((unitId) =>
          useGameStore.getState().units[unitId]?.faction === Faction.PLAYER);
    case 'CAVE_MONSTER_RETREAT':
      return isTileRevealed(event.position);
    case 'CONCENTRATION_CHARGED':
      return event.units.some((unit) => isTileRevealed(unit.position));
    case 'AMPLIFICATION_BROKEN':
      return isTileRevealed(event.unitPos) || isTileRevealed(event.magePos);
    case 'LEASH_DEFECT':
      return isTileRevealed(event.demonPos) || isTileRevealed(event.magePos);
    case 'UNIT_KNOCKBACK':
      return isTileRevealed(event.fromPosition) || isTileRevealed(event.toPosition);
    case 'GRAVE_TRAP_TRIGGERED':
      return isTileRevealed(event.position)
        || event.stunned.some(({ position }) => isTileRevealed(position))
        || event.immune.some(({ position }) => isTileRevealed(position));
    case 'TRAP_TRIGGERED':
      return isTileRevealed(event.position);
    case 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY':
      return isTileRevealed(event.chamberPosition)
        || event.hits.some((hit) => isTileRevealed(hit.position));
    case 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY':
      return event.links.some((link) =>
        isTileRevealed(link.fromPosition) || isTileRevealed(link.toPosition));
  }
}

/**
 * Returns the post-action pause duration for each event type.
 */
function postActionDuration(event: GameEvent): number {
  if (event.type === 'ENEMY_SPAWN') return ANIMATION.SPAWN_PAUSE_MS;
  if (event.type === 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY' || event.type === 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY') {
    return ANIMATION.CRYSTAL_LIGHTNING_POST_MS;
  }
  return ANIMATION.POST_ACTION_IDLE_MS;
}

// ============================================================================
// COMBAT ANIMATION HELPERS
// ============================================================================

/**
 * Returns the current tile size based on the viewport width.
 * NOTE: do NOT multiply by zoom here. The projectile layer lives inside the
 * CSS-scaled grid-container, so positions must be in unscaled local space.
 */
function getTileSize(): number {
  const baseSize = typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
    ? RENDER.TILE_SIZE_MOBILE
    : RENDER.TILE_SIZE_DESKTOP;
  return baseSize;
}

/**
 * Manhattan distance between two grid positions.
 */
function manhattanDistance(a: Position, b: Position): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/**
 * Angle in degrees between two pixel positions (0° = right, rotating clockwise).
 */
function angleBetween(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/**
 * Returns a normalised direction vector from source to target tile.
 * Clamped to one of 8 directions.
 */
function normaliseDirection(from: Position, to: Position): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len === 0) return { x: 0, y: 0 };
  const nx = Math.round(dx / len);
  const ny = Math.round(dy / len);
  const rLen = Math.sqrt(nx * nx + ny * ny);
  return rLen === 0 ? { x: 0, y: 0 } : { x: nx / rLen, y: ny / rLen };
}

/**
 * True when this attacker should visually shoot a fire-spit line instead of
 * a generic emoji projectile. Driven by tags, not by UnitType, so any future
 * unit with BURN + RANGED automatically participates.
 */
function usesFireSpitVfx(attacker: Pick<Unit, 'type' | 'tags'> | undefined): boolean {
  if (!attacker) return false;
  return attacker.type === UnitType.LAVA_ARCHER
    || (attacker.tags.includes(UnitTag.BURN) && attacker.tags.includes(UnitTag.RANGED));
}

// ============================================================================
// COMBAT ANIMATION CHOREOGRAPHY
// ============================================================================

/**
 * Plays the full combat animation sequence for an ENEMY_ATTACK or PLAYER_ATTACK event.
 * Returns the set of unit IDs that died (so the caller can consume UNIT_DEATH events).
 */
async function playAttackAnimation(
  event: Extract<GameEvent, { type: 'ENEMY_ATTACK' | 'PLAYER_ATTACK' }>,
  visible: boolean,
  resolveDeaths: (events: DeathEvent[], visible: boolean) => Promise<void>,
  deferAdvance: (unitId: string, attackerId: string, position: Position) => void,
  wait: (ms: number) => Promise<void>,
  setTimeout: (callback: () => void, ms: number) => void,
): Promise<Set<string>> {
  const store = useCombatAnimationStore.getState();
  const gameState = useGameStore.getState();

  const attacker = gameState.units[event.attackerId];
  const defender = gameState.units[event.defenderId];
  const tileSize = getTileSize();
  const dyingIds = new Set<string>();
  const pierceLineDuration = isReducedMotion()
    ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
    : ANIMATION.PIERCE_LINE_MS;

  // Determine ranged status from the attacker in current display state
  const isRanged = attacker?.tags.includes(UnitTag.RANGED) ?? false;

  if (visible) {
    if (isRanged) {
      // ── Ranged: fire projectile + recoil ──
      const distance = manhattanDistance(event.attackerPosition, event.defenderPosition);
      const projectileDuration = clamp(
        distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
        ANIMATION.RANGED_PROJECTILE_MIN_MS,
        ANIMATION.RANGED_PROJECTILE_MAX_MS,
      );
      const projectileTravelDuration = isReducedMotion()
        ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
        : projectileDuration;

      const fromPx = {
        x: event.attackerPosition.x * tileSize + tileSize / 2,
        y: event.attackerPosition.y * tileSize + tileSize / 2,
      };
      const toPx = {
        x: event.defenderPosition.x * tileSize + tileSize / 2,
        y: event.defenderPosition.y * tileSize + tileSize / 2,
      };

      // Recoil: lean away from target
      const recoilDx = (fromPx.x - toPx.x) * 0.15;
      const recoilDy = (fromPx.y - toPx.y) * 0.15;

      store.setUnitAnimation(event.attackerId, { type: 'RECOIL', dx: recoilDx, dy: recoilDy });

      const fireSpitDuration = clamp(
        distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
        ANIMATION.FIRE_SPIT_MIN_MS,
        ANIMATION.FIRE_SPIT_MAX_MS,
      );

      if (usesFireSpitVfx(attacker)) {
        const fireSpitTravelDuration = isReducedMotion()
          ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
          : fireSpitDuration;
        store.addLineVfx({
          id: crypto.randomUUID(),
          fromPx,
          toPx,
          variant: 'FIRE_SPIT',
          durationMs: fireSpitTravelDuration,
        });
        await wait(fireSpitTravelDuration);
      } else {
        store.addProjectile({
          id: crypto.randomUUID(),
          fromPx,
          toPx,
          variant: getProjectileVariantForUnit(attacker?.type ?? ''),
          rotationDeg: angleBetween(fromPx, toPx),
          durationMs: projectileTravelDuration,
        });
        await wait(projectileTravelDuration);
      }
      useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null);
    } else {
      // ── Melee: lunge toward defender ──
      const LUNGE_FACTOR = tileSize * 0.45;
      const dir = normaliseDirection(event.attackerPosition, event.defenderPosition);
      store.setUnitAnimation(event.attackerId, {
        type: 'LUNGE',
        dx: dir.x * LUNGE_FACTOR,
        dy: dir.y * LUNGE_FACTOR,
      });
      await wait(ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
    }
  }

  // ── Apply damage to display state (without melee advance, so dying unit stays visible) ──
  // Temporarily strip the advance so that the defender tile is not overwritten
  // before the skull animation can render.
  const savedAdvance = event.advancedToPosition;
  (event as Record<string, unknown>).advancedToPosition = null;
  useGameStore.getState().applyEvent(event, { silent: !visible });
  (event as Record<string, unknown>).advancedToPosition = savedAdvance;

  // Extract only impact-linked secondaries, leaving splash and knockback on their own beats.
  const secondaries: Extract<GameEvent, { type: 'PIERCE_DAMAGE' | 'CLEAVE_DAMAGE' }>[] = [];
  const impactDeaths: DeathEvent[] = [];
  const impactIds = new Set([event.attackerId, event.defenderId]);
  const removed = new Set<GameEvent>();
  const queue = useAnimationStore.getState().eventQueue;
  const knockedIds = new Set<string>();
  const isAttachedPresentation = (queued: GameEvent) =>
    (queued.type === 'CAVE_MONSTER_KILLED' && impactIds.has(queued.monsterId))
    || (queued.type === 'UNIT_HEAL'
      && (queued.unitId === event.attackerId || queued.unitId === event.defenderId))
    || (queued.type === 'DEFENSE_BONUS_IGNORED'
      && queued.attackerId === event.attackerId && queued.defenderId === event.defenderId)
    || (queued.type === 'STUN_BLOCKED' && queued.unitId === event.defenderId);
  for (const queued of queue) {
    if (queued.type === 'UNIT_KNOCKBACK') {
      knockedIds.add(queued.unitId);
    } else if (queued.type === 'PIERCE_DAMAGE') {
      if (!isPierceFromAttack(queued, event.attackerPosition, event.defenderPosition)) break;
      secondaries.push(queued);
      if (queued.unitId) impactIds.add(queued.unitId);
      removed.add(queued);
    } else if (queued.type === 'CLEAVE_DAMAGE') {
      secondaries.push(queued);
      impactIds.add(queued.unitId);
      removed.add(queued);
    } else if (queued.type !== 'UNIT_DEATH' && queued.type !== 'SPLASH_DAMAGE'
      && !isAttachedPresentation(queued)) {
      break;
    }
  }
  for (const queued of queue) {
    if (queued.type === 'PIERCE_DAMAGE'
      && !isPierceFromAttack(queued, event.attackerPosition, event.defenderPosition)) break;
    if (!['UNIT_DEATH', 'UNIT_KNOCKBACK', 'SPLASH_DAMAGE', 'PIERCE_DAMAGE', 'CLEAVE_DAMAGE']
      .includes(queued.type) && !isAttachedPresentation(queued)) break;
    if (queued.type === 'UNIT_DEATH' && impactIds.has(queued.unitId) && !knockedIds.has(queued.unitId)) {
      impactDeaths.push(queued);
      removed.add(queued);
    }
  }
  useAnimationStore.setState({ eventQueue: queue.filter((queued) => !removed.has(queued)) });
  let impactDuration: number = ANIMATION.HIT_SHAKE_DURATION_MS;
  let cleaveStarted = false;
  for (const secondary of secondaries) {
    useGameStore.getState().applyEvent(secondary, { silent: !visible });
    if (!visible) continue;
    if (secondary.type === 'PIERCE_DAMAGE') {
      if (secondary.unitId && secondary.amount > 0) {
        store.setUnitAnimation(secondary.unitId, { type: 'HIT' });
      }
      store.addLineVfx({
        id: crypto.randomUUID(),
        fromPx: {
          x: (attacker?.type === UnitType.LANCER ? event.attackerPosition.x : secondary.attackerPosition.x) * tileSize + tileSize / 2,
          y: (attacker?.type === UnitType.LANCER ? event.attackerPosition.y : secondary.attackerPosition.y) * tileSize + tileSize / 2,
        },
        toPx: {
          x: secondary.position.x * tileSize + tileSize / 2,
          y: secondary.position.y * tileSize + tileSize / 2,
        },
        variant: attacker?.type === UnitType.LANCER ? 'LANCER_THRUST' : 'PIERCE_LINE',
        durationMs: pierceLineDuration,
      });
      impactDuration = Math.max(impactDuration, pierceLineDuration);
    } else {
      if (secondary.unitId) store.setUnitAnimation(secondary.unitId, { type: 'HIT' });
      if (!cleaveStarted) {
        const id = crypto.randomUUID();
        store.addCleaveVfx({
          id, cx: secondary.attackerPosition.x, cy: secondary.attackerPosition.y,
          durationMs: ANIMATION.CLEAVE_VFX_DURATION_MS,
        });
        setTimeout(() => useCombatAnimationStore.getState().removeCleaveVfx(id), ANIMATION.CLEAVE_VFX_DURATION_MS);
        cleaveStarted = true;
      }
      impactDuration = Math.max(impactDuration, ANIMATION.CLEAVE_VFX_DURATION_MS);
    }
  }

  if (visible && attacker?.type === UnitType.LANCER
    && !secondaries.some((secondary) => secondary.type === 'PIERCE_DAMAGE')) {
    store.addLineVfx({
      id: crypto.randomUUID(),
      fromPx: {
        x: event.attackerPosition.x * tileSize + tileSize / 2,
        y: event.attackerPosition.y * tileSize + tileSize / 2,
      },
      toPx: {
        x: event.defenderPosition.x * tileSize + tileSize / 2,
        y: event.defenderPosition.y * tileSize + tileSize / 2,
      },
      variant: 'LANCER_THRUST',
      durationMs: pierceLineDuration,
    });
    impactDuration = Math.max(impactDuration, pierceLineDuration);
  }

  if (visible) {
    // ── Shake hit units ──
    if (event.defenderHpLost > 0 && defender) {
      useCombatAnimationStore.getState().setUnitAnimation(event.defenderId, { type: 'HIT' });
    }
    if (event.attackerHpLost > 0 && attacker) {
      useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, { type: 'HIT' });
    }

    // For melee: snap back (unless advancing)
    if (!isRanged && !event.advancedToPosition) {
      setTimeout(() => useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null),
        ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      impactDuration = Math.max(impactDuration, ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
    } else if (!isRanged && event.advancedToPosition) {
      // Melee kill-advance: clear lunge immediately
      useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null);
    }

    await wait(impactDuration);
    useCombatAnimationStore.getState().setUnitAnimation(event.defenderId, null);
    useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null);
    for (const secondary of secondaries) {
      if (secondary.unitId) useCombatAnimationStore.getState().setUnitAnimation(secondary.unitId, null);
    }
  }

  // ── Determine dying units ──
  const updatedState = useGameStore.getState();
  const defenderAfter = updatedState.units[event.defenderId];
  const attackerAfter = updatedState.units[event.attackerId];

  // Defender died if no longer in state or HP <= 0
  if (!defenderAfter || (defenderAfter.stats.currentHp <= 0)) {
    dyingIds.add(event.defenderId);
  }
  // Attacker died if took damage and no longer in state or HP <= 0
  if (event.attackerHpLost > 0 && (!attackerAfter || (attackerAfter.stats.currentHp <= 0))) {
    dyingIds.add(event.attackerId);
  }

  await resolveDeaths(impactDeaths, visible);

  // ── Apply melee advance after die animation so the dying defender was visible ──
  if (savedAdvance) {
    if (hasQueuedQorkBurst(event.defenderId)) {
      deferAdvance(event.defenderId, event.attackerId, savedAdvance);
    } else {
      useGameStore.getState().applyMeleeAdvance(event.attackerId, savedAdvance);
    }
  }

  return dyingIds;
}

// ============================================================================
// BUILDING ATTACK ANIMATION
// ============================================================================

/**
 * Plays the building attack animation (always ranged — fires a projectile).
 * Returns the set of unit IDs that died.
 */
async function playBuildingAttackAnimation(
  event: Extract<GameEvent, { type: 'BUILDING_ATTACK' }>,
  visible: boolean,
  resolveDeaths: (events: DeathEvent[], visible: boolean) => Promise<void>,
  wait: (ms: number) => Promise<void>,
): Promise<Set<string>> {
  const store = useCombatAnimationStore.getState();
  const gameState = useGameStore.getState();
  const tileSize = getTileSize();
  const dyingIds = new Set<string>();
  const defender = gameState.units[event.defenderId];

  if (visible) {
    // Fire projectile from building to defender
    const distance = manhattanDistance(event.buildingPosition, event.defenderPosition);
    const projectileDuration = clamp(
      distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
      ANIMATION.RANGED_PROJECTILE_MIN_MS,
      ANIMATION.RANGED_PROJECTILE_MAX_MS,
    );
    const projectileTravelDuration = isReducedMotion()
      ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
      : projectileDuration;

    const fromPx = {
      x: event.buildingPosition.x * tileSize + tileSize / 2,
      y: event.buildingPosition.y * tileSize + tileSize / 2,
    };
    const toPx = {
      x: event.defenderPosition.x * tileSize + tileSize / 2,
      y: event.defenderPosition.y * tileSize + tileSize / 2,
    };

    store.addProjectile({
      id: crypto.randomUUID(),
      fromPx,
      toPx,
      variant: getProjectileVariantForBuilding(gameState.buildings[event.buildingId]?.type ?? ''),
      rotationDeg: angleBetween(fromPx, toPx),
      durationMs: projectileTravelDuration,
    });

    await wait(projectileTravelDuration);
  }

  // Apply damage to display state
  useGameStore.getState().applyEvent(event, { silent: !visible });

  if (visible) {
    // Shake hit units
    if (event.defenderHpLost > 0 && defender) {
      useCombatAnimationStore.getState().setUnitAnimation(event.defenderId, { type: 'HIT' });
    }

    await wait(ANIMATION.HIT_SHAKE_DURATION_MS);
    useCombatAnimationStore.getState().setUnitAnimation(event.defenderId, null);
  }

  // Determine dying units
  const updatedState = useGameStore.getState();
  const defenderAfter = updatedState.units[event.defenderId];
  if (!defenderAfter || defenderAfter.stats.currentHp <= 0) {
    dyingIds.add(event.defenderId);
  }

  const deaths: DeathEvent[] = [];
  while (true) {
    const next = useAnimationStore.getState().eventQueue[0];
    if (next?.type !== 'UNIT_DEATH' || !dyingIds.has(next.unitId)) break;
    useAnimationStore.getState().shiftEvent();
    deaths.push(next);
  }
  await resolveDeaths(deaths, visible);

  // Crystal Tower: show crystal gain floater AFTER death animation
  if (visible && dyingIds.size > 0) {
    const attackingBuilding = useGameStore.getState().buildings[event.buildingId];
    if (attackingBuilding?.type === BuildingType.CRYSTAL_TOWER) {
      useFloaterStore.getState().addFloater({
        value: 0,
        label: `💎 +${MAGE.CRYSTAL_TOWER_KILL_CRYSTAL_REWARD}`,
        x: event.defenderPosition.x,
        y: event.defenderPosition.y,
        isEnemy: false,
        floaterType: 'revive',
      });
    }
  }

  return dyingIds;
}

// ============================================================================
// UNIT ATTACKS BUILDING ANIMATION
// ============================================================================

function collectBuildingPrimaryPierceEvents(
  event: Extract<GameEvent, { type: 'UNIT_ATTACK_BUILDING' }>,
): {
  secondaries: Extract<GameEvent, { type: 'PIERCE_DAMAGE' }>[];
  deaths: DeathEvent[];
} {
  const secondaries: Extract<GameEvent, { type: 'PIERCE_DAMAGE' }>[] = [];
  const deaths: DeathEvent[] = [];
  const impactIds = new Set<string>();
  const removed = new Set<GameEvent>();
  const queue = useAnimationStore.getState().eventQueue;

  for (const queued of queue) {
    if (queued.type === 'PLAYER_ATTACK' || queued.type === 'ENEMY_ATTACK'
      || queued.type === 'UNIT_ATTACK_BUILDING' || queued.type === 'BUILDING_ATTACK'
      || queued.type === 'BUILDING_ATTACK_BUILDING') break;
    if (queued.type === 'PIERCE_DAMAGE') {
      if (!isPierceFromAttack(queued, event.attackerPosition, event.buildingPosition)) break;
      secondaries.push(queued);
      if (queued.unitId) impactIds.add(queued.unitId);
      removed.add(queued);
    } else if (queued.type === 'UNIT_DEATH') {
      if (impactIds.has(queued.unitId)) {
        deaths.push(queued);
        removed.add(queued);
      }
    } else if (queued.type !== 'UNIT_KNOCKBACK' && queued.type !== 'SPLASH_DAMAGE'
      && queued.type !== 'CLEAVE_DAMAGE' && queued.type !== 'UNIT_HEAL'
      && queued.type !== 'GAMEPLAY_RESOURCE_TRANSACTION') {
      break;
    }
  }

  if (secondaries.length > 0) {
    useAnimationStore.setState({ eventQueue: queue.filter((queued) => !removed.has(queued)) });
  }

  return { secondaries, deaths };
}

/**
 * Plays the animation for a unit attacking a building (e.g. enemy unit attacks watchtower).
 * Ranged attackers fire a projectile; melee attackers lunge toward the building.
 * Returns the set of unit IDs that died (attacker killed by building counter-attack).
 */
async function playUnitAttackBuildingAnimation(
  event: Extract<GameEvent, { type: 'UNIT_ATTACK_BUILDING' }>,
  visible: boolean,
  resolveDeaths: (events: DeathEvent[], visible: boolean) => Promise<void>,
  wait: (ms: number) => Promise<void>,
): Promise<Set<string>> {
  const store = useCombatAnimationStore.getState();
  const gameState = useGameStore.getState();
  const tileSize = getTileSize();
  const dyingIds = new Set<string>();
  const pierceLineDuration = isReducedMotion()
    ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
    : ANIMATION.PIERCE_LINE_MS;

  const attacker = gameState.units[event.attackerId];
  const isRanged = attacker?.tags.includes(UnitTag.RANGED) ?? false;

  if (visible) {
    if (isRanged) {
      // Ranged: fire projectile from attacker to building
      const distance = manhattanDistance(event.attackerPosition, event.buildingPosition);
      const projectileDuration = clamp(
        distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
        ANIMATION.RANGED_PROJECTILE_MIN_MS,
        ANIMATION.RANGED_PROJECTILE_MAX_MS,
      );
      const projectileTravelDuration = isReducedMotion()
        ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
        : projectileDuration;

      const fromPx = {
        x: event.attackerPosition.x * tileSize + tileSize / 2,
        y: event.attackerPosition.y * tileSize + tileSize / 2,
      };
      const toPx = {
        x: event.buildingPosition.x * tileSize + tileSize / 2,
        y: event.buildingPosition.y * tileSize + tileSize / 2,
      };

      const recoilDx = (fromPx.x - toPx.x) * 0.15;
      const recoilDy = (fromPx.y - toPx.y) * 0.15;

      store.setUnitAnimation(event.attackerId, { type: 'RECOIL', dx: recoilDx, dy: recoilDy });

      const fireSpitDuration = clamp(
        distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
        ANIMATION.FIRE_SPIT_MIN_MS,
        ANIMATION.FIRE_SPIT_MAX_MS,
      );

      if (usesFireSpitVfx(attacker)) {
        const fireSpitTravelDuration = isReducedMotion()
          ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
          : fireSpitDuration;
        store.addLineVfx({
          id: crypto.randomUUID(),
          fromPx,
          toPx,
          variant: 'FIRE_SPIT',
          durationMs: fireSpitTravelDuration,
        });
        await wait(fireSpitTravelDuration);
      } else {
        store.addProjectile({
          id: crypto.randomUUID(),
          fromPx,
          toPx,
          variant: getProjectileVariantForUnit(attacker?.type ?? ''),
          rotationDeg: angleBetween(fromPx, toPx),
          durationMs: projectileTravelDuration,
        });
        await wait(projectileTravelDuration);
      }
      useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null);
    } else {
      // Melee: lunge toward building
      const LUNGE_FACTOR = tileSize * 0.45;
      const dir = normaliseDirection(event.attackerPosition, event.buildingPosition);
      store.setUnitAnimation(event.attackerId, {
        type: 'LUNGE',
        dx: dir.x * LUNGE_FACTOR,
        dy: dir.y * LUNGE_FACTOR,
      });
      await wait(ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
    }
  }

  const pierceImpact = collectBuildingPrimaryPierceEvents(event);
  // Apply damage to display state
  const savedAdvance = event.advancedToPosition;
  if (pierceImpact.secondaries.length > 0) {
    (event as Record<string, unknown>).advancedToPosition = null;
  }
  useGameStore.getState().applyEvent(event, { silent: !visible });
  (event as Record<string, unknown>).advancedToPosition = savedAdvance;
  let pierceDuration = 0;
  for (const secondary of pierceImpact.secondaries) {
    useGameStore.getState().applyEvent(secondary, { silent: !visible });
    if (!visible) continue;
    if (secondary.unitId && secondary.amount > 0) {
      useCombatAnimationStore.getState().setUnitAnimation(secondary.unitId, { type: 'HIT' });
    }
    store.addLineVfx({
      id: crypto.randomUUID(),
      fromPx: {
        x: secondary.attackerPosition.x * tileSize + tileSize / 2,
        y: secondary.attackerPosition.y * tileSize + tileSize / 2,
      },
      toPx: {
        x: secondary.position.x * tileSize + tileSize / 2,
        y: secondary.position.y * tileSize + tileSize / 2,
      },
      variant: attacker?.type === UnitType.LANCER ? 'LANCER_THRUST' : 'PIERCE_LINE',
      durationMs: pierceLineDuration,
    });
    pierceDuration = Math.max(pierceDuration, pierceLineDuration);
  }

  if (visible) {
    // Shake attacker if it took counter-attack damage
    if (event.attackerHpLost > 0 && attacker) {
      useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, { type: 'HIT' });
    }

    // For melee: snap back
    if (!isRanged) {
      await wait(ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
    }

    const remainingImpact = Math.max(
      ANIMATION.HIT_SHAKE_DURATION_MS,
      pierceDuration - (isRanged ? 0 : ANIMATION.MELEE_LUNGE_DURATION_MS / 2),
    );
    await wait(remainingImpact);
    useCombatAnimationStore.getState().setUnitAnimation(event.attackerId, null);
    for (const secondary of pierceImpact.secondaries) {
      if (secondary.unitId && secondary.amount > 0) {
        useCombatAnimationStore.getState().setUnitAnimation(secondary.unitId, null);
      }
    }
  }

  await resolveDeaths(pierceImpact.deaths, visible);

  // Check if attacker died (from counter-attack)
  const updatedState = useGameStore.getState();
  const attackerAfter = updatedState.units[event.attackerId];
  if (event.attackerHpLost > 0 && (!attackerAfter || attackerAfter.stats.currentHp <= 0)) {
    dyingIds.add(event.attackerId);
  }

  const deaths: DeathEvent[] = [];
  while (true) {
    const next = useAnimationStore.getState().eventQueue[0];
    if (next?.type !== 'UNIT_DEATH' || !dyingIds.has(next.unitId)) break;
    useAnimationStore.getState().shiftEvent();
    deaths.push(next);
  }
  await resolveDeaths(deaths, visible);

  if (savedAdvance && pierceImpact.secondaries.length > 0) {
    useGameStore.getState().applyEvent({
      ...event,
      attackerHpLost: 0,
      buildingHpLost: 0,
      attackerXpGained: null,
      advancedToPosition: savedAdvance,
    }, { silent: !visible });
  }

  return dyingIds;
}

// ============================================================================
// HOOK
// ============================================================================

/**
 * Subscribes to the animation store and processes queued events when available.
 * Uses Zustand's subscribe API to avoid React re-render race conditions.
 */
export function useAnimationEngine(): void {
  useEffect(() => {
    let processing = false;
    // Becomes false when the Game component unmounts. Prevents a stale
    // processQueue() call (still awaiting timers) from overwriting the new
    // game's state after the user navigates back to the menu and starts a
    // fresh game.
    let alive = true;
    let activeRevision: number | null = null;
    let activeLevelCleanup: (() => void) | null = null;
    let cancelLevelWait: (() => void) | null = null;
    const cancelled = Symbol('animation engine unmounted');
    const ensureAlive = () => {
      if (!alive) throw cancelled;
    };

    async function processQueue() {
      activeRevision = useAnimationStore.getState().processingRevision;
      const followsCamera = useAnimationStore.getState().queueFollowsCamera;
      let holdUntil = 0;
      const setTimeout = (callback: () => void, ms: number) => {
        globalThis.setTimeout(() => { if (alive) callback(); }, ms);
      };
      const wait = async (ms: number) => {
        ensureAlive();
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));
        ensureAlive();
      };
      const holdView = (ms: number, force = false) => {
        if (followsCamera || force) holdUntil = Math.max(holdUntil, Date.now() + ms);
      };
      const releaseView = async () => {
        const remaining = holdUntil - Date.now();
        if (remaining > 0) await wait(remaining);
        ensureAlive();
      };
      const moveView = async (position: Position, durationMs?: number, force = false) => {
        ensureAlive();
        if (!followsCamera && !force) return;
        const current = useAnimationStore.getState().cameraTarget;
        if ((current.x !== position.x || current.y !== position.y) && holdUntil > Date.now()) {
          await releaseView();
        }
        ensureAlive();
        if (durationMs === undefined) {
          useAnimationStore.getState().setCameraTarget(position);
        } else {
          useAnimationStore.getState().setCameraTarget(position, durationMs);
        }
      };
      let overviewReturnTarget: Position | null = null;
      const enterOverview = async (focus: Position | null) => {
        if (followsCamera) {
          if (holdUntil > Date.now()) await releaseView();
          const animationStore = useAnimationStore.getState();
          if (!animationStore.resonanceOverview) overviewReturnTarget = animationStore.cameraTarget;
          animationStore.setResonanceOverview(true);
        }
        if (focus) await moveView(focus, ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS);
        await wait(ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS);
      };
      const exitOverview = async () => {
        if (followsCamera) {
          await releaseView();
          const animationStore = useAnimationStore.getState();
          animationStore.setResonanceOverview(false);
          if (overviewReturnTarget) {
            animationStore.setCameraTarget(overviewReturnTarget, ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS);
          }
          overviewReturnTarget = null;
        }
        await wait(ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS);
      };
      // Cave rewards chosen during the queue, reapplied in finishQueueResolution.
      const caveRewards: CaveRewardRecord[] = [];
      // Resolve Scout Trap effects as one arrival sequence without extra camera pauses.
      let resolvingScoutTrap = false;
      const presentedKhyronIds = new Set<string>();
      const deferredDeaths = new Map<string, DeathEvent>();
      const deferredAdvances = new Map<string, { attackerId: string; position: Position }>();
      const animatedBrandmarkSpawns = new Map<string, Position | null>();
      const panToEvent = async (event: GameEvent) => {
        await moveView(eventPosition(event));
        if (followsCamera) await wait(ANIMATION.CAMERA_MOVE_DURATION_MS);
        await wait(ANIMATION.PRE_ACTION_IDLE_MS);
      };
      const applyDeath = (event: DeathEvent, visible: boolean) => {
        if (hasQueuedQorkBurst(event.unitId)) {
          deferredDeaths.set(event.unitId, event);
        } else {
          useGameStore.getState().applyEvent(event, { silent: !visible });
        }
      };
      const resolveDeaths = async (events: DeathEvent[], visible: boolean) => {
        const presented = events.filter((death) =>
          !hasQueuedQorkBurst(death.unitId) && useGameStore.getState().units[death.unitId]);
        const appliedAtStart = new Set<string>();
        const brandmarkDeaths = new Set<string>();
        let duration = ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS;
        for (const death of events) {
          if (hasQueuedQorkBurst(death.unitId)) {
            deferredDeaths.set(death.unitId, death);
          }
        }
        for (const death of presented) {
          const unit = useGameStore.getState().units[death.unitId];
          if (unit.tags.includes(UnitTag.BRANDMARKED)) brandmarkDeaths.add(death.unitId);
        }
        for (const death of presented) {
          const unit = useGameStore.getState().units[death.unitId];
          if (visible) {
            useCombatAnimationStore.getState().setUnitAnimation(death.unitId, { type: 'DYING' });
            if (death.lostRoostBuildingType !== undefined) {
              useFloaterStore.getState().addFloater({
                value: 0,
                label: `🏔️ ${t('floater.roostLost', { building: buildingName(death.lostRoostBuildingType) })}`,
                x: death.position.x,
                y: death.position.y,
                isEnemy: death.faction === Faction.ENEMY,
                floaterType: 'damage',
              });
              duration = Math.max(duration, ANIMATION.ROOST_LOST_FLOATER_HOLD_MS);
            }
          }
          if (unit.type === UnitType.CORRUPTED_QORK && !unit.infestedDeathEffectResolved) {
            if (visible) addDyingUnitGhost(unit);
            // The direct fallback is presentation-only and must start with the skull.
            useGameStore.getState().applyEvent(death, { silent: !visible });
            appliedAtStart.add(death.unitId);
            duration = Math.max(duration, ANIMATION.QORK_DEATH_BURST_MS);
          }
        }
        if (visible && presented.length > 0) await wait(duration);
        for (const death of presented) {
          if (visible) {
            useCombatAnimationStore.getState().setUnitAnimation(death.unitId, null);
            useCombatAnimationStore.getState().removeSlideKillGhost(death.unitId);
          }
        }
        const reducedMotion = isReducedMotion();
        if (visible && brandmarkDeaths.size > 0 && !reducedMotion) {
          for (const death of presented) {
            if (!brandmarkDeaths.has(death.unitId)) continue;
            useCombatAnimationStore.getState().setUnitAnimation(death.unitId, {
              type: 'TRANSFORM_TO_DEMON',
              durationMs: ANIMATION.BRANDMARK_TRANSFORM_MS,
            });
          }
          await wait(ANIMATION.BRANDMARK_TRANSFORM_MS);
          for (const death of presented) {
            if (brandmarkDeaths.has(death.unitId)) {
              useCombatAnimationStore.getState().setUnitAnimation(death.unitId, null);
            }
          }
        }
        const brandmarkSpawnPositions: Position[] = [];
        for (const death of events) {
          if (!hasQueuedQorkBurst(death.unitId) && !appliedAtStart.has(death.unitId)) {
            const wasBrandmarked = brandmarkDeaths.has(death.unitId);
            useGameStore.getState().applyEvent(death, { silent: !visible });
            if (wasBrandmarked) {
              const pending = useGameStore.getState().pendingBrandmarkTransforms
                .some((transform) => transform.unitId === death.unitId)
                || useAnimationStore.getState().resolvedState?.pendingBrandmarkTransforms
                  .some((transform) => transform.unitId === death.unitId) === true;
              if (pending) {
                animatedBrandmarkSpawns.set(death.unitId, death.brandmarkSpawnPosition ?? null);
              }
              const spawnPosition = death.brandmarkSpawnPosition;
              if (visible && spawnPosition) {
                brandmarkSpawnPositions.push(spawnPosition);
                if (followsCamera && !samePosition(
                  useAnimationStore.getState().cameraTarget,
                  spawnPosition,
                )) {
                  useAnimationStore.getState().setCameraTarget(spawnPosition);
                }
                const spawnedId = useGameStore.getState().grid[spawnPosition.y]?.[spawnPosition.x]?.unitId;
                const spawned = spawnedId ? useGameStore.getState().units[spawnedId] : undefined;
                const spawnVisible = isTileRevealed(spawnPosition);
                if (spawned?.type === UnitType.EMBER_DEMON && spawnVisible) {
                  if (!reducedMotion) {
                    useCombatAnimationStore.getState().setUnitAnimation(spawned.id, { type: 'RISE' });
                    useCombatAnimationStore.getState().addTileVfx({
                      id: crypto.randomUUID(),
                      x: spawnPosition.x,
                      y: spawnPosition.y,
                      variant: 'SPELL_IMPACT_SPAWN_ENEMY',
                      durationMs: ANIMATION.SPAWN_VFX_MS,
                    });
                    holdView(ANIMATION.SPAWN_VFX_MS + ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS);
                  }
                }
              }
            }
          }
        }
        if (visible && brandmarkSpawnPositions.length > 0) {
          if (followsCamera) {
            const focus = getRevealedCentroid(
              brandmarkSpawnPositions,
              isTileRevealed,
              useAnimationStore.getState().cameraTarget,
            );
            if (!samePosition(useAnimationStore.getState().cameraTarget, focus)) {
              await moveView(focus);
              await wait(ANIMATION.CAMERA_MOVE_DURATION_MS);
            }
          }
          if (!reducedMotion) {
            await wait(ANIMATION.SPAWN_VFX_MS);
            for (const death of presented) {
              if (!brandmarkDeaths.has(death.unitId)) continue;
              useCombatAnimationStore.getState().setUnitAnimation(death.unitId, null);
            }
            for (const position of brandmarkSpawnPositions) {
              const spawnedId = useGameStore.getState().grid[position.y]?.[position.x]?.unitId;
              if (spawnedId) useCombatAnimationStore.getState().setUnitAnimation(spawnedId, null);
            }
          }
          await wait(ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS);
        }
      };

      while (true) {
        if (!alive) break;
        const event = useAnimationStore.getState().shiftEvent();
        if (!event) break;

        if (event.type === 'UNIT_DEATH' && hasQueuedQorkBurst(event.unitId)) {
          deferredDeaths.set(event.unitId, event);
          continue;
        }

        const visible = isEventVisible(event);
        if (event.type === 'CRYSTAL_CAVE_LOST') {
          if (!visible) {
            useGameStore.getState().applyEvent(event, { silent: true });
            continue;
          }

          const holdMs = Math.max(
            ANIMATION.ROOST_LOST_FLOATER_HOLD_MS,
            ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
          );
          const reducedMotion = isReducedMotion();
          const cameraMoveDuration = reducedMotion ? 0 : ANIMATION.CAMERA_MOVE_DURATION_MS;
          await moveView(event.position, cameraMoveDuration, true);
          if (cameraMoveDuration > 0) await wait(cameraMoveDuration);
          holdView(holdMs, true);
          useGameStore.getState().applyEvent(event);

          const tileSize = getTileSize();
          const key = `${event.position.x},${event.position.y}`;
          useCombatAnimationStore.getState().addTileFlash(
            event.position.x,
            event.position.y,
            ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
            'crystal',
          );
          setTimeout(
            () => useCombatAnimationStore.getState().removeTileFlash(key),
            ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
          );
          if (!reducedMotion) {
            useShockwaveStore.getState().addShockwave({
              id: crypto.randomUUID(),
              cx: event.position.x * tileSize + tileSize / 2,
              cy: event.position.y * tileSize + tileSize / 2,
              durationMs: ANIMATION.ZONE_CLEARED_SHOCKWAVE_MS,
              variant: 'crystal',
            });
          }
          useFloaterStore.getState().addFloater({
            value: 0,
            label: `🏔️ ${t('floater.drakeCaveLost', { building: buildingName(BuildingType.CRYSTAL_CAVE) })}`,
            x: event.position.x,
            y: event.position.y,
            isEnemy: false,
            floaterType: 'damage',
          });
          await wait(holdMs);
          continue;
        }
        if (event.type === 'UNIT_HEAL') {
          const unit = useGameStore.getState().units[event.unitId];
          if (unit && ((unit.stats?.currentHp !== undefined && unit.stats.currentHp <= 0)
            || unit.tags?.includes(UnitTag.BRANDMARKED))) {
            useGameStore.getState().applyEvent(event, { silent: true });
            continue;
          }
        }
        if (event.type === 'UNIT_LEVEL_UP') {
          const revision = activeRevision;
          if (visible) await panToEvent(event);
          if (useAnimationStore.getState().queueRevision !== revision) {
            processing = false;
            useAnimationStore.getState().setIsAnimating(false);
            startProcessing();
            return;
          }
          const unit = useGameStore.getState().units[event.unitId];
          const position = unit?.position ?? event.position;
          const show = visible && isEventVisible(event);
          useGameStore.getState().applyEvent(event, { silent: !show });
          if (show) {
            const durationMs = ANIMATION.ENEMY_LEVEL_UP_DURATION_MS;
            const id = crypto.randomUUID();
            const combat = useCombatAnimationStore.getState();
            const flash = { type: 'XP_GAIN' } as const;
            combat.addTileVfx({ id, x: position.x, y: position.y, variant: 'ENEMY_LEVEL_UP', durationMs });
            if (!isReducedMotion()) combat.setUnitAnimation(event.unitId, flash);
            const floaterId = crypto.randomUUID();
            useFloaterStore.getState().addFloater({
              id: floaterId,
              value: event.level,
              label: `⬆️ ${t('floater.levelUp', { level: event.level })}`,
              x: position.x,
              y: position.y,
              isEnemy: true,
              floaterType: 'levelup',
              durationMs,
            });
            activeLevelCleanup = () => {
              const store = useCombatAnimationStore.getState();
              store.removeTileVfx(id);
              if (store.unitAnimations.get(event.unitId) === flash) {
                store.setUnitAnimation(event.unitId, null);
              }
              useFloaterStore.getState().removeFloater(floaterId);
              activeLevelCleanup = null;
            };
            holdView(durationMs);
            await new Promise<void>((resolve) => {
              const timer = globalThis.setTimeout(resolve, durationMs);
              cancelLevelWait = () => {
                globalThis.clearTimeout(timer);
                resolve();
              };
            });
            cancelLevelWait = null;
            ensureAlive();
            activeLevelCleanup?.();
            if (useAnimationStore.getState().queueRevision !== revision) {
              processing = false;
              useAnimationStore.getState().setIsAnimating(false);
              startProcessing();
              return;
            }
          }
          continue;
        }
        if (event.type === 'TILE_DAMAGE' && event.damageSource === 'TRAP') {
          resolvingScoutTrap = true;
        }

        if (event.type === 'CONCENTRATION_CHARGED') {
          if (visible) {
            const animationStore = useCombatAnimationStore.getState();
            for (const unit of event.units) {
              if (!isTileRevealed(unit.position)) continue;
              animationStore.addTileVfx({
                id: crypto.randomUUID(),
                x: unit.position.x,
                y: unit.position.y,
                variant: 'RESONANCE_CHARGE',
                durationMs: ANIMATION.CONCENTRATION_CHARGE_VFX_MS,
              });
            }
          }
          continue;
        }

        // Resolve resonance immediately, then present its selected graph edges by hop.
        if (event.type === 'RESONANCE_TRIGGERED') {
          const tileSize = getTileSize();
          const addBurst = (position: Position, durationMs: number, variant: string, finalScale: number) => {
            const key = `${position.x},${position.y}`;
            useCombatAnimationStore.getState().addTileFlash(position.x, position.y, durationMs, 'crystal');
            setTimeout(() => useCombatAnimationStore.getState().removeTileFlash(key), durationMs);
            useShockwaveStore.getState().addShockwave({
              id: crypto.randomUUID(),
              cx: position.x * tileSize + tileSize / 2,
              cy: position.y * tileSize + tileSize / 2,
              durationMs,
              finalScale,
              variant,
            });
          };
          const maxDepth = event.reachedNodes.reduce((depth, node) => Math.max(depth, node.hopDepth), 0);
          const nodeImpactDurationMs = Math.max(
            ANIMATION.RESONANCE_NODE_IMPACT_MIN_MS,
            ANIMATION.RESONANCE_NODE_IMPACT_MS -
              maxDepth * ANIMATION.RESONANCE_NODE_IMPACT_DEPTH_REDUCTION_MS,
          );

          if (visible) {
            const source = event.sources.find((entry) => isTileRevealed(entry.position));
            const focusPosition = source?.position ??
              event.reachedNodes.find((node) => isTileRevealed(node.position))?.position ??
              (event.survivingKhyronIds ?? [])
                .map((id) => useGameStore.getState().units[id])
                .find((unit) => unit !== undefined && isTileRevealed(unit.position))?.position;
            await enterOverview(focusPosition ?? null);
            if (!alive) return;
            for (const source of event.sources) {
              if (!isTileRevealed(source.position)) continue;
              useCombatAnimationStore.getState().addTileVfx({
                id: crypto.randomUUID(),
                x: source.position.x,
                y: source.position.y,
                variant: 'RESONANCE_CHARGE',
                durationMs: ANIMATION.RESONANCE_ORIGIN_CHARGE_MS,
              });
            }
            await wait(Math.max(
              ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS,
              ANIMATION.RESONANCE_ORIGIN_CHARGE_MS,
            ));
            const origins = new Map(
              event.sources
                .filter((entry) => isTileRevealed(entry.position))
                .map((entry) => [`${entry.position.x},${entry.position.y}`, entry.position]),
            );
            for (const position of origins.values()) {
              addBurst(
                position,
                ANIMATION.RESONANCE_NODE_IMPACT_MS,
                'crystal',
                ANIMATION.RESONANCE_ORIGIN_SHOCKWAVE_SCALE,
              );
            }
            await wait(ANIMATION.RESONANCE_NODE_IMPACT_MS);
          }

          for (let hopDepth = 1; hopDepth <= maxDepth; hopDepth++) {
            const layer = event.reachedNodes.filter((node) => node.hopDepth === hopDepth);
            if (layer.length === 0) continue;
            const visibleLayer = layer.filter((node) => isTileRevealed(node.position));
            let cameraWait = 0;
            if (visible && visibleLayer.length > 0) {
              const center = {
                x: visibleLayer.reduce((sum, node) => sum + node.position.x, 0) / visibleLayer.length,
                y: visibleLayer.reduce((sum, node) => sum + node.position.y, 0) / visibleLayer.length,
              };
              const cameraTarget = useAnimationStore.getState().cameraTarget;
              if (
                edgeCircleDistance(cameraTarget.x, cameraTarget.y, center.x, center.y) >
                ANIMATION.RESONANCE_CAMERA_TRACK_DISTANCE_TILES
              ) {
                await moveView(
                  center,
                  ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS,
                );
                cameraWait = ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS;
              }
            }

            const pulseDurations = layer.map((node) => {
              const distance = edgeCircleDistance(
                node.parentPosition.x,
                node.parentPosition.y,
                node.position.x,
                node.position.y,
              );
              return Math.max(
                ANIMATION.RESONANCE_LINK_MIN_MS,
                distance * ANIMATION.RESONANCE_LINK_MS_PER_TILE,
              );
            });
            const layerDuration = pulseDurations.reduce(
              (longest, duration, index) =>
                Math.max(longest, duration + index * ANIMATION.RESONANCE_BRANCH_STAGGER_MS),
              0,
            );
            for (const [index, node] of layer.entries()) {
              const durationMs = pulseDurations[index];
              if (!visible || !isTileRevealed(node.position)) continue;
              useCombatAnimationStore.getState().addLineVfx({
                id: crypto.randomUUID(),
                fromPx: {
                  x: node.parentPosition.x * tileSize + tileSize / 2,
                  y: node.parentPosition.y * tileSize + tileSize / 2,
                },
                toPx: {
                  x: node.position.x * tileSize + tileSize / 2,
                  y: node.position.y * tileSize + tileSize / 2,
                },
                variant: 'RESONANCE_WAVE',
                durationMs,
                delayMs: layerDuration - durationMs - index * ANIMATION.RESONANCE_BRANCH_STAGGER_MS,
              });
            }
            if (visible) await wait(Math.max(layerDuration, cameraWait));

            for (const node of layer) {
              const current = useGameStore.getState().buildings[node.buildingId];
              if (!current) continue;
              if (node.buildingType === BuildingType.CRYSTAL_CHAMBER) {
                useGameStore.getState().activateCrystalChamber(node.buildingId);
              } else {
                useGameStore.getState().activateCrystalCave(node.buildingId);
              }
              if (!visible || !isTileRevealed(node.position)) continue;
              useCombatAnimationStore.getState().setBuildingAnimation(
                node.buildingId,
                {
                  type: node.wasResonating ? 'CRYSTAL_RECHARGE' : 'CRYSTAL_ACTIVATE',
                  durationMs: nodeImpactDurationMs,
                },
              );
              useCombatAnimationStore.getState().addTileVfx({
                id: crypto.randomUUID(),
                x: node.position.x,
                y: node.position.y,
                variant: 'SPELL_IMPACT',
                durationMs: nodeImpactDurationMs,
              });
              addBurst(
                node.position,
                nodeImpactDurationMs,
                node.buildingType === BuildingType.CRYSTAL_CAVE ? 'crystal-cave' : 'crystal',
                node.buildingType === BuildingType.CRYSTAL_CAVE
                  ? ANIMATION.RESONANCE_CAVE_SHOCKWAVE_SCALE
                  : ANIMATION.RESONANCE_CHAMBER_SHOCKWAVE_SCALE,
              );
            }
            if (visible) {
              await wait(nodeImpactDurationMs);
              for (const node of visibleLayer) {
                useCombatAnimationStore.getState().setBuildingAnimation(node.buildingId, null);
              }
            }
          }

          if (event.reachedNodes.some((node) => node.buildingType === BuildingType.CRYSTAL_CHAMBER)) {
            let attemptedKhyronHint = false;
            const activatedKhyronIds: string[] = [];
            for (const unitId of event.survivingKhyronIds ?? []) {
              if (presentedKhyronIds.has(unitId)) continue;
              const unit = useGameStore.getState().units[unitId];
              if (!unit || !canKhyronResonate(unit) || unit.stats.currentHp <= 0) continue;
              presentedKhyronIds.add(unitId);
              useGameStore.getState().activateCrystalKhyron(unitId);
              if (isTileRevealed(unit.position)) {
                useCombatAnimationStore.getState().setUnitAnimation(unitId, { type: 'CRYSTAL_ACTIVATE' });
                activatedKhyronIds.push(unitId);
              }
              attemptedKhyronHint = true;
            }
            if (activatedKhyronIds.length > 0) {
              await wait(ANIMATION.CRYSTAL_ACTIVATE_VFX_DURATION_MS);
              for (const unitId of activatedKhyronIds) {
                useCombatAnimationStore.getState().setUnitAnimation(unitId, null);
              }
            }
            if (attemptedKhyronHint) tryTriggerHint('H21_KHYRON_RESONANCE');
          }
          if (visible) await exitOverview();
          continue;
        }

        // ── Special handling for LAVA_ADVANCE ──
        if (event.type === 'LAVA_ADVANCE') {
          // Focus on a consumed Crystal Chamber when present; otherwise centre on the new lava row.
          const destroyedChamberPositions = event.destroyedChamberPositions ??
            (event.destroyedChamberPosition ? [event.destroyedChamberPosition] : []);
          const focusPos = destroyedChamberPositions[0]
            ?? { x: Math.floor(MAP.GRID_WIDTH / 2), y: event.newLavaRow };
          await enterOverview(focusPos);
          tryTriggerHint('H06_LAVA_ADVANCE');

          const victims = collectLavaVictims(useGameStore.getState(), event);
          const reduced = isReducedMotion();
          const hasVictims = victims.tiles.length > 0;
          const { startLavaFlow, setLavaPhase, endLavaFlow } = useTerrainTransitionStore.getState();
          startLavaFlow(event.newLavaRow, reduced ? 0 : ANIMATION.LAVA_FLOW_MS);
          for (const tile of victims.tiles) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: tile.x,
              y: tile.y,
              variant: 'BURNING_DAMAGE',
              durationMs: ANIMATION.BURNING_DAMAGE_VFX_MS,
            });
          }
          if (!reduced) await wait(ANIMATION.LAVA_FLOW_MS);

          setLavaPhase('engulf');
          if (visible && victims.objects.length > 0) {
            holdView(ANIMATION.LAVA_ENGULF_MS + ANIMATION.LAVA_BURNOUT_MS);
          }
          for (const object of victims.objects) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: object.x,
              y: object.y,
              variant: 'ENGULF',
              maskSrc: object.maskSrc,
              durationMs: ANIMATION.LAVA_ENGULF_MS + ANIMATION.LAVA_BURNOUT_MS,
            });
          }
          for (const unitId of victims.unitIds) {
            useCombatAnimationStore.getState().setUnitAnimation(unitId, { type: 'DYING' });
          }
          const holdMs = getLavaAdvanceHoldMs({ reducedMotion: reduced, hasVictims });
          const engulfMs = holdMs - (reduced ? 0 : ANIMATION.LAVA_FLOW_MS);
          if (hasVictims && engulfMs > 0) await wait(engulfMs);

          for (const unitId of victims.unitIds) {
            useCombatAnimationStore.getState().setUnitAnimation(unitId, null);
          }
          useGameStore.getState().applyEvent(event);
          endLavaFlow();

          if (destroyedChamberPositions.length > 0) {
            const tileSize = getTileSize();
            for (const pos of destroyedChamberPositions) {
              const key = `${pos.x},${pos.y}`;
              useCombatAnimationStore.getState().addTileFlash(
                pos.x, pos.y, ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS, 'crystal',
              );
              setTimeout(
                () => useCombatAnimationStore.getState().removeTileFlash(key),
                ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
              );
              useShockwaveStore.getState().addShockwave({
                id: crypto.randomUUID(),
                cx: pos.x * tileSize + tileSize / 2,
                cy: pos.y * tileSize + tileSize / 2,
                durationMs: ANIMATION.ZONE_CLEARED_SHOCKWAVE_MS,
                variant: 'crystal',
              });
            }
            await wait(ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS);
          }

          if (!shouldHoldOverviewAfterLava(
            useAnimationStore.getState().eventQueue,
            isEventVisible,
          )) {
            await exitOverview();
          }

          continue;
        }

        // ── Special handling for ZONE_CLEARED (celebration VFX + blocking popup) ──
        if (event.type === 'ZONE_CLEARED') {
          if (visible) {
            const tileSize = getTileSize();

            // 1. Camera pan to sanctum
            await moveView(event.sanctumPosition);
            await wait(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);

            // 2. Sanctum radial burst (tile flash on sanctum position)
            const sanctumKey = `${event.sanctumPosition.x},${event.sanctumPosition.y}`;
            useCombatAnimationStore.getState().addTileFlash(
              event.sanctumPosition.x,
              event.sanctumPosition.y,
              ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
            );
            setTimeout(
              () => useCombatAnimationStore.getState().removeTileFlash(sanctumKey),
              ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS,
            );

            // 3. Expanding shockwave ring from sanctum center
            useShockwaveStore.getState().addShockwave({
              id: crypto.randomUUID(),
              cx: event.sanctumPosition.x * tileSize + tileSize / 2,
              cy: event.sanctumPosition.y * tileSize + tileSize / 2,
              durationMs: ANIMATION.ZONE_CLEARED_SHOCKWAVE_MS,
            });

            await wait(ANIMATION.ZONE_CLEARED_SANCTUM_SHATTER_MS / 2);

            // 4. Staggered per-tile flash bursts across all cleared positions
            const allPositions = [
              ...event.clearedUnitPositions,
              ...event.clearedBuildingPositions,
            ];
            for (const pos of allPositions) {
              const key = `${pos.x},${pos.y}`;
              useCombatAnimationStore.getState().addTileFlash(
                pos.x, pos.y, ANIMATION.ZONE_CLEARED_TILE_FLASH_MS,
              );
              setTimeout(
                () => useCombatAnimationStore.getState().removeTileFlash(key),
                ANIMATION.ZONE_CLEARED_TILE_FLASH_MS,
              );
              await wait(ANIMATION.ZONE_CLEARED_TILE_FLASH_STAGGER_MS);
            }

            // 5. Let VFX settle
            await wait(ANIMATION.ZONE_CLEARED_SETTLE_MS);

            // 6. Show popup — block until player dismisses
            await new Promise<void>((resolve) => {
              useZoneClearedStore.getState().show(event.zone, resolve);
            });
            ensureAlive();
          }

          // Apply event to game state (no-op for ZONE_CLEARED)
          useGameStore.getState().applyEvent(event);

          // Consume the following SANCTUM_COLLAPSE event — apply it without
          // additional animation so units/buildings vanish from the grid now.
          const nextQueue = useAnimationStore.getState().eventQueue;
          if (nextQueue.length > 0 && nextQueue[0].type === 'SANCTUM_COLLAPSE') {
            const collapseEvent = useAnimationStore.getState().shiftEvent();
            if (collapseEvent) {
              useGameStore.getState().applyEvent(collapseEvent);
            }
          }

          continue;
        }

        // ── Special handling for CAVE_MONSTER_KILLED (blocking specialist hire modal) ──
        if (event.type === 'CAVE_MONSTER_KILLED') {
          // Apply event first (removes activeCaveEncounters entry from live state)
          useGameStore.getState().applyEvent(event);

          // Draw a random specialist not already in global storage
          const gameState = useGameStore.getState();
          const { specialists, globalSpecialistStorage, specialistSlotCap } = gameState;
          const allIds = Object.keys(specialists);
          const excluded = buildCaveSpecialistExclusionSet(gameState);
          const available = allIds.filter((id) => !excluded.has(id));

          await new Promise<void>((resolve) => {
            if (available.length === 0) {
              useSpecialistHireStore.getState().showExhausted(resolve);
            } else {
              const drawn = available[Math.floor(Math.random() * available.length)];
              const onResolve = (outcome: CaveSpecialistRewardOutcome) => {
                if (!alive) {
                  resolve();
                  return;
                }
                caveRewards.push({ drawn, outcome });
                applyCaveSpecialistReward(drawn, outcome);
                resolve();
              };
              if (globalSpecialistStorage.length >= specialistSlotCap) {
                // All slots full — show swap flow
                useSpecialistHireStore.getState().showSwap(drawn, onResolve);
              } else {
                // Empty slot available — show hire flow
                useSpecialistHireStore.getState().showHire(drawn, onResolve);
              }
            }
          });
          ensureAlive();

          continue;
        }

        if (event.type === 'EMBER_ROT_TICK' || event.type === 'GRAVE_BLESSING_HEALING') {
          if (visible && !resolvingScoutTrap) await panToEvent(event);
          if (visible) holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          const entries = event.type === 'EMBER_ROT_TICK' ? event.hits : event.heals;
          for (const entry of entries) {
            const { position } = entry;
            if (!isTileRevealed(position)) continue;
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: position.x,
              y: position.y,
              variant: event.type === 'EMBER_ROT_TICK' ? 'EMBER_ROT_DAMAGE' : 'HEAL',
              durationMs: event.type === 'EMBER_ROT_TICK' ? ANIMATION.EMBER_ROT_DAMAGE_VFX_MS : ANIMATION.HEAL_VFX_MS,
              ...(event.type === 'EMBER_ROT_TICK' ? { tone: MagicPath.NECRO } : {}),
            });
          }
          useGameStore.getState().applyEvent(event, { silent: !visible });
          if (visible && !resolvingScoutTrap) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        if (event.type === 'CHAMBER_HEALING') {
          if (visible && !resolvingScoutTrap) await panToEvent(event);
          if (visible) holdView(ANIMATION.CHAMBER_HEALING_VFX_DURATION_MS);
          const combatStore = useCombatAnimationStore.getState();
          for (const chamber of event.chambers) {
            if (!isTileRevealed(chamber.position)) continue;
            const activation = {
              type: 'CRYSTAL_ACTIVATE' as const,
              durationMs: ANIMATION.CHAMBER_HEALING_VFX_DURATION_MS,
            };
            combatStore.setBuildingAnimation(chamber.buildingId, activation);
            setTimeout(() => {
              const store = useCombatAnimationStore.getState();
              if (store.buildingAnimations.get(chamber.buildingId) === activation) {
                store.setBuildingAnimation(chamber.buildingId, null);
              }
            }, activation.durationMs);
          }
          for (const heal of event.heals) {
            if (!isTileRevealed(heal.position)) continue;
            combatStore.addTileVfx({
              id: crypto.randomUUID(),
              x: heal.position.x,
              y: heal.position.y,
              variant: 'HEAL',
              durationMs: ANIMATION.HEAL_VFX_MS,
            });
          }
          useGameStore.getState().applyEvent(event);
          if (visible && !resolvingScoutTrap) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        if (visible && !resolvingScoutTrap) {
          await panToEvent(event);
        }

        if (event.type === 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY') {
          if (visible && event.hits.length > 0) {
            const tileSize = getTileSize();
            for (const hit of event.hits) {
              useCombatAnimationStore.getState().addLineVfx({
                id: crypto.randomUUID(),
                fromPx: {
                  x: event.chamberPosition.x * tileSize + tileSize / 2,
                  y: event.chamberPosition.y * tileSize + tileSize / 2,
                },
                toPx: {
                  x: hit.position.x * tileSize + tileSize / 2,
                  y: hit.position.y * tileSize + tileSize / 2,
                },
                variant: 'CRYSTAL_LIGHTNING',
                durationMs: ANIMATION.CRYSTAL_LIGHTNING_BOLT_MS,
              });
            }
            await wait(ANIMATION.CRYSTAL_LIGHTNING_BOLT_MS);
          }
          useGameStore.getState().applyEvent(event);
          const next = useAnimationStore.getState().eventQueue[0];
          if (visible && next?.type !== 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY'
            && next?.type !== 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY') {
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          }
          if (visible) await wait(postActionDuration(event));
          continue;
        }

        if (event.type === 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY') {
          if (visible && event.links.length > 0) {
            const tileSize = getTileSize();
            for (const link of event.links) {
              useCombatAnimationStore.getState().addLineVfx({
                id: crypto.randomUUID(),
                fromPx: {
                  x: link.fromPosition.x * tileSize + tileSize / 2,
                  y: link.fromPosition.y * tileSize + tileSize / 2,
                },
                toPx: {
                  x: link.toPosition.x * tileSize + tileSize / 2,
                  y: link.toPosition.y * tileSize + tileSize / 2,
                },
                variant: 'CRYSTAL_LIGHTNING',
                durationMs: ANIMATION.CRYSTAL_LIGHTNING_LINK_MS,
              });
            }
            await wait(ANIMATION.CRYSTAL_LIGHTNING_LINK_MS);
          }
          useGameStore.getState().applyEvent(event);
          const next = useAnimationStore.getState().eventQueue[0];
          if (visible && next?.type !== 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY'
            && next?.type !== 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY') {
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          }
          if (visible) await wait(postActionDuration(event));
          continue;
        }

        // ── Special handling for ENEMY_ATTACK or PLAYER_ATTACK with combat animations ──
        if (event.type === 'ENEMY_ATTACK' || event.type === 'PLAYER_ATTACK') {
          const dyingIds = await playAttackAnimation(event, visible, resolveDeaths,
            (unitId, attackerId, position) => deferredAdvances.set(unitId, { attackerId, position }), wait, setTimeout);
          ensureAlive();


          // Consume following UNIT_DEATH events that were already animated
          // (primary defender kill + attacker counter-kill, both animated by playAttackAnimation
          // above and tracked in dyingIds; we just need to drain them from the queue)
          while (true) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length === 0) break;
            const next = eventQueue[0];
            if (next.type === 'UNIT_DEATH' && dyingIds.has(next.unitId)) {
              useAnimationStore.getState().shiftEvent();
              applyDeath(next, visible);
            } else {
              break;
            }
          }

          // ── Inline UNIT_KNOCKBACK consumption ──────────────────────────────────────────────
          // UNIT_KNOCKBACK is placed in the queue immediately after the primary attack event
          // (before primary UNIT_DEATH) so the push animation plays before any death sequence.
          {
            const { eventQueue: eqKnockback } = useAnimationStore.getState();
            if (eqKnockback.length > 0 && eqKnockback[0].type === 'UNIT_KNOCKBACK') {
              const knockbackEvt = useAnimationStore.getState().shiftEvent() as Extract<
                GameEvent,
                { type: 'UNIT_KNOCKBACK' }
              >;
              if (visible) {
                const tileSize = getTileSize();
                // SLIDE animation: unit visually appears at fromPosition offset then
                // slides into its new grid position (toPosition).
                const slideDx = (knockbackEvt.fromPosition.x - knockbackEvt.toPosition.x) * tileSize;
                const slideDy = (knockbackEvt.fromPosition.y - knockbackEvt.toPosition.y) * tileSize;
                useCombatAnimationStore.getState().setUnitAnimation(knockbackEvt.unitId, {
                  type: 'SLIDE',
                  dx: slideDx,
                  dy: slideDy,
                });
                useGameStore.getState().applyEvent(knockbackEvt);
                await wait(ANIMATION.SLIDE_PAUSE_MS + ANIMATION.SLIDE_DURATION_MS);
                useCombatAnimationStore.getState().setUnitAnimation(knockbackEvt.unitId, null);
              } else {
                useGameStore.getState().applyEvent(knockbackEvt);
              }
              // Consume a following UNIT_DEATH if knockback killed the displaced unit.
              {
                const { eventQueue: eqAfter } = useAnimationStore.getState();
                if (
                  eqAfter.length > 0 &&
                  eqAfter[0].type === 'UNIT_DEATH' &&
                  eqAfter[0].unitId === knockbackEvt.unitId
                ) {
                  const deathEvt = useAnimationStore.getState().shiftEvent() as Extract<
                    GameEvent,
                    { type: 'UNIT_DEATH' }
                  >;
                  await resolveDeaths([deathEvt], visible);
                  dyingIds.add(deathEvt.unitId);
                }
              }
            }
          }

          // ── Inline SPLASH_DAMAGE consumption (Change 1) ──────────────────────────────────────
          // SPLASH events live in the queue immediately after the primary UNIT_DEATH (which the
          // loop above just consumed). Consuming them here — rather than falling through to the
          // standalone SPLASH handler — means the splash floaters / HIT shakes animate in the
          // SAME beat as the primary hit, with no extra camera pan or PRE_ACTION_IDLE pause.
          //
          // Queue order after the UNIT_DEATH loop:
          //   Case A (primary survived): [SPLASH_DAMAGE…]
          //   Case B (primary died):     primary UNIT_DEATH already consumed → [SPLASH_DAMAGE…]
          {
            const splashEvents: Extract<GameEvent, { type: 'SPLASH_DAMAGE' }>[] = [];
            while (true) {
              const { eventQueue: eq } = useAnimationStore.getState();
              if (eq.length === 0 || eq[0].type !== 'SPLASH_DAMAGE') break;
              splashEvents.push(
                useAnimationStore.getState().shiftEvent() as Extract<
                  GameEvent,
                  { type: 'SPLASH_DAMAGE' }
                >,
              );
            }
            if (splashEvents.length > 0 && visible) {
              const { setUnitAnimation } = useCombatAnimationStore.getState();
              // Apply all splash hits + start HIT shakes simultaneously
              for (const se of splashEvents) {
                useGameStore.getState().applyEvent(se);
                setUnitAnimation(se.unitId, { type: 'HIT' });
              }
              await wait(ANIMATION.HIT_SHAKE_DURATION_MS);
              for (const se of splashEvents) {
                useCombatAnimationStore.getState().setUnitAnimation(se.unitId, null);
              }
              // Consume any following UNIT_DEATH for each splash-killed target
              const splashDeaths: DeathEvent[] = [];
              for (const se of splashEvents) {
                const { eventQueue: eq } = useAnimationStore.getState();
                if (
                  eq.length > 0 &&
                  eq[0].type === 'UNIT_DEATH' &&
                  eq[0].unitId === se.unitId
                ) {
                  const deathEvt = eq[0] as Extract<GameEvent, { type: 'UNIT_DEATH' }>;
                  useAnimationStore.getState().shiftEvent();
                  splashDeaths.push(deathEvt);
                  dyingIds.add(deathEvt.unitId);
                }
              }
              await resolveDeaths(splashDeaths, visible);
            } else if (splashEvents.length > 0) {
              // Not visible — apply silently and consume splash-kill UNIT_DEATH events
              for (const se of splashEvents) {
                useGameStore.getState().applyEvent(se, { silent: true });
              }
              const splashDeaths: DeathEvent[] = [];
              for (const se of splashEvents) {
                const { eventQueue: eq } = useAnimationStore.getState();
                if (
                  eq.length > 0 &&
                  eq[0].type === 'UNIT_DEATH' &&
                  eq[0].unitId === se.unitId
                ) {
                  const deathEvt = eq[0] as Extract<GameEvent, { type: 'UNIT_DEATH' }>;
                  useAnimationStore.getState().shiftEvent();
                  splashDeaths.push(deathEvt);
                  dyingIds.add(deathEvt.unitId);
                }
              }
              if (splashDeaths.length > 0) await resolveDeaths(splashDeaths, false);
            }
          }

          // Re-run the already-animated UNIT_DEATH cleanup to absorb any kills produced by splash
          while (true) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length === 0) break;
            const next = eventQueue[0];
            if (next.type === 'UNIT_DEATH' && dyingIds.has(next.unitId)) {
              useAnimationStore.getState().shiftEvent();
              applyDeath(next, visible);
            } else {
              break;
            }
          }

          if (visible) {
            holdView(ANIMATION.CAMERA_COMBAT_HOLD_MS);
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          }

          continue;
        }

        // ── Special handling for BUILDING_ATTACK_BUILDING (building fires projectile at another building) ──
        if (event.type === 'BUILDING_ATTACK_BUILDING') {
          if (visible) {
            const tileSize = getTileSize();
            const distance = manhattanDistance(event.attackingBuildingPosition, event.targetBuildingPosition);
            const projectileDuration = clamp(
              distance * ANIMATION.RANGED_PROJECTILE_MS_PER_TILE,
              ANIMATION.RANGED_PROJECTILE_MIN_MS,
              ANIMATION.RANGED_PROJECTILE_MAX_MS,
            );
            const projectileTravelDuration = isReducedMotion()
              ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS
              : projectileDuration;

            const fromPx = {
              x: event.attackingBuildingPosition.x * tileSize + tileSize / 2,
              y: event.attackingBuildingPosition.y * tileSize + tileSize / 2,
            };
            const toPx = {
              x: event.targetBuildingPosition.x * tileSize + tileSize / 2,
              y: event.targetBuildingPosition.y * tileSize + tileSize / 2,
            };

            useCombatAnimationStore.getState().addProjectile({
              id: crypto.randomUUID(),
              fromPx,
              toPx,
              variant: getProjectileVariantForBuilding(
                useGameStore.getState().buildings[event.attackingBuildingId]?.type ?? '',
              ),
              rotationDeg: angleBetween(fromPx, toPx),
              durationMs: projectileTravelDuration,
            });

            await wait(projectileTravelDuration);
          }

          useGameStore.getState().applyEvent(event);

          if (visible) {
            await wait(ANIMATION.HIT_SHAKE_DURATION_MS);
            holdView(ANIMATION.CAMERA_COMBAT_HOLD_MS);
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          }

          continue;
        }

        // ── Special handling for BUILDING_ATTACK (building fires projectile at unit) ──
        if (event.type === 'BUILDING_ATTACK') {
          const dyingIds = await playBuildingAttackAnimation(event, visible, resolveDeaths, wait);
          ensureAlive();

          // Consume following UNIT_DEATH events that were already animated
          while (true) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length === 0) break;
            const next = eventQueue[0];
            if (next.type === 'UNIT_DEATH' && dyingIds.has(next.unitId)) {
              useAnimationStore.getState().shiftEvent();
              applyDeath(next, visible);
            } else {
              break;
            }
          }

          if (visible) {
            holdView(ANIMATION.CAMERA_COMBAT_HOLD_MS);
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          }

          continue;
        }

        // ── Special handling for UNIT_ATTACK_BUILDING (unit attacks a building, e.g. watchtower) ──
        if (event.type === 'UNIT_ATTACK_BUILDING') {
          const dyingIds = await playUnitAttackBuildingAnimation(event, visible, resolveDeaths, wait);
          ensureAlive();

          // Consume following UNIT_DEATH events that were already animated (attacker killed by counter)
          while (true) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length === 0) break;
            const next = eventQueue[0];
            if (next.type === 'UNIT_DEATH' && dyingIds.has(next.unitId)) {
              useAnimationStore.getState().shiftEvent();
              applyDeath(next, visible);
            } else {
              break;
            }
          }

          if (visible) {
            holdView(ANIMATION.CAMERA_COMBAT_HOLD_MS);
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          }

          continue;
        }

        // ── Special handling for TUNNEL_DIG_IN: dust hides the sprite swap ──
        if (event.type === 'TUNNEL_DIG_IN') {
          if (visible) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'BURROW_DUST',
              durationMs: ANIMATION.BURROW_DUST_MS,
            });
            await wait(ANIMATION.BURROW_DIG_IN_COVER_DELAY_MS);
            // applyEvent now flips tunnelState to DIGGING_IN — sprite swaps under dust.
            useGameStore.getState().applyEvent(event);
            // Let the dust finish before yielding back to the queue.
            await wait(ANIMATION.BURROW_DUST_MS - ANIMATION.BURROW_DIG_IN_COVER_DELAY_MS);
          } else {
            useGameStore.getState().applyEvent(event);
          }
          continue;
        }

        // ── Special handling for TUNNEL_EMERGE: dust hides the swap, then cleave rings on AoE ──
        if (event.type === 'TUNNEL_EMERGE') {
          if (visible) {
            const store = useCombatAnimationStore.getState();
            store.addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'BURROW_DUST',
              durationMs: ANIMATION.BURROW_DUST_MS,
            });
            await wait(ANIMATION.BURROW_EMERGE_COVER_DELAY_MS);

            // applyEvent now places the unit on the emergence tile under the dust.
            useGameStore.getState().applyEvent(event);

            // Then fire a SINGLE cleave-slash ring centered on the emergence tile (event.position),
            // the attacking unit's tile. Previous code added one ring per affected tile, which
            // caused multiple overlapping rings. A single ring at radius CLEAVE_VFX_RADIUS_TILES
            // visually spans all 8 neighbour tiles — exactly right for a 3×3 AoE emergence.
            if (event.affectedPositions && event.affectedPositions.length > 0) {
              await wait(ANIMATION.BURROW_EMERGE_AOE_DELAY_MS);
              const { addCleaveVfx, removeCleaveVfx } = useCombatAnimationStore.getState();
              const vfxId = crypto.randomUUID();
              addCleaveVfx({
                id: vfxId,
                cx: event.position.x,
                cy: event.position.y,
                durationMs: ANIMATION.CLEAVE_VFX_DURATION_MS,
              });
              setTimeout(() => removeCleaveVfx(vfxId), ANIMATION.CLEAVE_VFX_DURATION_MS);
            }

            // Wait out the remaining dust window so the queue does not start the
            // next event before the dust has visually settled.
            const remaining =
              ANIMATION.BURROW_DUST_MS -
              ANIMATION.BURROW_EMERGE_COVER_DELAY_MS -
              ANIMATION.BURROW_EMERGE_AOE_DELAY_MS;
            if (remaining > 0) await wait(remaining);
          } else {
            useGameStore.getState().applyEvent(event);
          }
          continue;
        }

        // ── Special handling for PIERCE_DAMAGE ──
        if (event.type === 'PIERCE_DAMAGE') {
          if (visible) {
            const tileSize = getTileSize();
            const pierceAttacker = Object.values(useGameStore.getState().units)
              .find((unit) => samePosition(unit.position, event.attackerPosition));
            const fromPx = {
              x: event.attackerPosition.x * tileSize + tileSize / 2,
              y: event.attackerPosition.y * tileSize + tileSize / 2,
            };
            const toPx = {
              x: event.position.x * tileSize + tileSize / 2,
              y: event.position.y * tileSize + tileSize / 2,
            };
            useCombatAnimationStore.getState().addLineVfx({
              id: crypto.randomUUID(),
              fromPx,
              toPx,
              variant: pierceAttacker?.type === UnitType.LANCER ? 'LANCER_THRUST' : 'PIERCE_LINE',
              durationMs: isReducedMotion() ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS : ANIMATION.PIERCE_LINE_MS,
            });
            await wait(isReducedMotion() ? ANIMATION.RANGED_PROJECTILE_REDUCED_MS : ANIMATION.PIERCE_LINE_MS);
            useGameStore.getState().applyEvent(event);
            if (event.unitId) {
              useCombatAnimationStore.getState().setUnitAnimation(event.unitId, { type: 'HIT' });
              await wait(ANIMATION.HIT_SHAKE_DURATION_MS);
              useCombatAnimationStore.getState().setUnitAnimation(event.unitId, null);
            }
          } else {
            useGameStore.getState().applyEvent(event, { silent: true });
          }
          // Consume any following UNIT_DEATH for this target unit
          if (event.unitId) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length > 0) {
              const next = eventQueue[0];
              if (next.type === 'UNIT_DEATH' && next.unitId === event.unitId) {
                useAnimationStore.getState().shiftEvent();
                await resolveDeaths([next], visible);
              }
            }
          }
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for SPLASH_DAMAGE ──
        if (event.type === 'SPLASH_DAMAGE') {
          const splashEvents: Extract<GameEvent, { type: 'SPLASH_DAMAGE' }>[] = [event];
          while (useAnimationStore.getState().eventQueue[0]?.type === 'SPLASH_DAMAGE') {
            splashEvents.push(
              useAnimationStore.getState().shiftEvent() as Extract<GameEvent, { type: 'SPLASH_DAMAGE' }>,
            );
          }
          for (const splash of splashEvents) {
            useGameStore.getState().applyEvent(splash, { silent: !visible });
          }
          if (visible) {
            for (const splash of splashEvents) {
              useCombatAnimationStore.getState().setUnitAnimation(splash.unitId, { type: 'HIT' });
            }
            await wait(ANIMATION.HIT_SHAKE_DURATION_MS);
            for (const splash of splashEvents) {
              useCombatAnimationStore.getState().setUnitAnimation(splash.unitId, null);
            }
          }
          const splashDeaths: DeathEvent[] = [];
          for (const splash of splashEvents) {
            const { eventQueue } = useAnimationStore.getState();
            if (eventQueue.length > 0) {
              const next = eventQueue[0];
              if (next.type === 'UNIT_DEATH' && next.unitId === splash.unitId) {
                splashDeaths.push(useAnimationStore.getState().shiftEvent() as DeathEvent);
              }
            }
          }
          if (splashDeaths.length > 0) await resolveDeaths(splashDeaths, visible);
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for UNIT_KNOCKBACK (standalone, outside attack sequence) ──
        // Normally consumed inline after PLAYER_ATTACK/ENEMY_ATTACK.  This fallback
        // handles any edge case where it appears as a standalone queue entry.
        if (event.type === 'UNIT_KNOCKBACK') {
          if (visible) {
            const tileSize = getTileSize();
            const slideDx = (event.fromPosition.x - event.toPosition.x) * tileSize;
            const slideDy = (event.fromPosition.y - event.toPosition.y) * tileSize;
            useCombatAnimationStore.getState().setUnitAnimation(event.unitId, {
              type: 'SLIDE',
              dx: slideDx,
              dy: slideDy,
            });
            useGameStore.getState().applyEvent(event);
            await wait(ANIMATION.SLIDE_PAUSE_MS + ANIMATION.SLIDE_DURATION_MS);
            useCombatAnimationStore.getState().setUnitAnimation(event.unitId, null);
          } else {
            useGameStore.getState().applyEvent(event);
          }
          // Consume a following UNIT_DEATH for the knocked unit (knockback-kill).
          {
            const { eventQueue: eqKb } = useAnimationStore.getState();
            if (eqKb.length > 0 && eqKb[0].type === 'UNIT_DEATH' && eqKb[0].unitId === event.unitId) {
              const deathEvt = useAnimationStore.getState().shiftEvent() as Extract<
                GameEvent,
                { type: 'UNIT_DEATH' }
              >;
              await resolveDeaths([deathEvt], visible);
            }
          }
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for STUN_BLOCKED ──
        if (event.type === 'STUN_BLOCKED') {
          if (visible) {
            holdView(ANIMATION.STUN_BLOCKED_SHIELD_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'STUN_BLOCKED_SHIELD',
              durationMs: ANIMATION.STUN_BLOCKED_SHIELD_MS,
            });
          }
          useGameStore.getState().applyEvent(event, { silent: !visible });
          if (visible && !resolvingScoutTrap) await wait(ANIMATION.STUN_BLOCKED_SHIELD_MS);
          continue;
        }

        // ── Special handling for DEFENSE_BONUS_IGNORED ──
        if (event.type === 'DEFENSE_BONUS_IGNORED') {
          if (visible) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.defenderPosition.x,
              y: event.defenderPosition.y,
              variant: 'DEFENSE_IGNORED',
              durationMs: ANIMATION.DEFENSE_IGNORED_MS,
            });
            // Do NOT await the full duration here. The VFX plays out via the layer's
            // onAnimationEnd cleanup. The attack's HIT_SHAKE already provides timing.
          }
          // No game-state effect.
          useGameStore.getState().applyEvent(event);
          continue;
        }

        // ── Special handling for STUN_APPLIED ──
        if (event.type === 'STUN_APPLIED') {
          if (visible) {
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'SPELL_IMPACT_STUN',
              durationMs: ANIMATION.STUN_APPLIED_BURST_MS,
            });
          }
          // Do not block on the VFX duration — the persistent stun indicator
          // (driven by unit.pinnedUntilTurn) takes over as the long-term cue.
          useGameStore.getState().applyEvent(event);
          continue;
        }

        // ── Special handling for TILE_DAMAGE ──
        if (event.type === 'TILE_DAMAGE') {
          if (visible) holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          const isPlayerQorkDrain = event.damageSource === 'QORK_DRAIN'
            && event.amount > 0
            && useGameStore.getState().units[event.unitId]?.faction === Faction.PLAYER;
          if (visible) {
            if (event.damageSource !== 'TAG' && event.damageSource !== 'TRAP') {
              useCombatAnimationStore.getState().addTileVfx({
                id: crypto.randomUUID(),
                x: event.position.x,
                y: event.position.y,
                variant: 'BURNING_DAMAGE',
                durationMs: ANIMATION.BURNING_DAMAGE_VFX_MS,
              });
            }
          }
          // applyEvent emits the damage floater. The VFX is short enough that the
          // floater rises through it visibly.
          useGameStore.getState().applyEvent(event, { silent: !visible });
          if (isPlayerQorkDrain) tryTriggerHint('H22_QORK_CORRUPTION');
          if (visible && !resolvingScoutTrap) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for UNIT_HEAL ──
        if (event.type === 'UNIT_HEAL') {
          if (visible) {
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
            const position = resolveUnitPresentationPosition(useGameStore.getState().units, event.unitId, event.position);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: position.x,
              y: position.y,
              variant: 'HEAL',
              durationMs: ANIMATION.HEAL_VFX_MS,
            });
          }
          useGameStore.getState().applyEvent(event);
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for CORRUPTION_APPLIED ──
        if (event.type === 'CORRUPTION_APPLIED') {
          if (visible) {
            holdView(ANIMATION.CORRUPTION_APPLIED_VFX_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'CORRUPTION_APPLIED',
              durationMs: ANIMATION.CORRUPTION_APPLIED_VFX_MS,
            });
          }
          // No state effect; applyEvent will silently no-op.
          useGameStore.getState().applyEvent(event);
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        if (event.type === 'CORRUPTION_FIZZLE') {
          if (visible) {
            holdView(ANIMATION.CORRUPTION_FIZZLE_VFX_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'CORRUPTION_FIZZLE',
              durationMs: ANIMATION.CORRUPTION_FIZZLE_VFX_MS,
            });
          }
          useGameStore.getState().applyEvent(event);
          if (visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for PORTAL_USED ──
        if (event.type === 'PORTAL_USED') {
          const fromVisible = isTileRevealed(event.fromPos);
          const toVisible = isTileRevealed(event.toPos);
          const store = useCombatAnimationStore.getState();

          if (fromVisible) {
            store.addTileVfx({
              id: crypto.randomUUID(),
              x: event.fromPos.x,
              y: event.fromPos.y,
              variant: 'SPELL_IMPACT_PORTAL_ENTER',
              durationMs: ANIMATION.PORTAL_VFX_MS,
            });
            await wait(ANIMATION.PORTAL_VFX_MS);
          }

          if (toVisible) {
            await moveView(event.toPos);
            await wait((followsCamera ? ANIMATION.CAMERA_MOVE_DURATION_MS : 0) + ANIMATION.PRE_ACTION_IDLE_MS);
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
            store.addTileVfx({
              id: crypto.randomUUID(),
              x: event.toPos.x,
              y: event.toPos.y,
              variant: 'SPELL_IMPACT_PORTAL_EXIT',
              durationMs: ANIMATION.PORTAL_VFX_MS,
            });
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          }
          // No state effect to apply per-event; resolved state at queue end has
          // the final position.
          useGameStore.getState().applyEvent(event);
          continue;
        }

        // ── Special handling for ENEMY_SPAWN ──
        if (event.type === 'ENEMY_SPAWN') {
          if (visible) {
            holdView(ANIMATION.SPAWN_VFX_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'SPELL_IMPACT_SPAWN_ENEMY',
              durationMs: ANIMATION.SPAWN_VFX_MS,
            });
          }
          // applyEvent places the unit on the tile so the sprite appears under
          // the spawn pop.
          useGameStore.getState().applyEvent(event);
          // Preserve the existing longer post-action idle inline (every other
          // special-handling block uses `continue`, which skips the generic
          // post-action wait; reproduce SPAWN_PAUSE_MS here instead).
          if (visible) {
            await wait(ANIMATION.SPAWN_PAUSE_MS);
          }
          continue;
        }

        // ── Special handling for BUILDING_CAPTURE ──
        if (event.type === 'BUILDING_CAPTURE') {
          if (visible) {
            holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: event.newFaction === Faction.PLAYER
                ? 'SPELL_IMPACT_CAPTURE_PLAYER'
                : 'SPELL_IMPACT_CAPTURE_ENEMY',
              durationMs: ANIMATION.CAPTURE_VFX_MS,
            });
          }
          // applyEvent flips the building faction so the sprite recolours under the wash.
          useGameStore.getState().applyEvent(event);
          continue;
        }

        // ── Special handling for EXPLOSION (Emberling explode VFX) ──
        if (event.type === 'EXPLOSION' && visible) {
          const tileSize = getTileSize();
          const flashKey = `${event.position.x},${event.position.y}`;

          // Tile flash at explosion center
          useCombatAnimationStore.getState().addTileFlash(
            event.position.x,
            event.position.y,
            ANIMATION.EXPLOSION_TILE_FLASH_MS,
          );
          setTimeout(
            () => useCombatAnimationStore.getState().removeTileFlash(flashKey),
            ANIMATION.EXPLOSION_TILE_FLASH_MS,
          );

          // Expanding shockwave ring from explosion center.
          const explosionFinalScale = getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, tileSize);
          useShockwaveStore.getState().addShockwave({
            id: crypto.randomUUID(),
            cx: event.position.x * tileSize + tileSize / 2,
            cy: event.position.y * tileSize + tileSize / 2,
            durationMs: ANIMATION.EXPLOSION_SHOCKWAVE_MS,
            finalScale: explosionFinalScale,
          });

          // Wait for the explosion VFX to complete before applying state and
          // continuing. This ensures the UNIT_DEATH events that follow (for
          // killed player units and the emberling itself) play their dying
          // animations AFTER the explosion visuals, not before.
          await wait(ANIMATION.EXPLOSION_TILE_FLASH_MS);
          useGameStore.getState().applyEvent(event);
          await wait(ANIMATION.POST_ACTION_IDLE_MS);
          continue;
        }

        // ── Special handling for LEASH_DEFECT (demon defects during enemy turn) ──
        if (event.type === 'AMPLIFICATION_BROKEN') {
          if (visible) {
            await moveView(event.unitPos);
            await wait(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
            useGameStore.getState().applyEvent(event);
            useCombatAnimationStore.getState().addLeashBurstPair({
              mageId: event.mageId,
              demonId: event.unitId,
              magePos: event.magePos,
              demonPos: event.unitPos,
            });
            await wait(ANIMATION.LEASH_BURST_VFX_DURATION_MS);
            useCombatAnimationStore.getState().removeLeashBurstPair(event.unitId);
          } else {
            useGameStore.getState().applyEvent(event);
          }
          continue;
        }

        if (event.type === 'LEASH_DEFECT') {
          const reducedMotion = isReducedMotion();
          if (visible) {
            // Swap to the enemy sprite on the same beat as the leash burst / flash.
            useGameStore.getState().applyEvent(event);
            if (!reducedMotion) {
              const combatStore = useCombatAnimationStore.getState();
              combatStore.addLeashBurstPair({
                mageId: event.mageId,
                demonId: event.demonId,
                magePos: event.magePos,
                demonPos: event.demonPos,
              });
              combatStore.setUnitAnimation(event.demonId, {
                type: 'DEFECT_TO_ENEMY',
                durationMs: ANIMATION.DEFECT_VFX_DURATION_MS,
              });
            }
            useFloaterStore.getState().addFloater({
              value: 0,
              label: `⚠️ ${t('floater.defected')}`,
              x: event.demonPos.x,
              y: event.demonPos.y,
              isEnemy: true,
              floaterType: 'revive',
            });

            const animationDuration = reducedMotion
              ? 0
              : Math.max(ANIMATION.LEASH_BURST_VFX_DURATION_MS, ANIMATION.DEFECT_VFX_DURATION_MS);
            holdView(animationDuration + ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS);
            if (animationDuration > 0) await wait(animationDuration);

            if (!reducedMotion) {
              useCombatAnimationStore.getState().setUnitAnimation(event.demonId, null);
              useCombatAnimationStore.getState().removeLeashBurstPair(event.demonId);
            }
            await wait(ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS);
          } else {
            // Invisible events still need to keep the live display state coherent.
            useGameStore.getState().applyEvent(event);
          }
          continue;
        }

        if (event.type === 'GRAVE_TRAP_TRIGGERED') {
          if (!visible) {
            useGameStore.getState().applyEvent(event, { silent: true });
            continue;
          }
          holdView(ANIMATION.GRAVE_TRAP_STUN_DELAY_MS + Math.max(
            ANIMATION.GRAVESTONE_CONSUMED_MS, ANIMATION.STUN_APPLIED_BURST_MS, ANIMATION.STUN_BLOCKED_SHIELD_MS,
          ));
          if (isTileRevealed(event.position)) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(), x: event.position.x, y: event.position.y,
              variant: 'SPELL_IMPACT', tone: MagicPath.NECRO, durationMs: ANIMATION.SPELL_IMPACT_MS,
            });
            const tileSize = getTileSize();
            useShockwaveStore.getState().addShockwave({
              id: crypto.randomUUID(),
              cx: event.position.x * tileSize + tileSize / 2,
              cy: event.position.y * tileSize + tileSize / 2,
              variant: 'necro',
              durationMs: ANIMATION.GRAVE_TRAP_SHOCKWAVE_MS,
              finalScale: getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, tileSize),
            });
          }
          await wait(ANIMATION.GRAVE_TRAP_STUN_DELAY_MS);
          useGameStore.getState().applyEvent(event);
          if (isTileRevealed(event.position)) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(), x: event.position.x, y: event.position.y,
              variant: 'GRAVESTONE_CONSUMED', durationMs: ANIMATION.GRAVESTONE_CONSUMED_MS,
            });
          }
          for (const entry of event.stunned) {
            if (!isTileRevealed(entry.position)) continue;
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(), x: entry.position.x, y: entry.position.y,
              variant: 'SPELL_IMPACT_STUN', durationMs: ANIMATION.STUN_APPLIED_BURST_MS,
            });
          }
          for (const entry of event.immune) {
            if (!isTileRevealed(entry.position)) continue;
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(), x: entry.position.x, y: entry.position.y,
              variant: 'STUN_BLOCKED_SHIELD', durationMs: ANIMATION.STUN_BLOCKED_SHIELD_MS,
            });
          }
          await wait(Math.max(ANIMATION.STUN_APPLIED_BURST_MS, event.immune.length > 0 ? ANIMATION.STUN_BLOCKED_SHIELD_MS : 0));
          continue;
        }

        // ── Special handling for TRAP_TRIGGERED (trap building consumed) ──
        if (event.type === 'TRAP_TRIGGERED') {
          if (visible) holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          // applyEvent removes the building from the live display state so the
          // trap sprite disappears at the correct moment in the sequence.
          // Pause only after the entire Scout Trap sequence has resolved.
          useGameStore.getState().applyEvent(event);
          if (resolvingScoutTrap && visible) await wait(ANIMATION.POST_ACTION_IDLE_MS);
          resolvingScoutTrap = false;
          continue;
        }

        // ── Special handling for CAVE_MONSTER_RETREAT: burrow-dust, then disappear ──
        if (event.type === 'CAVE_MONSTER_RETREAT') {
          if (visible) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'BURROW_DUST',
              durationMs: ANIMATION.BURROW_DUST_MS,
            });
            await wait(ANIMATION.BURROW_DIG_IN_COVER_DELAY_MS);
            useGameStore.getState().applyEvent(event);
            await wait(ANIMATION.BURROW_DUST_MS - ANIMATION.BURROW_DIG_IN_COVER_DELAY_MS);
            await wait(ANIMATION.POST_ACTION_IDLE_MS);
          } else {
            useGameStore.getState().applyEvent(event);
          }
          continue;
        }

        if (event.type === 'QORK_DEATH_BURST') {
          const source = useGameStore.getState().units[event.unitId];
          const sourceDeath = deferredDeaths.get(event.unitId);
          const lava = useGameStore.getState().grid[event.position.y]?.[event.position.x]?.isLava;
          const advance = deferredAdvances.get(event.unitId);
          if (visible && source && !lava) {
            useCombatAnimationStore.getState().setUnitAnimation(event.unitId, { type: 'DYING' });
            if (advance) addDyingUnitGhost(source);
          }
          if (advance) {
            useGameStore.getState().applyMeleeAdvance(advance.attackerId, advance.position);
            deferredAdvances.delete(event.unitId);
          }
          const nextEvent = useAnimationStore.getState().eventQueue[0];
          const corruptionFollows = (nextEvent?.type === 'CORRUPTION_APPLIED'
            || nextEvent?.type === 'CORRUPTION_FIZZLE')
            && nextEvent.position.x === event.position.x
            && nextEvent.position.y === event.position.y;
          if (visible) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: event.position.x,
              y: event.position.y,
              variant: 'QORK_DEATH_BURST',
              durationMs: ANIMATION.QORK_DEATH_BURST_MS,
            });
            if (corruptionFollows && nextEvent) {
              holdView(nextEvent.type === 'CORRUPTION_APPLIED'
                ? ANIMATION.CORRUPTION_APPLIED_VFX_MS
                : ANIMATION.CORRUPTION_FIZZLE_VFX_MS);
              useCombatAnimationStore.getState().addTileVfx({
                id: crypto.randomUUID(),
                x: nextEvent.position.x,
                y: nextEvent.position.y,
                variant: nextEvent.type,
                durationMs: nextEvent.type === 'CORRUPTION_APPLIED'
                  ? ANIMATION.CORRUPTION_APPLIED_VFX_MS
                  : ANIMATION.CORRUPTION_FIZZLE_VFX_MS,
              });
            }
          }
          useGameStore.getState().applyEvent(event, { silent: !visible });
          if (corruptionFollows) {
            const corruptionEvent = useAnimationStore.getState().shiftEvent();
            if (corruptionEvent) useGameStore.getState().applyEvent(corruptionEvent);
          }
          const hitIds = new Set<string>();
          const burstVictimIds = new Set(event.damagedUnitIds);
          while (true) {
            const next = useAnimationStore.getState().eventQueue[0];
            if (next?.type !== 'TILE_DAMAGE' || next.damageSource !== 'QORK_EXPLOSION'
              || !burstVictimIds.has(next.unitId)) break;
            useAnimationStore.getState().shiftEvent();
            if (visible) holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
            useGameStore.getState().applyEvent(next, { silent: !visible });
            hitIds.add(next.unitId);
            if (visible) useCombatAnimationStore.getState().setUnitAnimation(next.unitId, { type: 'HIT' });
          }
          if (visible) {
            await wait(Math.max(ANIMATION.QORK_DEATH_BURST_MS,
              source && !lava ? ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS : 0));
            useCombatAnimationStore.getState().setUnitAnimation(event.unitId, null);
            useCombatAnimationStore.getState().removeSlideKillGhost(event.unitId);
            for (const id of hitIds) useCombatAnimationStore.getState().setUnitAnimation(id, null);
          }
          if (sourceDeath) {
            useGameStore.getState().applyEvent(sourceDeath, {
              silent: !visible, suppressQorkDeathVfx: true,
            });
            deferredDeaths.delete(event.unitId);
          }
          const victims: DeathEvent[] = [];
          const victimEvents = new Set<GameEvent>();
          const remaining = useAnimationStore.getState().eventQueue;
          for (const next of remaining) {
            if (next.type === 'UNIT_DEATH' && hitIds.has(next.unitId)) {
              victims.push(next);
              victimEvents.add(next);
            } else if (next.type !== 'UNIT_HEAL'
              && (next.type !== 'CAVE_MONSTER_KILLED' || !hitIds.has(next.monsterId))) {
              break;
            }
          }
          useAnimationStore.setState({ eventQueue: remaining.filter((next) => !victimEvents.has(next)) });
          await resolveDeaths(victims, visible);
          continue;
        }

        // ── Special handling for standalone UNIT_DEATH (e.g. from lava) ──
        if (event.type === 'UNIT_DEATH') {
          const unit = useGameStore.getState().units[event.unitId];
          const brandmarked = unit?.tags.includes(UnitTag.BRANDMARKED) ?? false;
          // A standalone batch is bounded by live adjacent UNIT_DEATH entries.
          // Independent attack events remain separate queue beats.
          const batch = [event];
          while (true) {
            const next = useAnimationStore.getState().eventQueue[0];
            if (
              next?.type !== 'UNIT_DEATH'
              || hasQueuedQorkBurst(next.unitId)
              || !useGameStore.getState().units[next.unitId]
            ) break;
            batch.push(useAnimationStore.getState().shiftEvent() as DeathEvent);
          }
          const batchIsLavaOnly = batch.every((death) => {
            const isLava = useGameStore.getState().grid[death.position.y]?.[death.position.x]?.isLava;
            const isBrandmarked = useGameStore.getState().units[death.unitId]
              ?.tags.includes(UnitTag.BRANDMARKED) ?? false;
            return isLava && !isBrandmarked;
          });
          await resolveDeaths(batch, visible && (!batchIsLavaOnly));
          ensureAlive();
          if (visible && !brandmarked) holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
          if (visible && !brandmarked && !resolvingScoutTrap) await wait(postActionDuration(event));
          continue;
        }

        // 3. Apply event to live game state
        if (visible && event.type === 'TILE_CORRUPTED') holdView(ANIMATION.CAMERA_RESULT_HOLD_MS);
        useGameStore.getState().applyEvent(event, { silent: !visible });

        const nextEvent = useAnimationStore.getState().eventQueue[0];
        const trapDamageFollows = event.type === 'ENEMY_MOVE' &&
          nextEvent?.type === 'TILE_DAMAGE' && nextEvent.damageSource === 'TRAP';
        if (visible && !resolvingScoutTrap && !trapDamageFollows) {
          // 4. Post-action idle (duration varies by event type)
          await wait(postActionDuration(event));
        }
      }

      // Queue exhausted — apply the fully resolved state and hand control back.
      // Skip if this engine instance has been torn down (Game unmounted while
      // animations were still in flight); writing stale resolved state from a
      // previous game would corrupt the freshly-started game.
      await releaseView();
      ensureAlive();
      if (useAnimationStore.getState().processingRevision !== activeRevision
        || useAnimationStore.getState().queueRevision !== activeRevision) return;
      finishQueueResolution(
        useAnimationStore.getState().resolvedState,
        caveRewards,
        animatedBrandmarkSpawns,
      );
      useAnimationStore.getState().setIsAnimating(false);
      useAnimationStore.getState().finishProcessing();
      // Safety net: clear any lingering ember display offset after animations settle.
      setTimeout(
        () => { if (alive) useEmberDisplayStore.getState().clear(); },
        ANIMATION.FLY_TO_HUD_DURATION_MS + ANIMATION.EMBER_HUD_OFFSET_GRACE_MS,
      );
      processing = false;
    }

    // Subscribe to animation store changes; start processing when events are enqueued
    const startProcessing = () => {
      const { isAnimating, eventQueue } = useAnimationStore.getState();
      if (processing || isAnimating || eventQueue.length === 0) return;

      processing = true;
      useAnimationStore.getState().beginProcessingCurrentQueue();
      useAnimationStore.getState().setIsAnimating(true);
      void processQueue().catch((error: unknown) => {
        if (error !== cancelled) throw error;
      });
    };
    const unsubscribe = useAnimationStore.subscribe((state) => {
      if (state.queueRevision !== activeRevision) {
        activeLevelCleanup?.();
        cancelLevelWait?.();
      }
      startProcessing();
    });

    return () => {
      alive = false;
      unsubscribe();
      activeLevelCleanup?.();
      cancelLevelWait?.();
      const store = useAnimationStore.getState();
      if (store.processingRevision === activeRevision && store.queueRevision === activeRevision) {
        store.setIsAnimating(false);
        store.finishProcessing();
      }
    };
  }, []);
}
