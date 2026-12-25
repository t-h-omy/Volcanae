/**
 * Zustand game state store for Volcanae.
 * Manages the complete GameState with immer for immutable updates.
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { current, produce, type Draft } from 'immer';
import { generateInitialGameState, generateId } from './mapGenerator';
import { resolveAttack, resolveBuildingAttack, resolveAttackOnBuilding, resolveBuildingAttackOnBuilding, handleBrandmarkedUnitDeath, tryLeaveGravestone, findEmberDemonSpawnPos, spawnEnemyEmberDemon, detectBrandmarkSpawnPos, updateBerserkLatch } from './combatSystem';
import { moveUnit as moveUnitLogic } from './movementSystem';
import {
  initiateCapture as initiateCaptureLogic,
  resolveCaptures,
} from './captureSystem';
import { updateDiscovery } from './discoverySystem';
import { advanceLava, advanceLavaWithEvents, shouldLavaAdvance } from './lavaSystem';
import { processTileStatusEndOfTurn, applyTileStatus, clearTileStatus } from './tileStatusSystem';
import {
  collectResources,
  recruitUnit as recruitUnitLogic,
  growHousePopulations,
  computeHomelessUnitIds,
  computeUntrainedUnitIds,
  computeRecruitmentBoundarySnapshot,
  syncOvercapacityTags,
  areOvercapacityTagsInSync,
} from './resourceSystem';
import {
  constructBuilding as constructBuildingLogic,
  convertBuilding as convertBuildingLogic,
} from './constructionSystem';
import { runEnemyTurn } from './enemySystem';
import {
  deductSpecialistUpkeep,
  applySpecialistEffects,
  applyEffectsForSpecialist,
  revokeEffectsForSpecialist,
} from './specialistSystem';
import { checkGameConditions } from './gameConditions';
import { useFloaterStore } from './floaterStore';
import { useAnimationStore } from './animationStore';
import { useNextUnitCursorStore } from './nextUnitCursorStore';
import { useCombatAnimationStore } from './combatAnimationStore';
import { playGravestoneRise, playUnitRise, resolveUnitPresentationPosition } from './unitPresentation';
import { useCaveScreamsStore } from './caveScreamsStore';
import { triggerSpellSfx } from './soundOptionsStore';
import { Faction, GamePhase, BuildingType, TileType, TileStatus, Difficulty, DestroyBehavior, UnitType, UnitTag, TechFlag } from './types';
import type { Building, GameState, Position, TechId, SpellId, Unit } from './types';
import type { GameEvent } from './gameEvents';
import { MAP, TERRAIN, POPULATION, BUILDING_DEFINITIONS, ENEMY, XP, ABILITIES, CRYSTAL_CHAMBER_CONFIG, SANCTUM_COLLAPSE, getLavaAdvanceInterval, UNIT_DEFINITIONS, MAGE, GHOUL, CRYSTALLINE_OFFSETS } from './gameConfig';
import { RENDER } from '../config/render';
import { ANIMATION } from '../config/animation';
import { CAVE_SPECIALIST_ROB_REWARD_CRYSTALS } from '../config/specialists';
import { saveSlot, saveSlotStrict, loadSlot, listSlots, deleteSlot, getSlotMeta, getSlotCheckpoint, saveSeenHintsForSlot } from './saveSystem';
import { useMenuStore } from './menuStore';
import { canKhyronResonate } from './khyronSystem';
import { getUnitTargetLevel, applyLevelUps, emitLevelUpEffects, canGrantXp } from './levelSystem';
import { unlockTech as unlockTechLogic, getAvailableTechs as getAvailableTechsLogic, applyTagStatEffects, revokeTagStatEffects } from './techSystem';
import { canUnitAttack, canUnitHeal, getHealTargets, canUnitFieldwork, isHealSuppressedByCorruption, canUnitConsumeGravestone, getRemainingActions, tookNoActionThisTurn, getBuildingAttackableUnitTargets } from './unitActions';
import { createFieldworkOutpost } from './constructionSystem';
import { isSpecialistEffectActive, getTagsFromActiveSpecialistsForSourceTag } from './specialistSystem';
import { canUnitCast, canUnitCastSpell, castSpell as castSpellLogic, sweepAmplifications, sweepLeashes, registerSpellCast, getDeathsDoorAttackBonus } from './spellSystem';
import { cannotReceiveHealing, getMagePath, isMageUnit } from './unitTraits';
import { isTileWithinEdgeCircleRange, getTilesWithinEdgeCircleRange } from './rangeUtils';
import { getShockwaveFinalScale, useShockwaveStore } from './shockwaveStore';
import { processPendingPortalTeleports } from './portalSystem';
import { cleanupRoostedUnits, removeCrystalCave, removeCrystalCaveForDrakeDeath, removeGravestone } from './buildingRemoval';
import { rollNextWaveTheme, applyThemeToFoggedUnits } from './waveThemeSystem';
import { useMarketPanelStore } from './marketPanelStore';
import { canUnitTrade } from './unitActions';
import { createMarket, restockAllSlots } from './marketSystem';
import { MARKET } from './gameConfig';
import { canUnitBuildBridge, getBridgeBuildTargets } from './unitActions';
import { canUnitSetTrap, isTrapTileClear, canUnitExtinguish, canUnitMove } from './unitActions';
import { useHintStore } from './hintStore';
import { flushDeferredHints, tryTriggerHint } from './hintSystem';
import { triggerEmberLevelUpVfx } from './emberLevelVfx';
import { useEmberDisplayStore } from './emberDisplayStore';
import { registerAiTraceToggleHandler, useDevOptionsStore } from './devOptionsStore';
import { t } from './i18n/i18n';
import { resourceName } from './i18n/entityText';
import { appendChunk, deleteTurnsAfter, getTraceCheckpoint, getTraceIndexSeed, readMeta as readAiTraceMeta, recordGameplayCommit, sealRun } from './aiTraceStore';
import { applyUnitDamage, getUnitDamageOutcome } from './unitDamage';
import { processInfestedFactionTurn, resolveInfestedDeath } from './infestedSystem';
import { processCorruptedQorkDrain } from './corruptedQorkSystem';
import { hasRecruitmentActionLock, isRecruitmentActionAllowed } from './recruitmentActionLock';
import type { GameplayResourceTransaction } from './aiTrace';
import {
  recordCapturedGameplayResourceTransactions,
  recordGameplayResourceTransaction,
  stripGameplayResourceCaptureEvents,
} from './gameplayResourceCapture';

export function hasQueuedQorkBurst(unitId: string): boolean {
  return useAnimationStore.getState().eventQueue.some((event) =>
    event.type === 'QORK_DEATH_BURST'
    && event.unitId === unitId);
}

function hasActiveQorkBurstVfx(position: Position): boolean {
  return useCombatAnimationStore.getState().tileVfx.some((vfx) =>
    vfx.variant === 'QORK_DEATH_BURST'
    && vfx.x === position.x
    && vfx.y === position.y);
}

export function addDirectQorkDeathVfx(
  state: Pick<GameState, 'grid'>,
  position: Position,
  useResolvedState = false,
): void {
  if (hasActiveQorkBurstVfx(position)) return;
  const resolvedTile = useResolvedState
    ? useAnimationStore.getState().resolvedState?.grid[position.y]?.[position.x]
    : undefined;
  const tile = resolvedTile ?? state.grid[position.y]?.[position.x];
  const store = useCombatAnimationStore.getState();
  store.addTileVfx({
    id: crypto.randomUUID(),
    x: position.x,
    y: position.y,
    variant: 'QORK_DEATH_BURST',
    durationMs: ANIMATION.QORK_DEATH_BURST_MS,
  });
  store.addTileVfx({
    id: crypto.randomUUID(),
    x: position.x,
    y: position.y,
    variant: tile?.status === TileStatus.CORRUPTED ? 'CORRUPTION_APPLIED' : 'CORRUPTION_FIZZLE',
    durationMs: tile?.status === TileStatus.CORRUPTED
      ? ANIMATION.CORRUPTION_APPLIED_VFX_MS
      : ANIMATION.CORRUPTION_FIZZLE_VFX_MS,
  });
}

function addGraveSoulWisp(from: Position, to: Position): void {
  const tileSize = typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
    ? RENDER.TILE_SIZE_MOBILE : RENDER.TILE_SIZE_DESKTOP;
  const toPx = (position: Position) => ({ x: (position.x + 0.5) * tileSize, y: (position.y + 0.5) * tileSize });
  useCombatAnimationStore.getState().addLineVfx({
    id: crypto.randomUUID(), fromPx: toPx(from), toPx: toPx(to),
    variant: 'SOUL_WISP', durationMs: ANIMATION.SOUL_WISP_LINE_MS, tone: 'NECRO',
  });
}

/** Processes Deathless expiry in the end-of-player-turn tag-damage block. */
export function processDeathlessExpiry(
  state: Draft<GameState>,
  events: GameEvent[],
): void {
  const deathlessDying: string[] = [];
  for (const unit of Object.values(state.units)) {
    if (unit.faction !== Faction.PLAYER) continue;
    if (!unit.tags.includes(UnitTag.DEATHLESS)) continue;
    if (state.turn >= (unit.deathlessUntilTurn ?? 0)) {
      deathlessDying.push(unit.id);
    }
  }
  for (const unitId of deathlessDying) {
    const unit = state.units[unitId];
    if (!unit) continue;
    if (unit.tags.includes(UnitTag.BRANDMARKED)) {
      resolveInfestedDeath(state, unit, events);
      handleBrandmarkedUnitDeath(state, unit);
      continue;
    }
    const tile = state.grid[unit.position.y]?.[unit.position.x];
    if (tile?.unitId === unitId) tile.unitId = null;
    const deathPos = { x: unit.position.x, y: unit.position.y };
    const unitType = unit.type;
    const unitTags = [...unit.tags];
    delete state.units[unitId];
    events.push({
      type: 'UNIT_DEATH',
      unitId,
      position: deathPos,
      faction: unit.faction,
    });
    resolveInfestedDeath(state, unit, events);
    tryLeaveGravestone(state, { faction: unit.faction, tags: unitTags, type: unitType }, deathPos);
  }
}

// ============================================================================
// STORE ACTIONS INTERFACE
// ============================================================================

interface ApplyEventPresentationOptions {
  suppressQorkDeathVfx?: boolean;
  silent?: boolean;
}

interface GameActions {
  /** Initialize a new game by generating initial state (legacy no-op; use newGameInSlot) */
  initGame: () => void;
  /** Start a fresh new game with the given difficulty, clearing any existing save */
  initNewGame: (difficulty: Difficulty) => void;
  /** Create a new named game slot and enter the game */
  newGameInSlot: (name: string, difficulty: Difficulty) => Promise<void>;
  /** Continue the newest existing save slot */
  continueGame: () => Promise<void>;
  /** Load a specific save slot by id and enter the game */
  loadIntoGame: (id: string) => Promise<void>;
  /** Delete the finished game's slot (GAME_OVER or VICTORY only), then clear activeSaveId */
  discardFinishedGame: () => Promise<void>;
  /** Select a unit by ID */
  selectUnit: (unitId: string) => void;
  /** Select a building by ID */
  selectBuilding: (buildingId: string) => void;
  /** Select a terrain tile by position (shown when no building/unit on tile) */
  selectTile: (pos: Position) => void;
  /** Clear both unit and building selection */
  clearSelection: () => void;
  /** Move a unit to a target position (stub) */
  moveUnit: (unitId: string, targetPosition: Position) => void;
  /** Attack a target unit (stub) */
  attackUnit: (attackerId: string, targetId: string) => void;
  /** Attack a target building with a unit */
  attackBuilding: (attackerId: string, buildingId: string) => void;
  /** Attack a target unit with a building (e.g. watchtower) */
  buildingAttackUnit: (buildingId: string, targetId: string) => void;
  /** Attack a target building with a player building (e.g. watchtower vs enemy watchtower) */
  buildingAttackBuilding: (attackingBuildingId: string, targetBuildingId: string) => void;
  /** Capture a building with a unit (stub) */
  captureBuilding: (unitId: string, buildingId: string) => void;
  /** Recruit a unit from a building (stub) */
  recruitUnit: (buildingId: string, unitType: UnitType) => void;
  /** Construct a building on a tile using a unit */
  constructBuilding: (unitId: string, tilePos: Position, buildingType: BuildingType) => void;
  /** Convert a player-owned Ruin building to a different Ruin-buildable building */
  convertBuilding: (unitId: string, newBuildingType: BuildingType) => void;
  /** Heal an adjacent friendly unit using a PATCHUP unit */
  healUnit: (healerId: string, targetId: string) => void;
  /** Enter heal-target-selection mode */
  startHealMode: (healerId: string) => void;
  /** Cancel heal-target-selection mode */
  cancelHealMode: () => void;
  /** Build a bridge on the given canyon tile using a BRIDGE_BUILDER scout */
  buildBridge: (unitId: string, canyonPos: { x: number; y: number }) => void;
  /** Enter bridge-build-target-selection mode */
  startBridgeBuildMode: (unitId: string) => void;
  /** Cancel bridge-build-target-selection mode */
  cancelBridgeBuildMode: () => void;
  /** Place a SCOUT_TRAP on the scout's current tile */
  setTrap: (unitId: string) => void;
  /** Enter trap-placement target-selection mode */
  startTrapSetMode: (unitId: string) => void;
  /** Place a trap at the specified tile (called from GridRenderer after target selection) */
  placeTrapAt: (x: number, y: number) => void;
  /** Cancel trap-placement target-selection mode */
  cancelTrapSetMode: () => void;
  /** Extinguish BURNING and CORRUPTED tiles within EXTINGUISH_RADIUS of the scout */
  scoutExtinguish: (unitId: string) => void;
  /** Enter spell-cast target-selection mode */
  startSpellCast: (mageId: string, spellId: SpellId) => void;
  /** Cancel spell-cast target-selection mode */
  cancelSpellCast: () => void;
  /** Apply a spell cast at the given target position */
  castSpell: (targetPosition: Position) => void;
  /** Sacrifice a FIELDWORK unit to build a Watchtower at its position */
  fieldworkUnit: (unitId: string) => void;
  /** Add a specialist to globalSpecialistStorage (called after cave monster hire) */
  hireSpecialist: (specialistId: string) => void;
  /** Replace an existing specialist with a new one (called after cave monster swap) */
  swapSpecialist: (outgoingId: string, incomingId: string) => void;
  grantCaveSpecialistRobReward: () => void;
  /** End the player turn - triggers enemy turn, lava phase, then next player turn */
  endPlayerTurn: () => void;
  /** Apply a single game event from the animation queue */
  applyEvent: (event: GameEvent, options?: ApplyEventPresentationOptions) => void;
  /** Apply a melee advance after the die animation (deferred from attack event) */
  applyMeleeAdvance: (attackerId: string, toPosition: Position) => void;
  /** Activate a single Crystal Chamber by setting its resonanceTurnsRemaining (used by animation engine) */
  activateCrystalChamber: (chamberId: string) => void;
  /** Activate a single Crystal Cave by setting its resonanceTurnsRemaining (used by animation engine) */
  activateCrystalCave: (caveId: string) => void;
  activateCrystalKhyron: (unitId: string) => void;
  /** Replace the entire game state (used by animation engine to apply resolved state) */
  setGameState: (newState: GameState, options?: { deferAutosave?: boolean; gameplayAlreadyRecorded?: boolean }) => void;
  /** Manually save the current game state to the active IDB slot */
  saveGame: () => void;
  /** Phase-gated autosave of the live store, used by the animation engine after queue-end mutations */
  autosaveGame: () => void;
  /** Load the saved game state (no-op; use loadIntoGame instead) */
  loadGame: () => void;
  /** No-op (legacy); slots are managed via deleteSlot from saveSystem */
  clearSavedGame: () => void;
  /** No-op (legacy); use listSlots/slotCount from saveSystem */
  hasSavedGame: () => boolean;
  /** Mark a hint as seen in the current save's seenHints list */
  markHintSeen: (hintId: string) => void;

  // ── Debug actions (development only) ──
  /** Debug: add the given specialist to globalSpecialistStorage and apply their effects */
  debugGiveSpecialist: (specialistId: string) => void;
  /** Debug: manually trigger lava advance */
  debugAdvanceLava: () => void;
  /** Debug: add 10 iron and 10 wood */
  debugAddResources: () => void;
  /** Debug: reveal all tiles */
  debugRevealAll: () => void;
  /** Debug: add a test FARM building with full population in zone 1 */
  debugAddFarmers: () => void;
  /** Debug: set a nearby tile to isRuin = true */
  debugAddRuin: () => void;
  /** Debug: add 5 arcane crystals */
  debugAddCrystals: () => void;
  /** Debug: place a market near the north-most stronghold/sanctum */
  debugAddMarketNearNorthStronghold: () => void;
  /** Debug: place a market on the currently selected tile (must be a valid placement tile) */
  debugPlaceMarketAtSelectedTile: () => void;
  /** Debug: apply a tile status to the currently selected tile */
  debugApplyTileStatus: (status: string) => void;
  /** Debug: clear tile status from the currently selected tile */
  debugClearTileStatus: () => void;
  /** Level up a player unit if they have enough XP */
  levelUpUnit: (unitId: string) => void;
  /** Unlock a tech node and spend one pending pick */
  unlockTech: (techId: TechId) => void;
  /** Return the list of tech IDs available for the player to pick */
  getAvailableTechs: () => TechId[];
  /** Seal a cave mountain tile (no mine built, unit actions unchanged) */
  sealCave: (tilePos: Position) => void;
  /** Explore a cave mountain tile: spawns a cave monster near it */
  exploreCave: (tilePos: Position) => void;
  /** Revive a fallen infantry unit from a Gravestone building (costs 1 arcane crystal) */
  /** Raise a flying Gargoyle from any player Gravestone (Deathmender specialist; costs arcane crystals) */
  raiseGargoyle: (buildingId: string) => void;
  /** Consume a Gravestone under a player Ghoul for a level-up or full heal. */
  consumeGravestone: (unitId: string) => void;
  /** Permanently dismiss a recruited specialist, removing them from globalSpecialistStorage */
  dismissSpecialist: (specialistId: string) => void;
  /** Finalize pending Brandmark transforms: remove queued units and spawn hostile Ember Demons */
  finalizeBrandmarkTransforms: () => void;
  /** Open the market trade panel for a unit standing on a Market building */
  openMarket: (unitId: string, marketId: string) => void;
  /** Close the market trade panel */
  closeMarket: () => void;
  /** Execute a resource-swap offer purchase */
  buyMarketOffer: (marketId: string, slotIndex: number) => void;
  /** Execute a specialist offer purchase (hire or swap) */
  buyMarketSpecialist: (marketId: string, slotIndex: number, outgoingSpecialistId?: string) => void;
  /** Pay RESTOCK_COST to reroll all market slots */
  restockMarket: (marketId: string) => void;
  /** Use the free restock (if off cooldown) to reroll all market slots at no cost */
  freeRestockMarket: (marketId: string) => void;
}

// ============================================================================
// STORE TYPE
// ============================================================================

type GameStore = GameState & GameActions;

// ============================================================================
// INITIAL STATE
// ============================================================================

const createInitialState = (): GameState => generateInitialGameState();

function getMarketTrader(state: Draft<GameState>, marketId: string): Draft<Unit> | null {
  const panel = useMarketPanelStore.getState();
  if (!panel.open || panel.marketId !== marketId || !panel.unitId) return null;
  const unit = state.units[panel.unitId];
  const market = state.buildings[marketId];
  if (!unit || !market || market.type !== BuildingType.MARKET) return null;
  if (unit.position.x !== market.position.x || unit.position.y !== market.position.y) return null;
  return canUnitTrade(unit, state.turn) ? unit : null;
}

function isStrongholdLike(type: BuildingType): boolean {
  return type === BuildingType.STRONGHOLD || type === BuildingType.INFERNALSANCTUM;
}

function findNorthMostStronghold(state: GameState): Building | null {
  const strongholds = Object.values(state.buildings).filter((b) => isStrongholdLike(b.type));
  if (strongholds.length === 0) return null;
  return strongholds.reduce((best, building) => {
    if (building.position.y < best.position.y) return building;
    if (building.position.y === best.position.y && building.position.x < best.position.x) return building;
    return best;
  });
}

function isValidMarketPlacementTile(state: GameState, position: Position): boolean {
  const tile = state.grid[position.y]?.[position.x];
  if (!tile) return false;
  if (tile.terrainType !== TileType.PLAINS) return false;
  if (tile.buildingId !== null || tile.unitId !== null) return false;
  if (tile.isLava || tile.isRuin || tile.isStrongholdRuin) return false;
  return true;
}

function findClosestMarketPlacementTile(state: GameState, origin: Position): Position | null {
  let best: Position | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
    for (let x = 0; x < MAP.GRID_WIDTH; x++) {
      const candidate = { x, y };
      if (!isValidMarketPlacementTile(state, candidate)) continue;
      const distance = Math.max(Math.abs(candidate.x - origin.x), Math.abs(candidate.y - origin.y));
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
        continue;
      }
      if (distance === bestDistance && best) {
        if (candidate.y < best.y || (candidate.y === best.y && candidate.x < best.x)) {
          best = candidate;
        }
      }
    }
  }

  return best;
}

// ============================================================================
// HELPERS
// ============================================================================

/** Sync the camera to the north-most player STRONGHOLD in the given state.
 *  "North-most" = minimum position.y (row 0 = top of screen); ties broken by minimum position.x.
 *  If no player stronghold exists the camera is left unchanged. */
function syncCameraToPlayerStronghold(state: GameState): void {
  const strongholds = Object.values(state.buildings).filter(
    (b) => b.type === BuildingType.STRONGHOLD && b.faction === Faction.PLAYER
  );
  if (strongholds.length === 0) return;
  const northMost = strongholds.reduce((best, b) => {
    if (b.position.y < best.position.y) return b;
    if (b.position.y === best.position.y && b.position.x < best.position.x) return b;
    return best;
  });
  useAnimationStore.getState().setCameraTarget(northMost.position);
}

const GAMEPLAY_TRACE_IGNORED_KEYS = new Set([
  'selectedUnitId',
  'selectedBuildingId',
  'selectedTilePos',
  'pendingHealerId',
  'pendingSpellCast',
  'pendingTransposeFirstUnitId',
  'pendingMagePortalFirstPos',
  'pendingBridgeBuilderId',
  'pendingTrapSetterId',
  'seenHints',
  'phase',
]);

interface GameplayActionDescriptor {
  actionId: string;
  actionKind: string;
  turn: number;
  phase: 'PLAYER' | 'ENEMY' | 'TRANSITION';
  actor: {
    id: string;
    type: string;
    faction: string;
    entityKind: 'unit' | 'building';
  };
  target?: {
    id: string;
    type: string;
    faction: string | null;
    entityKind: 'unit' | 'building';
  };
  targetTile?: Position;
  spellId?: string;
  playerInitiated: boolean;
}

interface GameplayActionCommit {
  action?: GameplayActionDescriptor;
  before?: GameState;
  after?: GameState;
  events?: GameEvent[];
  resourceSource?: string;
  resourceEntityId?: string;
  resourceEntityKind?: string;
  resourceActionId?: string;
  resourceLedgerObserved?: boolean;
  resourceTransactions?: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>>;
}

type GameplayActionResolver = () => GameplayActionCommit | null;

function makeSpellGameplayAction(
  actionId: string,
  turn: number,
  mage: Unit,
  spellId: SpellId,
  targetUnit: Unit | undefined,
  targetBuilding: Building | undefined,
  targetPosition: Position,
): GameplayActionDescriptor {
  const action: GameplayActionDescriptor = {
    actionId,
    actionKind: 'CAST_SPELL',
    turn,
    phase: 'PLAYER',
    actor: { id: mage.id, type: mage.type, faction: mage.faction, entityKind: 'unit' },
    targetTile: { ...targetPosition },
    spellId,
    playerInitiated: true,
  };
  if (targetUnit) {
    action.target = {
      id: targetUnit.id,
      type: targetUnit.type,
      faction: targetUnit.faction,
      entityKind: 'unit',
    };
  } else if (targetBuilding) {
    action.target = {
      id: targetBuilding.id,
      type: targetBuilding.type,
      faction: targetBuilding.faction,
      entityKind: 'building',
    };
  }
  return action;
}

function recordCommittedGameplayLedger(
  before: GameState,
  after: GameState,
  action: GameplayActionDescriptor | null,
  phaseOverride?: 'PLAYER' | 'ENEMY' | 'TRANSITION',
  events: GameEvent[] = [],
  explicitResourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [],
  resourceSource?: string,
  resourceEntityId?: string,
  resourceActionId?: string,
  resourceLedgerObserved = false,
): void {
  const activeSaveId = useMenuStore.getState().activeSaveId;
  if (!activeSaveId || !useDevOptionsStore.getState().recordAiTrace) return;

  const phase = action?.phase ?? phaseOverride ?? (before.turn !== after.turn || before.phase !== after.phase
    ? 'TRANSITION'
    : before.phase === GamePhase.PLAYER_TURN
      ? 'PLAYER'
      : before.phase === GamePhase.ENEMY_TURN
        ? 'ENEMY'
        : 'TRANSITION');
  const ledgerTurn = action?.turn ?? (phase === 'ENEMY' && before.turn !== after.turn ? before.turn : after.turn);
  const resourceTransactions: GameplayResourceTransaction[] = [];
  const resourceStockDelta = {
    IRON: after.resources.iron - before.resources.iron,
    WOOD: after.resources.wood - before.resources.wood,
    CRYSTALS: after.arcaneCrystals - before.arcaneCrystals,
  };
  const resourceCommitId = crypto.randomUUID();
  const resourceInputs: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [
    ...explicitResourceTransactions,
  ];
  recordCapturedGameplayResourceTransactions(events, resourceInputs);
  const unitsBefore = before.units ?? {};
  const unitsAfter = after.units ?? {};
  const accountedResourceAmounts = new Map<GameplayResourceTransaction['resource'], number>();
  for (const transaction of resourceInputs) {
    accountedResourceAmounts.set(
      transaction.resource,
      (accountedResourceAmounts.get(transaction.resource) ?? 0) + transaction.amount,
    );
  }
  for (const [resource, amount] of Object.entries(resourceStockDelta) as Array<
    [GameplayResourceTransaction['resource'], number]
  >) {
    const residual = amount - (accountedResourceAmounts.get(resource) ?? 0);
    if (residual !== 0) {
      resourceInputs.push({
        resource,
        amount: residual,
        source: residual > 0 ? 'UNCLASSIFIED_SOURCE' : 'UNCLASSIFIED_SINK',
        entityId: null,
        entityKind: null,
      });
    }
  }
  for (const [index, transaction] of resourceInputs.entries()) {
    if (
      !Number.isFinite(transaction.amount) ||
      (transaction.amount === 0 && !transaction.upkeepDue)
    ) continue;
    resourceTransactions.push({
      ...transaction,
      amount: transaction.amount === 0 ? 0 : transaction.amount,
      id: `${resourceCommitId}:resource:${index}`,
      phase,
      actionId: action?.actionId ?? resourceActionId ?? null,
    });
  }
  const damage: Record<string, unknown>[] = [];
  const exits: Record<string, unknown>[] = [];
  const acquisitions: Record<string, unknown>[] = [];
  const factionChanges: Record<string, unknown>[] = [];
  const buildingDamage: Record<string, unknown>[] = [];
  const buildingExits: Record<string, unknown>[] = [];
  const actionId = action?.actionId ?? null;
  const isAttack = !!action && action.actionKind.startsWith('ATTACK_');
  const buildingDamageProvenance = new Map<string, { source: Record<string, unknown> | null; mechanism: string }>();
  const eventDamageBuildingIds = new Set<string>();
  const buildingDamageStateById = new Map<string, number>();
  const exitProvenance = new Map<string, { cause: string; creditedSource: Record<string, unknown> | null }>();
  const buildingExitProvenance = new Map<string, string>();
  const confirmedDeathIds = new Set<string>();
  const despawnedUnitIds = new Set<string>();
  const eventDamageUnitIds = new Set<string>();
  const damageStateByUnitId = new Map<string, Unit>();
  let latestAttackSource: Record<string, unknown> | null = null;
  const unitIdentity = (id: string): Record<string, unknown> | null => {
    const unit = unitsBefore[id] ?? unitsAfter[id];
    return unit ? { id, type: unit.type, faction: unit.faction, entityKind: 'unit' } : null;
  };
  const buildingIdentity = (id: string): Record<string, unknown> | null => {
    const building = before.buildings?.[id] ?? after.buildings?.[id];
    return building ? { id, type: building.type, faction: building.faction, entityKind: 'building' } : null;
  };
  const recordBuildingHit = (
    id: string | null,
    amount: number,
    source: Record<string, unknown> | null,
    mechanism: string,
  ): void => {
    if (!id || !Number.isFinite(amount) || amount <= 0) return;
    const target = before.buildings?.[id];
    if (!target) return;
    const currentHp = buildingDamageStateById.get(id) ?? target.hp;
    const hpLost = Math.min(Math.max(0, currentHp), amount);
    buildingDamageStateById.set(id, Math.max(0, currentHp - amount));
    eventDamageBuildingIds.add(id);
    if (hpLost <= 0) return;
    buildingDamage.push({
      actionId,
      source: source ? { ...source } : null,
      sourceUnknown: !source,
      target: { id, type: target.type, faction: target.faction, entityKind: 'building' },
      mechanism,
      hpLost,
    });
  };
  const trackedDamageState = (id: string): Unit | null => {
    const initial = unitsBefore[id];
    if (!initial) return null;
    let tracked = damageStateByUnitId.get(id);
    if (!tracked) {
      tracked = { ...initial, stats: { ...initial.stats }, tags: [...initial.tags] };
      damageStateByUnitId.set(id, tracked);
    }
    return tracked;
  };
  const applyUnitHealing = (id: string, amount: number): void => {
    const tracked = trackedDamageState(id);
    if (!tracked || tracked.stats.currentHp <= 0 || tracked.tags.includes(UnitTag.BRANDMARKED)
      || !Number.isFinite(amount) || amount <= 0) return;
    tracked.stats.currentHp = Math.min(tracked.stats.maxHp, tracked.stats.currentHp + amount);
  };
  const recordUnitHit = (
    id: string | null,
    amount: number,
    source: Record<string, unknown> | null,
    mechanism: string,
  ): void => {
    if (!id || !Number.isFinite(amount) || amount <= 0) return;
    eventDamageUnitIds.add(id);
    const initial = unitsBefore[id];
    const target = initial ?? unitsAfter[id];
    if (!target) return;
    if (!initial) {
      damage.push({
        actionId,
        source: source ? { ...source } : null,
        sourceUnknown: !source,
        target: { id, type: target.type, faction: target.faction, entityKind: 'unit' },
        mechanism,
        hpLost: null,
        shieldAbsorbed: null,
        actualHpDeltaKnown: false,
      });
      return;
    }
    const tracked = trackedDamageState(id);
    if (!tracked) return;
    const previousHp = tracked.stats.currentHp;
    const outcome = getUnitDamageOutcome(tracked, amount);
    tracked.stats.currentHp = outcome.currentHp;
    if (outcome.arcaneShieldHp > 0) tracked.arcaneShieldHp = outcome.arcaneShieldHp;
    else delete tracked.arcaneShieldHp;
    if (tracked.tags.includes(UnitTag.STONE_SKIN)) {
      if (outcome.hasStoneSkin) tracked.stoneSkinHp = outcome.stoneSkinHp;
      else {
        tracked.tags = tracked.tags.filter((tag) => tag !== UnitTag.STONE_SKIN);
        delete tracked.stoneSkinHp;
      }
    }
    damageStateByUnitId.set(id, tracked);
    const hpLost = Math.max(0, previousHp - outcome.currentHp);
    damage.push({
      actionId,
      source: source ? { ...source } : null,
      sourceUnknown: !source,
      target: { id, type: initial.type, faction: initial.faction, entityKind: 'unit' },
      mechanism,
      hpLost,
      shieldAbsorbed: outcome.absorbedByArcaneShield,
      actualHpDeltaKnown: true,
    });
  };
  for (const event of events) {
    switch (event.type) {
      case 'PLAYER_ATTACK':
      case 'ENEMY_ATTACK': {
        latestAttackSource = unitIdentity(event.attackerId);
        const mechanism = event.mechanism ?? 'direct';
        recordUnitHit(event.defenderId, event.defenderHpLost, latestAttackSource, mechanism);
        exitProvenance.set(event.defenderId, { cause: 'combat', creditedSource: latestAttackSource });
        if (event.attackerHpLost > 0) {
          const counterSource = unitIdentity(event.defenderId);
          recordUnitHit(event.attackerId, event.attackerHpLost, counterSource, 'counter');
          exitProvenance.set(event.attackerId, { cause: 'combat', creditedSource: counterSource });
        }
        break;
      }
      case 'BUILDING_ATTACK': {
        const source = buildingIdentity(event.buildingId);
        recordUnitHit(event.defenderId, event.defenderHpLost, source, event.mechanism ?? 'direct');
        exitProvenance.set(event.defenderId, { cause: 'combat', creditedSource: buildingIdentity(event.buildingId) });
        break;
      }
      case 'UNIT_ATTACK_BUILDING':
        buildingDamageProvenance.set(event.buildingId, {
          source: unitIdentity(event.attackerId),
          mechanism: 'direct',
        });
        buildingExitProvenance.set(event.buildingId, 'combat');
        recordBuildingHit(event.buildingId, event.buildingHpLost, unitIdentity(event.attackerId), 'direct');
        if (event.attackerHpLost > 0) {
          recordUnitHit(event.attackerId, event.attackerHpLost, buildingIdentity(event.buildingId), 'counter');
          exitProvenance.set(event.attackerId, { cause: 'combat', creditedSource: buildingIdentity(event.buildingId) });
        }
        break;
      case 'BUILDING_ATTACK_BUILDING':
        buildingDamageProvenance.set(event.targetBuildingId, {
          source: buildingIdentity(event.attackingBuildingId),
          mechanism: 'direct',
        });
        buildingExitProvenance.set(event.targetBuildingId, 'combat');
        recordBuildingHit(
          event.targetBuildingId,
          event.targetBuildingHpLost,
          buildingIdentity(event.attackingBuildingId),
          'direct',
        );
        if (event.attackingBuildingHpLost > 0) {
          recordBuildingHit(
            event.attackingBuildingId,
            event.attackingBuildingHpLost,
            buildingIdentity(event.targetBuildingId),
            'counter',
          );
        }
        break;
      case 'EXPLOSION': {
        const source = unitIdentity(event.unitId);
        for (const id of event.damagedUnitIds) {
          recordUnitHit(id, event.damagePerUnit, source, 'spell');
          exitProvenance.set(id, { cause: 'spell', creditedSource: source });
        }
        break;
      }
      case 'SPLASH_DAMAGE': {
        const source = latestAttackSource ?? (isAttack ? action?.actor ?? null : null);
        recordUnitHit(event.unitId, event.amount, source, 'splash');
        exitProvenance.set(event.unitId, { cause: 'combat', creditedSource: source });
        break;
      }
      case 'CLEAVE_DAMAGE': {
        const source = latestAttackSource ?? (isAttack ? action?.actor ?? null : null);
        recordUnitHit(event.unitId, event.amount, source, 'cleave');
        exitProvenance.set(event.unitId, { cause: 'combat', creditedSource: source });
        break;
      }
      case 'PIERCE_DAMAGE':
        {
          const source = latestAttackSource ?? (isAttack ? action?.actor ?? null : null);
          recordUnitHit(event.unitId, event.amount, source, 'pierce');
          if (event.unitId) exitProvenance.set(event.unitId, { cause: 'combat', creditedSource: source });
        }
        if (event.buildingId) {
          buildingDamageProvenance.set(event.buildingId, {
            source: latestAttackSource ?? (isAttack ? action?.actor ?? null : null),
            mechanism: 'pierce',
          });
          buildingExitProvenance.set(event.buildingId, 'combat');
          recordBuildingHit(
            event.buildingId,
            event.amount,
            latestAttackSource ?? (isAttack ? action?.actor ?? null : null),
            'pierce',
          );
        }
        break;
      case 'TILE_DAMAGE': {
        const mechanism = event.damageSource === 'TRAP'
          ? 'trap'
          : event.damageSource === 'BURNING' || event.damageSource === 'TAG'
            ? 'status'
            : event.damageSource === 'INFESTED'
              ? 'infested'
              : event.damageSource === 'QORK_DRAIN' || event.damageSource === 'QORK_EXPLOSION'
                ? 'environmental'
                : 'unknown';
        recordUnitHit(event.unitId, event.damageAmount ?? event.amount, null, mechanism);
        if (mechanism !== 'unknown') exitProvenance.set(event.unitId, { cause: mechanism, creditedSource: null });
        break;
      }
      case 'EMBER_ROT_TICK':
        for (const hit of event.hits) {
          recordUnitHit(hit.unitId, hit.damageAmount, null, 'status');
          exitProvenance.set(hit.unitId, { cause: 'status', creditedSource: null });
        }
        break;
      case 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY': {
        const source = unitIdentity(event.mageId);
        for (const hit of event.hits) {
          recordUnitHit(hit.unitId, hit.damage, source, 'spell');
          if (hit.killed) exitProvenance.set(hit.unitId, { cause: 'spell', creditedSource: source });
        }
        break;
      }
      case 'LAVA_ADVANCE':
        for (const id of event.destroyedUnitIds) {
          exitProvenance.set(id, { cause: 'lava', creditedSource: null });
        }
        for (const id of event.destroyedBuildingIds) buildingExitProvenance.set(id, 'lava');
        break;
      case 'UNIT_KNOCKBACK': {
        const tile = after.grid[event.toPosition.y]?.[event.toPosition.x];
        const displacedUnit = unitsBefore[event.unitId] ?? unitsAfter[event.unitId];
        const hasBridge = tile?.buildingId
          ? after.buildings[tile.buildingId]?.type === BuildingType.BRIDGE
          : false;
        const diedToTerrain = !!tile && !!displacedUnit && (
          tile.isLava ||
          (
            tile.terrainType === TileType.CANYON &&
            !displacedUnit.tags.includes(UnitTag.FLYING) &&
            !hasBridge
          ) ||
          (
            tile.terrainType === TileType.WATER &&
            (tile.status !== TileStatus.FROZEN || displacedUnit.faction === Faction.ENEMY) &&
            !displacedUnit.tags.includes(UnitTag.FLYING)
          )
        );
        if (
          !unitsAfter[event.unitId] &&
          diedToTerrain
        ) {
          exitProvenance.set(event.unitId, { cause: 'environmental', creditedSource: null });
        }
        break;
      }
      case 'UNIT_HEAL':
        applyUnitHealing(event.unitId, event.amount);
        break;
      case 'GRAVE_BLESSING_HEALING':
      case 'CHAMBER_HEALING':
        for (const heal of event.heals) applyUnitHealing(heal.unitId, heal.amount);
        break;
      case 'UNIT_DEATH':
        confirmedDeathIds.add(event.unitId);
        if (event.lostRoostBuildingType) {
          exitProvenance.set(event.unitId, { cause: 'life-bound', creditedSource: null });
        }
        break;
      case 'CAVE_MONSTER_RETREAT':
        despawnedUnitIds.add(event.unitId);
        break;
      default:
        break;
    }
  }
  if (action?.spellId === 'EXPLODE' && action.target?.entityKind === 'unit') {
    const sacrifice = unitsBefore[action.target.id];
    if (sacrifice) {
      const damageAmount = Math.ceil(sacrifice.stats.currentHp * MAGE.EXPLODE_DAMAGE_PERCENT / 100);
      for (const target of Object.values(unitsBefore)) {
        const distanceX = Math.abs(target.position.x - sacrifice.position.x);
        const distanceY = Math.abs(target.position.y - sacrifice.position.y);
        if (
          target.faction === Faction.ENEMY &&
          distanceX <= 1 &&
          distanceY <= 1 &&
          (distanceX > 0 || distanceY > 0) &&
          !eventDamageUnitIds.has(target.id)
        ) {
          recordUnitHit(target.id, damageAmount, action.actor, 'spell');
          exitProvenance.set(target.id, { cause: 'spell', creditedSource: action.actor });
        }
      }
    }
  }

  for (const id of new Set([...Object.keys(unitsBefore), ...Object.keys(unitsAfter)])) {
    const previous = unitsBefore[id];
    const current = unitsAfter[id];
    if (!previous && current) {
      const verifiedSpawnTurn = typeof current.recruitedOnTurn === 'number' && current.recruitedOnTurn > 0
        ? current.recruitedOnTurn
        : null;
      const paidRecruitment = resourceSource === 'RECRUITMENT' && current.faction === Faction.PLAYER;
      const specialistSummon = resourceSource === 'GARGOYLE_RAISE';
      const acquisitionKind = paidRecruitment
        ? 'PAID_RECRUITMENT'
        : action?.spellId
          ? 'SPELL_SUMMON'
          : specialistSummon
            ? 'SPECIALIST_SUMMON'
            : resourceSource === 'SCRIPTED_GRANT' || resourceSource === 'DEBUG'
              ? 'SCRIPTED_GRANT'
              : 'OTHER_SPAWN';
      const sourceBuilding = paidRecruitment || specialistSummon
        ? before.buildings?.[resourceEntityId ?? ''] ?? after.buildings?.[resourceEntityId ?? ''] ?? null
        : null;
      const recruitmentTransactions = paidRecruitment
        ? resourceTransactions.filter((transaction) =>
          transaction.source === 'RECRUITMENT' && transaction.entityId === resourceEntityId)
        : [];
      const actualCost = paidRecruitment
        ? Object.fromEntries(
          (['IRON', 'WOOD', 'CRYSTALS'] as const).map((resource) => [
            resource.toLowerCase(),
            recruitmentTransactions
              .filter((transaction) => transaction.resource === resource)
              .reduce((sum, transaction) => sum + Math.max(0, -transaction.amount), 0),
          ]),
        )
        : undefined;
      acquisitions.push({
        id,
        type: current.type,
        faction: current.faction,
        acquisitionKind,
        turn: ledgerTurn,
        phase,
        firstObservedTurn: ledgerTurn,
        spawnTurn: verifiedSpawnTurn,
        spawnTurnVerified: verifiedSpawnTurn !== null,
        sourceBuilding: {
          applicable: paidRecruitment || specialistSummon,
          known: !(paidRecruitment || specialistSummon) || !!sourceBuilding,
          id: sourceBuilding?.id ?? null,
          type: sourceBuilding?.type ?? null,
        },
        spawnBuildingId: paidRecruitment ? sourceBuilding?.id ?? null : null,
        spawnBuildingKnown: paidRecruitment ? !!sourceBuilding : false,
        position: { ...current.position },
        spawnPosition: { ...current.position },
        sourceActionId: actionId,
        ...(paidRecruitment ? {
          actualCost,
          resourceTransactionIds: recruitmentTransactions.map((transaction) => transaction.id),
        } : {}),
      });
      continue;
    }
    if (previous && !current) {
      const isSacrifice = action?.spellId === 'BLOOD_RUSH' && action.target?.id === id;
      const isExplodeSacrifice = action?.spellId === 'EXPLODE' && action.target?.id === id;
      const eventExit = exitProvenance.get(id);
      const confirmedDeath = confirmedDeathIds.has(id) || isSacrifice || isExplodeSacrifice;
      const despawned = despawnedUnitIds.has(id);
      const cause = despawned
        ? 'despawn'
        : confirmedDeath
        ? isSacrifice || isExplodeSacrifice
          ? 'sacrifice'
          : eventExit?.cause ?? 'unknown'
        : 'unknown';
      const creditedSource = confirmedDeath && cause !== 'environmental' && cause !== 'life-bound'
        ? eventExit?.creditedSource ?? null
        : null;
      exits.push({
        id,
        type: previous.type,
        faction: previous.faction,
        turn: ledgerTurn,
        phase,
        cause,
        exitKind: despawned ? 'despawn' : confirmedDeath ? 'death' : 'unknown-exit',
        creditedSource: creditedSource ? { ...creditedSource } : null,
        actionId,
        credited: !!creditedSource,
      });
      continue;
    }
    if (!previous || !current) continue;

    if (previous.faction !== current.faction) {
      factionChanges.push({
        id,
        type: previous.type,
        fromFaction: previous.faction,
        toFaction: current.faction,
        acquisitionKind: action?.spellId === 'LAVA_MOLD' ? 'CONVERSION' : 'FACTION_CHANGE',
        turn: ledgerTurn,
        phase,
        cause: action?.spellId === 'LAVA_MOLD' ? 'conversion' : action ? 'action' : 'unknown',
        actionId,
      });
    }
    if (previous.type !== current.type) {
      exits.push({
        id,
        type: previous.type,
        faction: previous.faction,
        turn: ledgerTurn,
        phase,
        cause: 'replacement',
        exitKind: 'replacement',
        replacementType: current.type,
        actionId,
        creditedSource: null,
        credited: false,
      });
      acquisitions.push({
        id,
        type: current.type,
        faction: current.faction,
        acquisitionKind: 'REPLACEMENT',
        turn: ledgerTurn,
        phase,
        firstObservedTurn: ledgerTurn,
        spawnTurn: null,
        spawnTurnVerified: false,
        sourceBuilding: { applicable: false, known: true, id: null, type: null },
        spawnBuildingId: null,
        spawnBuildingKnown: false,
        replacementForType: previous.type,
        sourceActionId: actionId,
      });
      continue;
    }
    if (previous.faction !== current.faction || previous.stats.maxHp !== current.stats.maxHp) continue;
    const hpLost = Math.min(Math.max(0, previous.stats.currentHp), Math.max(0, previous.stats.currentHp - current.stats.currentHp));
    const shieldAbsorbed = Math.max(0, (previous.arcaneShieldHp ?? 0) - (current.arcaneShieldHp ?? 0));
    if (!eventDamageUnitIds.has(id) && (hpLost > 0 || shieldAbsorbed > 0)) {
      damage.push({
        actionId,
        source: null,
        sourceUnknown: true,
        target: { id, type: previous.type, faction: previous.faction, entityKind: 'unit' },
        mechanism: 'unknown',
        hpLost,
        shieldAbsorbed,
        actualHpDeltaKnown: true,
      });
    }
  }

  const buildingsBefore = before.buildings ?? {};
  const buildingsAfter = after.buildings ?? {};
  for (const id of new Set([...Object.keys(buildingsBefore), ...Object.keys(buildingsAfter)])) {
    const previous = buildingsBefore[id];
    const current = buildingsAfter[id];
    if (!previous) continue;
    const wasNeutralized = !!current && previous.faction !== null && current.faction === null &&
      current.hp >= previous.maxHp;
    if (!current || wasNeutralized) {
      const source = buildingDamageProvenance.get(id)?.source ?? null;
      buildingExits.push({
        id,
        type: previous.type,
        faction: previous.faction,
        turn: ledgerTurn,
        phase,
        cause: wasNeutralized
          ? 'neutralization'
          : buildingExitProvenance.get(id) ?? 'unknown',
        exitKind: wasNeutralized ? 'neutralization' : 'building-removal',
        creditedSource: source ? { ...source } : null,
        actionId,
      });
    }
    if (eventDamageBuildingIds.has(id)) continue;
    const hpLost = !current
      ? 0
      : previous.maxHp === current.maxHp
        ? Math.min(Math.max(0, previous.hp), Math.max(0, previous.hp - current.hp))
        : 0;
    const finalizedBuildingLoss = wasNeutralized
      ? Math.max(0, previous.hp)
      : hpLost;
    if (finalizedBuildingLoss > 0) {
      const eventDamage = buildingDamageProvenance.get(id);
      const source = eventDamage?.source ?? null;
      buildingDamage.push({
        actionId,
        source,
        sourceUnknown: !source,
        target: { id, type: previous.type, faction: previous.faction, entityKind: 'building' },
        mechanism: eventDamage?.mechanism ?? 'unknown',
        hpLost: finalizedBuildingLoss,
      });
    }
  }

  const statsDelta = {
    unitsKilled: after.gameStats.unitsKilled - before.gameStats.unitsKilled,
    unitsLost: after.gameStats.unitsLost - before.gameStats.unitsLost,
    damageDealt: after.gameStats.damageDealt - before.gameStats.damageDealt,
    damageReceived: after.gameStats.damageReceived - before.gameStats.damageReceived,
  };
  if (
    !action && damage.length === 0 && exits.length === 0 && acquisitions.length === 0 &&
    factionChanges.length === 0 && buildingDamage.length === 0 && buildingExits.length === 0 &&
    resourceTransactions.length === 0 &&
    !resourceLedgerObserved &&
    Object.values(statsDelta).every((value) => value === 0)
  ) return;

  recordGameplayCommit({
    slotId: activeSaveId,
    turn: ledgerTurn,
    phase,
    kind: 'GAMEPLAY_LEDGER',
    payload: {
      action: action ? {
        ...action,
        cost: action.spellId
          ? resourceTransactions
            .filter((transaction) => transaction.resource === 'CRYSTALS' && transaction.source === 'SPELL_CAST')
            .reduce((sum, transaction) => sum - Math.min(0, transaction.amount), 0)
          : null,
      } : null,
      damage,
      buildingDamage,
      exits,
      acquisitions,
      factionChanges,
      buildingExits,
      resourceTransactions,
      resourceStockDelta,
      resourceLedgerObserved,
      legacyGameStatsDelta: statsDelta,
    },
    commitId: resourceCommitId,
  }).catch(() => undefined);
}

const ledgerCapturedResolutionStates = new WeakSet<object>();

let suppressGameplayTraceCapture = false;

function jsonSnapshot(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? { deleted: true } : JSON.parse(serialized) as unknown;
}

function diffCommittedValue(before: unknown, after: unknown): unknown {
  if (Object.is(before, after)) return undefined;
  if (
    before === null || after === null ||
    typeof before !== 'object' || typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    return jsonSnapshot(after);
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes: Record<string, unknown> = {};
    const removed: number[] = [];
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
      if (index >= after.length) {
        removed.push(index);
      } else if (index >= before.length) {
        changes[String(index)] = jsonSnapshot(after[index]);
      } else {
        const change = diffCommittedValue(before[index], after[index]);
        if (change !== undefined) changes[String(index)] = change;
      }
    }
    return { length: after.length, changes, removed };
  }
  const beforeObject = before as Record<string, unknown>;
  const afterObject = after as Record<string, unknown>;
  const changes: Record<string, unknown> = {};
  const removed: string[] = [];
  for (const key of Object.keys(beforeObject)) {
    if (!(key in afterObject)) removed.push(key);
    else {
      const change = diffCommittedValue(beforeObject[key], afterObject[key]);
      if (change !== undefined) changes[key] = change;
    }
  }
  for (const key of Object.keys(afterObject)) {
    if (!(key in beforeObject)) changes[key] = jsonSnapshot(afterObject[key]);
  }
  return Object.keys(changes).length > 0 || removed.length > 0 ? { changes, removed } : undefined;
}

function getGameplayStatePatch(before: GameState, after: GameState): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  for (const key of Object.keys(afterRecord)) {
    if (GAMEPLAY_TRACE_IGNORED_KEYS.has(key) || typeof afterRecord[key] === 'function') continue;
    const diff = diffCommittedValue(beforeRecord[key], afterRecord[key]);
    if (diff !== undefined) changes[key] = diff;
  }
  for (const key of Object.keys(beforeRecord)) {
    if (!GAMEPLAY_TRACE_IGNORED_KEYS.has(key) && !(key in afterRecord)) changes[key] = { deleted: true };
  }
  return changes;
}

function makeGameplayBoundary(
  state: GameState,
  phase: 'PLAYER' | 'ENEMY' | 'TRANSITION',
  lastCommittedEventSequence: number | null,
  snapshotRole: 'recording-baseline' | 'checkpoint' | 'phase-boundary' = 'phase-boundary',
  checkpointKind: 'TURN_OPENING' | 'PRE_ENEMY' | 'TURN_CLOSING' | 'TERMINAL' | 'SAVE' | 'PHASE_BOUNDARY' = 'PHASE_BOUNDARY',
): {
  turn: number;
  phase: 'PLAYER' | 'ENEMY' | 'TRANSITION';
  gamePhase: string;
  stateToken: string;
  lastCommittedEventSequence: number;
  state: Record<string, unknown>;
  snapshotRole: 'recording-baseline' | 'checkpoint' | 'phase-boundary';
  checkpointKind: 'TURN_OPENING' | 'PRE_ENEMY' | 'TURN_CLOSING' | 'TERMINAL' | 'SAVE' | 'PHASE_BOUNDARY';
  terminalCause: string | null;
  runCompleted: boolean;
  runOutcome: 'VICTORY' | 'DEFEAT' | null;
  includesPlayerPhase: boolean;
  pendingTransition: boolean;
} {
  return {
    turn: state.turn,
    phase,
    gamePhase: state.phase,
    stateToken: crypto.randomUUID(),
    lastCommittedEventSequence: lastCommittedEventSequence ?? 0,
    state: {
      units: Object.values(state.units).map((unit) => ({
        id: unit.id,
        type: unit.type,
        faction: unit.faction,
        position: { ...unit.position },
        level: unit.level,
        hp: unit.stats.currentHp,
      })),
      buildings: Object.values(state.buildings).map((building) => ({
        id: building.id,
        type: building.type,
        faction: building.faction,
        position: { ...building.position },
        hp: building.hp,
      })),
      resources: { ...state.resources },
      arcaneCrystals: state.arcaneCrystals,
      gameStats: { ...state.gameStats },
      ember: state.ember,
      lavaFrontRow: state.lavaFrontRow,
      turnsUntilLavaAdvance: state.turnsUntilLavaAdvance,
      techFlags: [...state.techFlags],
      recruitmentSnapshot: computeRecruitmentBoundarySnapshot(state),
    },
    snapshotRole,
    checkpointKind,
    terminalCause: state.gameOverCause,
    runCompleted: state.phase === GamePhase.GAME_OVER || state.phase === GamePhase.VICTORY,
    runOutcome: state.phase === GamePhase.VICTORY
      ? 'VICTORY'
      : state.phase === GamePhase.GAME_OVER
        ? 'DEFEAT'
        : null,
    includesPlayerPhase: state.phase === GamePhase.PLAYER_TURN || phase === 'PLAYER',
    pendingTransition: state.phase === GamePhase.ENEMY_TURN,
  };
}

export function prepareBrandmarkDeathEvents(
  events: GameEvent[],
  resolvedState: GameState,
  previousState: GameState,
): GameEvent[] {
  const prepared = [...events];
  const pending = resolvedState.pendingBrandmarkTransforms ?? [];
  const pendingIds = new Set(pending.map(({ unitId }) => unitId));
  const deathIds = new Set(
    prepared.flatMap((event) => event.type === 'UNIT_DEATH' ? [event.unitId] : []),
  );
  const simulatedGrid = resolvedState.grid.map((row) => row.map((tile) => ({ ...tile })));
  const pendingSpawnPositions = new Map<string, Position | null>();

  for (const [index, transform] of pending.entries()) {
    const origin = transform.position;
    const tile = simulatedGrid[origin.y]?.[origin.x];
    if (tile?.unitId === transform.unitId) tile.unitId = null;
    const spawnPosition = findEmberDemonSpawnPos(
      { grid: simulatedGrid } as Draft<GameState>,
      origin,
    );
    pendingSpawnPositions.set(transform.unitId, spawnPosition);
    if (spawnPosition) {
      simulatedGrid[spawnPosition.y][spawnPosition.x].unitId = `brandmark-reservation-${index}`;
    }

    if (deathIds.has(transform.unitId)) continue;
    const unit = previousState.units[transform.unitId] ?? resolvedState.units[transform.unitId];
    if (!unit?.tags.includes(UnitTag.BRANDMARKED)) continue;
    const deathEvent: GameEvent = {
      type: 'UNIT_DEATH',
      unitId: transform.unitId,
      position: { ...origin },
      faction: unit.faction,
    };
    const damageIndex = prepared.findIndex((event) =>
      event.type === 'TILE_DAMAGE' && event.unitId === transform.unitId);
    if (damageIndex < 0) {
      prepared.push(deathEvent);
    } else {
      prepared.splice(damageIndex + 1, 0, deathEvent);
    }
    deathIds.add(transform.unitId);
  }

  const reservedSpawnPositions = new Set<string>();
  const findNewSpawnPosition = (origin: Position): Position | null => {
    const candidates = [
      origin,
      { x: origin.x - 1, y: origin.y },
      { x: origin.x + 1, y: origin.y },
      { x: origin.x, y: origin.y - 1 },
      { x: origin.x, y: origin.y + 1 },
    ];
    for (const candidate of candidates) {
      if (candidate.x < 0 || candidate.y < 0
        || candidate.y >= resolvedState.grid.length
        || candidate.x >= (resolvedState.grid[0]?.length ?? 0)) continue;
      const key = `${candidate.x},${candidate.y}`;
      if (reservedSpawnPositions.has(key)) continue;
      const unitId = resolvedState.grid[candidate.y]?.[candidate.x]?.unitId;
      if (!unitId || unitId === previousState.grid[candidate.y]?.[candidate.x]?.unitId) continue;
      const replacement = resolvedState.units[unitId];
      if (replacement?.type !== UnitType.EMBER_DEMON || replacement.faction !== Faction.ENEMY) continue;
      return candidate;
    }
    return null;
  };

  return prepared.map((event) => {
    if (event.type !== 'UNIT_DEATH') return event;
    const unit = previousState.units[event.unitId] ?? resolvedState.units[event.unitId];
    if (!unit?.tags.includes(UnitTag.BRANDMARKED) && !pendingIds.has(event.unitId)) return event;
    let spawnPosition = event.brandmarkSpawnPosition;
    if (spawnPosition == null) {
      spawnPosition = pendingSpawnPositions.has(event.unitId)
        ? pendingSpawnPositions.get(event.unitId) ?? null
        : findNewSpawnPosition(event.position);
    }
    if (spawnPosition) reservedSpawnPositions.add(`${spawnPosition.x},${spawnPosition.y}`);
    return { ...event, brandmarkSpawnPosition: spawnPosition };
  });
}

function prepareCrystalCaveLossEvents(
  events: GameEvent[],
  resolvedState: GameState,
  previousState: GameState,
): { events: GameEvent[]; resolvedState: GameState } {
  const hasDrakeDeath = events.some((event) => {
    const unitIds = event.type === 'UNIT_DEATH'
      ? [event.unitId]
      : event.type === 'LAVA_ADVANCE'
        ? event.destroyedUnitIds
        : [];
    return unitIds.some((unitId) =>
      previousState.units[unitId]?.type === UnitType.CRYSTAL_DRAKE
      && !resolvedState.units[unitId]);
  });
  if (!hasDrakeDeath) return { events, resolvedState };

  let finalResolvedState = resolvedState;
  const preparedEvents: GameEvent[] = [];
  const handledDrakeIds = new Set<string>();
  finalResolvedState = produce(resolvedState, (draft) => {
    for (const event of events) {
      preparedEvents.push(event);
      const unitIds = event.type === 'UNIT_DEATH'
        ? [event.unitId]
        : event.type === 'LAVA_ADVANCE'
          ? event.destroyedUnitIds
          : [];
      for (const unitId of unitIds) {
        const drake = previousState.units[unitId];
        if (
          !drake ||
          drake.type !== UnitType.CRYSTAL_DRAKE ||
          resolvedState.units[unitId] ||
          handledDrakeIds.has(unitId)
        ) continue;
        handledDrakeIds.add(unitId);
        const caveLoss = removeCrystalCaveForDrakeDeath(draft, drake);
        if (caveLoss) {
          preparedEvents.push({
            type: 'CRYSTAL_CAVE_LOST',
            buildingId: caveLoss.buildingId,
            drakeId: caveLoss.drakeId,
            position: caveLoss.position,
          });
        }
      }
    }
  });
  return { events: preparedEvents, resolvedState: finalResolvedState };
}

function enqueueCommittedGameplayEvents(
  events: GameEvent[],
  resolvedState: GameState,
  options?: { followCamera?: boolean },
  phase: 'PLAYER' | 'ENEMY' | 'TRANSITION' = 'PLAYER',
): void {
  const previousState = useGameStore.getState() as GameState;
  const caveLosses = prepareCrystalCaveLossEvents(
    prepareBrandmarkDeathEvents(events, resolvedState, previousState),
    resolvedState,
    previousState,
  );
  resolvedState = caveLosses.resolvedState;
  const animationEvents = stripGameplayResourceCaptureEvents(
    caveLosses.events,
  );
  if (!ledgerCapturedResolutionStates.has(resolvedState)) {
    recordCommittedGameplayLedger(
      getSerializableGameStateSnapshot(),
      resolvedState,
      null,
      phase,
      caveLosses.events,
    );
    ledgerCapturedResolutionStates.add(resolvedState);
  }
  const activeSaveId = useMenuStore.getState().activeSaveId;
  if (activeSaveId && useDevOptionsStore.getState().recordAiTrace && animationEvents.length > 0) {
    const stateToken = crypto.randomUUID();
    recordGameplayCommit({
      slotId: activeSaveId,
      turn: resolvedState.turn,
      phase,
      kind: 'COMMITTED_EVENTS',
      payload: { events: jsonSnapshot(animationEvents) as unknown[] },
      commitId: stateToken,
      coverage: 'partial',
    }).catch(() => undefined);
  }
  useAnimationStore.getState().enqueue(animationEvents, resolvedState, options);
}

function getSerializableGameStateSnapshot(): GameState {
  const fullStore = useGameStore.getState();
  return Object.fromEntries(
    Object.entries(fullStore).filter(([, value]) => typeof value !== 'function'),
  ) as GameState;
}

function autosaveLiveGameState(): void {
  const stateForSave = getSerializableGameStateSnapshot();
  // Autosave when transitioning to the player's turn, or when the game ends
  // so that the overlay is shown on reload rather than rewinding to the last turn.
  if (
    stateForSave.phase !== GamePhase.PLAYER_TURN &&
    stateForSave.phase !== GamePhase.GAME_OVER &&
    stateForSave.phase !== GamePhase.VICTORY
  ) {
    return;
  }
  const activeSaveId = useMenuStore.getState().activeSaveId;
  if (!activeSaveId) return;
  getSlotMeta(activeSaveId).then((meta) => {
    const slotName = meta?.name ?? stateForSave.turn.toString();
    saveCorrelatedSlot(activeSaveId, slotName, stateForSave).catch(() => undefined);
  }).catch(() => undefined);
}

const correlatedSaveQueues = new Map<string, Promise<void>>();

function saveCorrelatedSlot(
  id: string,
  name: string,
  state: GameState,
  recordingEnabledOverride?: boolean,
  requireSaveSuccess = false,
): Promise<void> {
  const previous = correlatedSaveQueues.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined)
    .then(() => saveCorrelatedSlotNow(id, name, state, recordingEnabledOverride, requireSaveSuccess));
  correlatedSaveQueues.set(id, next.catch(() => undefined));
  return next;
}

async function saveCorrelatedSlotNow(
  id: string,
  name: string,
  state: GameState,
  recordingEnabledOverride?: boolean,
  requireSaveSuccess = false,
): Promise<void> {
  const recordingEnabled = recordingEnabledOverride ?? useDevOptionsStore.getState().recordAiTrace;
  const previousCheckpoint = await getTraceCheckpoint(id);
  const phase = state.phase === GamePhase.PLAYER_TURN
    ? 'PLAYER'
    : state.phase === GamePhase.ENEMY_TURN
      ? 'ENEMY'
      : 'TRANSITION';
  const stateToken = crypto.randomUUID();
  await recordGameplayCommit({
    slotId: id,
    turn: state.turn,
    phase,
    kind: 'SAVE_BOUNDARY',
    payload: {
      savedState: true,
      recordingEnabled,
      recordingBaseline: recordingEnabled && !previousCheckpoint?.verified,
      gameStats: { ...state.gameStats },
    },
    commitId: stateToken,
    boundary: {
      ...makeGameplayBoundary(
        state,
        phase,
        null,
        recordingEnabled && !previousCheckpoint?.verified ? 'recording-baseline' : 'checkpoint',
        state.phase === GamePhase.GAME_OVER || state.phase === GamePhase.VICTORY
          ? 'TERMINAL'
          : state.phase === GamePhase.PLAYER_TURN
            ? 'TURN_OPENING'
            : state.phase === GamePhase.ENEMY_TURN
              ? 'PRE_ENEMY'
              : 'SAVE',
      ),
      stateToken,
    },
    coverage: recordingEnabled ? 'partial' : 'disabled',
    enabled: recordingEnabled,
    coverageReason: recordingEnabled
      ? undefined
      : 'Detailed gameplay recording was disabled at this saved checkpoint.',
  });
  const traceCheckpoint = await getTraceCheckpoint(id);
  const checkpoint = traceCheckpoint?.checkpointId === stateToken ? traceCheckpoint : undefined;
  if (requireSaveSuccess) await saveSlotStrict({ id, name, state, checkpoint });
  else await saveSlot({ id, name, state, checkpoint });
  if (state.phase === GamePhase.GAME_OVER || state.phase === GamePhase.VICTORY) {
    await sealRun(id, state.phase === GamePhase.VICTORY ? 'VICTORY' : 'DEFEAT', state.turn);
  }
}

export async function commitEndGameExportCheckpoint(
  id: string,
): Promise<{
  turn: number;
  phase: 'GAME_OVER' | 'VICTORY';
  outcome: 'DEFEAT' | 'VICTORY';
  checkpointId: string | null;
  lastCommittedEventSequence: number | null;
  checkpointMatched: boolean;
}> {
  const pendingSave = correlatedSaveQueues.get(id);
  if (pendingSave) await pendingSave;
  const state = getSerializableGameStateSnapshot();
  if (state.phase !== GamePhase.GAME_OVER && state.phase !== GamePhase.VICTORY) {
    throw new Error('The game has not reached a terminal state.');
  }
  const meta = await getSlotMeta(id);
  const traceCheckpoint = await getTraceCheckpoint(id);
  const expectedOutcome = state.phase === GamePhase.VICTORY ? 'VICTORY' : 'DEFEAT';
  const checkpointMatches = traceCheckpoint?.verified === true &&
    typeof traceCheckpoint.checkpointId === 'string' &&
    traceCheckpoint.checkpointId.trim().length > 0 &&
    typeof traceCheckpoint.runId === 'string' &&
    traceCheckpoint.runId.trim().length > 0 &&
    traceCheckpoint.turn === state.turn &&
    traceCheckpoint.phase === state.phase &&
    traceCheckpoint.complete &&
    traceCheckpoint.runCompleted === true &&
    traceCheckpoint.runOutcome === expectedOutcome;
  await saveSlotStrict({
    id,
    name: meta?.name ?? String(state.turn),
    state,
    checkpoint: checkpointMatches ? traceCheckpoint : null,
  });
  const checkpoint = await getSlotCheckpoint(id);
  return {
    turn: state.turn,
    phase: state.phase,
    outcome: expectedOutcome,
    checkpointId: checkpoint?.checkpointId ?? null,
    lastCommittedEventSequence: checkpoint?.lastCommittedEventSequence ?? null,
    checkpointMatched: checkpoint?.verified === true &&
      checkpoint.turn === state.turn &&
      checkpoint.phase === state.phase &&
      checkpoint.runCompleted === true &&
      checkpoint.runOutcome === expectedOutcome,
  };
}

// ============================================================================
// UTILITIES
// ============================================================================

function assertNever(x: never): never {
  throw new Error(`Unhandled event type: ${(x as { type: string }).type}`);
}

/**
 * Animation replay guard: a movement/teleport replay must never overwrite a destination
 * tile owned by a different unit. Returns true when the write is safe.
 * Logs a diagnostic in development when an impossible conflict is detected; the resolved
 * simulation state handed over at queue end remains authoritative.
 */
function canReplayOccupyTile(
  eventType: string,
  movingUnitId: string,
  to: Position,
  occupyingUnitId: string | null,
): boolean {
  if (occupyingUnitId === null || occupyingUnitId === movingUnitId) return true;
  if (import.meta.env.DEV) {
    console.warn(
      `[replay] ${eventType}: unit ${movingUnitId} cannot move to (${to.x}, ${to.y}) — tile is occupied by unit ${occupyingUnitId}`,
    );
  }
  return false;
}

/**
 * The commit wrapper reconciles HOMELESS and UNTRAINED tags for all player
 * units after every store update, applying or revoking stat effects as needed.
 */
// ============================================================================
// STORE IMPLEMENTATION
// ============================================================================

export const useGameStore = create<GameStore>()(
  immer((rawSet, get) => {
    // Single commit point for derived overcapacity tags. Reconcile in a second
    // rawSet so frozen produce() results assigned by the recipe are re-drafted.
    const set = (
      recipe: (state: Draft<GameStore>) => void,
      resolveGameplayAction?: GameplayActionResolver,
      skipGameplayRecording = false,
    ): void => {
      const before = get() as GameState;
      const activeSaveId = useMenuStore.getState().activeSaveId;
      const recording = useDevOptionsStore.getState().recordAiTrace;
      rawSet(recipe);
      if (!areOvercapacityTagsInSync(get())) {
        rawSet((state) => {
          syncOvercapacityTags(state);
        });
      }
      const after = get() as GameState;
      const changes = getGameplayStatePatch(before, after);
      if (!suppressGameplayTraceCapture && !skipGameplayRecording && activeSaveId && recording && Object.keys(changes).length > 0) {
        const phase = before.turn !== after.turn || before.phase !== after.phase
          ? 'TRANSITION'
          : before.phase === GamePhase.PLAYER_TURN
            ? 'PLAYER'
            : before.phase === GamePhase.ENEMY_TURN
              ? 'ENEMY'
              : null;
        if (phase) {
          const stateToken = crypto.randomUUID();
          recordGameplayCommit({
            slotId: activeSaveId,
            turn: after.turn,
            phase,
            kind: 'STATE_PATCH',
            payload: { changes },
            commitId: stateToken,
            boundary: after.phase !== before.phase
              ? {
                ...makeGameplayBoundary(
                  after,
                  phase,
                  null,
                  'phase-boundary',
                  after.phase === GamePhase.GAME_OVER || after.phase === GamePhase.VICTORY
                    ? 'TERMINAL'
                    : after.phase === GamePhase.PLAYER_TURN && after.turn > before.turn
                      ? 'TURN_OPENING'
                      : after.phase === GamePhase.ENEMY_TURN
                        ? 'PRE_ENEMY'
                        : 'PHASE_BOUNDARY',
                ),
                stateToken,
              }
              : undefined,
            coverage: 'partial',
          }).catch(() => undefined);
        }
      }
      if (!suppressGameplayTraceCapture && !skipGameplayRecording) {
        const actionCommit = resolveGameplayAction?.() ?? null;
        recordCommittedGameplayLedger(
          actionCommit?.before ?? before,
          actionCommit?.after ?? after,
          actionCommit?.action ?? null,
          undefined,
          actionCommit?.events ?? [],
          actionCommit?.resourceTransactions ?? [],
          actionCommit?.resourceSource,
          actionCommit?.resourceEntityId,
          actionCommit?.resourceActionId,
          actionCommit?.resourceLedgerObserved,
        );
        if (actionCommit?.after) ledgerCapturedResolutionStates.add(actionCommit.after);
      }
    };
    return ({
    // Initial state - will be overwritten by initGame()
    ...createInitialState(),

    // ========================================================================
    // ACTIONS
    // ========================================================================

    initGame: () => {
      // Legacy no-op: cold start now lands on the main menu.
      // Kept in the interface for backwards compatibility.
    },

    initNewGame: (difficulty: Difficulty) => {
      // Legacy path retained for HUD difficulty change; creates an in-memory
      // game only (no IDB slot). Callers in the main menu should use newGameInSlot.
      useNextUnitCursorStore.getState().reset();
      const initialState = generateInitialGameState(difficulty);
      set((state) => {
        Object.assign(state, initialState);
        updateDiscovery(state);
      });
      syncCameraToPlayerStronghold(initialState);
      useHintStore.getState().reset();
    },

    newGameInSlot: async (name: string, difficulty: Difficulty) => {
      const id = generateId('slot');
      useNextUnitCursorStore.getState().reset();
      // Build the full initial state as a pure GameState (no Zustand action
      // methods) using produce() so it can be safely serialized by IDB's
      // structured-clone algorithm.  Passing useGameStore.getState() would
      // include action functions and cause a DataCloneError, silently writing
      // only the metadata record — making the save appear in the list but fail
      // to load ("nothing happens on Load").
      const initialState = produce(generateInitialGameState(difficulty), (draft) => {
        updateDiscovery(draft);
        applySpecialistEffects(draft);
      });
      // Clear any stale animation state from a previous game before applying
      // the new game state and transitioning to the Game screen.  Without this,
      // a processQueue() call that was still running when the user navigated
      // to the menu (e.g. quit mid-animation) can overwrite the new game's
      // state when it eventually finishes, causing a black screen.
      useAnimationStore.getState().clear();
      suppressGameplayTraceCapture = true;
      set((state) => {
        Object.assign(state, initialState);
      });
      suppressGameplayTraceCapture = false;
      syncCameraToPlayerStronghold(initialState);
      await saveCorrelatedSlot(id, name, initialState);
      useMenuStore.getState().enterGame(id);
      useHintStore.getState().reset();
    },

    continueGame: async () => {
      const slots = await listSlots();
      if (slots.length === 0) return;
      await useGameStore.getState().loadIntoGame(slots[0].id);
    },

    loadIntoGame: async (id: string) => {
      const loaded = await loadSlot(id);
      if (!loaded) return;
      if (useMenuStore.getState().activeSaveId !== id) {
        useNextUnitCursorStore.getState().reset();
      }
      const checkpoint = await getSlotCheckpoint(id);
      await deleteTurnsAfter(
        id,
        loaded.turn,
        checkpoint
          ? {
            checkpointId: checkpoint.checkpointId,
            lastCommittedEventSequence: checkpoint.lastCommittedEventSequence,
          }
          : undefined,
      );
      await readAiTraceMeta(id);
      // Clear stale animation state from any previous game before loading.
      useAnimationStore.getState().clear();
      suppressGameplayTraceCapture = true;
      set((state) => {
        Object.assign(state, loaded);
        applySpecialistEffects(state);
        updateDiscovery(state);
      });
      suppressGameplayTraceCapture = false;
      syncCameraToPlayerStronghold(loaded);
      useMenuStore.getState().enterGame(id);
      useHintStore.getState().reset();
      const recordingEnabled = useDevOptionsStore.getState().recordAiTrace;
      const resumedState = getSerializableGameStateSnapshot();
      const resumedPhase = resumedState.phase === GamePhase.PLAYER_TURN
        ? 'PLAYER'
        : resumedState.phase === GamePhase.ENEMY_TURN
          ? 'ENEMY'
          : 'TRANSITION';
      recordGameplayCommit({
        slotId: id,
        turn: resumedState.turn,
        phase: resumedPhase,
        kind: 'RECORDING_STATUS',
        payload: {
          enabled: recordingEnabled,
          resumed: true,
          recordingBaseline: recordingEnabled,
          loadedRosterObserved: true,
          checkpointAssociation: checkpoint?.verified ? 'verified' : 'unavailable',
          gamePhase: resumedState.phase,
          gameStats: { ...resumedState.gameStats },
        },
        commitId: `${checkpoint?.checkpointId ?? `legacy-${id}-${loaded.turn}`}:resume:${recordingEnabled}`,
        boundary: {
          ...makeGameplayBoundary(
            resumedState,
            resumedPhase,
            checkpoint?.lastCommittedEventSequence ?? null,
            recordingEnabled ? 'recording-baseline' : 'phase-boundary',
          ),
          stateToken: checkpoint?.checkpointId ?? crypto.randomUUID(),
        },
        coverage: recordingEnabled ? 'partial' : 'disabled',
        enabled: recordingEnabled,
        coverageReason: recordingEnabled
          ? 'Recording resumed at this checkpoint, earlier periods may be missing.'
          : 'Recording was disabled at this checkpoint.',
      }).catch(() => undefined);
    },

    discardFinishedGame: async () => {
      const { phase } = useGameStore.getState();
      const activeSaveId = useMenuStore.getState().activeSaveId;
      if (!activeSaveId) return;
      if (phase !== GamePhase.GAME_OVER && phase !== GamePhase.VICTORY) return;
      await deleteSlot(activeSaveId);
      useMenuStore.setState({ activeSaveId: null });
    },

    selectUnit: (unitId: string) => {
      set((state) => {
        state.selectedUnitId = unitId;
        state.selectedBuildingId = null;
        state.selectedTilePos = null;
        state.pendingHealerId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;
      });
      // After selection, check if this player unit is standing on an unresolved
      // cave mountain tile — if so, open the screams popup (unless they arrived
      // this turn or an encounter for this tile is already active).
      // Only open the popup when the unit has the BUILDANDCAPTURE tag and can
      // actually execute at least one cave action; otherwise leave the cave
      // unresolved so a valid unit can act on it later.
      const s = useGameStore.getState();
      const unit = s.units[unitId];
      if (unit && unit.faction === Faction.PLAYER && unit.tags.includes(UnitTag.BUILDANDCAPTURE)) {
        const tile = s.grid[unit.position.y]?.[unit.position.x];
        if (tile?.hasCaveMonster) {
          const tileKey = `${unit.position.x},${unit.position.y}`;
          const alreadyActive = s.activeCaveEncounters.some((e) => e.mountainTileId === tileKey);
          const arrivedThisTurn = unit.lastMovedTurn === s.turn;
          if (!alreadyActive && !arrivedThisTurn) {
            useCaveScreamsStore.getState().open({ x: unit.position.x, y: unit.position.y });
          }
        }
      }
      if (unit && unit.faction === Faction.PLAYER && unit.type === UnitType.GUARD) {
        if (!s.techNodes.FIELD_DUTIES?.unlocked) {
          tryTriggerHint('H14_FIRST_TECH_FIELD_DUTIES');
        }
      }
    },

    selectBuilding: (buildingId: string) => {
      set((state) => {
        state.selectedBuildingId = buildingId;
        state.selectedUnitId = null;
        state.selectedTilePos = null;
        state.pendingHealerId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;
      });
    },

    clearSelection: () => {
      set((state) => {
        state.selectedUnitId = null;
        state.selectedBuildingId = null;
        state.selectedTilePos = null;
        state.pendingHealerId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;
      });
    },

    selectTile: (pos: Position) => {
      set((state) => {
        state.selectedTilePos = pos;
        state.selectedUnitId = null;
        state.selectedBuildingId = null;
        state.pendingHealerId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;
      });
    },

    moveUnit: (unitId: string, targetPosition: Position) => {
      const current = useGameStore.getState();
      const movingUnit = current.units[unitId];
      if (!movingUnit || current.pendingTrapSetterId || !canUnitMove(movingUnit, current)) return;
      // Capture unit info before the mutation in case the unit is slide-killed
      let slideKillGhostData: {
        unitType: UnitType;
        faction: Faction;
        deathTileX: number;
        deathTileY: number;
        slideDx: number;
        slideDy: number;
        infested: boolean;
        qork: boolean;
      } | null = null;
      const movementEvents: GameEvent[] = [];

      set((state) => {
        // Snapshot the unit before moveUnitLogic so we can detect a slide-kill
        const unitBefore = state.units[unitId];
        const posBeforeX = unitBefore?.position.x ?? 0;
        const posBeforeY = unitBefore?.position.y ?? 0;
        const unitTypeBefore = unitBefore?.type;
        const factionBefore = unitBefore?.faction;
        const infestedBefore = !!unitBefore?.tags.includes(UnitTag.INFESTED);
        const qorkBefore = unitBefore?.type === UnitType.CORRUPTED_QORK;

        moveUnitLogic(state, unitId, targetPosition, movementEvents);
        // Player movement may have freed a portal exit tile; resolve waiting teleports.
        processPendingPortalTeleports(state);
        // Update tile discovery after player action
        updateDiscovery(state);

        // ── Ice-slide animation ──────────────────────────────────────────────
        // If the unit ended up at a different tile than the player clicked, a
        // slide was triggered. Animate the unit sliding from the frozen tile
        // (where the player tapped) to its actual final position.
        const unitAfterMove = state.units[unitId];
        if (
          unitAfterMove &&
          (unitAfterMove.position.x !== targetPosition.x ||
            unitAfterMove.position.y !== targetPosition.y)
        ) {
          // Pixel offset: from slide destination → frozen tile (unit appears here first)
          const tileSize =
            typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
              ? RENDER.TILE_SIZE_MOBILE
              : RENDER.TILE_SIZE_DESKTOP;
          const slideDx = (targetPosition.x - unitAfterMove.position.x) * tileSize;
          const slideDy = (targetPosition.y - unitAfterMove.position.y) * tileSize;
          const { setUnitAnimation } = useCombatAnimationStore.getState();
          setUnitAnimation(unitId, { type: 'SLIDE', dx: slideDx, dy: slideDy });
          const totalMs = ANIMATION.SLIDE_PAUSE_MS + ANIMATION.SLIDE_DURATION_MS + 60;
          setTimeout(() => {
            useCombatAnimationStore.getState().setUnitAnimation(unitId, null);
          }, totalMs);
        }

        // ── Slide-kill detection ─────────────────────────────────────────────
        // If the unit existed before the move but is now gone, it was killed
        // while sliding off a FROZEN tile into a lethal tile.
        if (!unitAfterMove && unitTypeBefore !== undefined && factionBefore !== undefined) {
          // The slide direction is always ±1 regardless of how far the unit moved.
          // Use Math.sign() so a 2-tile move doesn't produce a 2-tile slide visual.
          const slideDirX = Math.sign(targetPosition.x - posBeforeX);
          const slideDirY = Math.sign(targetPosition.y - posBeforeY);
          // The death tile = frozen tile (targetPosition) + slide direction
          const deathTileX = targetPosition.x + slideDirX;
          const deathTileY = targetPosition.y + slideDirY;
          const tileSize =
            typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
              ? RENDER.TILE_SIZE_MOBILE
              : RENDER.TILE_SIZE_DESKTOP;
          // Pixel offset: from death tile back to frozen tile (same semantics as SLIDE)
          slideKillGhostData = {
            unitType: unitTypeBefore,
            faction: factionBefore,
            deathTileX,
            deathTileY,
            slideDx: -slideDirX * tileSize,
            slideDy: -slideDirY * tileSize,
            infested: infestedBefore,
            qork: qorkBefore,
          };
        }
        // ── End ice-slide animation ──────────────────────────────────────────

        // NOTE: Leash-loss defection is now checked only at the end of the player
        // turn (in endPlayerTurn) rather than immediately after each move.  This
        // gives the player the whole turn to reposition before the demon defects.

        // Check win/loss conditions after player action
        checkGameConditions(state);
      });

      const portalMovementEvents = movementEvents.filter((event) =>
        event.type === 'PORTAL_USED'
        || event.type === 'PORTAL_BLOCKED'
        || event.type === 'PORTAL_CLOSED');
      if (portalMovementEvents.length > 0) {
        enqueueCommittedGameplayEvents(portalMovementEvents, useGameStore.getState());
      }
      for (const event of movementEvents) {
        if (event.type === 'QORK_DEATH_BURST' && !hasQueuedQorkBurst(event.unitId)) {
          addDirectQorkDeathVfx(useGameStore.getState(), event.position);
        }
      }

      // ── Slide-kill ghost animation ───────────────────────────────────────
      // Fire AFTER the immer set() completes so the game state is already updated.
      // The unit was deleted synchronously; a ghost overlay handles the visuals.
      if (slideKillGhostData !== null) {
        // Cast away the incorrect `never` narrowing TypeScript applies after a
        // `let` variable is mutated inside an immer set() callback.
        const d = slideKillGhostData as {
          unitType: UnitType; faction: Faction;
          deathTileX: number; deathTileY: number;
          slideDx: number; slideDy: number;
          infested: boolean;
          qork: boolean;
        };
        const ghostId = `slide-kill-${unitId}-${Date.now()}`;
        const ghost = {
          id: ghostId,
          unitType: d.unitType,
          faction: d.faction,
          deathTileX: d.deathTileX,
          deathTileY: d.deathTileY,
          slideDx: d.slideDx,
          slideDy: d.slideDy,
          phase: 'slide' as const,
        };
        const store = useCombatAnimationStore.getState();
        store.addSlideKillGhost(ghost);
        if (d.infested) {
          store.addTileVfx({
            id: crypto.randomUUID(),
            x: d.deathTileX,
            y: d.deathTileY,
            variant: 'INFESTED_DEATH_BURST',
            durationMs: ANIMATION.INFESTED_DEATH_BURST_MS,
          });
        }
        if (d.qork && !hasQueuedQorkBurst(unitId)) {
          addDirectQorkDeathVfx(useGameStore.getState(), { x: d.deathTileX, y: d.deathTileY });
        }

        // Phase 1 — slide in
        const slideTotalMs = ANIMATION.SLIDE_PAUSE_MS + ANIMATION.SLIDE_DURATION_MS;
        setTimeout(() => {
          useCombatAnimationStore.getState().setSlideKillGhostPhase(ghostId, 'dying');

          // Phase 2 — skull flash (same timing as normal combat DYING)
          const dyingTotalMs = ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS;
          setTimeout(() => {
            useCombatAnimationStore.getState().setSlideKillGhostPhase(ghostId, 'falling');

            // Phase 3 — shrink and disappear
            setTimeout(() => {
              useCombatAnimationStore.getState().removeSlideKillGhost(ghostId);
            }, ANIMATION.SLIDE_KILL_FALL_DURATION_MS);
          }, dyingTotalMs);
        }, slideTotalMs);
      }
      // ── End slide-kill ghost animation ───────────────────────────────────
    },

    attackUnit: (attackerId: string, targetId: string) => {
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      let attackerFactionCapture: string | null = null;
      let attackDamage: ReturnType<typeof resolveAttack>;
      let gameplayAction: GameplayActionDescriptor | null = null;
      let gameplayBefore: GameState | null = null;
      let gameplayAfter: GameState | null = null;

      set((state) => {
        const attacker = state.units[attackerId];
        const defender = state.units[targetId];
        if (!attacker || !defender) return;
        if (
          state.phase === GamePhase.PLAYER_TURN
          && attacker.faction === Faction.PLAYER
          && hasRecruitmentActionLock(attacker)
          && !canUnitAttack(attacker, state)
        ) return;

        const attackerPosition = { x: attacker.position.x, y: attacker.position.y };
        const defenderPosition = { x: defender.position.x, y: defender.position.y };
        const defenderFaction = defender.faction;
        const attackerFaction = attacker.faction;
        attackerFactionCapture = attackerFaction;

        // Take a plain snapshot of the current state so produce() can be called
        // without nesting immer producers (same pattern as endPlayerTurn).
        const snapshot: GameState = current(state);

        // Collect cave deaths, including targets killed by secondary effects.
        const splashKilledCaveMonsterIds: string[] = [];

        // Collect secondary events (SPLASH/CLEAVE/PIERCE damage and kills) emitted by resolveAttack
        const secondaryEvents: GameEvent[] = [];

        // Compute the resolved state (post-attack) on the snapshot
        const resolvedState = produce(snapshot, (draft) => {
          attackDamage = resolveAttack(draft, attackerId, targetId, true, secondaryEvents);
          // All cave deaths need encounter cleanup and one specialist reward.
          for (const unitId of Object.keys(snapshot.units)) {
            if (
              snapshot.units[unitId].type === UnitType.CAVE_MONSTER &&
              !draft.units[unitId]
            ) {
              splashKilledCaveMonsterIds.push(unitId);
              draft.activeCaveEncounters = draft.activeCaveEncounters.filter(
                (e) => e.monsterId !== unitId,
              );
            }
          }
          updateDiscovery(draft);
          checkGameConditions(draft);
        });
        gameplayBefore = snapshot;
        gameplayAfter = resolvedState;
        if (attackDamage) {
          gameplayAction = {
            actionId: crypto.randomUUID(),
            actionKind: 'ATTACK_UNIT',
            turn: snapshot.turn,
            phase: snapshot.phase === GamePhase.ENEMY_TURN ? 'ENEMY' : 'PLAYER',
            actor: { id: attacker.id, type: attacker.type, faction: attackerFaction, entityKind: 'unit' },
            target: { id: defender.id, type: defender.type, faction: defenderFaction, entityKind: 'unit' },
            playerInitiated: attackerFaction === Faction.PLAYER,
          };
        }

        // Compute event fields from the resolved state
        const attackerAfter = resolvedState.units[attackerId];
        const defenderAfter = resolvedState.units[targetId];
        const advancedToPosition = attackDamage?.advancedTo ?? null;
        // Attacker earns XP for killing the defender; defender earns XP for a counter-kill.
        // Guard against the grantXp early-return: if the unit already qualifies for MAX_LEVEL,
        // grantXp silently refuses the XP, so the event must carry 0 (null) to avoid a
        // display flicker where applyEvent would optimistically add XP that the resolved
        // state never granted.
        const attackerXpBefore = snapshot.units[attackerId]?.xp ?? 0;
        const defenderCanReceiveXp = canGrantXp(snapshot.units[targetId]?.type ?? '', snapshot.units[targetId]?.xp ?? 0, snapshot.units[targetId]?.tags);
        const attackerXpGained = attackerAfter && attackerAfter.xp > attackerXpBefore
          ? attackerAfter.xp - attackerXpBefore
          : null;
        const defenderXpGained = !attackerAfter && defenderAfter && defenderCanReceiveXp ? XP.KILL_UNIT : null;
        const defenderSpawnBrandmarkReplacement = !!snapshot.units[targetId]?.tags.includes(UnitTag.BRANDMARKED);
        const attackerSpawnBrandmarkReplacement = !!snapshot.units[attackerId]?.tags.includes(UnitTag.BRANDMARKED);
        const defenderBrandmarkSpawnPosition = defenderSpawnBrandmarkReplacement
          ? detectBrandmarkSpawnPos(resolvedState, snapshot, defenderPosition)
          : null;
        const attackerBrandmarkSpawnPosition = attackerSpawnBrandmarkReplacement
          ? detectBrandmarkSpawnPos(resolvedState, snapshot, attackerPosition)
          : null;
        const tileBurningPosition = (
          snapshot.grid[defenderPosition.y]?.[defenderPosition.x]?.status !== TileStatus.BURNING &&
          resolvedState.grid[defenderPosition.y]?.[defenderPosition.x]?.status === TileStatus.BURNING
        ) ? { ...defenderPosition } : undefined;

        const attackEvent: GameEvent = {
          type: 'PLAYER_ATTACK',
          attackerId,
          defenderId: targetId,
          attackerPosition,
          defenderPosition,
          attackerHpLost: attackDamage?.attackerDamage ?? 0,
          defenderHpLost: attackDamage?.defenderDamage ?? 0,
          advancedToPosition,
          attackerXpGained,
          defenderXpGained,
          tileBurningPosition,
        };

        const events: GameEvent[] = [attackEvent];

        // If the defender was knocked back, insert the UNIT_KNOCKBACK event BEFORE
        // the primary UNIT_DEATH so the animation engine can animate the push
        // before showing the death (when knockback killed the defender).
        const knockbackDefenderEvent = secondaryEvents.find(
          (e): e is Extract<GameEvent, { type: 'UNIT_KNOCKBACK' }> =>
            e.type === 'UNIT_KNOCKBACK' && (e as Extract<GameEvent, { type: 'UNIT_KNOCKBACK' }>).unitId === targetId,
        );
        const remainingSecondaryEvents = secondaryEvents.filter(
          (e) => !(e.type === 'UNIT_KNOCKBACK' && (e as Extract<GameEvent, { type: 'UNIT_KNOCKBACK' }>).unitId === targetId),
        );

        // Emit knockback move before the death event so the unit visually slides first.
        if (knockbackDefenderEvent) {
          events.push(knockbackDefenderEvent);
        }

        // Add UNIT_DEATH events for killed units (consumed after the attack animation)
        if (attackDamage?.defenderDied) {
          events.push({
            type: 'UNIT_DEATH',
            unitId: targetId,
            position: defenderPosition,
            faction: defenderFaction,
            brandmarkSpawnPosition: defenderBrandmarkSpawnPosition,
          });
          // If the killed unit was a cave monster, push the specialist-draw event
          if (snapshot.units[targetId]?.type === UnitType.CAVE_MONSTER) {
            events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: targetId });
          }
        }
        if (attackDamage?.attackerDied) {
          events.push({
            type: 'UNIT_DEATH',
            unitId: attackerId,
            position: attackerPosition,
            faction: attackerFaction,
            brandmarkSpawnPosition: attackerBrandmarkSpawnPosition,
          });
        }
        // Push remaining secondary damage/death events (SPLASH/CLEAVE/PIERCE)
        events.push(...remainingSecondaryEvents);
        // Secondary death effects may already have emitted a cave reward.
        const rewardedMonsterIds = new Set(events.flatMap((event) =>
          event.type === 'CAVE_MONSTER_KILLED' ? [event.monsterId] : [],
        ));
        for (const monsterId of splashKilledCaveMonsterIds) {
          if (!rewardedMonsterIds.has(monsterId)) {
            events.push({ type: 'CAVE_MONSTER_KILLED', monsterId });
            rewardedMonsterIds.add(monsterId);
          }
        }

        pendingEvents = events;
        pendingResolvedState = resolvedState;

        // Lock UI while animation plays (same mechanism as enemy turn)
        state.phase = GamePhase.ENEMY_TURN;
        // Clear selection so movement range / action indicators don't show
        // during the combat animation.
        state.selectedUnitId = null;
        state.selectedBuildingId = null;
      }, () => gameplayAction && gameplayBefore && gameplayAfter
        ? { action: gameplayAction, before: gameplayBefore, after: gameplayAfter, events: pendingEvents ?? [] }
        : null);

      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState, { followCamera: false });
      }
      if (attackerFactionCapture === Faction.PLAYER) {
        tryTriggerHint('H05_ATTACK_ENDS_TURN');
      }
    },

    attackBuilding: (attackerId: string, buildingId: string) => {
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      let attackDamage: ReturnType<typeof resolveAttackOnBuilding>;
      let gameplayAction: GameplayActionDescriptor | null = null;
      let gameplayBefore: GameState | null = null;
      let gameplayAfter: GameState | null = null;

      set((state) => {
        const attacker = state.units[attackerId];
        const building = state.buildings[buildingId];
        if (!attacker || !building) return;
        if (
          state.phase === GamePhase.PLAYER_TURN
          && attacker.faction === Faction.PLAYER
          && hasRecruitmentActionLock(attacker)
          && !canUnitAttack(attacker, state)
        ) return;

        const attackerPosition = { x: attacker.position.x, y: attacker.position.y };
        const buildingPosition = { x: building.position.x, y: building.position.y };
        const buildingHpBefore = building.hp;
        const attackerFaction = attacker.faction;

        const snapshot: GameState = current(state);

        // Collect secondary events (SPLASH/CLEAVE/PIERCE damage and kills) emitted by resolveAttackOnBuilding
        const secondaryEvents: GameEvent[] = [];

        const resolvedState = produce(snapshot, (draft) => {
          attackDamage = resolveAttackOnBuilding(draft, attackerId, buildingId, true, secondaryEvents);
          updateDiscovery(draft);
          checkGameConditions(draft);
        });
        gameplayBefore = snapshot;
        gameplayAfter = resolvedState;
        if (attackDamage) {
          gameplayAction = {
            actionId: crypto.randomUUID(),
            actionKind: 'ATTACK_BUILDING',
            turn: snapshot.turn,
            phase: snapshot.phase === GamePhase.ENEMY_TURN ? 'ENEMY' : 'PLAYER',
            actor: { id: attacker.id, type: attacker.type, faction: attackerFaction, entityKind: 'unit' },
            target: { id: building.id, type: building.type, faction: building.faction, entityKind: 'building' },
            playerInitiated: attackerFaction === Faction.PLAYER,
          };
        }

        const attackerAfter = resolvedState.units[attackerId];
        const buildingAfter = resolvedState.buildings[buildingId];
        const attackerXpBefore = snapshot.units[attackerId]?.xp ?? 0;
        const attackerXpGained = attackerAfter && attackerAfter.xp > attackerXpBefore
          ? attackerAfter.xp - attackerXpBefore
          : null;

        const attackBuildingEvent: GameEvent = {
          type: 'UNIT_ATTACK_BUILDING',
          attackerId,
          buildingId,
          attackerPosition,
          buildingPosition,
          attackerHpLost: attackDamage?.attackerDamage ?? 0,
          buildingHpLost: attackDamage?.buildingDamage ?? (
            buildingAfter ? buildingHpBefore - buildingAfter.hp : buildingHpBefore
          ),
          attackerXpGained,
        };

        const events: GameEvent[] = [attackBuildingEvent];

        if (!attackerAfter) {
          events.push({ type: 'UNIT_DEATH', unitId: attackerId, position: attackerPosition, faction: attackerFaction });
        }
        // Push secondary damage/death events (SPLASH/CLEAVE/PIERCE)
        events.push(...secondaryEvents);

        pendingEvents = events;
        pendingResolvedState = resolvedState;

        state.phase = GamePhase.ENEMY_TURN;
      }, () => gameplayAction && gameplayBefore && gameplayAfter
        ? { action: gameplayAction, before: gameplayBefore, after: gameplayAfter, events: pendingEvents ?? [] }
        : null);

      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState, { followCamera: false });
      }
    },

    buildingAttackUnit: (buildingId: string, targetId: string) => {
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      let attackDamage: ReturnType<typeof resolveBuildingAttack>;
      let gameplayAction: GameplayActionDescriptor | null = null;
      let gameplayBefore: GameState | null = null;
      let gameplayAfter: GameState | null = null;

      set((state) => {
        const building = state.buildings[buildingId];
        const defender = state.units[targetId];
        if (
          !building
          || !building.combatStats
          || !building.faction
          || building.hasAttackedThisTurn
          || !defender
        ) return;
        if (!getBuildingAttackableUnitTargets(building, state.units, state.grid)
          .some((unit) => unit.id === defender.id)) return;

        const buildingPosition = { x: building.position.x, y: building.position.y };
        const defenderPosition = { x: defender.position.x, y: defender.position.y };
        const buildingHpBefore = building.hp;
        const defenderFaction = defender.faction;

        // Take a plain snapshot of the current state
        const snapshot: GameState = current(state);
        const events: GameEvent[] = [];

        // Compute the resolved state
        const resolvedState = produce(snapshot, (draft) => {
          attackDamage = resolveBuildingAttack(draft, buildingId, targetId, true, events);
          // If the snapshot defender is a cave monster that was killed, remove its encounter entry
          if (
            snapshot.units[targetId]?.type === UnitType.CAVE_MONSTER &&
            !draft.units[targetId]
          ) {
            draft.activeCaveEncounters = draft.activeCaveEncounters.filter(
              (e) => e.monsterId !== targetId,
            );
          }
          updateDiscovery(draft);
          checkGameConditions(draft);
        });
        gameplayBefore = snapshot;
        gameplayAfter = resolvedState;
        if (attackDamage) {
          gameplayAction = {
            actionId: crypto.randomUUID(),
            actionKind: 'ATTACK_UNIT_WITH_BUILDING',
            turn: snapshot.turn,
            phase: snapshot.phase === GamePhase.ENEMY_TURN ? 'ENEMY' : 'PLAYER',
            actor: {
              id: building.id,
              type: building.type,
              faction: building.faction,
              entityKind: 'building',
            },
            target: { id: defender.id, type: defender.type, faction: defender.faction, entityKind: 'unit' },
            playerInitiated: building.faction === Faction.PLAYER,
          };
        }

        const buildingAfter = resolvedState.buildings[buildingId];
        const defenderAfter = resolvedState.units[targetId];
        const buildingFactionBefore = building.faction;
        // Building was killed if destroyed or went neutral.
        const buildingDied = !buildingAfter || buildingAfter.faction !== buildingFactionBefore;
        // Enemy defender earns XP for counter-killing the player building.
        const defenderXpGained = buildingDied && defenderAfter && defenderFaction === Faction.ENEMY
          ? XP.DESTROY_BUILDING
          : null;
        const defenderSpawnBrandmarkReplacement = !!snapshot.units[targetId]?.tags.includes(UnitTag.BRANDMARKED);
        const defenderBrandmarkSpawnPosition = defenderSpawnBrandmarkReplacement
          ? detectBrandmarkSpawnPos(resolvedState, snapshot, defenderPosition)
          : null;

        const buildingAttackEvent: GameEvent = {
          type: 'BUILDING_ATTACK',
          buildingId,
          defenderId: targetId,
          buildingPosition,
          defenderPosition,
          buildingHpLost: buildingAfter
            ? buildingHpBefore - buildingAfter.hp
            : buildingHpBefore,
          defenderHpLost: attackDamage?.defenderDamage ?? 0,
          defenderXpGained,
        };

        events.unshift(buildingAttackEvent);

        // Add UNIT_DEATH event if defender dies
        if (!defenderAfter) {
          events.push({
            type: 'UNIT_DEATH',
            unitId: targetId,
            position: defenderPosition,
            faction: defenderFaction,
            brandmarkSpawnPosition: defenderBrandmarkSpawnPosition,
          });
          // If the killed defender was a cave monster, trigger the specialist-draw event
          if (snapshot.units[targetId]?.type === UnitType.CAVE_MONSTER) {
            events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: targetId });
          }
        }

        pendingEvents = events;
        pendingResolvedState = resolvedState;

        // Lock UI while animation plays
        state.phase = GamePhase.ENEMY_TURN;
      }, () => gameplayAction && gameplayBefore && gameplayAfter
        ? { action: gameplayAction, before: gameplayBefore, after: gameplayAfter, events: pendingEvents ?? [] }
        : null);

      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState, { followCamera: false });
      }
    },

    buildingAttackBuilding: (attackingBuildingId: string, targetBuildingId: string) => {
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      let gameplayAction: GameplayActionDescriptor | null = null;
      let gameplayBefore: GameState | null = null;
      let gameplayAfter: GameState | null = null;

      set((state) => {
        const attackingBuilding = state.buildings[attackingBuildingId];
        const targetBuilding = state.buildings[targetBuildingId];
        if (!attackingBuilding || !attackingBuilding.combatStats || !attackingBuilding.faction) return;
        if (!targetBuilding) return;

        const attackingBuildingPosition = { x: attackingBuilding.position.x, y: attackingBuilding.position.y };
        const targetBuildingPosition = { x: targetBuilding.position.x, y: targetBuilding.position.y };
        const attackingHpBefore = attackingBuilding.hp;
        const targetHpBefore = targetBuilding.hp;

        const snapshot: GameState = current(state);

        const resolvedState = produce(snapshot, (draft) => {
          resolveBuildingAttackOnBuilding(draft, attackingBuildingId, targetBuildingId, true);
          updateDiscovery(draft);
          checkGameConditions(draft);
        });
        gameplayBefore = snapshot;
        gameplayAfter = resolvedState;
        gameplayAction = {
          actionId: crypto.randomUUID(),
          actionKind: 'ATTACK_BUILDING_WITH_BUILDING',
          turn: snapshot.turn,
          phase: snapshot.phase === GamePhase.ENEMY_TURN ? 'ENEMY' : 'PLAYER',
          actor: {
            id: attackingBuilding.id,
            type: attackingBuilding.type,
            faction: attackingBuilding.faction,
            entityKind: 'building',
          },
          target: {
            id: targetBuilding.id,
            type: targetBuilding.type,
            faction: targetBuilding.faction,
            entityKind: 'building',
          },
          playerInitiated: attackingBuilding.faction === Faction.PLAYER,
        };

        const attackingAfter = resolvedState.buildings[attackingBuildingId];
        const targetAfter = resolvedState.buildings[targetBuildingId];

        const buildingAttackBuildingEvent: GameEvent = {
          type: 'BUILDING_ATTACK_BUILDING',
          attackingBuildingId,
          targetBuildingId,
          attackingBuildingPosition,
          targetBuildingPosition,
          attackingBuildingHpLost: attackingAfter
            ? attackingHpBefore - attackingAfter.hp
            : attackingHpBefore,
          targetBuildingHpLost: targetAfter
            ? targetHpBefore - targetAfter.hp
            : targetHpBefore,
        };

        pendingEvents = [buildingAttackBuildingEvent];
        pendingResolvedState = resolvedState;

        // Lock UI while animation plays
        state.phase = GamePhase.ENEMY_TURN;
      }, () => gameplayAction && gameplayBefore && gameplayAfter
        ? { action: gameplayAction, before: gameplayBefore, after: gameplayAfter, events: pendingEvents ?? [] }
        : null);

      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState, { followCamera: false });
      }
    },

    captureBuilding: (unitId: string, buildingId: string) => {
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      const immediateCaptureEvents: GameEvent[] = [];

      set((state) => {
        const unit = state.units[unitId];
        const building = state.buildings[buildingId];
        if (!unit || !building) return;

        // Sanctum captures trigger zone-clearing VFX and need the animation queue.
        const isSanctumCapture =
          building.type === BuildingType.INFERNALSANCTUM &&
          unit.faction === Faction.PLAYER;

        if (isSanctumCapture) {
          // Use snapshot → produce pattern so the animation engine can replay events
          const snapshot: GameState = current(state);
          const collapseEvents: GameEvent[] = [];

          const resolvedState = produce(snapshot, (draft) => {
            initiateCaptureLogic(draft, unitId, buildingId, undefined, collapseEvents);
            rollNextWaveTheme(draft);
            applyThemeToFoggedUnits(draft, draft.activeWaveTheme);
            updateDiscovery(draft);
            checkGameConditions(draft);
          });

          pendingEvents = collapseEvents;
          pendingResolvedState = resolvedState;

          // Lock UI while animation plays
          state.phase = GamePhase.ENEMY_TURN;
          state.selectedUnitId = null;
          state.selectedBuildingId = null;
        } else {
          // Non-sanctum captures: apply directly (no animation needed)
          initiateCaptureLogic(state, unitId, buildingId, undefined, immediateCaptureEvents);
          updateDiscovery(state);
          checkGameConditions(state);
        }
      });

      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState);
      } else if (immediateCaptureEvents.length > 0) {
        immediateCaptureEvents.forEach((event) => {
          useGameStore.getState().applyEvent(event);
        });
      }
    },

    recruitUnit: (buildingId: string, unitType: UnitType) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        recruitUnitLogic(state, buildingId, unitType, resourceTransactions);
      }, () => ({
        resourceSource: 'RECRUITMENT',
        resourceEntityId: buildingId,
        resourceEntityKind: 'building',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    constructBuilding: (unitId: string, tilePos: Position, buildingType: BuildingType) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unit = state.units[unitId];
        if (unit && !isRecruitmentActionAllowed(unit, 'construct')) return;
        constructBuildingLogic(state, unitId, tilePos, buildingType, resourceTransactions);
        updateDiscovery(state);
        checkGameConditions(state);
      }, () => ({
        resourceSource: 'CONSTRUCTION',
        resourceEntityId: unitId,
        resourceEntityKind: 'unit',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
      if (buildingType === BuildingType.CRYSTAL_CHAMBER) {
        tryTriggerHint('H15_CHAMBER_RESONANCE');
      }
    },

    convertBuilding: (unitId: string, newBuildingType: BuildingType) => {
      set((state) => {
        const unit = state.units[unitId];
        if (unit && !isRecruitmentActionAllowed(unit, 'construct')) return;
        convertBuildingLogic(state, unitId, newBuildingType);
        updateDiscovery(state);
        checkGameConditions(state);
      });
    },

    sealCave: (tilePos: Position) => {
      set((state) => {
        const tile = state.grid[tilePos.y]?.[tilePos.x];
        if (!tile) return;

        // Gating: a player BUILDANDCAPTURE unit must be standing on the tile.
        const unitOnTile = tile.unitId ? state.units[tile.unitId] : null;
        if (!unitOnTile || unitOnTile.faction !== Faction.PLAYER) return;
        if (!unitOnTile.tags.includes(UnitTag.BUILDANDCAPTURE)) return;

        // Clear the activeCaveEncounters entry for this tile if one exists.
        const mountainTileId = `${tilePos.x},${tilePos.y}`;
        const encounterIdx = state.activeCaveEncounters.findIndex(
          (e) => e.mountainTileId === mountainTileId,
        );
        if (encounterIdx !== -1) {
          state.activeCaveEncounters.splice(encounterIdx, 1);
        }

        tile.hasCaveMonster = false;
        updateDiscovery(state);
        checkGameConditions(state);
      });
      useCaveScreamsStore.getState().close();
    },

    exploreCave: (tilePos: Position) => {
      useCaveScreamsStore.getState().close();

      // Capture the spawn position from the immer callback via a closure variable.
      // This avoids mutating state with temp fields.
      let vfxPos: { x: number; y: number } | null = null;

      set((state) => {
        const tile = state.grid[tilePos.y]?.[tilePos.x];
        if (!tile) return;

        // Mark cave as resolved regardless of whether spawn succeeds
        tile.hasCaveMonster = false;

        // Exhaust the BUILDANDCAPTURE unit standing on this tile — exploration
        // consumes its entire turn (no further movement, attacks, or construction).
        const unitOnTile = tile.unitId ? state.units[tile.unitId] : null;
        if (!unitOnTile || unitOnTile.faction !== Faction.PLAYER) return;
        if (!unitOnTile.tags.includes(UnitTag.BUILDANDCAPTURE)) return;
        unitOnTile.hasMovedThisTurn = true;
        unitOnTile.hasAttackedThisTurn = true;
        unitOnTile.hasConstructedThisTurn = true;
        unitOnTile.hasDestroyedThisTurn = true;
        unitOnTile.hasCapturedThisTurn = true;

        // ── Compute zone for stat scaling ────────────────────────────────
        const zoneIndex = Math.min(
          Math.max(0, Math.floor((MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - 1 - tilePos.y) / MAP.ZONE_HEIGHT)),
          MAP.ZONE_COUNT - 1,
        );
        const scale = TERRAIN.CAVE_MONSTER_ZONE_SCALE[zoneIndex] ?? 1.0;

        const base = UNIT_DEFINITIONS[UnitType.CAVE_MONSTER];
        const maxHp = Math.round(base.maxHp * scale);
        const attack = Math.round(base.attack * scale);
        const defense = Math.round(base.defense * scale);

        // ── BFS to find a free spawn tile outward from the mountain ─────
        const visited = new Set<string>();
        visited.add(`${tilePos.x},${tilePos.y}`);
        const queue: Array<{ x: number; y: number }> = [];

        // Seed with all 8 neighbors
        for (const [dx, dy] of [
          [0,-1],[0,1],[-1,0],[1,0],
          [-1,-1],[-1,1],[1,-1],[1,1],
        ] as const) {
          const nx = tilePos.x + dx;
          const ny = tilePos.y + dy;
          if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
          const key = `${nx},${ny}`;
          if (!visited.has(key)) {
            visited.add(key);
            queue.push({ x: nx, y: ny });
          }
        }

        /**
         * Returns true when a tile is suitable for the monster to spawn on.
         * Mirrors the impassability rules used for enemy movement.
         */
        const isFree = (x: number, y: number): boolean => {
          const t = state.grid[y]?.[x];
          if (!t) return false;
          if (t.terrainType === TileType.CANYON || t.terrainType === TileType.WATER) return false;
          if (t.isLava) return false;
          if (t.unitId !== null) return false;
          if (t.buildingId !== null) {
            const b = state.buildings[t.buildingId];
            // Tiles with combat buildings are impassable (skip neutral watchtowers too
            // — we don't want the monster to accidentally destroy them by occupying)
            if (b && b.combatStats !== null) return false;
          }
          return true;
        };

        let spawnPos: { x: number; y: number } | null = null;
        let head = 0;

        while (head < queue.length) {
          const { x, y } = queue[head++];
          if (isFree(x, y)) {
            spawnPos = { x, y };
            break;
          }
          // Expand BFS frontier — push unvisited neighbours of this tile
          for (const [dx, dy] of [
            [0,-1],[0,1],[-1,0],[1,0],
            [-1,-1],[-1,1],[1,-1],[1,1],
          ] as const) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
            const key = `${nx},${ny}`;
            if (!visited.has(key)) {
              visited.add(key);
              queue.push({ x: nx, y: ny });
            }
          }
        }

        if (!spawnPos) return; // No reachable free tile — abort

        // ── Create the cave monster unit ─────────────────────────────────
        const newUnit = {
          id: generateId('unit'),
          type: UnitType.CAVE_MONSTER,
          faction: Faction.ENEMY,
          position: { x: spawnPos.x, y: spawnPos.y },
          stats: {
            maxHp,
            currentHp: maxHp,
            attack,
            defense,
            moveRange: base.moveRange,
            discoverRadius: base.discoverRadius,
            triggerRange: base.triggerRange,
            movementActions: base.movementActions,
            attackRange: base.attackRange,
          },
          tags: [...base.tags],
          // All action flags false — monster spawns ready and acts in the immediately following enemy turn
          hasMovedThisTurn: false,
          hasAttackedThisTurn: false,
          hasConstructedThisTurn: false,
          hasDestroyedThisTurn: false,
          hasConsumedGravestoneThisTurn: false,
          hasCapturedThisTurn: false,
          hasTradedThisTurn: false,
          hasUsedPostAttackMoveThisTurn: false,
          bloodlustAttackAvailable: false,
          xp: 0,
          level: 1,
          pinnedUntilTurn: 0,
          distractionDefPenalty: 0,
          lastMovedTurn: 0,
        };

        state.units[newUnit.id] = newUnit;
        state.grid[spawnPos.y][spawnPos.x].unitId = newUnit.id;

        // Register the active cave encounter
        const mountainTileId = `${tilePos.x},${tilePos.y}`;
        state.activeCaveEncounters.push({ monsterId: newUnit.id, mountainTileId });

        updateDiscovery(state);

        // Capture spawn position for VFX trigger outside the immer callback
        vfxPos = { x: spawnPos.x, y: spawnPos.y };
      });

      // Trigger a brief tile-flash on the spawn tile to make the appearance legible
      if (vfxPos) {
        const pos = vfxPos as { x: number; y: number };
        useCombatAnimationStore.getState().addTileFlash(pos.x, pos.y, 600);
      }
    },

    raiseGargoyle: (buildingId: string) => {
      let raised: { id: string; position: Position; revealed: boolean } | null = null;
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const building = state.buildings[buildingId];
        if (!building || building.type !== BuildingType.GRAVESTONE) return;
        if (building.faction !== Faction.PLAYER) return;
        // Deathmender specialist (RAISE_GARGOYLE effect) gate. Works on ANY player
        // Gravestone regardless of which unit type is buried there.
        if (!isSpecialistEffectActive(state, 'RAISE_GARGOYLE')) return;
        if (state.arcaneCrystals < ABILITIES.GARGOYLE_CRYSTAL_COST) return;
        const tile = state.grid[building.position.y][building.position.x];
        if (tile.unitId !== null) return;

        // Spawn tags: the definition tags (FLYING) plus SUMMONED + READY so it can act at once.
        const def = UNIT_DEFINITIONS[UnitType.GARGOYLE];
        const gargoyleTags = [...(def?.tags ?? [])];
        for (const t of [UnitTag.SUMMONED, UnitTag.READY]) {
          if (!gargoyleTags.includes(t)) gargoyleTags.push(t);
        }
        for (const t of getTagsFromActiveSpecialistsForSourceTag(state, UnitTag.SUMMONED)) {
          if (!gargoyleTags.includes(t)) gargoyleTags.push(t);
        }

        const unitId = generateId('unit_gargoyle');
        raised = { id: unitId, position: { ...building.position }, revealed: tile.isRevealed };
        state.units[unitId] = {
          id: unitId,
          type: UnitType.GARGOYLE,
          faction: Faction.PLAYER,
          position: { x: building.position.x, y: building.position.y },
          stats: {
            maxHp: def.maxHp,
            currentHp: def.maxHp,
            attack: def.attack,
            defense: def.defense,
            moveRange: def.moveRange,
            attackRange: def.attackRange,
            discoverRadius: def.discoverRadius,
            triggerRange: def.triggerRange,
            movementActions: def.movementActions,
          },
          tags: gargoyleTags,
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

        // Consume the gravestone and place the Gargoyle on the tile.
        tile.unitId = unitId;
        tile.buildingId = null;
        cleanupRoostedUnits(state, buildingId);
        delete state.buildings[buildingId];

        state.arcaneCrystals -= ABILITIES.GARGOYLE_CRYSTAL_COST;
        recordGameplayResourceTransaction({
          resource: 'CRYSTALS',
          amount: -ABILITIES.GARGOYLE_CRYSTAL_COST,
          source: 'GARGOYLE_RAISE',
          entityId: buildingId,
          entityKind: 'building',
        }, resourceTransactions);

        if (state.selectedBuildingId === buildingId) {
          state.selectedBuildingId = null;
        }

        const { addFloater } = useFloaterStore.getState();
        addFloater({
          value: 0,
          label: `🗿 ${t('floater.raised')}`,
          x: building.position.x,
          y: building.position.y,
          isEnemy: false,
          floaterType: 'revive',
        });

        updateDiscovery(state);
      }, () => ({
        resourceSource: 'GARGOYLE_RAISE',
        resourceEntityId: buildingId,
        resourceEntityKind: 'building',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
      if (raised) {
        const unit = raised as { id: string; position: Position; revealed: boolean };
        playUnitRise(unit.id, unit.position, unit.revealed);
      }
    },

    consumeGravestone: (unitId: string) => {
      let result: { x: number; y: number; healed: number; level: number | null } | null = null;
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || !canUnitConsumeGravestone(unit, state)) return;
        const tile = state.grid[unit.position.y]?.[unit.position.x];
        if (!tile?.buildingId) return;
        const graveId = tile.buildingId;
        const grave = state.buildings[graveId];
        if (!grave || grave.type !== BuildingType.GRAVESTONE || grave.faction !== Faction.PLAYER) return;

        const { x, y } = unit.position;
        const previousHp = unit.stats.currentHp;
        removeGravestone(state as Draft<GameState>, graveId);
        unit.hasConsumedGravestoneThisTurn = true;

        let gainedLevel: number | null = null;
        if (unit.tags.includes(UnitTag.GRAVE_CONSUME) && unit.level < GHOUL.MAX_LEVEL) {
          gainedLevel = unit.level + 1;
          applyLevelUps(state, unitId, gainedLevel, true);
        }
        if (unit.tags.includes(UnitTag.GRAVE_HEAL) && !unit.tags.includes(UnitTag.BRANDMARKED)) {
          unit.stats.currentHp = unit.stats.maxHp;
        }
        result = { x, y, healed: unit.stats.currentHp - previousHp, level: gainedLevel };
      });

      if (!result) return;
      const { x, y, healed, level } = result;
      useCombatAnimationStore.getState().addTileVfx({
        id: crypto.randomUUID(),
        x,
        y,
        variant: 'GRAVESTONE_CONSUMED',
        durationMs: ANIMATION.GRAVESTONE_CONSUMED_MS,
      });
      if (healed > 0) {
        useFloaterStore.getState().addFloater({
          value: healed,
          x,
          y,
          isEnemy: false,
          floaterType: 'heal',
        });
      }
      if (level !== null) {
        useFloaterStore.getState().addFloater({
          value: 0,
          label: `⬆️ ${t('floater.levelUp', { level })}`,
          x,
          y,
          isEnemy: false,
          floaterType: 'levelup',
        });
        useCombatAnimationStore.getState().setUnitAnimation(unitId, { type: 'LEVEL_UP' });
        setTimeout(() => useCombatAnimationStore.getState().setUnitAnimation(unitId, null), ANIMATION.LEVEL_UP_ANIM_DURATION_MS);
      }
    },

    dismissSpecialist: (specialistId: string) => {
      set((state) => {
        const idx = state.globalSpecialistStorage.indexOf(specialistId);
        if (idx === -1) return; // Not in storage — safe no-op
        const specialist = state.specialists[specialistId];
        if (!specialist) return;
        // Remove from storage first so revoke sees it as no longer active
        state.globalSpecialistStorage.splice(idx, 1);
        // Revoke all effects
        revokeEffectsForSpecialist(state, specialist);
        // Clear dormant flag so it doesn't carry stale state if somehow reused
        specialist.dormant = false;
      });
    },

    finalizeBrandmarkTransforms: () => {
      set((state) => {
        const pending = state.pendingBrandmarkTransforms;
        if (pending.length === 0) return;
        for (const { unitId, position } of pending) {
          const original = state.units[unitId];
          if (!original) continue;
          const wasInfested = original.tags.includes(UnitTag.INFESTED);
          const needsDirectQorkVfx = original.type === UnitType.CORRUPTED_QORK
            && !original.infestedDeathEffectResolved
            && !hasQueuedQorkBurst(unitId);
          if (original.type !== UnitType.CORRUPTED_QORK || !original.infestedDeathEffectResolved) {
            resolveInfestedDeath(state, original);
          }
          if (needsDirectQorkVfx) addDirectQorkDeathVfx(state, position);
          if (wasInfested) {
            useCombatAnimationStore.getState().addTileVfx({
              id: crypto.randomUUID(),
              x: position.x,
              y: position.y,
              variant: 'INFESTED_DEATH_BURST',
              durationMs: ANIMATION.INFESTED_DEATH_BURST_MS,
            });
          }
          // Remove the original unit from its tile and from the units map
          const tile = state.grid[position.y]?.[position.x];
          if (tile && tile.unitId === unitId) tile.unitId = null;
          delete state.units[unitId];
          if (original.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;

          // Show "Risen" floater for the player-turn tick brandmark death path
          useFloaterStore.getState().addFloater({
            value: 0,
            label: `😈 ${t('floater.risen')}`,
            x: position.x,
            y: position.y,
            isEnemy: true,
            floaterType: 'damage',
          });

          // Spawn a hostile Ember Demon at the tile if free, or an adjacent tile
          const spawnPos = findEmberDemonSpawnPos(state, position);
          if (spawnPos) spawnEnemyEmberDemon(state, spawnPos);
        }
        state.pendingBrandmarkTransforms = [];
      });
    },

    healUnit: (healerId: string, targetId: string) => {
      set((state) => {
        const healer = state.units[healerId];
        if (!healer || !canUnitHeal(healer)) return;
        if (isHealSuppressedByCorruption(state, healerId)) return;
        const targets = getHealTargets(state, healerId);
        if (!targets.includes(targetId)) return;
        const target = state.units[targetId];
        if (!target) return;
        target.stats.currentHp = Math.min(
          target.stats.currentHp + ABILITIES.PATCHUP_HEAL_AMOUNT,
          target.stats.maxHp,
        );
        healer.hasAttackedThisTurn = true;
        state.pendingHealerId = null;
      });
    },

    startHealMode: (healerId: string) => {
      set((state) => {
        const healer = state.units[healerId];
        if (!healer || !canUnitHeal(healer)) {
          state.pendingHealerId = null;
          return;
        }
        if (isHealSuppressedByCorruption(state, healerId)) {
          state.pendingHealerId = null;
          return;
        }
        state.pendingHealerId = healerId;
      });
    },

    cancelHealMode: () => {
      set((state) => {
        state.pendingHealerId = null;
      });
    },

    buildBridge: (unitId: string, canyonPos: { x: number; y: number }) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unit = state.units[unitId];
        if (!unit) return;
        if (!canUnitBuildBridge(unit, state)) return;
        const targets = getBridgeBuildTargets(unit, state);
        const matched = targets.find((t) => t.pos.x === canyonPos.x && t.pos.y === canyonPos.y);
        if (!matched) return;
        const cost = BUILDING_DEFINITIONS.BRIDGE.constructionCost;
        if (state.resources.wood < cost.wood || state.resources.iron < cost.iron) return;
        state.resources.wood -= cost.wood;
        state.resources.iron -= cost.iron;
        if (cost.wood > 0) resourceTransactions.push({
          resource: 'WOOD', amount: -cost.wood, source: 'CONSTRUCTION', entityId: unitId, entityKind: 'unit',
        });
        if (cost.iron > 0) resourceTransactions.push({
          resource: 'IRON', amount: -cost.iron, source: 'CONSTRUCTION', entityId: unitId, entityKind: 'unit',
        });

        const bridgeId = `bridge-${canyonPos.x}-${canyonPos.y}-${state.turn}`;
        const bridge = {
          id: bridgeId,
          type: BuildingType.BRIDGE,
          faction: null,
          position: { x: canyonPos.x, y: canyonPos.y },
          hp: 1,
          maxHp: 1,
          specialistSlot: null,
          isDisabledForTurns: 0,
          wasAttackedLastEnemyTurn: false,
          captureProgress: 0,
          isBeingCapturedBy: null,
          discoverRadius: 0,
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
          destroyBehavior: BUILDING_DEFINITIONS.BRIDGE.destroyBehavior,
          resonanceTurnsRemaining: 0,
          spawnCooldownRemaining: 0,
          lastRecruitmentTurn: 0,
          bridgeOrientation: matched.orientation,
        };
        state.buildings[bridgeId] = bridge;
        state.grid[canyonPos.y][canyonPos.x].buildingId = bridgeId;
        unit.hasConstructedThisTurn = true;
        state.pendingBridgeBuilderId = null;

        useFloaterStore.getState().addFloater({
          value: 0,
          label: `🌉 ${t('floater.bridgeBuilt')}`,
          x: canyonPos.x,
          y: canyonPos.y,
          isEnemy: false,
          floaterType: 'revive',
        });
      }, () => ({
        resourceSource: 'CONSTRUCTION',
        resourceEntityId: unitId,
        resourceEntityKind: 'unit',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    startBridgeBuildMode: (unitId: string) => {
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || !canUnitBuildBridge(unit, state)) {
          state.pendingBridgeBuilderId = null;
          return;
        }
        state.pendingHealerId = null;
        state.pendingTrapSetterId = null;
        state.pendingBridgeBuilderId = unitId;
      });
    },

    cancelBridgeBuildMode: () => {
      set((state) => {
        state.pendingBridgeBuilderId = null;
      });
    },

    setTrap: (unitId: string) => {
      // Legacy single-call path kept for backwards compatibility; delegates to startTrapSetMode.
      useGameStore.getState().startTrapSetMode(unitId);
    },

    startTrapSetMode: (unitId: string) => {
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || !canUnitSetTrap(unit, state)) {
          state.pendingTrapSetterId = null;
          return;
        }
        state.pendingHealerId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = unitId;
      });
    },

    placeTrapAt: (x: number, y: number) => {
      let placed = false;
      let trapResourceEntityId: string | null = null;
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unitId = state.pendingTrapSetterId;
        if (!unitId) return;
        const unit = state.units[unitId];
        if (!unit) { state.pendingTrapSetterId = null; return; }
        if (!canUnitSetTrap(unit, state)) { state.pendingTrapSetterId = null; return; }
        // Range check: own tile is always valid, otherwise use edge-circle range
        const inRange = (x === unit.position.x && y === unit.position.y) ||
          isTileWithinEdgeCircleRange(unit.position.x, unit.position.y, x, y, ABILITIES.SCOUT_TRAP_PLACE_RANGE);
        if (!inRange) { state.pendingTrapSetterId = null; return; }
        if (!isTrapTileClear(state, x, y, unitId)) { state.pendingTrapSetterId = null; return; }
        // Check resource cost
        if (state.resources.wood < ABILITIES.SCOUT_TRAP_WOOD_COST) { state.pendingTrapSetterId = null; return; }
        if (state.resources.iron < ABILITIES.SCOUT_TRAP_IRON_COST) { state.pendingTrapSetterId = null; return; }

        state.resources.wood -= ABILITIES.SCOUT_TRAP_WOOD_COST;
        state.resources.iron -= ABILITIES.SCOUT_TRAP_IRON_COST;
        if (ABILITIES.SCOUT_TRAP_WOOD_COST > 0) resourceTransactions.push({
          resource: 'WOOD',
          amount: -ABILITIES.SCOUT_TRAP_WOOD_COST,
          source: 'CONSTRUCTION',
          entityId: unitId,
          entityKind: 'unit',
        });
        if (ABILITIES.SCOUT_TRAP_IRON_COST > 0) resourceTransactions.push({
          resource: 'IRON',
          amount: -ABILITIES.SCOUT_TRAP_IRON_COST,
          source: 'CONSTRUCTION',
          entityId: unitId,
          entityKind: 'unit',
        });

        const trapId = `scout-trap-${x}-${y}-${state.turn}`;
        trapResourceEntityId = trapId;
        const buildingDef = BUILDING_DEFINITIONS[BuildingType.SCOUT_TRAP];
        state.buildings[trapId] = {
          id: trapId,
          type: BuildingType.SCOUT_TRAP,
          faction: Faction.PLAYER,
          position: { x, y },
          hp: 1,
          maxHp: 1,
          specialistSlot: null,
          isDisabledForTurns: 0,
          wasAttackedLastEnemyTurn: false,
          captureProgress: 0,
          isBeingCapturedBy: null,
          discoverRadius: buildingDef.discoverRadius ?? 0,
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
          destroyBehavior: buildingDef.destroyBehavior,
          resonanceTurnsRemaining: 0,
          spawnCooldownRemaining: 0,
          lastRecruitmentTurn: 0,
          trapStunTurns: ABILITIES.SCOUT_TRAP_STUN_TURNS,
          trapDamage: ABILITIES.SCOUT_TRAP_DAMAGE,
        };
        state.grid[y][x].buildingId = trapId;
        unit.hasConstructedThisTurn = true;
        state.pendingTrapSetterId = null;
        placed = true;
      }, () => ({
        resourceSource: 'CONSTRUCTION',
        resourceEntityId: trapResourceEntityId ?? undefined,
        resourceEntityKind: 'building',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
      if (placed) {
        useFloaterStore.getState().addFloater({
          value: 0,
          label: `🪤 ${t('floater.trapSet')}`,
          x,
          y,
          isEnemy: false,
          floaterType: 'revive',
        });
      }
    },

    cancelTrapSetMode: () => {
      set((state) => {
        state.pendingTrapSetterId = null;
      });
    },

    scoutExtinguish: (unitId: string) => {
      set((state) => {
        const unit = state.units[unitId];
        if (!unit) return;
        if (!canUnitExtinguish(unit, state)) return;

        const { x, y } = unit.position;
        const mapWidth = state.grid[0]?.length ?? 0;
        const mapHeight = state.grid.length;

        // Collect the scout's tile plus all tiles within EXTINGUISH_RADIUS.
        const tilesInRange = getTilesWithinEdgeCircleRange(
          x, y, ABILITIES.EXTINGUISH_RADIUS, mapWidth, mapHeight,
        );
        const allPositions = [{ x, y }, ...tilesInRange];

        for (const pos of allPositions) {
          const tile = state.grid[pos.y]?.[pos.x];
          if (!tile) continue;
          if (tile.status === TileStatus.BURNING || tile.status === TileStatus.CORRUPTED) {
            clearTileStatus(state, pos);
          }
        }

        unit.hasConstructedThisTurn = true;

        useFloaterStore.getState().addFloater({
          value: 0,
          label: `🔥 ${t('floater.extinguished')}`,
          x,
          y,
          isEnemy: false,
          floaterType: 'revive',
        });
      });
    },

    startSpellCast: (mageId: string, spellId: SpellId) => {
      set((state) => {
        const mage = state.units[mageId];
        if (!mage || !canUnitCast(mage, state) || !canUnitCastSpell(state, mage, spellId)) return;
        state.pendingHealerId = null; // mutually exclusive with heal mode
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;
        state.pendingMagePortalFirstPos = null;
        state.pendingSpellCast = { mageId, spellId };
      });
    },

    cancelSpellCast: () => {
      set((state) => {
        state.pendingSpellCast = null;
        state.pendingTransposeFirstUnitId = null;
        state.pendingMagePortalFirstPos = null;
      });
    },

    castSpell: (targetPosition: Position) => {
      let castSpellId: import('./types').SpellId | null = null;
      let magePosition: Position | null = null;
      let magePath: ReturnType<typeof getMagePath> = null;
      let amplificationCarrierPosition: Position | null = null;
      let castPaidByConcentration = false;
      let crystallineVfxPositions: Position[] = [];
      const bloodRushRecipientPositions: Position[] = [];
      let bloodRushRestoredCast = false;
      const killedCaveMonsterIds: string[] = [];
      const portalEvents: GameEvent[] = [];
      let crystalLightningEvents: GameEvent[] | null = null;
      let crystalLightningResolvedState: GameState | null = null;
      let createdLeashedUnit = false;
      let createdMagePortal = false;
      const createdGravestoneIds: string[] = [];
      const raisedUnits: Array<{ id: string; position: Position; revealed: boolean }> = [];
      const markedPositions: Position[] = [];
      const graveWisps: Array<{ from: Position; to: Position }> = [];
      let gameplayAction: GameplayActionDescriptor | null = null;
      let gameplayBefore: GameState | null = null;
      let gameplayAfter: GameState | null = null;
      set((state) => {
        if (!state.pendingSpellCast) return;
        const { mageId, spellId } = state.pendingSpellCast;
        const actionId = crypto.randomUUID();
        const targetUnitIdBefore = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
        const targetBuildingIdBefore = state.grid[targetPosition.y]?.[targetPosition.x]?.buildingId;
        const targetUnitBefore = targetUnitIdBefore ? state.units[targetUnitIdBefore] : undefined;
        const targetBuildingBefore = targetBuildingIdBefore ? state.buildings[targetBuildingIdBefore] : undefined;

        if (spellId === 'CRYSTAL_LIGHTNING') {
          const snapshot: GameState = current(state);
          const events: GameEvent[] = [];
          let committed = false;
          const resolvedState = produce(snapshot, (draft) => {
            committed = castSpellLogic(draft, mageId, spellId, targetPosition, events);
            if (!committed) return;
            const mage = draft.units[mageId];
            if (mage) {
              castPaidByConcentration = (mage.concentrationCharges ?? 0) > 0;
              registerSpellCast(mage);
            }
            draft.pendingSpellCast = null;
            draft.pendingTransposeFirstUnitId = null;
            draft.pendingMagePortalFirstPos = null;
            updateDiscovery(draft);
            checkGameConditions(draft);
          });
          if (!committed) return;
          gameplayBefore = snapshot;
          gameplayAfter = resolvedState;

          state.arcaneCrystals = resolvedState.arcaneCrystals;
          const mage = state.units[mageId];
          if (mage) {
            mage.spellsCastThisTurn = resolvedState.units[mageId]?.spellsCastThisTurn ?? mage.spellsCastThisTurn;
            mage.concentrationCharges = resolvedState.units[mageId]?.concentrationCharges ?? mage.concentrationCharges;
            mage.concentrationCastsThisTurn = resolvedState.units[mageId]?.concentrationCastsThisTurn ?? mage.concentrationCastsThisTurn;
            mage.tags = resolvedState.units[mageId]?.tags ?? mage.tags;
          }
          state.pendingSpellCast = null;
          state.pendingTransposeFirstUnitId = null;
          state.pendingMagePortalFirstPos = null;
          state.phase = GamePhase.ENEMY_TURN;
          state.selectedUnitId = null;
          state.selectedBuildingId = null;
          state.selectedTilePos = null;
          castSpellId = spellId;
          const actionMage = snapshot.units[mageId];
          if (actionMage) {
            gameplayAction = makeSpellGameplayAction(
              actionId,
              snapshot.turn,
              actionMage,
              spellId,
              targetUnitBefore,
              targetBuildingBefore,
              targetPosition,
            );
          }
          magePosition = mage ? { ...mage.position } : null;
          crystalLightningEvents = events;
          crystalLightningResolvedState = resolvedState;
          return;
        }

        // Snapshot enemy cave monster IDs before the spell to detect kills.
        const caveMonstersBefore = new Set(
          Object.values(state.units)
            .filter((u) => u.type === UnitType.CAVE_MONSTER && u.faction === Faction.ENEMY)
            .map((u) => u.id),
        );

        const unitsBefore = current(state.units);
        const leashedUnitIdsBefore = new Set(
          Object.values(unitsBefore)
            .filter((unit) => unit.tags.includes(UnitTag.LEASHED))
            .map((unit) => unit.id),
        );
        const portalIdsBefore = new Set(Object.keys(state.portals));
        const buildingIdsBefore = spellId === 'EXPLODE' || spellId === 'BLOOD_RUSH'
          ? new Set(Object.keys(state.buildings))
          : null;
        if (spellId === 'BLOOD_RUSH') {
          const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
          const sacrifice = targetId ? state.units[targetId] : undefined;
          bloodRushRestoredCast = !!sacrifice && getRemainingActions(state, sacrifice).cast;
        }
        const ok = castSpellLogic(
          state,
          mageId,
          spellId,
          targetPosition,
          portalEvents,
          bloodRushRecipientPositions,
        );
        if (!ok) return;
        for (const unit of Object.values(state.units)) {
          if (!unitsBefore[unit.id] && (unit.type === UnitType.SKELETON || unit.type === UnitType.GHOUL)) {
            raisedUnits.push({ id: unit.id, position: { ...unit.position }, revealed: !!state.grid[unit.position.y]?.[unit.position.x]?.isRevealed });
          }
          if (spellId === 'GRAVE_MARK' && unit.tags.includes(UnitTag.GRAVE_MARKED)
            && !unitsBefore[unit.id]?.tags.includes(UnitTag.GRAVE_MARKED)
            && state.grid[unit.position.y]?.[unit.position.x]?.isRevealed) markedPositions.push({ ...unit.position });
        }
        if (spellId === 'CRYSTALLIZE') {
          crystallineVfxPositions = CRYSTALLINE_OFFSETS.flatMap(([dx, dy]) => {
            const position = { x: targetPosition.x + dx, y: targetPosition.y + dy };
            const tile = state.grid[position.y]?.[position.x];
            return tile?.isRevealed && !tile.isLava && tile.status === TileStatus.CRYSTALLINE
              ? [position]
              : [];
          });
        }
        if (buildingIdsBefore) {
          for (const building of Object.values(state.buildings)) {
            if (building.type === BuildingType.GRAVESTONE && !buildingIdsBefore.has(building.id) &&
                state.grid[building.position.y]?.[building.position.x]?.isRevealed) {
              createdGravestoneIds.push(building.id);
              const deadMarkedUnit = Object.values(unitsBefore).find((unit) =>
                unit.position.x === building.position.x && unit.position.y === building.position.y
                && unit.tags.includes(UnitTag.GRAVE_MARKED) && !state.units[unit.id]);
              const marker = deadMarkedUnit?.graveMarkedByUnitId ? state.units[deadMarkedUnit.graveMarkedByUnitId] : undefined;
              if (marker) graveWisps.push({ from: { ...building.position }, to: { ...marker.position } });
            }
          }
        }

        const leashedUnitIdsAfter = new Set(
          Object.values(state.units)
            .filter((unit) => unit.tags.includes(UnitTag.LEASHED))
            .map((unit) => unit.id),
        );
        createdLeashedUnit = [...leashedUnitIdsAfter].some(
          (id) => !leashedUnitIdsBefore.has(id) && !unitsBefore[id],
        );
        createdMagePortal = Object.values(state.portals).some(
          (portal) => !portalIdsBefore.has(portal.id) && portal.kind === 'MAGE',
        );
        // Detect cave monsters killed by the spell and clean up their encounters.
        for (const id of caveMonstersBefore) {
          if (!state.units[id]) {
            killedCaveMonsterIds.push(id);
            state.activeCaveEncounters = state.activeCaveEncounters.filter(
              (e) => e.monsterId !== id,
            );
          }
        }

        castSpellId = spellId;
        const actionMage = unitsBefore[mageId];
        if (actionMage) {
          gameplayAction = makeSpellGameplayAction(
            actionId,
            state.turn,
            actionMage,
            spellId,
            targetUnitBefore,
            targetBuildingBefore,
            targetPosition,
          );
        }
        const mageAfter = state.units[mageId];
        if (mageAfter) {
          magePosition = { x: mageAfter.position.x, y: mageAfter.position.y };
          magePath = getMagePath(mageAfter);
          const linkedCarrier = Object.values(state.units).find(
            (unit) => unit.amplifierMageId === mageId,
          );
          amplificationCarrierPosition = spellId !== 'AMPLIFICATION' && linkedCarrier
            ? { ...linkedCarrier.position }
            : null;
          // Casting is symmetric with attacking: only advance the Mage's cast count.
          // - canUnitMove and canUnitAttack are updated to treat
          //   the exhausted cast budget the same way they already treat
          //   hasAttackedThisTurn — so a mage cannot move OR attack after
          //   spending all casts.
          // - The reverse direction (move-then-cast) is blocked by the PREP
          //   tag inside canUnitCast. A non-PREP mage would be free to move
          //   and then cast, which is the correct behavior if PREP is ever
          //   stripped via a future tech.
          // Do NOT set hasMovedThisTurn or hasAttackedThisTurn here — that
          // would over-constrain the rules and break the symmetry.
          castPaidByConcentration = (mageAfter.concentrationCharges ?? 0) > 0;
          registerSpellCast(mageAfter);
          if (
            castSpellId === 'BLOOD_RUSH'
            && bloodRushRestoredCast
            && bloodRushRecipientPositions.some(
              (position) => position.x === mageAfter.position.x && position.y === mageAfter.position.y,
            )
          ) {
            mageAfter.spellsCastThisTurn = 0;
            mageAfter.concentrationCastsThisTurn = 0;
          }
        }
        state.pendingSpellCast = null;
        state.pendingTransposeFirstUnitId = null;
        state.pendingMagePortalFirstPos = null;
        state.pendingMagePortalFirstPos = null;
        updateDiscovery(state);
        checkGameConditions(state);
      }, () => gameplayAction
        ? {
          action: gameplayAction,
          before: gameplayBefore ?? undefined,
          after: gameplayAfter ?? undefined,
          events: crystalLightningEvents ?? portalEvents,
        }
        : null);
      for (const id of createdGravestoneIds) playGravestoneRise(id);
      for (const wisp of graveWisps) addGraveSoulWisp(wisp.from, wisp.to);
      for (const unit of raisedUnits) playUnitRise(unit.id, unit.position, unit.revealed);
      if (crystalLightningEvents !== null && crystalLightningResolvedState !== null) {
        enqueueCommittedGameplayEvents(crystalLightningEvents, crystalLightningResolvedState);
      }
      if (portalEvents.length > 0) {
        enqueueCommittedGameplayEvents(portalEvents, useGameStore.getState());
      }
      // Enqueue CAVE_MONSTER_KILLED events for any cave monsters killed by the spell.
      // This triggers the specialist-draw modal via the animation engine, mirroring
      // the same flow used when a cave monster is killed by a normal attack.
      if (killedCaveMonsterIds.length > 0) {
        const resolvedState = useGameStore.getState();
        const caveKillEvents: GameEvent[] = killedCaveMonsterIds.map((monsterId) => ({
          type: 'CAVE_MONSTER_KILLED' as const,
          monsterId,
        }));
        enqueueCommittedGameplayEvents(caveKillEvents, resolvedState);
      }

      // Fire SFX triggers outside the immer mutation (side-effect).
      // triggerSpellSfx is a no-op until real audio assets are wired.
      if (castSpellId !== null) {
        if (castSpellId === 'DEATHS_DOOR') {
          const state = useGameStore.getState();
          const targetId = state.grid[targetPosition.y]?.[targetPosition.x]?.unitId;
          const target = targetId ? state.units[targetId] : undefined;
          if (target) {
            const amount = getDeathsDoorAttackBonus(target.type);
            useFloaterStore.getState().addFloater({
              value: 0, label: `⚔️ ${t('floater.attackGain', { amount })}`,
              x: targetPosition.x, y: targetPosition.y, isEnemy: false, floaterType: 'levelup',
            });
          }
        }
        if (castSpellId === 'EMBERBIND' || castSpellId === 'RAISE_SKELETON') {
          triggerSpellSfx('summon');
        } else if (castSpellId === 'FROSTCRAFT') {
          triggerSpellSfx('freeze');
        } else {
          triggerSpellSfx('spell_cast');
        }
        if (createdLeashedUnit) {
          tryTriggerHint('H19_EMBERBIND_LEASH');
        }
        if (createdMagePortal) {
          tryTriggerHint('H24_MAGE_PORTAL');
        }
        if (castSpellId === 'SUMMON_GHOUL') {
          tryTriggerHint('H26_GHOUL_GRAVESTONES');
        }
        // EXPLODE: add shockwave ring to match emberling explosion VFX
        if (castSpellId === 'EXPLODE') {
          const tileSize = typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
            ? RENDER.TILE_SIZE_MOBILE
            : RENDER.TILE_SIZE_DESKTOP;
          const explosionFinalScale = getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, tileSize);
          useShockwaveStore.getState().addShockwave({
            id: crypto.randomUUID(),
            cx: targetPosition.x * tileSize + tileSize / 2,
            cy: targetPosition.y * tileSize + tileSize / 2,
            durationMs: ANIMATION.EXPLOSION_SHOCKWAVE_MS,
            finalScale: explosionFinalScale,
          });
        }
        if (castSpellId === 'BLOOD_RUSH') {
          const tileSize = typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
            ? RENDER.TILE_SIZE_MOBILE
            : RENDER.TILE_SIZE_DESKTOP;
          const explosionFinalScale = getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, tileSize);
          useShockwaveStore.getState().addShockwave({
            id: crypto.randomUUID(),
            cx: targetPosition.x * tileSize + tileSize / 2,
            cy: targetPosition.y * tileSize + tileSize / 2,
            durationMs: ANIMATION.EXPLOSION_SHOCKWAVE_MS,
            finalScale: explosionFinalScale,
            variant: 'ember',
          });
          const fromPx = {
            x: targetPosition.x * tileSize + tileSize / 2,
            y: targetPosition.y * tileSize + tileSize / 2,
          };
          const animationStore = useCombatAnimationStore.getState();
          for (const [index, position] of bloodRushRecipientPositions.entries()) {
            const delayMs = index * ANIMATION.BLOOD_RUSH_LINE_STAGGER_MS;
            animationStore.addLineVfx({
              id: crypto.randomUUID(),
              fromPx,
              toPx: {
                x: position.x * tileSize + tileSize / 2,
                y: position.y * tileSize + tileSize / 2,
              },
              variant: 'BLOOD_RUSH',
              durationMs: ANIMATION.BLOOD_RUSH_LINE_MS,
              delayMs,
              ...(magePath ? { tone: magePath } : {}),
            });
            setTimeout(() => {
              const tileKey = `${position.x},${position.y}`;
              animationStore.addTileFlash(
                position.x,
                position.y,
                ANIMATION.BLOOD_RUSH_RECIPIENT_FLASH_MS,
                'ember',
              );
              setTimeout(
                () => animationStore.removeTileFlash(tileKey),
                ANIMATION.BLOOD_RUSH_RECIPIENT_FLASH_MS,
              );
            }, ANIMATION.BLOOD_RUSH_LINE_MS + delayMs);
          }
        }
        // SPELL_CAST line from mage to target tile + SPELL_IMPACT ring on target.
        // Mirrors the EXPLODE shockwave pattern above: tile-size lookup, then dispatch.
        // magePosition is captured from inside the immer callback — cast to silence
        // TypeScript's closure-assignment narrowing.
        const capturedMagePosition = magePosition as Position | null;
        if (capturedMagePosition !== null && castSpellId !== 'CRYSTAL_LIGHTNING') {
          const capturedAmplificationCarrierPosition = amplificationCarrierPosition as Position | null;
          const tileSize = typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
            ? RENDER.TILE_SIZE_MOBILE
            : RENDER.TILE_SIZE_DESKTOP;
          const fromPx = {
            x: capturedMagePosition.x * tileSize + tileSize / 2,
            y: capturedMagePosition.y * tileSize + tileSize / 2,
          };
          const toPx = {
            x: targetPosition.x * tileSize + tileSize / 2,
            y: targetPosition.y * tileSize + tileSize / 2,
          };
          const store = useCombatAnimationStore.getState();
          for (const [index, position] of markedPositions.entries()) {
            store.addLineVfx({
              id: crypto.randomUUID(), fromPx,
              toPx: { x: position.x * tileSize + tileSize / 2, y: position.y * tileSize + tileSize / 2 },
              variant: 'SOUL_WISP', durationMs: ANIMATION.SOUL_WISP_LINE_MS,
              delayMs: index * ANIMATION.SOUL_WISP_STAGGER_MS,
              ...(magePath ? { tone: magePath } : {}),
            });
          }
          if (capturedAmplificationCarrierPosition !== null) {
            const carrierPx = {
              x: capturedAmplificationCarrierPosition.x * tileSize + tileSize / 2,
              y: capturedAmplificationCarrierPosition.y * tileSize + tileSize / 2,
            };
            store.addLineVfx({
              id: crypto.randomUUID(),
              fromPx,
              toPx: carrierPx,
              variant: 'SPELL_CAST',
              durationMs: ANIMATION.SPELL_CAST_MS,
              ...(castPaidByConcentration ? { concentrated: true } : {}),
              ...(magePath ? { tone: magePath } : {}),
            });
            store.addLineVfx({
              id: crypto.randomUUID(),
              fromPx: carrierPx,
              toPx,
              variant: 'SPELL_CAST',
              durationMs: ANIMATION.SPELL_CAST_MS,
              delayMs: ANIMATION.AMPLIFICATION_LINE_DELAY_MS,
              ...(castPaidByConcentration ? { concentrated: true } : {}),
              ...(magePath ? { tone: magePath } : {}),
            });
          } else {
            store.addLineVfx({
              id: crypto.randomUUID(),
              fromPx,
              toPx,
              variant: 'SPELL_CAST',
              durationMs: ANIMATION.SPELL_CAST_MS,
              ...(castPaidByConcentration ? { concentrated: true } : {}),
              ...(magePath ? { tone: magePath } : {}),
            });
          }
          store.addTileVfx({
            id: crypto.randomUUID(),
            x: targetPosition.x,
            y: targetPosition.y,
            variant: 'SPELL_IMPACT',
            durationMs: ANIMATION.SPELL_IMPACT_MS,
            ...(magePath ? { tone: magePath } : {}),
          });
          store.addTileVfx({
            id: crypto.randomUUID(),
            x: capturedAmplificationCarrierPosition?.x ?? capturedMagePosition.x,
            y: capturedAmplificationCarrierPosition?.y ?? capturedMagePosition.y,
            variant: 'SPELL_CASTER_PULSE',
            durationMs: ANIMATION.SPELL_CASTER_PULSE_MS,
            ...(magePath ? { tone: magePath } : {}),
          });
          if (castSpellId === 'CRYSTALLIZE') {
            for (const position of crystallineVfxPositions) {
              const isCenter = position.x === targetPosition.x && position.y === targetPosition.y;
              store.addTileVfx({
                id: crypto.randomUUID(),
                x: position.x,
                y: position.y,
                variant: 'CRYSTALLINE_APPLIED',
                durationMs: ANIMATION.CRYSTALLINE_APPLIED_VFX_MS,
                delayMs: isCenter ? 0 : ANIMATION.CRYSTALLINE_APPLIED_STAGGER_MS,
                ...(magePath ? { tone: magePath } : {}),
              });
            }
          }
        }
      }
    },

    fieldworkUnit: (unitId: string) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || !canUnitFieldwork(unit)) return;
        const { x, y } = unit.position;
        const tile = state.grid[y][x];
        // Cannot build on a tile that already has a building
        if (tile.buildingId !== null) return;
        // Cannot build on ruins
        if (tile.isRuin || tile.isStrongholdRuin) return;
        // Cannot build on resource terrain (forest or mountain)
        if (tile.terrainType === TileType.FOREST || tile.terrainType === TileType.MOUNTAIN) return;
        // Deduct the Outpost construction cost (currently wood only; iron cost is 0 but
        // checked generically so any future cost change is automatically enforced)
        const outpostCost = BUILDING_DEFINITIONS.OUTPOST.constructionCost;
        if (state.resources.wood < outpostCost.wood || state.resources.iron < outpostCost.iron) return;
        state.resources.wood -= outpostCost.wood;
        state.resources.iron -= outpostCost.iron;
        if (outpostCost.wood > 0) resourceTransactions.push({
          resource: 'WOOD',
          amount: -outpostCost.wood,
          source: 'CONSTRUCTION',
          entityId: unitId,
          entityKind: 'unit',
        });
        if (outpostCost.iron > 0) resourceTransactions.push({
          resource: 'IRON',
          amount: -outpostCost.iron,
          source: 'CONSTRUCTION',
          entityId: unitId,
          entityKind: 'unit',
        });
        // Create an Outpost at the unit's position with HP based on the unit's current HP
        const newBuilding = createFieldworkOutpost({ x, y }, unit.stats.currentHp);
        // Apply FORTIFIED_GARRISON bonus to the newly created Outpost if the
        // specialist is currently active
        if (state.fortifiedGarrisonActive && newBuilding.combatStats) {
          newBuilding.combatStats.attack += ABILITIES.FORTIFIED_GARRISON_ATTACK_BONUS;
          newBuilding.combatStats.attackRange += ABILITIES.FORTIFIED_GARRISON_RANGE_BONUS;
        }
        state.buildings[newBuilding.id] = newBuilding;
        tile.buildingId = newBuilding.id;
        // Delete the unit
        tile.unitId = null;
        delete state.units[unitId];
        if (state.selectedUnitId === unitId) {
          state.selectedUnitId = null;
        }
        updateDiscovery(state);
        checkGameConditions(state);
        state.gameStats.buildingsConstructed += 1;
      }, () => ({
        resourceSource: 'CONSTRUCTION',
        resourceEntityId: unitId,
        resourceEntityKind: 'unit',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    hireSpecialist: (specialistId: string) => {
      set((state) => {
        if (state.specialists[specialistId] && !state.globalSpecialistStorage.includes(specialistId)) {
          state.globalSpecialistStorage.push(specialistId);
          // Apply the specialist's effects immediately on hire
          applyEffectsForSpecialist(state, state.specialists[specialistId]);
        }
      });
    },

    swapSpecialist: (outgoingId: string, incomingId: string) => {
      set((state) => {
        const idx = state.globalSpecialistStorage.indexOf(outgoingId);
        if (idx !== -1 && state.specialists[incomingId] && !state.globalSpecialistStorage.includes(incomingId)) {
          // Revoke effects of the outgoing specialist before removing it
          const outgoing = state.specialists[outgoingId];
          if (outgoing) {
            // Temporarily remove from storage so revoke checks see it as no longer active
            state.globalSpecialistStorage.splice(idx, 1);
            revokeEffectsForSpecialist(state, outgoing);
            // Insert incoming at the same index so HUD slot position is stable
            state.globalSpecialistStorage.splice(idx, 0, incomingId);
            // Apply effects of the incoming specialist immediately
            applyEffectsForSpecialist(state, state.specialists[incomingId]);
          }
        }
      });
    },

    grantCaveSpecialistRobReward: () => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        state.arcaneCrystals += CAVE_SPECIALIST_ROB_REWARD_CRYSTALS;
        recordGameplayResourceTransaction({
          resource: 'CRYSTALS',
          amount: CAVE_SPECIALIST_ROB_REWARD_CRYSTALS,
          source: 'CAVE_SPECIALIST_ROBBERY',
          entityId: null,
          entityKind: null,
        }, resourceTransactions);
      }, () => ({
        resourceSource: 'CAVE_SPECIALIST_ROBBERY',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    endPlayerTurn: () => {
      // Capture enqueue data outside the immer set so that enqueue() is called
      // after the immer draft commits. Calling enqueue() inside the set callback
      // triggers the animation engine's subscribe handler synchronously; when all
      // events are on undiscovered tiles processQueue() runs to completion before
      // the callback returns, its setGameState(phase=PLAYER_TURN) is then
      // overwritten by the outer draft committing phase=ENEMY_TURN.
      let pendingEvents: GameEvent[] | null = null;
      let pendingResolvedState: GameState | null = null;
      // When there are no events to animate the final computedState is applied
      // directly inside the set() callback.  We capture it here so the autosave
      // below can pass the pure GameState (not useGameStore.getState() which
      // includes Zustand action methods and would throw DataCloneError in IDB).
      let pendingStateForSave: GameState | null = null;
      let homelessHintPos: { x: number; y: number } | null = null;
      let untrainedHintPos: { x: number; y: number } | null = null;
      let infestedHintPos: Position | null = null;
      let hasBurningPlayerDamage = false;
      const resolveCaptureEvents: GameEvent[] = [];
      const pendingResourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      let pendingTraceChunk: ReturnType<typeof runEnemyTurn>['trace'] = null;
      const pendingEnemyStartBoundary: { current: ReturnType<typeof makeGameplayBoundary> | null } = { current: null };
      const pendingTurnClosingBoundary: { current: ReturnType<typeof makeGameplayBoundary> | null } = { current: null };
      const pendingTurnOpeningBoundary: { current: ReturnType<typeof makeGameplayBoundary> | null } = { current: null };
      const activeSaveIdAtStart = useMenuStore.getState().activeSaveId;
      if (activeSaveIdAtStart && useDevOptionsStore.getState().recordAiTrace) {
        const openingState = getSerializableGameStateSnapshot();
        const stateToken = crypto.randomUUID();
        recordGameplayCommit({
          slotId: activeSaveIdAtStart,
          turn: openingState.turn,
          phase: 'PLAYER',
          kind: 'TURN_BOUNDARY',
          payload: { boundary: 'PLAYER_START' },
          commitId: stateToken,
          boundary: {
            ...makeGameplayBoundary(openingState, 'PLAYER', null, 'phase-boundary', 'PHASE_BOUNDARY'),
            stateToken,
          },
          coverage: 'partial',
        }).catch(() => undefined);
      }

      set((state) => {
        // Auto-deselect when the player ends their turn — no unit, building,
        // or tile remains highlighted across the enemy turn boundary.
        state.selectedUnitId = null;
        state.selectedBuildingId = null;
        state.selectedTilePos = null;
        // Cancel any pending action modes.
        state.pendingHealerId = null;
        state.pendingSpellCast = null;
        state.pendingTransposeFirstUnitId = null;
        state.pendingBridgeBuilderId = null;
        state.pendingTrapSetterId = null;

        // Phase 1: Resolve all pending captures (instant, no animation)
        resolveCaptures(state, resolveCaptureEvents);

        // Phase 1.5: End-of-player-turn idle heal (spec_24) before enemy actions.
        const idleHealEvents: GameEvent[] = [];
        const concentrationChargeEvents: GameEvent[] = [];

        // Get a plain (non-Proxy) snapshot of the current state so runEnemyTurn
        // can use produce() internally without nesting immer producers.
        let snapshot: GameState = current(state);
        const playerInfestedEvents: GameEvent[] = [];
        snapshot = produce(snapshot, (draft) => {
          processInfestedFactionTurn(draft, Faction.PLAYER, playerInfestedEvents);
          processCorruptedQorkDrain(draft, Faction.PLAYER, playerInfestedEvents);
        });
        if (snapshot.techFlags.includes(TechFlag.CONCENTRATION)) {
          snapshot = produce(snapshot, (draft) => {
            const chargedUnits: Array<{ unitId: string; position: Position }> = [];
            for (const unit of Object.values(draft.units)) {
              if (unit.faction !== Faction.PLAYER || !isMageUnit(unit)) continue;
              if (!tookNoActionThisTurn(unit)) continue;
              const charges = unit.concentrationCharges ?? 0;
              if (charges >= MAGE.CONCENTRATION_MAX_CHARGES) continue;
              unit.concentrationCharges = charges + 1;
              unit.tags = [...unit.tags.filter((tag) => tag !== UnitTag.CONCENTRATED), UnitTag.CONCENTRATED];
              chargedUnits.push({ unitId: unit.id, position: { ...unit.position } });
            }
            if (chargedUnits.length > 0) {
              concentrationChargeEvents.push({ type: 'CONCENTRATION_CHARGED', units: chargedUnits });
            }
          });
        }
        if (isSpecialistEffectActive(snapshot, 'IDLE_HEAL')) {
          snapshot = produce(snapshot, (draft) => {
            for (const unit of Object.values(draft.units)) {
              if (unit.faction !== Faction.PLAYER) continue;
              if (unit.stats.currentHp <= 0 || cannotReceiveHealing(unit)) continue;
              if (!tookNoActionThisTurn(unit)) continue;
              if (unit.stats.currentHp >= unit.stats.maxHp) continue;
              const healedAmount = Math.min(
                ABILITIES.IDLE_HEAL_AMOUNT,
                unit.stats.maxHp - unit.stats.currentHp,
              );
              if (healedAmount <= 0) continue;
              unit.stats.currentHp += healedAmount;
              idleHealEvents.push({
                type: 'UNIT_HEAL',
                unitId: unit.id,
                position: { x: unit.position.x, y: unit.position.y },
                amount: healedAmount,
              });
            }
          });
        }

        // Capture which units were already over training capacity at the START of
        // this player turn.  Only units that are NEW to the untrained set (not in
        // this snapshot) should trigger the H11_UNTRAINED hint, so we don't fire
        // it for units that have been over-capacity since game start (e.g. the
        // starting Spearman when no Barracks exists yet).
        const prevUntrainedIds = computeUntrainedUnitIds(snapshot);

        // Phase 2: Compute enemy turn on snapshot
        const activeSaveId = useMenuStore.getState().activeSaveId;
        const traceEnabled = useDevOptionsStore.getState().recordAiTrace;
        if (activeSaveId && traceEnabled) {
          const stateToken = crypto.randomUUID();
          pendingEnemyStartBoundary.current = {
            ...makeGameplayBoundary(snapshot, 'ENEMY', null, 'phase-boundary', 'PRE_ENEMY'),
            stateToken,
            gamePhase: GamePhase.ENEMY_TURN,
            includesPlayerPhase: true,
            pendingTransition: true,
          };
        }
        const traceSeed = activeSaveId ? getTraceIndexSeed(activeSaveId) ?? undefined : undefined;
        const { finalState: afterEnemy, events: enemyEvents, trace } = runEnemyTurn(snapshot, {
          trace: traceEnabled && !!activeSaveId,
          slotId: activeSaveId ?? undefined,
          unitIndexSeed: traceSeed,
        });
        pendingTraceChunk = trace;

        // Phase 3: Check game conditions after enemy turn
        let computedState = produce(afterEnemy, (draft) => {
          checkGameConditions(draft, 'ENEMY');
        });

        // If game ended during enemy turn, enqueue events with that final state
        if (computedState.phase === GamePhase.GAME_OVER || computedState.phase === GamePhase.VICTORY) {
          const gameOverEvents = [...concentrationChargeEvents, ...enemyEvents];
          if (gameOverEvents.length > 0) {
            pendingEvents = gameOverEvents;
            pendingResolvedState = computedState;
            state.phase = GamePhase.ENEMY_TURN;
          } else {
            Object.assign(state, computedState);
            pendingStateForSave = computedState;
          }
          return;
        }

        // Phase 3.5: Tile status end-of-turn processing (before lava tick)
        const tileStatusEvents: GameEvent[] = [];
        computedState = produce(computedState, (draft) => {
          processTileStatusEndOfTurn(draft, tileStatusEvents);
        });

        // Capture burning damage status for hint trigger after set() completes.
        hasBurningPlayerDamage = tileStatusEvents.some(
          (ev) =>
            ev.type === 'TILE_DAMAGE' &&
            (ev as Extract<GameEvent, { type: 'TILE_DAMAGE' }>).damageSource === 'BURNING' &&
            computedState.units[(ev as Extract<GameEvent, { type: 'TILE_DAMAGE' }>).unitId]?.faction === Faction.PLAYER,
        );

        // Phase 4: Lava phase
        const allEvents: GameEvent[] = [
          ...resolveCaptureEvents,
          ...playerInfestedEvents,
          ...concentrationChargeEvents,
          ...idleHealEvents,
          ...enemyEvents,
          ...tileStatusEvents,
        ];
        computedState = produce(computedState, (draft) => {
          draft.turnsUntilLavaAdvance -= 1;
        });

        if (shouldLavaAdvance(computedState)) {
          const { newState: afterLava, events: lavaEvents } = advanceLavaWithEvents(computedState);
          allEvents.push(...lavaEvents);
          computedState = produce(afterLava, (draft) => {
            draft.turnsUntilLavaAdvance = getLavaAdvanceInterval(draft.difficulty);
          });
        }

        // Phase 5: Check game conditions after lava
        computedState = produce(computedState, (draft) => {
          checkGameConditions(draft, 'LAVA');
        });

        if (computedState.phase !== GamePhase.GAME_OVER && computedState.phase !== GamePhase.VICTORY) {
          pendingTurnClosingBoundary.current = {
            ...makeGameplayBoundary(computedState, 'ENEMY', null, 'phase-boundary', 'TURN_CLOSING'),
            stateToken: crypto.randomUUID(),
          };
        }

        if (computedState.phase === GamePhase.GAME_OVER || computedState.phase === GamePhase.VICTORY) {
          if (allEvents.length > 0) {
            pendingEvents = allEvents;
            pendingResolvedState = computedState;
            state.phase = GamePhase.ENEMY_TURN;
          } else {
            Object.assign(state, computedState);
            pendingStateForSave = computedState;
          }
          return;
        }

        // Phase 6: New turn bookkeeping on computedState
        const leashDefectEvents: GameEvent[] = [];
        const resourceEvents: GameEvent[] = [];
        const tagDamageEvents: GameEvent[] = [];
        computedState = produce(computedState, (draft) => {
          // Collect resources
          collectResources(draft, resourceEvents, pendingResourceTransactions);

          // Deduct specialist upkeep and update dormant status
          deductSpecialistUpkeep(draft, pendingResourceTransactions);

          // Apply (or revoke) specialist effects based on updated dormancy state
          applySpecialistEffects(draft);

          // Grow house populations
          growHousePopulations(draft);

          // Recalculate tile discovery
          updateDiscovery(draft);

          // ── Homeless sync ────────────────────────────────────────────────────
          // Re-evaluate which units should have HOMELESS and apply HP ticks.
          {
            const targetHomelessIds = computeHomelessUnitIds(draft);
            const homelessDying: string[] = [];

            for (const unit of Object.values(draft.units)) {
              if (unit.faction !== Faction.PLAYER) continue;
              const shouldBeHomeless = targetHomelessIds.has(unit.id);
              const isHomeless = unit.tags.includes(UnitTag.HOMELESS);

              if (shouldBeHomeless && !isHomeless) {
                unit.tags.push(UnitTag.HOMELESS);
                applyTagStatEffects(unit, UnitTag.HOMELESS);
                if (homelessHintPos === null) {
                  homelessHintPos = { x: unit.position.x, y: unit.position.y };
                }
              } else if (!shouldBeHomeless && isHomeless) {
                unit.tags = unit.tags.filter((t) => t !== UnitTag.HOMELESS);
                revokeTagStatEffects(unit, UnitTag.HOMELESS);
              }

              if (shouldBeHomeless) {
                const damage = Math.min(POPULATION.HOMELESS_HP_LOSS_PER_TURN, unit.stats.currentHp);
                const damageOutcome = applyUnitDamage(unit, POPULATION.HOMELESS_HP_LOSS_PER_TURN);
                updateBerserkLatch(unit);
                if (damage > 0) {
                  tagDamageEvents.push({
                    type: 'TILE_DAMAGE',
                    unitId: unit.id,
                    position: { x: unit.position.x, y: unit.position.y },
                    amount: damage,
                    damageAmount: POPULATION.HOMELESS_HP_LOSS_PER_TURN,
                    damageSource: 'TAG',
                  });
                }
                if (damageOutcome.died) {
                  homelessDying.push(unit.id);
                }
              }
            }

            for (const unitId of homelessDying) {
              const unit = draft.units[unitId];
              if (!unit) continue;
              if (unit.tags.includes(UnitTag.BRANDMARKED)) {
                // BRANDMARKED units transform into Ember Demons on death
                resolveInfestedDeath(draft, unit, tagDamageEvents);
                handleBrandmarkedUnitDeath(draft, unit);
              } else {
                // Non-brandmarked units are simply removed
                const tile = draft.grid[unit.position.y]?.[unit.position.x];
                if (tile?.unitId === unitId) tile.unitId = null;
                const deathPos = { x: unit.position.x, y: unit.position.y };
                const unitType = unit.type;
                const unitTags = [...unit.tags];
                delete draft.units[unitId];
                tagDamageEvents.push({
                  type: 'UNIT_DEATH',
                  unitId,
                  position: deathPos,
                  faction: unit.faction,
                });
                resolveInfestedDeath(draft, unit, tagDamageEvents);
                tryLeaveGravestone(draft, { faction: unit.faction, tags: unitTags, type: unitType }, deathPos);
              }
            }
          }

          // Death's Door expiry: player units on this turn's expiry lose Deathless protection.
          processDeathlessExpiry(draft, tagDamageEvents);

          // ── Untrained sync ───────────────────────────────────────────────────
          // Capacity pools per building TYPE (not per building instance).
          {
            const targetUntrainedIds = computeUntrainedUnitIds(draft);
            for (const unit of Object.values(draft.units)) {
              if (unit.faction !== Faction.PLAYER) continue;
              const shouldBeUntrained = targetUntrainedIds.has(unit.id);
              const isUntrained = unit.tags.includes(UnitTag.UNTRAINED);
              if (shouldBeUntrained !== isUntrained) {
                if (shouldBeUntrained) {
                  unit.tags.push(UnitTag.UNTRAINED);
                  applyTagStatEffects(unit, UnitTag.UNTRAINED);
                  if (untrainedHintPos === null && !prevUntrainedIds.has(unit.id)) {
                    untrainedHintPos = { x: unit.position.x, y: unit.position.y };
                  }
                } else {
                  unit.tags = unit.tags.filter((t) => t !== UnitTag.UNTRAINED);
                  revokeTagStatEffects(unit, UnitTag.UNTRAINED);
                }
              }
            }
          }

          // Brandmark tick: every BRANDMARKED player unit loses HP at end of turn.
          // Collect dying unit IDs first so we don't mutate the collection mid-loop.
          const brandmarkDying: string[] = [];
          for (const unit of Object.values(draft.units)) {
            if (unit.faction !== Faction.PLAYER) continue;
            if (!unit.tags.includes(UnitTag.BRANDMARKED)) continue;
            const damage = Math.min(MAGE.BRANDMARK_HP_LOSS_PER_TURN, unit.stats.currentHp);
            const damageOutcome = applyUnitDamage(unit, MAGE.BRANDMARK_HP_LOSS_PER_TURN);
            updateBerserkLatch(unit);
            if (damage > 0) {
              tagDamageEvents.push({
                type: 'TILE_DAMAGE',
                unitId: unit.id,
                position: { x: unit.position.x, y: unit.position.y },
                amount: damage,
                damageAmount: MAGE.BRANDMARK_HP_LOSS_PER_TURN,
                damageSource: 'TAG',
              });
            }
            if (damageOutcome.died) {
              brandmarkDying.push(unit.id);
            }
          }
          for (const unitId of brandmarkDying) {
            const unit = draft.units[unitId];
            if (unit) {
              resolveInfestedDeath(draft, unit, tagDamageEvents);
              handleBrandmarkedUnitDeath(draft, unit);
            }
          }

          // Leash defection: any player-faction LEASHED unit defects if its
          // controlling Mage is dead or out of leash range.
          // The demon's mage/position is captured for the burst VFX BEFORE mutating.
          const amplificationBreaks = sweepAmplifications(draft);
          for (const broken of amplificationBreaks) {
            leashDefectEvents.push({
              type: 'AMPLIFICATION_BROKEN',
              unitId: broken.unitId,
              mageId: broken.mageId,
              unitPos: broken.unitPos,
              magePos: broken.magePos,
            } as GameEvent);
          }
          const leashSnapshot = new Map<string, { mageId: string; demonPos: Position; magePos: Position }>();
          for (const unit of Object.values(draft.units)) {
            if (!unit.tags.includes(UnitTag.LEASHED) || unit.faction !== Faction.PLAYER) continue;
            const mage = unit.controllerMageId ? draft.units[unit.controllerMageId] : null;
            leashSnapshot.set(unit.id, {
              mageId: unit.controllerMageId ?? '',
              demonPos: { ...unit.position },
              magePos: mage ? { ...mage.position } : { ...unit.position },
            });
          }
          const defectedIds = sweepLeashes(draft);
          for (const demonId of defectedIds) {
            const snap = leashSnapshot.get(demonId);
            if (snap) leashDefectEvents.push({
              type: 'LEASH_DEFECT',
              demonId,
              mageId: snap.mageId,
              demonPos: snap.demonPos,
              magePos: snap.magePos,
            });
          }

          // Reset all player units for new turn
          for (const unit of Object.values(draft.units)) {
            updateBerserkLatch(unit);
          }
          for (const unit of Object.values(draft.units)) {
            if (unit.faction === Faction.PLAYER) {
              delete unit.recruitmentActionGrants;
              unit.hasMovedThisTurn = false;
              unit.hasAttackedThisTurn = false;
              unit.spellsCastThisTurn = 0;
              if (unit.concentrationCastsThisTurn !== undefined) unit.concentrationCastsThisTurn = 0;
              unit.hasCapturedThisTurn = false;
              unit.hasTradedThisTurn = false;
              unit.hasConstructedThisTurn = false;
              unit.hasDestroyedThisTurn = false;
              unit.hasConsumedGravestoneThisTurn = false;
              unit.hasUsedPostAttackMoveThisTurn = false;
              unit.bloodlustAttackAvailable = false;
              // Only clear multi-turn stuns that have already expired so that
              // Grave Trap's 2-turn stun persists across the turn boundary.
              if (unit.pinnedUntilTurn !== 0 && unit.pinnedUntilTurn <= draft.turn) {
                unit.pinnedUntilTurn = 0;
              }
            }
          }

          // GRAVE_HARVEST: each player-owned Gravestone has a per-turn chance to yield 1 crystal
          if (draft.techFlags.includes(TechFlag.GRAVE_HARVEST)) {
            for (const b of Object.values(draft.buildings)) {
              if (b.type === BuildingType.GRAVESTONE && b.faction === Faction.PLAYER) {
                if (Math.random() * 100 < MAGE.GRAVE_HARVEST_CRYSTAL_CHANCE) {
                  draft.arcaneCrystals += 1;
                  pendingResourceTransactions.push({
                    resource: 'CRYSTALS',
                    amount: 1,
                    source: 'GRAVE_HARVEST',
                    entityId: b.id,
                    entityKind: 'building',
                  });
                }
              }
            }
          }

          // Echo Warden: resonating Crystal Chambers flagged by lava trigger gain bonus crystals.
          if (isSpecialistEffectActive(draft, 'RESONANCE_CRYSTAL_BONUS')) {
            for (const b of Object.values(draft.buildings)) {
              if (
                b.faction === Faction.PLAYER &&
                b.type === BuildingType.CRYSTAL_CHAMBER &&
                b.isDisabledForTurns <= 0 &&
                b.resonanceTurnsRemaining > 0 &&
                b.resonanceCrystalBonus
              ) {
                draft.arcaneCrystals += ABILITIES.RESONANCE_BONUS_CRYSTALS;
                pendingResourceTransactions.push({
                  resource: 'CRYSTALS',
                  amount: ABILITIES.RESONANCE_BONUS_CRYSTALS,
                  source: 'ECHO_WARDEN',
                  entityId: b.id,
                  entityKind: 'building',
                });
              }
            }
          }

          // Decrement building disable timers, reset attack flags
          for (const building of Object.values(draft.buildings)) {
            if (building.isDisabledForTurns > 0) {
              building.isDisabledForTurns -= 1;
            }
            building.wasAttackedLastEnemyTurn = false;
            // Reset attacking building action flags for new turn
            if (building.combatStats && building.faction === Faction.PLAYER) {
              building.hasAttackedThisTurn = false;
            }
          }

          // Check ember level
          if (draft.turn > 0 && draft.turn % ENEMY.THREAT_LEVEL_INCREASE_INTERVAL === 0) {
            draft.ember += 1;
            draft.emberLevelSources.turns += 1;
            allEvents.push({
              type: 'EMBER_LEVEL_UP',
              amount: 1,
              source: 'TURN_INTERVAL',
            });
          }

          // Expire elapsed zone lockouts
          if (SANCTUM_COLLAPSE.ZONE_LOCKOUT_TURNS > 0) {
            for (const zoneKey of Object.keys(draft.zoneLockoutUntilTurn)) {
              const zone = Number(zoneKey);
              if ((draft.zoneLockoutUntilTurn[zone] ?? 0) <= draft.turn) {
                delete draft.zoneLockoutUntilTurn[zone];
              }
            }
          }

          // Increment turn counter
          draft.turn += 1;

          // Set phase to player turn
          draft.phase = GamePhase.PLAYER_TURN;
        });
        if (computedState.phase === GamePhase.PLAYER_TURN) {
          pendingTurnOpeningBoundary.current = {
            ...makeGameplayBoundary(computedState, 'PLAYER', null, 'phase-boundary', 'TURN_OPENING'),
            stateToken: crypto.randomUUID(),
          };
        }

        const firstInfestedPlayer = Object.values(computedState.units)
          .filter((unit) => unit.faction === Faction.PLAYER && unit.tags.includes(UnitTag.INFESTED))
          .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0];
        if (firstInfestedPlayer) {
          infestedHintPos = { ...firstInfestedPlayer.position };
        }

        // Phase 7: Stage events for animation (enqueued after this set commits)
        // Leash defect events play at the START of the queue so the demon visually
        // defects before the enemy-turn action events that follow them.
        if (leashDefectEvents.length > 0) {
          allEvents.unshift(...leashDefectEvents);
        }
        if (resourceEvents.length > 0) {
          allEvents.push(...resourceEvents);
        }
        if (tagDamageEvents.length > 0) {
          allEvents.push(...tagDamageEvents);
        }
        if (allEvents.length > 0) {
          pendingEvents = allEvents;
          pendingResolvedState = computedState;
          state.phase = GamePhase.ENEMY_TURN;
        } else {
          // No events to animate — apply final state directly
          Object.assign(state, computedState);
          pendingStateForSave = computedState;
        }
      }, () => ({
        resourceTransactions: pendingResourceTransactions,
        resourceLedgerObserved: true,
        resourceActionId: crypto.randomUUID(),
      }));

      // Stage turn-start hints after the state mutation commits. Homeless and
      // untrained should surface on the next player turn, not during end-turn
      // resolution or enemy-turn playback.
      if (homelessHintPos !== null) {
        useHintStore.getState().defer({ hintId: 'H10_HOMELESS', cameraTarget: homelessHintPos });
      }
      if (untrainedHintPos !== null) {
        useHintStore.getState().defer({ hintId: 'H11_UNTRAINED', cameraTarget: untrainedHintPos });
      }
      if (infestedHintPos !== null) {
        useHintStore.getState().defer({ hintId: 'H23_INFESTED_SPREAD', cameraTarget: infestedHintPos });
      }
      if (pendingTraceChunk !== null) {
        const activeSaveId = useMenuStore.getState().activeSaveId;
        if (activeSaveId) {
          appendChunk(activeSaveId, pendingTraceChunk).catch(() => undefined);
        }
      }
      if (pendingEnemyStartBoundary.current && activeSaveIdAtStart) {
        recordGameplayCommit({
          slotId: activeSaveIdAtStart,
          turn: pendingEnemyStartBoundary.current.turn,
          phase: 'ENEMY',
          kind: 'TURN_BOUNDARY',
          payload: { boundary: 'ENEMY_START' },
          commitId: pendingEnemyStartBoundary.current.stateToken,
          boundary: pendingEnemyStartBoundary.current,
          coverage: 'partial',
          completePhases: ['PLAYER'],
        }).catch(() => undefined);
      }
      if (pendingTurnClosingBoundary.current && activeSaveIdAtStart) {
        recordGameplayCommit({
          slotId: activeSaveIdAtStart,
          turn: pendingTurnClosingBoundary.current.turn,
          phase: 'ENEMY',
          kind: 'TURN_BOUNDARY',
          payload: { boundary: 'TURN_CLOSING' },
          commitId: pendingTurnClosingBoundary.current.stateToken,
          boundary: pendingTurnClosingBoundary.current,
          coverage: 'partial',
          completePhases: ['ENEMY'],
        }).catch(() => undefined);
      }
      if (pendingTurnOpeningBoundary.current && activeSaveIdAtStart) {
        recordGameplayCommit({
          slotId: activeSaveIdAtStart,
          turn: pendingTurnOpeningBoundary.current.turn,
          phase: 'TRANSITION',
          kind: 'TURN_BOUNDARY',
          payload: { boundary: 'TURN_OPENING' },
          commitId: pendingTurnOpeningBoundary.current.stateToken,
          boundary: pendingTurnOpeningBoundary.current,
          coverage: 'partial',
          completePhases: ['ENEMY'],
        }).catch(() => undefined);
      }

      // Enqueue outside the immer set so the draft has already committed before
      // the animation engine's subscribe handler fires.
      if (pendingEvents !== null && pendingResolvedState !== null) {
        enqueueCommittedGameplayEvents(pendingEvents, pendingResolvedState, undefined, 'ENEMY');
      } else if (pendingResolvedState === null) {
        // No events queued — the final state was applied directly inside the set().
        // Autosave when the new player turn has started, or when the game ends
        // so that on reload the game-over/victory overlay is shown rather than
        // rewinding to the last living turn.
        // Use pendingStateForSave (the pure GameState from produce) rather than
        // useGameStore.getState() which includes Zustand action methods and would
        // throw a DataCloneError when IDB tries to structured-clone the record.
        if (pendingStateForSave !== null) {
          const stateForSave = pendingStateForSave as GameState;
          if (stateForSave.phase === GamePhase.PLAYER_TURN) {
            flushDeferredHints();
          }
          if (
            stateForSave.phase === GamePhase.PLAYER_TURN ||
            stateForSave.phase === GamePhase.GAME_OVER ||
            stateForSave.phase === GamePhase.VICTORY
          ) {
            const activeSaveId = useMenuStore.getState().activeSaveId;
            if (activeSaveId) {
              const serializableState =
                stateForSave.phase === GamePhase.PLAYER_TURN
                  ? getSerializableGameStateSnapshot()
                  : stateForSave;
              // Fire-and-forget autosave — failures must not crash the game.
              getSlotMeta(activeSaveId).then((meta) => {
                const slotName = meta?.name ?? serializableState.turn.toString();
                saveCorrelatedSlot(activeSaveId, slotName, serializableState).catch(() => undefined);
              }).catch(() => undefined);
            }
          }
        }
      }
      // Fire hint triggers after the state mutation and animation queue are settled.
      {
        if (hasBurningPlayerDamage) {
          tryTriggerHint('H13_BURNING');
        }
      }
    },

    applyEvent: (event: GameEvent, options: ApplyEventPresentationOptions = {}) => {
      const { processingRevision, queueRevision } = useAnimationStore.getState();
      // Ignore stale in-flight animation events from a superseded queue batch.
      if (processingRevision !== null && processingRevision !== queueRevision) {
        return;
      }
      let emberLevelUpFired = false;
      const directQorkDeathPositions: Position[] = [];
      const stunFeedback: { position: Position; immune: boolean; isEnemy: boolean }[] = [];
      let createdGravestoneId: string | null = null;
      let soulWisp: { from: Position; to: Position } | null = null;
      set((state) => {
        switch (event.type) {
          case 'ENEMY_SPAWN': {
            // Add unit to state
            const unit = event.unit;
            state.units[unit.id] = { ...unit };
            const tile = state.grid[event.position.y][event.position.x];
            tile.unitId = unit.id;
            break;
          }

          case 'ENEMY_MOVE': {
            const unit = state.units[event.unitId];
            if (unit) {
              // Place on new tile — never overwrite another unit's occupancy.
              const newTile = state.grid[event.to.y][event.to.x];
              if (canReplayOccupyTile('ENEMY_MOVE', event.unitId, event.to, newTile.unitId)) {
                // Clear old tile
                const oldTile = state.grid[event.from.y][event.from.x];
                if (oldTile.unitId === event.unitId) {
                  oldTile.unitId = null;
                }
                newTile.unitId = event.unitId;
                unit.position.x = event.to.x;
                unit.position.y = event.to.y;
              }
            }
            break;
          }

          case 'ENEMY_ATTACK': {
            // Apply damage to both units
            const attacker = state.units[event.attackerId];
            const defender = state.units[event.defenderId];

            if (defender && event.defenderHpLost > 0) {
              applyUnitDamage(defender, event.defenderHpLost);
              updateBerserkLatch(defender);
            }
            if (attacker && event.attackerHpLost > 0) {
              applyUnitDamage(attacker, event.attackerHpLost);
              updateBerserkLatch(attacker);
            }

            // Apply melee advance in display state so that subsequent ENEMY_MOVE events
            // for other units don't visually overlap with the advancing attacker's old tile.
            if (event.advancedToPosition && attacker) {
              const fromTile = state.grid[attacker.position.y][attacker.position.x];
              if (fromTile.unitId === event.attackerId) {
                fromTile.unitId = null;
              }
              const toTile = state.grid[event.advancedToPosition.y][event.advancedToPosition.x];
              toTile.unitId = event.attackerId;
              attacker.position.x = event.advancedToPosition.x;
              attacker.position.y = event.advancedToPosition.y;
            }
            if (event.tileBurningPosition) {
              const tile = state.grid[event.tileBurningPosition.y]?.[event.tileBurningPosition.x];
              if (tile) tile.status = TileStatus.BURNING;
            }

            // Trigger floaters for visual feedback
            const addFloater = options.silent ? () => undefined : useFloaterStore.getState().addFloater;
            if (event.defenderHpLost > 0) {
              addFloater({
                value: event.defenderHpLost,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: false, // defender is being attacked by enemy, so player unit shows red
              });
            }
            if (event.attackerHpLost > 0) {
              addFloater({
                value: event.attackerHpLost,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: true, // attacker is enemy
              });
            }
            // XP floaters — shown here (after the kill animation) rather than during computation.
            // Also update unit.xp immediately so the xp text on the sprite reflects the gain
            // right away instead of waiting for setGameState(resolvedState) at turn end.
            if (event.attackerXpGained && canGrantXp(attacker?.type ?? '', attacker?.xp ?? 0, attacker?.tags)) {
              if (attacker) attacker.xp += event.attackerXpGained;
              addFloater({
                value: event.attackerXpGained,
                label: `⭐ +${event.attackerXpGained}`,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: true,
                floaterType: 'xp',
              });
            }
            if (event.defenderXpGained && canGrantXp(defender?.type ?? '', defender?.xp ?? 0, defender?.tags)) {
              if (defender) defender.xp += event.defenderXpGained;
              addFloater({
                value: event.defenderXpGained,
                label: `⭐ +${event.defenderXpGained}`,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: false,
                floaterType: 'xp',
              });
            }
            break;
          }

          case 'PLAYER_ATTACK': {
            // Apply damage to both units
            const attacker = state.units[event.attackerId];
            const defender = state.units[event.defenderId];

            if (defender && event.defenderHpLost > 0) {
              applyUnitDamage(defender, event.defenderHpLost);
              updateBerserkLatch(defender);
            }
            if (attacker && event.attackerHpLost > 0) {
              applyUnitDamage(attacker, event.attackerHpLost);
              updateBerserkLatch(attacker);
            }

            // Mark attacker as having attacked so the UI shows it as exhausted
            // immediately rather than showing actions remaining during animation.
            if (attacker) {
              attacker.hasAttackedThisTurn = true;
            }

            // Apply melee advance for display consistency.
            if (event.advancedToPosition && attacker) {
              const fromTile = state.grid[attacker.position.y][attacker.position.x];
              if (fromTile.unitId === event.attackerId) {
                fromTile.unitId = null;
              }
              const toTile = state.grid[event.advancedToPosition.y][event.advancedToPosition.x];
              toTile.unitId = event.attackerId;
              attacker.position.x = event.advancedToPosition.x;
              attacker.position.y = event.advancedToPosition.y;
            }
            if (event.tileBurningPosition) {
              const tile = state.grid[event.tileBurningPosition.y]?.[event.tileBurningPosition.x];
              if (tile) tile.status = TileStatus.BURNING;
            }

            // Trigger floaters for visual feedback (isEnemy derived from faction)
            const addFloater = options.silent ? () => undefined : useFloaterStore.getState().addFloater;
            if (event.defenderHpLost > 0) {
              addFloater({
                value: event.defenderHpLost,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: defender?.faction === Faction.ENEMY,
              });
            }
            if (event.attackerHpLost > 0) {
              addFloater({
                value: event.attackerHpLost,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: attacker?.faction === Faction.ENEMY,
              });
            }
            // XP floaters — shown here rather than during computation.
            // Also update unit.xp immediately so the xp text on the sprite reflects the gain
            // right away instead of waiting for setGameState(resolvedState) at turn end.
            if (event.attackerXpGained && canGrantXp(attacker?.type ?? '', attacker?.xp ?? 0, attacker?.tags)) {
              if (attacker) attacker.xp += event.attackerXpGained;
              addFloater({
                value: event.attackerXpGained,
                label: `⭐ +${event.attackerXpGained}`,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: attacker?.faction === Faction.ENEMY,
                floaterType: 'xp',
              });
            }
            if (event.defenderXpGained && canGrantXp(defender?.type ?? '', defender?.xp ?? 0, defender?.tags)) {
              if (defender) defender.xp += event.defenderXpGained;
              addFloater({
                value: event.defenderXpGained,
                label: `⭐ +${event.defenderXpGained}`,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: defender?.faction === Faction.ENEMY,
                floaterType: 'xp',
              });
            }
            break;
          }

          case 'UNIT_DEATH': {
            const unit = state.units[event.unitId];
            if (unit) {
              const isBrandmarked = unit.tags.includes(UnitTag.BRANDMARKED);
              const shouldSpawnBrandmarkReplacement =
                !!event.brandmarkSpawnPosition && isBrandmarked;
              // Show "Risen" floater for BRANDMARKED units — the deferred animation
              // was removed from handleBrandmarkedUnitDeath, so we show it here at
              // the correct point in the animation timeline.
              if (isBrandmarked && !options.silent) {
                useFloaterStore.getState().addFloater({
                  value: 0,
                  label: `😈 ${t('floater.risen')}`,
                  x: unit.position.x,
                  y: unit.position.y,
                  isEnemy: true,
                  floaterType: 'damage',
                });
              }
              if (unit.tags.includes(UnitTag.INFESTED) && !options.silent) {
                useCombatAnimationStore.getState().addTileVfx({
                  id: crypto.randomUUID(),
                  x: event.position.x,
                  y: event.position.y,
                  variant: 'INFESTED_DEATH_BURST',
                  durationMs: ANIMATION.INFESTED_DEATH_BURST_MS,
                });
              }
              if (unit.type === UnitType.CORRUPTED_QORK
                && !options.silent
                && !options.suppressQorkDeathVfx
                && !unit.infestedDeathEffectResolved
                && !hasQueuedQorkBurst(event.unitId)) {
                directQorkDeathPositions.push(event.position);
              }
              const tile = state.grid[unit.position.y][unit.position.x];
              if (tile.unitId === event.unitId) {
                tile.unitId = null;
              }
              // Create a gravestone immediately when a qualifying player unit dies.
              // This keeps the gravestone in sync with the animation (unit disappears,
              // gravestone appears right away) rather than waiting for setGameState.
              const unitFaction = unit.faction;
              const unitType = unit.type;
              const unitTags = [...unit.tags];
              const deathPos = { x: unit.position.x, y: unit.position.y };
              const markerId = unit.graveMarkedByUnitId;
              delete state.units[event.unitId];
              if (shouldSpawnBrandmarkReplacement) {
                spawnEnemyEmberDemon(state, event.brandmarkSpawnPosition!);
              }
              if (!unitTags.includes(UnitTag.BRANDMARKED)) {
                const resolved = useAnimationStore.getState().resolvedState;
                let graveId: string | null = null;
                if (resolved) {
                  const resolvedId = resolved.grid[deathPos.y]?.[deathPos.x]?.buildingId;
                  const grave = resolvedId ? resolved.buildings[resolvedId] : undefined;
                  if (grave?.type === BuildingType.GRAVESTONE && !tile.buildingId && !state.buildings[grave.id]) {
                    state.buildings[grave.id] = { ...grave, position: { ...grave.position } };
                    tile.buildingId = grave.id;
                    graveId = grave.id;
                  }
                } else {
                  graveId = tryLeaveGravestone(state, { faction: unitFaction, tags: unitTags, type: unitType }, deathPos);
                }
                if (!options.silent && tile.isRevealed) createdGravestoneId = graveId;
                const marker = markerId ? state.units[markerId] : undefined;
                if (graveId && marker && unitTags.includes(UnitTag.GRAVE_MARKED) && tile.isRevealed && !options.silent) {
                  soulWisp = { from: deathPos, to: { ...marker.position } };
                }
              }
            }
            break;
          }

          case 'CRYSTAL_CAVE_LOST':
            removeCrystalCave(state, event.buildingId);
            break;

          case 'UNIT_LEVEL_UP': {
            const unit = state.units[event.unitId];
            if (!unit || unit.stats.currentHp <= 0 || unit.level >= event.level) break;
            unit.level = event.level;
            if (Number.isFinite(event.xp)) unit.xp = Math.max(unit.xp, event.xp);
            unit.stats = { ...event.stats };
            break;
          }

          case 'CAVE_MONSTER_KILLED': {
            // Remove the encounter entry from the live state. The encounter is
            // also removed from the resolvedState in attackUnit's produce call,
            // so both the incremental and final states stay consistent.
            state.activeCaveEncounters = state.activeCaveEncounters.filter(
              (e) => e.monsterId !== event.monsterId,
            );
            break;
          }

          case 'CAVE_MONSTER_RETREAT': {
            // Remove the retreating cave monster from the live state.
            // Unlike UNIT_DEATH, no gravestone is created — the monster burrows
            // back into its mountain and simply disappears.
            const retreatingUnit = state.units[event.unitId];
            if (retreatingUnit) {
              const tile = state.grid[retreatingUnit.position.y][retreatingUnit.position.x];
              if (tile.unitId === event.unitId) {
                tile.unitId = null;
              }
              delete state.units[event.unitId];
            }
            break;
          }

          case 'BUILDING_ATTACK': {
            // Apply damage to building and defender
            const building = state.buildings[event.buildingId];
            const defender = state.units[event.defenderId];

            if (defender && event.defenderHpLost > 0) {
              applyUnitDamage(defender, event.defenderHpLost);
              updateBerserkLatch(defender);
            }
            if (building && event.buildingHpLost > 0) {
              building.hp -= event.buildingHpLost;
              if (building.hp <= 0) {
                if (building.type === BuildingType.OUTPOST) {
                  // Outposts are removed completely when destroyed
                  const { x, y } = building.position;
                  cleanupRoostedUnits(state, event.buildingId);
                  delete state.buildings[event.buildingId];
                  state.grid[y][x].buildingId = null;
                } else if (building.type === BuildingType.WATCHTOWER || building.faction === Faction.PLAYER) {
                  // Watchtowers and player buildings go neutral
                  building.hp = building.maxHp;
                  building.faction = null;
                  building.hasAttackedThisTurn = false;
                  building.specialistSlot = null;
                } else {
                  // Enemy buildings are destroyed — tile effect depends on destroyBehavior
                  const { x, y } = building.position;
                  const destroyBehavior = building.destroyBehavior;
                  cleanupRoostedUnits(state, event.buildingId);
                  delete state.buildings[event.buildingId];
                  const tile = state.grid[y][x];
                  tile.buildingId = null;
                  if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
                    tile.isStrongholdRuin = true;
                  } else if (destroyBehavior === DestroyBehavior.RUIN) {
                    tile.isRuin = true;
                  } else if (destroyBehavior === DestroyBehavior.RESOURCE) {
                    // Terrain is restored naturally; clear CORRUPTED status so the mountain renders immediately
                    if (tile.status === TileStatus.CORRUPTED) tile.status = null;
                  }
                  // DestroyBehavior.NONE: no ruin — terrain is restored naturally
                }
              }
            }

            // Trigger floaters
            const addFloater = options.silent ? () => undefined : useFloaterStore.getState().addFloater;
            if (event.defenderHpLost > 0) {
              addFloater({
                value: event.defenderHpLost,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: defender?.faction === Faction.ENEMY,
              });
            }
            if (event.buildingHpLost > 0) {
              addFloater({
                value: event.buildingHpLost,
                x: event.buildingPosition.x,
                y: event.buildingPosition.y,
                isEnemy: building?.faction === Faction.ENEMY,
              });
            }
            // XP floater for enemy unit that counter-killed the player building.
            if (event.defenderXpGained) {
              addFloater({
                value: event.defenderXpGained,
                label: `⭐ +${event.defenderXpGained}`,
                x: event.defenderPosition.x,
                y: event.defenderPosition.y,
                isEnemy: defender?.faction === Faction.ENEMY,
                floaterType: 'xp',
              });
            }
            // Instantly reflect CORRUPTED tile status so the overlay appears
            // during the animation rather than at turn-end setGameState.
            if (event.tileCorruptedPosition) {
              const { x, y } = event.tileCorruptedPosition;
              const corruptedTile = state.grid[y]?.[x];
              if (corruptedTile) corruptedTile.status = TileStatus.CORRUPTED;
            }
            break;
          }

          case 'UNIT_ATTACK_BUILDING': {
            // Apply damage to attacker (from counter-attack) and building
            const attacker = state.units[event.attackerId];
            const building = state.buildings[event.buildingId];

            if (attacker && event.attackerHpLost > 0) {
              applyUnitDamage(attacker, event.attackerHpLost);
              updateBerserkLatch(attacker);
            }
            if (building && event.buildingHpLost > 0) {
              const newHp = building.hp - event.buildingHpLost;
              if (newHp <= 0) {
                if (building.type === BuildingType.OUTPOST) {
                  // Outposts are removed completely when destroyed
                  const { x, y } = building.position;
                  cleanupRoostedUnits(state, event.buildingId);
                  delete state.buildings[event.buildingId];
                  state.grid[y][x].buildingId = null;
                } else if (building.type === BuildingType.WATCHTOWER) {
                  // Watchtower goes neutral
                  building.hp = building.maxHp;
                  building.faction = null;
                  building.hasAttackedThisTurn = false;
                  building.specialistSlot = null;
                  building.turnCapturedByPlayer = null;
                  building.wasEnemyOwnedBeforeCapture = false;
                } else if (attacker?.faction === Faction.PLAYER && building.faction === Faction.ENEMY) {
                  // Enemy building destroyed by player — tile effect depends on destroyBehavior
                  const { x, y } = building.position;
                  const destroyBehavior = building.destroyBehavior;
                  cleanupRoostedUnits(state, event.buildingId);
                  delete state.buildings[event.buildingId];
                  const tile = state.grid[y][x];
                  tile.buildingId = null;
                  if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
                    tile.isStrongholdRuin = true;
                  } else if (destroyBehavior === DestroyBehavior.RUIN) {
                    tile.isRuin = true;
                  } else if (destroyBehavior === DestroyBehavior.RESOURCE) {
                    // Terrain is restored naturally; clear CORRUPTED status so the mountain renders immediately
                    if (tile.status === TileStatus.CORRUPTED) tile.status = null;
                  }
                  // DestroyBehavior.NONE: no ruin — terrain is restored naturally
                }
              } else {
                building.hp = newHp;
              }
            }

            // Apply melee advance in display state so subsequent ENEMY_MOVE events
            // don't visually overlap with the advancing attacker's old tile.
            if (event.advancedToPosition && attacker) {
              const fromTile = state.grid[attacker.position.y][attacker.position.x];
              if (fromTile.unitId === event.attackerId) {
                fromTile.unitId = null;
              }
              const toTile = state.grid[event.advancedToPosition.y][event.advancedToPosition.x];
              toTile.unitId = event.attackerId;
              attacker.position.x = event.advancedToPosition.x;
              attacker.position.y = event.advancedToPosition.y;
              // Mark as moved this turn so cave-popup eligibility treats this as
              // "just arrived" and does not trigger the popup immediately.
              attacker.lastMovedTurn = state.turn;
            }

            // Trigger floaters
            const addFloater = options.silent ? () => undefined : useFloaterStore.getState().addFloater;
            if (event.buildingHpLost > 0) {
              addFloater({
                value: event.buildingHpLost,
                x: event.buildingPosition.x,
                y: event.buildingPosition.y,
                isEnemy: building?.faction === Faction.ENEMY,
              });
            }
            if (event.attackerHpLost > 0) {
              addFloater({
                value: event.attackerHpLost,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: attacker?.faction === Faction.ENEMY,
              });
            }
            // XP floater for attacker killing a building.
            if (event.attackerXpGained) {
              addFloater({
                value: event.attackerXpGained,
                label: `⭐ +${event.attackerXpGained}`,
                x: event.attackerPosition.x,
                y: event.attackerPosition.y,
                isEnemy: attacker?.faction === Faction.ENEMY,
                floaterType: 'xp',
              });
            }
            break;
          }

          case 'BUILDING_ATTACK_BUILDING': {
            // Apply damage to attacking building (from counter-attack) and target building
            const attackingBuilding = state.buildings[event.attackingBuildingId];
            const targetBuilding = state.buildings[event.targetBuildingId];

            if (attackingBuilding && event.attackingBuildingHpLost > 0) {
              const newHp = attackingBuilding.hp - event.attackingBuildingHpLost;
              if (newHp <= 0) {
                if (attackingBuilding.type === BuildingType.OUTPOST) {
                  // Outposts are removed completely when destroyed
                  const { x, y } = attackingBuilding.position;
                  cleanupRoostedUnits(state, event.attackingBuildingId);
                  delete state.buildings[event.attackingBuildingId];
                  state.grid[y][x].buildingId = null;
                } else {
                  // Attacking building goes neutral when destroyed by counter-attack
                  attackingBuilding.hp = attackingBuilding.maxHp;
                  attackingBuilding.faction = null;
                  attackingBuilding.hasAttackedThisTurn = false;
                  attackingBuilding.specialistSlot = null;
                  attackingBuilding.turnCapturedByPlayer = null;
                  attackingBuilding.wasEnemyOwnedBeforeCapture = false;
                }
              } else {
                attackingBuilding.hp = newHp;
              }
            }
            if (targetBuilding && event.targetBuildingHpLost > 0) {
              const newHp = targetBuilding.hp - event.targetBuildingHpLost;
              if (newHp <= 0) {
                if (targetBuilding.type === BuildingType.OUTPOST) {
                  // Outposts are removed completely when destroyed
                  const { x, y } = targetBuilding.position;
                  cleanupRoostedUnits(state, event.targetBuildingId);
                  delete state.buildings[event.targetBuildingId];
                  state.grid[y][x].buildingId = null;
                } else {
                  // Target building goes neutral at 0 HP
                  targetBuilding.hp = targetBuilding.maxHp;
                  targetBuilding.faction = null;
                  targetBuilding.hasAttackedThisTurn = false;
                  targetBuilding.specialistSlot = null;
                  targetBuilding.turnCapturedByPlayer = null;
                  targetBuilding.wasEnemyOwnedBeforeCapture = false;
                }
              } else {
                targetBuilding.hp = newHp;
              }
            }

            // Trigger floaters
            const { addFloater: addBldFloater } = useFloaterStore.getState();
            if (event.targetBuildingHpLost > 0) {
              addBldFloater({
                value: event.targetBuildingHpLost,
                x: event.targetBuildingPosition.x,
                y: event.targetBuildingPosition.y,
                isEnemy: targetBuilding?.faction === Faction.ENEMY,
              });
            }
            if (event.attackingBuildingHpLost > 0) {
              addBldFloater({
                value: event.attackingBuildingHpLost,
                x: event.attackingBuildingPosition.x,
                y: event.attackingBuildingPosition.y,
                isEnemy: attackingBuilding?.faction === Faction.ENEMY,
              });
            }
            break;
          }

          case 'BUILDING_CAPTURE': {
            const building = state.buildings[event.buildingId];
            if (building) {
              // Enemy captures always destroy the building (non-STRONGHOLD/WATCHTOWER captures
              // by the player are applied directly without events). Delete it and apply the
              // destroy behavior immediately so the ruin sprite appears during animation
              // rather than waiting for setGameState at the end of the enemy turn.
              const { x, y } = building.position;
              const destroyBehavior = building.destroyBehavior;
              // Do NOT call cleanupRoostedUnits here. The enemy-turn event emitter
              // (enemySystem.ts CAPTURE_BUILDING branch) already enqueues a
              // UNIT_DEATH event for every roosted unit (e.g. Crystal Drake) that
              // follows this BUILDING_CAPTURE event in the animation queue. Deleting
              // the unit from state here would make unitStillExists === false in the
              // standalone UNIT_DEATH handler, silently skipping its dying animation
              // and preventing the auto-cam from panning to it.  The unit is removed
              // either by the subsequent applyEvent(UNIT_DEATH) call or, as a safety
              // net, when setGameState(resolvedState) is applied at the end.
              delete state.buildings[event.buildingId];
              const captureTile = state.grid[y][x];
              captureTile.buildingId = null;
              if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
                captureTile.isStrongholdRuin = true;
              } else if (destroyBehavior === DestroyBehavior.RUIN) {
                captureTile.isRuin = true;
              }
              // DestroyBehavior.NONE / RESOURCE: no ruin — terrain is restored naturally
            }
            const capturingUnit = event.capturingUnitId
              ? state.units[event.capturingUnitId]
              : undefined;
            if (
              capturingUnit?.faction === Faction.ENEMY
              && Number.isFinite(event.capturingUnitXp)
            ) {
              capturingUnit.xp = Math.max(capturingUnit.xp, event.capturingUnitXp!);
            }
            // XP floater for the capturing unit.
            if (event.xpGained) {
              useFloaterStore.getState().addFloater({
                value: event.xpGained,
                label: `⭐ +${event.xpGained}`,
                x: event.position.x,
                y: event.position.y,
                isEnemy: event.newFaction === Faction.ENEMY,
                floaterType: 'xp',
              });
            }
            break;
          }

          case 'EXPLOSION': {
            // Apply flat damage to each affected player unit
            for (const targetId of event.damagedUnitIds) {
              const target = state.units[targetId];
              if (target) {
                applyUnitDamage(target, event.damagePerUnit);
                updateBerserkLatch(target);
                // If unit dies, it will be handled by the subsequent UNIT_DEATH event
              }
            }
            // Note: the exploding unit is NOT removed here. resolveExplosion emits a
            // UNIT_DEATH event for the emberling AFTER the EXPLOSION event so the
            // explosion VFX plays before the dying animation. That UNIT_DEATH handler
            // will remove the unit from the live state.

            // Trigger floaters for explosion damage
            const { addFloater } = useFloaterStore.getState();
            for (const targetId of event.damagedUnitIds) {
              const target = state.units[targetId];
              if (target) {
                addFloater({
                  value: event.damagePerUnit,
                  x: target.position.x,
                  y: target.position.y,
                  isEnemy: false, // player units take damage
                });
              }
            }
            break;
          }

          case 'LAVA_ADVANCE': {
            for (const unitId of event.destroyedUnitIds) {
              const unit = state.units[unitId];
              if (unit?.tunnelState === 'UNDERGROUND' || unit?.tunnelState === 'EMERGING') continue;
              if (unit?.type === UnitType.CORRUPTED_QORK
                && !options.silent
                && !options.suppressQorkDeathVfx
                && !unit.infestedDeathEffectResolved
                && !hasQueuedQorkBurst(unitId)) {
                directQorkDeathPositions.push({ ...unit.position });
              }
              if (!unit?.tags.includes(UnitTag.INFESTED) || options.silent) continue;
              useCombatAnimationStore.getState().addTileVfx({
                id: crypto.randomUUID(),
                x: unit.position.x,
                y: unit.position.y,
                variant: 'INFESTED_DEATH_BURST',
                durationMs: ANIMATION.INFESTED_DEATH_BURST_MS,
              });
            }
            // Pass skipRoostedCleanup=true so that life-bound units (e.g. Crystal
            // Drake) are NOT removed here. Their queued UNIT_DEATH events will
            // animate the death and let the auto-cam pan to them; applyEvent for
            // those events (or the final setGameState call) will do the cleanup.
            advanceLava(state, undefined, true);
            break;
          }

          case 'SANCTUM_COLLAPSE': {
            // Purge units
            for (const unitId of event.purgedUnitIds) {
              const unit = state.units[unitId];
              if (unit) {
                if (unit.type === UnitType.CORRUPTED_QORK
                  && !options.silent
                  && !options.suppressQorkDeathVfx
                  && !unit.infestedDeathEffectResolved
                  && !hasQueuedQorkBurst(unitId)) {
                  directQorkDeathPositions.push({ ...unit.position });
                }
                if (unit.tags.includes(UnitTag.INFESTED) && !options.silent) {
                  useCombatAnimationStore.getState().addTileVfx({
                    id: crypto.randomUUID(),
                    x: unit.position.x,
                    y: unit.position.y,
                    variant: 'INFESTED_DEATH_BURST',
                    durationMs: ANIMATION.INFESTED_DEATH_BURST_MS,
                  });
                }
                const tile = state.grid[unit.position.y][unit.position.x];
                if (tile.unitId === unitId) tile.unitId = null;
                delete state.units[unitId];
                state.gameStats.unitsKilled += 1;
              }
            }
            // Destroy enemy buildings
            for (const buildingId of event.destroyedBuildingIds) {
              const building = state.buildings[buildingId];
              if (building) {
                const tile = state.grid[building.position.y][building.position.x];
                tile.buildingId = null;
                const destroyBehavior = building.destroyBehavior;
                if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
                  tile.isStrongholdRuin = true;
                } else if (destroyBehavior === DestroyBehavior.RUIN) {
                  tile.isRuin = true;
                }
                cleanupRoostedUnits(state, buildingId);
                delete state.buildings[buildingId];
                state.gameStats.enemyBuildingsDestroyed += 1;
              }
            }
            // Apply lockout
            state.zoneLockoutUntilTurn[event.zone] = event.lockoutUntilTurn;
            // Apply freeze fields
            if (event.spawnFreezeUntilTurn > 0) {
              state.spawnFreezeUntilTurn = Math.max(state.spawnFreezeUntilTurn, event.spawnFreezeUntilTurn);
            }
            if (event.lavaAdvanceBonus > 0) {
              state.turnsUntilLavaAdvance += event.lavaAdvanceBonus;
            }
            // Notification floater on the sanctum tile
            let label: string;
            if (event.lavaAdvanceBonus > 0) {
              label = `🌋 ${t('popup.infernalSanctumDestroyed', { turns: event.lavaAdvanceBonus })}`;
            } else {
              label = event.spawnFreezeUntilTurn > state.turn
                ? `🌋 ${t('popup.zonePurgedSpawnsFrozen', { zone: event.zone, turns: event.spawnFreezeUntilTurn - state.turn })}`
                : `🌋 ${t('popup.zonePurged', { zone: event.zone })}`;
            }
            if (!options.silent) {
              useFloaterStore.getState().addFloater({
                label,
                value: 0,
                x: event.sanctumPosition.x,
                y: event.sanctumPosition.y,
                isEnemy: false,
                floaterType: 'xp',
              });
            }
            break;
          }

          case 'ZONE_CLEARED':
            // All state mutations already applied during cascade — event is presentation-only.
            break;

          case 'TILE_DAMAGE': {
            // Emit a damage floater at the affected tile.
            // Use the unit's faction to determine floater colour (isEnemy = true → orange for enemies).
            const damagedUnit = state.units[event.unitId];
            if (damagedUnit) {
              applyUnitDamage(damagedUnit, event.damageAmount ?? event.amount);
              updateBerserkLatch(damagedUnit);
            }
            if (!options.silent) {
              useFloaterStore.getState().addFloater({
                value: event.amount,
                x: event.position.x,
                y: event.position.y,
                isEnemy: damagedUnit?.faction !== Faction.PLAYER,
                floaterType: 'damage',
              });
            }
            break;
          }

          case 'EMBER_ROT_TICK': {
            for (const hit of event.hits) {
              const damagedUnit = state.units[hit.unitId];
              if (damagedUnit) {
                applyUnitDamage(damagedUnit, hit.damageAmount);
                updateBerserkLatch(damagedUnit);
              }
              if (!options.silent && damagedUnit &&
                damagedUnit.tunnelState !== 'DIGGING_IN' && damagedUnit.tunnelState !== 'UNDERGROUND' &&
                damagedUnit.tunnelState !== 'EMERGING' &&
                state.grid[hit.position.y]?.[hit.position.x]?.isRevealed) {
                useFloaterStore.getState().addFloater({
                  value: hit.amount,
                  x: hit.position.x,
                  y: hit.position.y,
                  isEnemy: damagedUnit?.faction !== Faction.PLAYER,
                  floaterType: 'damage',
                });
              }
            }
            break;
          }

          case 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY': {
            const mage = state.units[event.mageId];
            for (const hit of event.hits) {
              const target = state.units[hit.unitId];
              if (target) {
                applyUnitDamage(target, hit.damage);
                updateBerserkLatch(target);
              }
              state.gameStats.damageDealt += hit.damage;
              if (hit.killed) state.gameStats.unitsKilled += 1;
              if (hit.damage > 0) {
                useFloaterStore.getState().addFloater({
                  value: hit.damage,
                  x: hit.position.x,
                  y: hit.position.y,
                  isEnemy: true,
                  floaterType: 'damage',
                });
              }
              if (hit.mageXpGained > 0) {
                if (mage) mage.xp += hit.mageXpGained;
                useFloaterStore.getState().addFloater({
                  value: hit.mageXpGained,
                  label: `⭐ +${hit.mageXpGained}`,
                  x: event.magePosition.x,
                  y: event.magePosition.y,
                  isEnemy: false,
                  floaterType: 'xp',
                });
              }
            }
            break;
          }

          case 'CRYSTAL_LIGHTNING_CHAMBER_VOLLEY':
            break;

          case 'UNIT_HEAL': {
            const healedUnit = state.units[event.unitId];
            const position = resolveUnitPresentationPosition(state.units, event.unitId, event.position);
            if (!healedUnit || healedUnit.stats.currentHp <= 0 || healedUnit.tags.includes(UnitTag.BRANDMARKED)) break;
            healedUnit.stats.currentHp = Math.min(
              healedUnit.stats.maxHp,
              healedUnit.stats.currentHp + event.amount,
            );
            useFloaterStore.getState().addFloater({
              value: event.amount,
              x: position.x,
              y: position.y,
              isEnemy: false,
              floaterType: 'heal',
            });
            break;
          }

          case 'CHAMBER_HEALING':
          case 'GRAVE_BLESSING_HEALING': {
            for (const heal of event.heals) {
              const healedUnit = state.units[heal.unitId];
              if (!healedUnit || healedUnit.stats.currentHp <= 0 || cannotReceiveHealing(healedUnit)) continue;
              healedUnit.stats.currentHp = Math.min(
                healedUnit.stats.maxHp,
                healedUnit.stats.currentHp + heal.amount,
              );
              if (event.type === 'CHAMBER_HEALING' ||
                (!options.silent && state.grid[heal.position.y]?.[heal.position.x]?.isRevealed)) {
                useFloaterStore.getState().addFloater({
                  value: heal.amount,
                  x: heal.position.x,
                  y: heal.position.y,
                  isEnemy: false,
                  floaterType: 'heal',
                });
              }
            }
            break;
          }

          case 'EMBER_LEVEL_UP': {
            // State was already mutated in enemySystem — this is presentation-only.
            if (event.source !== 'TURN_INTERVAL' && event.position) {
              useFloaterStore.getState().addFloater({
                label: t('floater.emberLevel', { amount: event.amount }),
                value: 0,
                x: event.position.x,
                y: event.position.y,
                isEnemy: true,
                floaterType: 'emberlevel',
              });
            }
            if (
              event.source === 'TURN_INTERVAL' ||
              (event.position &&
                !!state.grid[event.position.y]?.[event.position.x]?.isRevealed)
            ) {
              const amount = event.amount;
              useEmberDisplayStore.getState().increment(amount);
              triggerEmberLevelUpVfx(event, () => {
                useEmberDisplayStore.getState().release(amount);
              });
            }
            emberLevelUpFired = true;
            break;
          }

          case 'TILE_CORRUPTED': {
            // Replay the building placement so the building sprite appears during animation
            // rather than waiting for setGameState at turn end.
            state.buildings[event.building.id] = { ...event.building };
            const corruptTile = state.grid[event.position.y]?.[event.position.x];
            if (corruptTile) {
              corruptTile.buildingId = event.building.id;
              const constructor = event.constructorUnitId
                ? state.units[event.constructorUnitId]
                : undefined;
              if (
                constructor
                && constructor.position.x === event.position.x
                && constructor.position.y === event.position.y
                && (corruptTile.unitId === null || corruptTile.unitId === constructor.id)
              ) {
                corruptTile.unitId = constructor.id;
              }
            }
            break;
          }

          case 'SPLASH_DAMAGE': {
            const splashTarget = state.units[event.unitId];
            if (splashTarget) {
              applyUnitDamage(splashTarget, event.amount);
              updateBerserkLatch(splashTarget);
            }
            if (!options.silent) {
              useFloaterStore.getState().addFloater({
                value: event.amount,
                x: event.position.x,
                y: event.position.y,
                isEnemy: event.isEnemy,
              });
            }
            break;
          }

          case 'CLEAVE_DAMAGE': {
            const cleaveTarget = state.units[event.unitId];
            if (cleaveTarget) {
              applyUnitDamage(cleaveTarget, event.amount);
              updateBerserkLatch(cleaveTarget);
            }
            if (!options.silent) {
              useFloaterStore.getState().addFloater({
                value: event.amount,
                x: event.position.x,
                y: event.position.y,
                isEnemy: event.isEnemy,
              });
            }
            break;
          }

          case 'PIERCE_DAMAGE': {
            if (event.unitId) {
              const pierceTarget = state.units[event.unitId];
              if (pierceTarget) {
                applyUnitDamage(pierceTarget, event.amount);
                updateBerserkLatch(pierceTarget);
              }
            } else if (event.buildingId) {
              const pierceBuilding = state.buildings[event.buildingId];
              if (pierceBuilding && event.amount > 0) {
                const newHp = pierceBuilding.hp - event.amount;
                if (newHp <= 0) {
                  if (pierceBuilding.type === BuildingType.WATCHTOWER) {
                    pierceBuilding.hp = pierceBuilding.maxHp;
                    pierceBuilding.faction = null;
                    pierceBuilding.hasAttackedThisTurn = false;
                    pierceBuilding.specialistSlot = null;
                    pierceBuilding.turnCapturedByPlayer = null;
                    pierceBuilding.wasEnemyOwnedBeforeCapture = false;
                  } else if (
                    (event.isEnemy && pierceBuilding.faction === Faction.ENEMY) ||
                    (!event.isEnemy && pierceBuilding.faction === Faction.PLAYER)
                  ) {
                    const { x, y } = pierceBuilding.position;
                    const destroyBehavior = pierceBuilding.destroyBehavior;
                    cleanupRoostedUnits(state, event.buildingId);
                    delete state.buildings[event.buildingId];
                    const tile = state.grid[y][x];
                    tile.buildingId = null;
                    if (destroyBehavior === DestroyBehavior.STRONGHOLD_RUIN) {
                      tile.isStrongholdRuin = true;
                    } else if (destroyBehavior === DestroyBehavior.RUIN) {
                      tile.isRuin = true;
                    } else if (destroyBehavior === DestroyBehavior.RESOURCE && tile.status === TileStatus.CORRUPTED) {
                      tile.status = null;
                    }
                  } else {
                    pierceBuilding.hp = 0;
                  }
                } else {
                  pierceBuilding.hp = newHp;
                }
              }
            }
            // Skip floater for VFX-only events (amount === 0, no unit/building target).
            if (event.amount > 0 && !options.silent) {
              useFloaterStore.getState().addFloater({
                value: event.amount,
                x: event.position.x,
                y: event.position.y,
                isEnemy: event.isEnemy,
              });
            }
            break;
          }

          case 'TUNNEL_DIG_IN': {
            const unit = state.units[event.unitId];
            if (unit) {
              unit.tunnelState = 'DIGGING_IN';
              unit.tunnelStartPosition = { x: event.position.x, y: event.position.y };
              const tile = state.grid[event.position.y]?.[event.position.x];
              if (tile && tile.unitId === event.unitId) {
                tile.unitId = null;
              }
            }
            break;
          }

          case 'TUNNEL_EMERGE_WARNING': {
            const unit = state.units[event.unitId];
            if (unit) {
              // Visual hint: the engine reads this state to show the earthquake overlay
              // on the planned emergence tile. tunnelState transitions to EMERGING
              // inside the enemy-turn snapshot computation, mirrored here for live state.
              unit.tunnelState = 'EMERGING';
              unit.tunnelPlannedEmergence = { x: event.position.x, y: event.position.y };
            }
            break;
          }

          case 'TUNNEL_EMERGE': {
            const unit = state.units[event.unitId];
            if (unit) {
              unit.position = { x: event.position.x, y: event.position.y };
              unit.tunnelState = 'IDLE';
              unit.tunnelStartPosition = null;
              unit.tunnelPlannedEmergence = null;
              unit.tunnelTurnsUnderground = 0;
              const tile = state.grid[event.position.y]?.[event.position.x];
              if (tile) {
                tile.unitId = event.unitId;
              }
            }
            // Apply emergence AoE damage to adjacent player units that are still alive
            // in the live display state (killed units were already removed by their own
            // UNIT_DEATH events which precede this TUNNEL_EMERGE event in the queue).
            if (event.affectedPositions && event.affectedPositions.length > 0) {
              const { addFloater } = useFloaterStore.getState();
              for (const pos of event.affectedPositions) {
                const aoeTargetTile = state.grid[pos.y]?.[pos.x];
                if (!aoeTargetTile?.unitId) continue;
                const aoeTarget = state.units[aoeTargetTile.unitId];
                if (aoeTarget && aoeTarget.faction === Faction.PLAYER) {
                  applyUnitDamage(aoeTarget, ABILITIES.TUNNEL_EMERGE_DAMAGE);
                  updateBerserkLatch(aoeTarget);
                  addFloater({
                    value: ABILITIES.TUNNEL_EMERGE_DAMAGE,
                    x: pos.x,
                    y: pos.y,
                    isEnemy: false,
                  });
                }
              }
            }
            // Note: tile corruption status flip is intentionally NOT mirrored here.
            // It happens at queue-end via setGameState(resolvedState). The dust hides
            // the sprite swap; the corruption colour change can settle a beat later.
            break;
          }

          case 'AMPLIFICATION_BROKEN': {
            const unit = state.units[event.unitId];
            if (unit) {
              unit.tags = unit.tags.filter((tag) => tag !== UnitTag.AMPLIFIED);
              unit.amplifierMageId = undefined;
            }
            break;
          }

          case 'CONCENTRATION_CHARGED': {
            for (const charged of event.units) {
              const unit = state.units[charged.unitId];
              if (!unit) continue;
              unit.concentrationCharges = Math.min(
                MAGE.CONCENTRATION_MAX_CHARGES,
                (unit.concentrationCharges ?? 0) + 1,
              );
              unit.tags = [...unit.tags.filter((tag) => tag !== UnitTag.CONCENTRATED), UnitTag.CONCENTRATED];
            }
            break;
          }

          case 'LEASH_DEFECT': {
            // Mirror the resolved leash-defection mutation into the live display
            // state so the sprite swaps factions immediately during replay.
            const unit = state.units[event.demonId];
            if (unit) {
              unit.faction = Faction.ENEMY;
              unit.controllerMageId = null;
              unit.tags = unit.tags.filter((t) => t !== UnitTag.LEASHED && t !== UnitTag.SUMMONED);
            }
            break;
          }

          case 'STUN_APPLIED':
            if (event.pinnedUntilTurn !== undefined && state.units[event.unitId]) {
              state.units[event.unitId].pinnedUntilTurn = event.pinnedUntilTurn;
            }
            // Emit a stun floater at the affected tile.
            useFloaterStore.getState().addFloater({
              value: 0,
              label: `💫 ${t('floater.stunned')}`,
              x: event.position.x,
              y: event.position.y,
              isEnemy: true,
              floaterType: 'revive',
            });
            break;

          case 'PORTAL_CREATED':
            if (!state.portals[event.portal.id]) {
              state.portals[event.portal.id] = event.portal;
            }
            break;

          case 'PORTAL_USED': {
            // Move the teleported unit from entrance to exit in the live display state,
            // mirroring what portalSystem.tryTeleportThroughPortal already applied in
            // the immer draft. Without this the unit sprite stays on the entrance tile
            // until setGameState(resolvedState) fires at queue end.
            const teleportUnit = state.units[event.unitId];
            if (teleportUnit) {
              const toTile = state.grid[event.toPos.y]?.[event.toPos.x];
              if (toTile && canReplayOccupyTile('PORTAL_USED', event.unitId, event.toPos, toTile.unitId)) {
                const fromTile = state.grid[event.fromPos.y]?.[event.fromPos.x];
                if (fromTile && fromTile.unitId === event.unitId) {
                  fromTile.unitId = null;
                }
                toTile.unitId = event.unitId;
                teleportUnit.position = { x: event.toPos.x, y: event.toPos.y };
              }
            }
            break;
          }

          case 'PORTAL_CLOSED':
            delete state.portals[event.portalId];
            break;

          case 'PORTAL_BLOCKED':
            useFloaterStore.getState().addFloater({
              value: 0,
              label: `🚫 ${t('reason.movement.portalExitBlocked')}`,
              x: event.position.x,
              y: event.position.y,
              isEnemy: state.units[event.unitId]?.faction === Faction.ENEMY,
              floaterType: 'damage',
            });
            break;

          case 'RESONANCE_TRIGGERED':
            // Presentation-only: mutation applied via resolvedState.
            break;

          case 'CORRUPTION_APPLIED': {
            const tile = state.grid[event.position.y]?.[event.position.x];
            if (tile && tile.status !== TileStatus.CORRUPTED) {
              tile.status = TileStatus.CORRUPTED;
            }
            break;
          }

          case 'QORK_DEATH_BURST': {
            const qork = state.units[event.unitId];
            if (qork?.type === UnitType.CORRUPTED_QORK) {
              qork.infestedDeathEffectResolved = true;
            }
            break;
          }

          case 'STUN_BLOCKED':
            if (!options.silent && state.grid[event.position.y]?.[event.position.x]?.isRevealed) {
              stunFeedback.push({ position: { ...event.position }, immune: true, isEnemy: state.units[event.unitId]?.faction === Faction.ENEMY });
            }
            break;
          case 'DEFENSE_BONUS_IGNORED':
          case 'CORRUPTION_FIZZLE':
            // Presentation-only: no state mutation required.
            break;

          case 'UNIT_KNOCKBACK': {
            // Move the displaced unit in the live display state so the slide animation
            // renders at the correct grid position.
            const knockedUnit = state.units[event.unitId];
            if (knockedUnit) {
              const fromTile = state.grid[event.fromPosition.y]?.[event.fromPosition.x];
              if (fromTile && fromTile.unitId === event.unitId) {
                fromTile.unitId = null;
              }
              const toTile = state.grid[event.toPosition.y]?.[event.toPosition.x];
              if (toTile) {
                toTile.unitId = event.unitId;
              }
              knockedUnit.position.x = event.toPosition.x;
              knockedUnit.position.y = event.toPosition.y;
            }
            break;
          }

          case 'GRAVE_TRAP_TRIGGERED': {
            for (const entry of event.stunned) {
              if (state.units[entry.unitId]) state.units[entry.unitId].pinnedUntilTurn = entry.pinnedUntilTurn;
              if (!options.silent && state.grid[entry.position.y]?.[entry.position.x]?.isRevealed) {
                stunFeedback.push({ position: { ...entry.position }, immune: false, isEnemy: true });
              }
            }
            for (const entry of event.immune) {
              if (!options.silent && state.grid[entry.position.y]?.[entry.position.x]?.isRevealed) {
                stunFeedback.push({ position: { ...entry.position }, immune: true, isEnemy: true });
              }
            }
            const trapTile = state.grid[event.position.y]?.[event.position.x];
            if (trapTile?.buildingId === event.buildingId) trapTile.buildingId = null;
            delete state.buildings[event.buildingId];
            break;
          }

          case 'TRAP_TRIGGERED': {
            // Remove the consumed trap building from the live display state so it
            // disappears at the correct moment in the animation sequence.
            const trapTile = state.grid[event.position.y]?.[event.position.x];
            if (trapTile && trapTile.buildingId === event.buildingId) {
              trapTile.buildingId = null;
            }
            delete state.buildings[event.buildingId];
            break;
          }

          case 'GAMEPLAY_RESOURCE_TRANSACTION':
            break;

          default:
            assertNever(event);
        }
      }, undefined, true);
      for (const { position, immune, isEnemy } of stunFeedback) {
        useFloaterStore.getState().addFloater({
          value: 0,
          label: immune ? `🛡️ ${t('floater.immune')}` : `💫 ${t('floater.stunned')}`,
          x: position.x,
          y: position.y,
          isEnemy,
          floaterType: 'revive',
        });
      }
      if (soulWisp) {
        const wisp = soulWisp as { from: Position; to: Position };
        addGraveSoulWisp(wisp.from, wisp.to);
      }
      if (createdGravestoneId) {
        playGravestoneRise(createdGravestoneId);
        const grave = useGameStore.getState().buildings[createdGravestoneId];
        const resolved = useAnimationStore.getState().resolvedState;
        const resolvedId = grave && resolved?.grid[grave.position.y]?.[grave.position.x]?.buildingId;
        if (resolvedId && resolvedId !== createdGravestoneId &&
            resolved?.buildings[resolvedId]?.type === BuildingType.GRAVESTONE) {
          playGravestoneRise(resolvedId);
        }
      }
      for (const position of directQorkDeathPositions) {
        addDirectQorkDeathVfx(useGameStore.getState(), position, true);
      }
      if (emberLevelUpFired) {
        tryTriggerHint('H18_EMBER_LEVEL');
      }
    },

    applyMeleeAdvance: (attackerId: string, toPosition: Position) => {
      set((state) => {
        const attacker = state.units[attackerId];
        if (!attacker) return;
        const fromTile = state.grid[attacker.position.y][attacker.position.x];
        if (fromTile.unitId === attackerId) {
          fromTile.unitId = null;
        }
        const toTile = state.grid[toPosition.y][toPosition.x];
        toTile.unitId = attackerId;
        attacker.position.x = toPosition.x;
        attacker.position.y = toPosition.y;
        // Mark as moved this turn so that cave-popup eligibility checks
        // treat this as "just arrived" and do not show the popup immediately.
        if (attacker.faction === Faction.PLAYER) {
          attacker.lastMovedTurn = state.turn;
          attacker.hasMovedThisTurn = true;
        }
      });
    },

    activateCrystalChamber: (chamberId: string) => {
      set((state) => {
        const chamber = state.buildings[chamberId];
        if (chamber && chamber.type === BuildingType.CRYSTAL_CHAMBER) {
          chamber.resonanceTurnsRemaining = Math.max(
            chamber.resonanceTurnsRemaining,
            CRYSTAL_CHAMBER_CONFIG.RESONANCE_DURATION,
          );
        }
      });
    },

    activateCrystalCave: (caveId: string) => {
      set((state) => {
        const cave = state.buildings[caveId];
        if (cave && cave.type === BuildingType.CRYSTAL_CAVE) {
          cave.resonanceTurnsRemaining = Math.max(
            cave.resonanceTurnsRemaining,
            CRYSTAL_CHAMBER_CONFIG.RESONANCE_DURATION,
          );
        }
      });
    },

    activateCrystalKhyron: (unitId: string) => {
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || !canKhyronResonate(unit) || unit.stats.currentHp <= 0) return;
        if (!unit.tags.includes(UnitTag.RESONANCE)) unit.tags.push(UnitTag.RESONANCE);
        unit.resonanceActive = true;
      });
    },

    setGameState: (newState: GameState, options?: { deferAutosave?: boolean; gameplayAlreadyRecorded?: boolean }) => {
      set((state) => {
        const incomingSeenHints = Array.isArray(newState.seenHints) ? newState.seenHints : [];
        const currentSeenHints = Array.isArray(state.seenHints) ? state.seenHints : [];
        const mergedSeenHints = Array.from(new Set([...incomingSeenHints, ...currentSeenHints]));
        Object.assign(state, { ...newState, seenHints: mergedSeenHints });
      }, undefined, options?.gameplayAlreadyRecorded);
      flushDeferredHints();
      if (!options?.deferAutosave) autosaveLiveGameState();
    },

    saveGame: () => {
      const fullStore = useGameStore.getState();
      // Strip Zustand action methods by keeping only non-function properties.
      // useGameStore.getState() returns GameState + GameActions; IDB's structured-
      // clone algorithm throws DataCloneError on functions, which would silently
      // commit only the metadata record and leave the save unloadable.
      const stateSnapshot = Object.fromEntries(
        Object.entries(fullStore).filter(([, v]) => typeof v !== 'function'),
      ) as GameState;
      const activeSaveId = useMenuStore.getState().activeSaveId;
      if (activeSaveId) {
        getSlotMeta(activeSaveId).then((meta) => {
          const slotName = meta?.name ?? stateSnapshot.turn.toString();
          saveCorrelatedSlot(activeSaveId, slotName, stateSnapshot).catch(() => undefined);
        }).catch(() => undefined);
      }
    },

    autosaveGame: () => {
      autosaveLiveGameState();
    },

    loadGame: () => {
      // Legacy no-op — use loadIntoGame(id) instead.
    },

    clearSavedGame: () => {
      // Legacy no-op — use deleteSlot(id) from saveSystem instead.
    },

    hasSavedGame: () => {
      // Legacy no-op — use slotCount() from saveSystem instead.
      return false;
    },

    markHintSeen: (hintId: string) => {
      set((state) => {
        if (!Array.isArray(state.seenHints)) state.seenHints = [];
        if (!state.seenHints.includes(hintId)) {
          state.seenHints.push(hintId);
        }
      });
      const activeSaveId = useMenuStore.getState().activeSaveId;
      if (activeSaveId) {
        saveSeenHintsForSlot(activeSaveId, useGameStore.getState().seenHints).catch(() => undefined);
      }
    },

    // ========================================================================
    // DEBUG ACTIONS (development only)
    // ========================================================================

    debugGiveSpecialist: (specialistId: string) => {
      set((state) => {
        const specObj = state.specialists[specialistId];
        if (specObj && !state.globalSpecialistStorage.includes(specialistId)) {
          state.globalSpecialistStorage.push(specialistId);
          applyEffectsForSpecialist(state, specObj);
        }
      });
    },

    debugAdvanceLava: () => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        advanceLava(state, undefined, false, resourceTransactions);
        updateDiscovery(state);
        checkGameConditions(state, 'LAVA');
      }, () => ({
        resourceSource: 'LAVA_CONSUMPTION',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    debugAddResources: () => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        state.resources.iron += 10;
        state.resources.wood += 10;
        resourceTransactions.push(
          { resource: 'IRON', amount: 10, source: 'DEBUG', entityId: null, entityKind: null },
          { resource: 'WOOD', amount: 10, source: 'DEBUG', entityId: null, entityKind: null },
        );
      }, () => ({
        resourceSource: 'DEBUG',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    debugRevealAll: () => {
      set((state) => {
        for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
          for (let x = 0; x < MAP.GRID_WIDTH; x++) {
            state.grid[y][x].isRevealed = true;
          }
        }
      });
    },

    debugAddFarmers: () => {
      set((state) => {
        // Find a free tile in zone 1 (high Y, south — near lava)
        const endRow = MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - 1;
        const startRow = endRow - MAP.ZONE_HEIGHT + 1;
        for (let y = startRow; y <= endRow; y++) {
          for (let x = 0; x < MAP.GRID_WIDTH; x++) {
            const tile = state.grid[y][x];
            if (tile.buildingId === null && !tile.isLava && tile.unitId === null && tile.isRevealed) {
              const building = {
                id: generateId('building'),
                type: BuildingType.FARM,
                faction: Faction.PLAYER as Faction | null,
                position: { x, y },
                hp: 100,
                maxHp: 100,
                specialistSlot: null,
                isDisabledForTurns: 0,
                wasAttackedLastEnemyTurn: false,
                captureProgress: 0,
                isBeingCapturedBy: null,
                discoverRadius: BUILDING_DEFINITIONS[BuildingType.FARM].discoverRadius,
                turnCapturedByPlayer: null,
                wasEnemyOwnedBeforeCapture: false,
                combatStats: null,
                hasAttackedThisTurn: false,
                tags: [] as import('./types').UnitTag[],
                consumesUnitOnCapture: false,
                populationCount: POPULATION.FARM_POPULATION_CAP,
                populationCap: POPULATION.FARM_POPULATION_CAP,
                populationGrowthCounter: 0,
                strongholdNobles: 0,
                emberSpawnCounter: 0,
                recruitmentQueue: null,
                destroyBehavior: BUILDING_DEFINITIONS[BuildingType.FARM].destroyBehavior,
                resonanceTurnsRemaining: 0,
                spawnCooldownRemaining: 0,
                lastRecruitmentTurn: 0,
              };
              state.buildings[building.id] = building;
              tile.buildingId = building.id;
              updateDiscovery(state);
              return;
            }
          }
        }
      });
    },

    debugAddRuin: () => {
      set((state) => {
        // Find a tile near a player unit that is empty (no building, no lava)
        const playerUnits = Object.values(state.units).filter(u => u.faction === Faction.PLAYER);
        if (playerUnits.length === 0) return;
        const unit = playerUnits[0];
        // Check adjacent tiles
        const offsets = [
          { dx: 0, dy: -1 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: 1, dy: 0 },
          { dx: -1, dy: -1 }, { dx: 1, dy: -1 }, { dx: -1, dy: 1 }, { dx: 1, dy: 1 },
        ];
        for (const { dx, dy } of offsets) {
          const nx = unit.position.x + dx;
          const ny = unit.position.y + dy;
          if (nx < 0 || nx >= MAP.GRID_WIDTH || ny < 0 || ny >= MAP.GRID_HEIGHT) continue;
          const tile = state.grid[ny][nx];
          if (tile.buildingId === null && !tile.isLava && !tile.isRuin && !tile.isStrongholdRuin) {
            tile.isRuin = true;
            return;
          }
        }
      });
    },

    debugAddCrystals: () => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        state.arcaneCrystals += 5;
        recordGameplayResourceTransaction({
          resource: 'CRYSTALS',
          amount: 5,
          source: 'DEBUG',
          entityId: null,
          entityKind: null,
        }, resourceTransactions);
      }, () => ({
        resourceSource: 'DEBUG',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    debugAddMarketNearNorthStronghold: () => {
      set((state) => {
        const stronghold = findNorthMostStronghold(state);
        if (!stronghold) return;

        const marketPos = findClosestMarketPlacementTile(state, stronghold.position);
        if (!marketPos) return;

        const market = createMarket(state, marketPos);
        state.buildings[market.id] = market;
        state.grid[marketPos.y][marketPos.x].buildingId = market.id;
      });
    },

    debugPlaceMarketAtSelectedTile: () => {
      set((state) => {
        if (!state.selectedTilePos) return;
        if (!isValidMarketPlacementTile(state, state.selectedTilePos)) return;
        const market = createMarket(state, state.selectedTilePos);
        state.buildings[market.id] = market;
        state.grid[state.selectedTilePos.y][state.selectedTilePos.x].buildingId = market.id;
      });
    },

    debugApplyTileStatus: (status: string) => {
      set((state) => {
        if (!state.selectedTilePos) return;
        const newStatus = status as TileStatus;
        applyTileStatus(state, state.selectedTilePos, newStatus);
      });
    },

    debugClearTileStatus: () => {
      set((state) => {
        if (!state.selectedTilePos) return;
        clearTileStatus(state, state.selectedTilePos);
      });
    },

    levelUpUnit: (unitId: string) => {
      const before = useGameStore.getState().units[unitId];
      set((state) => {
        const unit = state.units[unitId];
        if (!unit || unit.faction !== Faction.PLAYER) return;
        const targetLevel = getUnitTargetLevel(unit);
        if (targetLevel <= unit.level) return;
        applyLevelUps(state, unitId, targetLevel, true);
      });
      const after = useGameStore.getState().units[unitId];
      if (before && after && after.level > before.level) {
        emitLevelUpEffects(after, after.stats.currentHp - before.stats.currentHp);
      }
    },

    unlockTech: (techId: TechId) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        unlockTechLogic(state, techId, resourceTransactions);
      }, () => ({
        resourceSource: 'TECH',
        resourceEntityId: techId,
        resourceEntityKind: 'tech',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    getAvailableTechs: (): TechId[] => {
      return getAvailableTechsLogic(useGameStore.getState());
    },

    // ── MARKET ACTIONS ──────────────────────────────────────────────────────

    openMarket: (unitId: string, marketId: string) => {
      const state = useGameStore.getState();
      const unit = state.units[unitId];
      if (!unit) return;
      if (!canUnitTrade(unit, state.turn)) return;
      const market = state.buildings[marketId];
      if (!market || market.type !== BuildingType.MARKET) return;
      // Verify unit is on the market tile
      if (unit.position.x !== market.position.x || unit.position.y !== market.position.y) return;
      useMarketPanelStore.getState().openPanel(marketId, unitId);
    },

    closeMarket: () => {
      useMarketPanelStore.getState().closePanel();
    },

    buyMarketOffer: (marketId: string, slotIndex: number) => {
      const marketTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      const marketTradeActionId = crypto.randomUUID();
      set((state) => {
        const unit = getMarketTrader(state, marketId);
        if (!unit) return;

        const market = state.buildings[marketId];
        if (!market || market.type !== BuildingType.MARKET) return;
        if (!market.marketResourceSlots) return;
        const offer = market.marketResourceSlots[slotIndex];
        if (!offer) return; // empty slot

        // Affordability check
        const { give, gain } = offer;
        if (give.currency === 'IRON' && state.resources.iron < give.amount) return;
        if (give.currency === 'WOOD' && state.resources.wood < give.amount) return;
        if (give.currency === 'CRYSTAL' && state.arcaneCrystals < give.amount) return;

        // Deduct give
        if (give.currency === 'IRON') state.resources.iron -= give.amount;
        else if (give.currency === 'WOOD') state.resources.wood -= give.amount;
        else if (give.currency === 'CRYSTAL') state.arcaneCrystals -= give.amount;
        marketTransactions.push({
          resource: give.currency === 'CRYSTAL' ? 'CRYSTALS' : give.currency,
          amount: -give.amount,
          source: 'MARKET',
          entityId: marketId,
          entityKind: 'building',
        });

        // Grant gain
        if (gain.currency === 'IRON') state.resources.iron += gain.amount;
        else if (gain.currency === 'WOOD') state.resources.wood += gain.amount;
        else if (gain.currency === 'CRYSTAL') state.arcaneCrystals += gain.amount;
        marketTransactions.push({
          resource: gain.currency === 'CRYSTAL' ? 'CRYSTALS' : gain.currency,
          amount: gain.amount,
          source: 'MARKET',
          entityId: marketId,
          entityKind: 'building',
        });

        // Empty the slot
        (market.marketResourceSlots as (typeof offer | null)[])[slotIndex] = null;

        // Mark unit as traded
        unit.hasTradedThisTurn = true;

        // Visual feedback
        useFloaterStore.getState().addFloater({
          value: gain.amount,
          label: `🪙 ${t('floater.marketGain', { amount: gain.amount, resource: resourceName(gain.currency) })}`,
          x: unit.position.x,
          y: unit.position.y,
          isEnemy: false,
        });
      }, () => marketTransactions.length > 0
        ? { resourceTransactions: marketTransactions, resourceActionId: marketTradeActionId }
        : null);
    },

    buyMarketSpecialist: (marketId: string, slotIndex: number, outgoingSpecialistId?: string) => {
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unit = getMarketTrader(state, marketId);
        if (!unit) return;

        const market = state.buildings[marketId];
        if (!market || market.type !== BuildingType.MARKET) return;
        if (!market.marketSpecialistSlots) return;
        const specialistId = market.marketSpecialistSlots[slotIndex];
        if (!specialistId) return; // empty slot

        // Check crystal affordability
        if (state.arcaneCrystals < MARKET.SPECIALIST_PRICE_CRYSTAL) return;

        const hasRoom = state.globalSpecialistStorage.length < state.specialistSlotCap;

        if (hasRoom) {
          // Hire: add to storage, sync effects, empty slot
          state.arcaneCrystals -= MARKET.SPECIALIST_PRICE_CRYSTAL;
          recordGameplayResourceTransaction({
            resource: 'CRYSTALS',
            amount: -MARKET.SPECIALIST_PRICE_CRYSTAL,
            source: 'MARKET_SPECIALIST',
            entityId: marketId,
            entityKind: 'building',
          }, resourceTransactions);
          const specObj = state.specialists[specialistId];
          if (specObj && !state.globalSpecialistStorage.includes(specialistId)) {
            state.globalSpecialistStorage.push(specialistId);
          }
          if (specObj) applyEffectsForSpecialist(state, specObj);
          (market.marketSpecialistSlots as (string | null)[])[slotIndex] = null;
          unit.hasTradedThisTurn = true;

          useFloaterStore.getState().addFloater({
            value: 0,
            label: `💎 ${t('floater.hired')}`,
            x: unit.position.x,
            y: unit.position.y,
            isEnemy: false,
            floaterType: 'revive',
          });
        } else if (outgoingSpecialistId) {
          // Swap: remove outgoing, add incoming
          if (!state.globalSpecialistStorage.includes(outgoingSpecialistId)) return;
          state.arcaneCrystals -= MARKET.SPECIALIST_PRICE_CRYSTAL;
          recordGameplayResourceTransaction({
            resource: 'CRYSTALS',
            amount: -MARKET.SPECIALIST_PRICE_CRYSTAL,
            source: 'MARKET_SPECIALIST',
            entityId: marketId,
            entityKind: 'building',
          }, resourceTransactions);

          // Revoke outgoing effects and un-assign
          const outIdx = state.globalSpecialistStorage.indexOf(outgoingSpecialistId);
          state.globalSpecialistStorage.splice(outIdx, 1);
          const outgoingSpec = state.specialists[outgoingSpecialistId];
          if (outgoingSpec) {
            revokeEffectsForSpecialist(state, outgoingSpec);
            outgoingSpec.assignedBuildingId = null;
          }
          const incomingSpec = state.specialists[specialistId];
          if (incomingSpec && !state.globalSpecialistStorage.includes(specialistId)) {
            state.globalSpecialistStorage.splice(outIdx, 0, specialistId);
          }
          if (incomingSpec) applyEffectsForSpecialist(state, incomingSpec);
          (market.marketSpecialistSlots as (string | null)[])[slotIndex] = null;
          unit.hasTradedThisTurn = true;

          useMarketPanelStore.getState().cancelSpecialistSwap();

          useFloaterStore.getState().addFloater({
            value: 0,
            label: `💎 ${t('floater.swapped')}`,
            x: unit.position.x,
            y: unit.position.y,
            isEnemy: false,
            floaterType: 'revive',
          });
        } else {
          // Storage full, no outgoing provided — open the swap sub-view
          useMarketPanelStore.getState().beginSpecialistSwap(slotIndex);
        }
      }, () => ({
        resourceSource: 'MARKET_SPECIALIST',
        resourceEntityId: marketId,
        resourceEntityKind: 'building',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
    },

    restockMarket: (marketId: string) => {
      let position: Position | null = null;
      const resourceTransactions: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];
      set((state) => {
        const unit = getMarketTrader(state, marketId);
        if (!unit) return;
        const market = state.buildings[marketId];
        if (!market || market.type !== BuildingType.MARKET || !market.marketOffersInitialized) return;

        // Check affordability
        if (state.resources.wood < MARKET.RESTOCK_COST.wood) return;
        if (state.resources.iron < MARKET.RESTOCK_COST.iron) return;
        if (state.arcaneCrystals < MARKET.RESTOCK_COST.crystal) return;

        // Deduct cost
        state.resources.wood -= MARKET.RESTOCK_COST.wood;
        state.resources.iron -= MARKET.RESTOCK_COST.iron;
        state.arcaneCrystals -= MARKET.RESTOCK_COST.crystal;
        if (MARKET.RESTOCK_COST.wood > 0) resourceTransactions.push({
          resource: 'WOOD',
          amount: -MARKET.RESTOCK_COST.wood,
          source: 'MARKET_RESTOCK',
          entityId: marketId,
          entityKind: 'building',
        });
        if (MARKET.RESTOCK_COST.iron > 0) resourceTransactions.push({
          resource: 'IRON',
          amount: -MARKET.RESTOCK_COST.iron,
          source: 'MARKET_RESTOCK',
          entityId: marketId,
          entityKind: 'building',
        });
        recordGameplayResourceTransaction({
          resource: 'CRYSTALS',
          amount: -MARKET.RESTOCK_COST.crystal,
          source: 'MARKET_RESTOCK',
          entityId: marketId,
          entityKind: 'building',
        }, resourceTransactions);

        // Re-roll all slots and end the trader's turn.
        restockAllSlots(state, market);
        unit.hasTradedThisTurn = true;
        position = { ...unit.position };
      }, () => ({
        resourceSource: 'MARKET_RESTOCK',
        resourceEntityId: marketId,
        resourceEntityKind: 'building',
        resourceActionId: crypto.randomUUID(),
        resourceTransactions,
      }));
      if (position) {
        useMarketPanelStore.getState().markRestocked();
        useFloaterStore.getState().addFloater({ value: 0, label: `🔄 ${t('floater.restocked')}`, ...(position as Position), isEnemy: false, floaterType: 'revive' });
      }
    },
    freeRestockMarket: (marketId: string) => {
      let position: Position | null = null;
      set((state) => {
        const unit = getMarketTrader(state, marketId);
        if (!unit) return;
        const market = state.buildings[marketId];
        if (!market || market.type !== BuildingType.MARKET || !market.marketOffersInitialized) return;

        // Check cooldown: available if never used or interval has elapsed
        const lastTurn = market.lastFreeRestockTurn;
        if (lastTurn !== undefined && state.turn - lastTurn < MARKET.FREE_RESTOCK_INTERVAL_TURNS) return;

        // Re-roll all slots and end the trader's turn.
        restockAllSlots(state, market);
        market.lastFreeRestockTurn = state.turn;
        unit.hasTradedThisTurn = true;
        position = { ...unit.position };
      });
      if (position) {
        useMarketPanelStore.getState().markRestocked();
        useFloaterStore.getState().addFloater({ value: 0, label: `🔄 ${t('floater.restocked')}`, ...(position as Position), isEnemy: false, floaterType: 'revive' });
      }
    },
  });
  })
);

registerAiTraceToggleHandler((enabled) => {
  const slotId = useMenuStore.getState().activeSaveId;
  if (!slotId) return;
  const state = getSerializableGameStateSnapshot();
  if (state.phase === GamePhase.GAME_OVER || state.phase === GamePhase.VICTORY) return;
  const phase = state.phase === GamePhase.PLAYER_TURN
    ? 'PLAYER'
    : state.phase === GamePhase.ENEMY_TURN
      ? 'ENEMY'
      : 'TRANSITION';
  const stateToken = crypto.randomUUID();
  recordGameplayCommit({
    slotId,
    turn: state.turn,
    phase,
    kind: 'RECORDING_STATUS',
    payload: {
      enabled,
      turn: state.turn,
      gamePhase: state.phase,
      recordingBaseline: enabled,
      gameStats: { ...state.gameStats },
      resources: { iron: state.resources.iron, wood: state.resources.wood, crystals: state.arcaneCrystals },
    },
    commitId: stateToken,
    boundary: {
      ...makeGameplayBoundary(state, phase, null, enabled ? 'recording-baseline' : 'phase-boundary'),
      stateToken,
    },
    coverage: enabled ? 'partial' : 'disabled',
    enabled,
    coverageReason: enabled ? 'Recording enabled at this point, earlier turns may be missing.' : 'Recording disabled for this period.',
  }).catch(() => undefined);
});
