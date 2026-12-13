import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { createInitialSpecialists } from '../specialistSystem';
import { deleteSlot, getSlotCheckpoint, getSlotMeta, openSaveDb, saveSlot } from '../saveSystem';
import { runEnemyTurn, ENEMY_ACTION_TYPES } from '../enemySystem';
import { AI_TRACE, BUILDING_DEFINITIONS, MAP, MAGE, SAVE, UNIT_DEFINITIONS } from '../gameConfig';
import {
  ACTION_TABLE,
  AI_ROW_COLUMNS,
  AiTraceCollector,
  RESOURCE_LEDGER_SCHEMA_VERSION,
  getStopCode,
  type AiRow,
  type AiTraceChunk,
} from '../aiTrace';
import {
  appendChunk,
  deleteTurnsAfter,
  flushTraceWrites,
  getTraceCheckpoint,
  getTraceStatus,
  listSealedRuns,
  pruneSealedRuns,
  readMeta,
  readRun,
  recordGameplayCommit,
  sealRun,
} from '../aiTraceStore';
import {
  BuildingType,
  DestroyBehavior,
  Difficulty,
  Faction,
  GamePhase,
  TileType,
  TileStatus,
  UnitTag,
  UnitType,
} from '../types';
import type { Building, GameState, Tile, Unit } from '../types';
import * as saveSystem from '../saveSystem';
import { buildTraceExport } from '../aiTraceExport';
import { getUnitRecruitCost } from '../resourceSystem';
import { useAnimationStore } from '../animationStore';
import { useDevOptionsStore } from '../devOptionsStore';
import { useGameStore } from '../gameStore';
import { useMenuStore } from '../menuStore';

let nextId = 0;

function id(prefix: string): string {
  nextId += 1;
  return `${prefix}_${nextId}`;
}

function makeTile(x: number, y: number, overrides: Partial<Tile> = {}): Tile {
  return {
    position: { x, y },
    isRevealed: true,
    buildingId: null,
    unitId: null,
    isLava: false,
    isLavaPreview: false,
    isRuin: false,
    isStrongholdRuin: false,
    terrainType: TileType.PLAINS,
    status: null,
    hasCaveMonster: false,
    ...overrides,
  } as Tile;
}

function makeGrid(overrides: Record<string, Partial<Tile>> = {}): Tile[][] {
  return Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => makeTile(x, y, overrides[`${x},${y}`] ?? {})),
  );
}

function makeGameStats(): GameState['gameStats'] {
  return {
    unitsKilled: 0,
    unitsLost: 0,
    damageDealt: 0,
    damageReceived: 0,
    unitsRecruited: 0,
    buildingsConstructed: 0,
    buildingsConverted: 0,
    techsUnlocked: 0,
    enemyBuildingsDestroyed: 0,
    enemyBuildingsCaptured: 0,
    buildingsDestroyedByEnemy: 0,
    buildingsCapturedByEnemy: 0,
    buildingsDestroyedByLava: 0,
  };
}

function makeUnit(
  type: UnitType,
  faction: Faction,
  x: number,
  y: number,
  overrides: Partial<Unit> = {},
): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id: id(`unit_${type}_${faction}`),
    type,
    faction,
    position: { x, y },
    stats: {
      maxHp: def.maxHp,
      currentHp: def.maxHp,
      attack: def.attack,
      defense: def.defense,
      moveRange: def.moveRange,
      discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange,
      movementActions: def.movementActions,
      attackRange: def.attackRange,
    },
    tags: [...def.tags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
    spellsCastThisTurn: 0,
    ...overrides,
  };
}

function makeBuilding(
  type: BuildingType,
  faction: Faction | null,
  x: number,
  y: number,
  overrides: Partial<Building> = {},
): Building {
  const def = BUILDING_DEFINITIONS[type];
  return {
    id: id(`building_${type}`),
    type,
    faction,
    position: { x, y },
    hp: def?.combatStats?.maxHp ?? 100,
    maxHp: def?.combatStats?.maxHp ?? 100,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: def?.discoverRadius ?? 2,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: def?.combatStats ? { ...def.combatStats } : null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: def?.destroyBehavior ?? DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    preventiveStrikeFiredThisTurn: false,
    ...overrides,
  } as Building;
}

function makeState(params: {
  units?: Unit[];
  buildings?: Building[];
  tileOverrides?: Record<string, Partial<Tile>>;
  turn?: number;
  lavaFrontRow?: number;
  activeCaveEncounters?: GameState['activeCaveEncounters'];
  zoneLockoutUntilTurn?: GameState['zoneLockoutUntilTurn'];
} = {}): GameState {
  const units = Object.fromEntries((params.units ?? []).map((unit) => [unit.id, unit]));
  const buildings = Object.fromEntries((params.buildings ?? []).map((building) => [building.id, building]));
  const grid = makeGrid(params.tileOverrides ?? {});
  for (const unit of Object.values(units)) {
    grid[unit.position.y][unit.position.x].unitId = unit.id;
  }
  for (const building of Object.values(buildings)) {
    grid[building.position.y][building.position.x].buildingId = building.id;
  }
  return {
    turn: params.turn ?? 7,
    phase: GamePhase.PLAYER_TURN,
    grid,
    units,
    buildings,
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [],
    resources: { iron: 0, wood: 0 },
    lavaFrontRow: params.lavaFrontRow ?? MAP.GRID_HEIGHT,
    turnsUntilLavaAdvance: 10,
    selectedUnitId: null,
    selectedBuildingId: null,
    selectedTilePos: null,
    pendingHealerId: null,
    ember: 0,
    emberLevelSources: { turns: 0, emberlingSacrifices: 0, other: 0 },
    zonesUnlocked: [0],
    techNodes: {} as GameState['techNodes'],
    techFlags: [],
    arcaneCrystals: 0,
    unlockedBuildings: [],
    unlockedUnits: [],
    unlockedSpells: [],
    gameStats: makeGameStats(),
    seenHints: [],
    enemyUnitsSpawnedLastTurn: 0,
    difficulty: 'NORMAL' as GameState['difficulty'],
    zoneLockoutUntilTurn: params.zoneLockoutUntilTurn ?? {},
    spawnFreezeUntilTurn: 0,
    spawnAccumulator: 0,
    lastSpawnBudget: null,
    lavaFreezeUntilTurn: 0,
    gameOverCause: null,
    specialistSlotCap: 2,
    activeCaveEncounters: params.activeCaveEncounters ?? [],
    fortifiedGarrisonActive: false,
    pendingSpellCast: null,
    pendingTransposeFirstUnitId: null,
    pendingBrandmarkTransforms: [],
    pendingBridgeBuilderId: null,
    pendingTrapSetterId: null,
    portals: {},
    readPlayerThemeCount: 0,
    lastThemeSignature: null,
    activeWaveTheme: null,
  } as unknown as GameState;
}

function getTraceRows(chunk: AiTraceChunk): AiRow[] {
  return chunk.rows;
}

function getZoneForRow(row: number): number {
  if (row >= MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS) return 0;
  const zoneIndex = Math.floor((MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - 1 - row) / MAP.ZONE_HEIGHT);
  return Math.min(zoneIndex + 1, MAP.ZONE_COUNT);
}

async function countTraceRecords(): Promise<number> {
  const db = await openSaveDb();
  return await new Promise<number>((resolve, reject) => {
    const tx = db.transaction(SAVE.STORE_TRACE, 'readonly');
    const req = tx.objectStore(SAVE.STORE_TRACE).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function makeChunk(slotId: string, turn: number, row: AiRow, unitIdValue = `u_${turn}`): AiTraceChunk {
  return {
    key: `${slotId}:${String(turn).padStart(6, '0')}`,
    slotId,
    turn,
    rows: [row],
    units: [[row[2], unitIdValue, UnitType.LAVA_GRUNT, turn, null, row[7], row[8], -1, '', 1]],
    buildings: [],
    summary: {
      t: turn,
      eu: 1,
      pu: 0,
      pHp: 0,
      pAtk: 0,
      pB: 0,
      eHp: 10,
      eAtk: 5,
      eB: 0,
      em: 0,
      lf: MAP.GRID_HEIGHT,
      front: [-1, row[8]],
      sp: 0,
      budget: null,
      acts: {},
      stops: {},
      blocked: 0,
      static: 0,
      slot2: 0,
      kills: 0,
      losses: 0,
      lockouts: [],
      threats: [],
    },
  };
}

beforeEach(() => {
  nextId = 0;
  vi.restoreAllMocks();
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  if (!('localStorage' in globalThis)) {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
        clear: () => {
          storage.clear();
        },
      },
      configurable: true,
    });
  }
  globalThis.localStorage.clear();
});

describe('aiTrace recorder', () => {
  it('records only an inserted paid recruit and links its actual resource mutations', async () => {
    const slotId = 'slot_paid_recruitment';
    const barracks = makeBuilding(BuildingType.BARRACKS, Faction.PLAYER, 2, 2);
    const farm = makeBuilding(BuildingType.FARM, Faction.PLAYER, 4, 2, { populationCount: 10 });
    const initialState = makeState({ buildings: [barracks, farm], turn: 1 });
    const cost = getUnitRecruitCost(initialState, UnitType.SPEARMAN)!;
    useAnimationStore.getState().clear();
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(initialState);

    useGameStore.setState((state) => {
      state.buildings[barracks.id].isDisabledForTurns = 1;
      state.resources = { iron: cost.iron, wood: cost.wood };
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(0);

    useGameStore.setState((state) => {
      state.buildings[barracks.id].isDisabledForTurns = 0;
      state.resources = { iron: cost.iron - 1, wood: cost.wood };
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(0);

    useGameStore.setState((state) => {
      state.buildings[farm.id].populationCount = 0;
      state.resources = { iron: cost.iron, wood: cost.wood };
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(0);

    const barracksLimit = BUILDING_DEFINITIONS[BuildingType.BARRACKS]!.unitLimit!;
    useGameStore.setState((state) => {
      state.buildings[farm.id].populationCount = 100;
      for (let index = 0; index < barracksLimit; index += 1) {
        const existing = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, index, 5);
        state.units[existing.id] = existing;
      }
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(barracksLimit);

    useGameStore.setState((state) => {
      for (const unitId of Object.keys(state.units)) delete state.units[unitId];
      state.buildings[barracks.id].lastRecruitmentTurn = 1;
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(0);

    const blocker = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 2, 2);
    useGameStore.setState((state) => {
      state.buildings[barracks.id].lastRecruitmentTurn = 0;
      state.units[blocker.id] = blocker;
      state.grid[2][2].unitId = blocker.id;
    });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);
    expect(Object.values(useGameStore.getState().units)).toHaveLength(1);
    useGameStore.setState((state) => {
      delete state.units[blocker.id];
      state.grid[2][2].unitId = null;
    });

    useGameStore.setState({ resources: { iron: cost.iron, wood: cost.wood } });
    useGameStore.getState().recruitUnit(barracks.id, UnitType.SPEARMAN);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledgerEvents = run.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER');
    expect(ledgerEvents).toHaveLength(1);
    const ledger = ledgerEvents[0].payload;
    const acquisitions = ledger.acquisitions as Record<string, unknown>[];
    expect(acquisitions).toHaveLength(1);
    const acquisition = acquisitions[0];
    expect(acquisition).toMatchObject({
      id: expect.any(String),
      type: UnitType.SPEARMAN,
      faction: Faction.PLAYER,
      acquisitionKind: 'PAID_RECRUITMENT',
      turn: 1,
      phase: 'PLAYER',
      spawnBuildingId: barracks.id,
      spawnBuildingKnown: true,
      sourceBuilding: {
        applicable: true,
        known: true,
        id: barracks.id,
        type: BuildingType.BARRACKS,
      },
      actualCost: { iron: cost.iron, wood: cost.wood, crystals: 0 },
    });
    const transactions = ledger.resourceTransactions as Array<Record<string, unknown>>;
    const transactionIds = acquisition.resourceTransactionIds as string[];
    expect(transactions.map((transaction) => transaction.id)).toEqual(transactionIds);
    expect(transactions.map((transaction) => [transaction.resource, transaction.amount])).toEqual([
      ['IRON', -cost.iron],
      ['WOOD', -cost.wood],
    ]);
    expect(useGameStore.getState().gameStats.unitsRecruited).toBe(1);
  });

  it('records Crystal Khyron recruitment with the chamber and crystal transaction', async () => {
    const slotId = 'slot_crystal_recruitment';
    const chamber = makeBuilding(
      BuildingType.CRYSTAL_CHAMBER,
      Faction.PLAYER,
      2,
      2,
      { resonanceTurnsRemaining: 1 },
    );
    const initialState = makeState({ buildings: [chamber], turn: 1 });
    const cost = getUnitRecruitCost(initialState, UnitType.CRYSTAL_KHYRON)!;
    initialState.resources = { iron: cost.iron, wood: cost.wood };
    initialState.arcaneCrystals = cost.crystals;
    useAnimationStore.getState().clear();
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(initialState);

    useGameStore.getState().recruitUnit(chamber.id, UnitType.CRYSTAL_KHYRON);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    const acquisition = (ledger.acquisitions as Record<string, unknown>[])[0];
    expect(acquisition).toMatchObject({
      type: UnitType.CRYSTAL_KHYRON,
      acquisitionKind: 'PAID_RECRUITMENT',
      turn: 1,
      phase: 'PLAYER',
      sourceBuilding: {
        applicable: true,
        known: true,
        id: chamber.id,
        type: BuildingType.CRYSTAL_CHAMBER,
      },
      actualCost: { iron: cost.iron, wood: cost.wood, crystals: cost.crystals },
    });
    const transactions = ledger.resourceTransactions as Array<Record<string, unknown>>;
    const crystalTransaction = transactions.find((transaction) => transaction.resource === 'CRYSTALS');
    expect(crystalTransaction).toMatchObject({
      amount: -cost.crystals,
      source: 'RECRUITMENT',
      entityId: chamber.id,
      entityKind: 'building',
    });
    expect(acquisition.resourceTransactionIds).toContain(crystalTransaction?.id);
  });

  it('saves observed opening and terminal roster snapshots from their matching states', async () => {
    const slotId = 'slot_recruitment_boundary_snapshots';
    const barracks = makeBuilding(BuildingType.BARRACKS, Faction.PLAYER, 2, 2);
    const guard = makeUnit(UnitType.GUARD, Faction.PLAYER, 3, 3);
    const khyron = makeUnit(UnitType.CRYSTAL_KHYRON, Faction.PLAYER, 4, 3);
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({ units: [guard, khyron], buildings: [barracks], turn: 1 }));

    useGameStore.getState().saveGame();
    const openingRun = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.boundaries)
        .some((boundary) => boundary.checkpointKind === 'TURN_OPENING')).toBe(true);
      return currentRun;
    });
    const openingBoundary = openingRun.gameplaySegments.flatMap((segment) => segment.boundaries)
      .find((boundary) => boundary.checkpointKind === 'TURN_OPENING')!;
    expect(openingBoundary.turn).toBe(1);
    expect(openingBoundary.state.recruitmentSnapshot).toMatchObject({
      snapshotStatus: 'observed',
      rosterComposition: [
        { faction: Faction.PLAYER, type: UnitType.CRYSTAL_KHYRON, count: 1 },
        { faction: Faction.PLAYER, type: UnitType.GUARD, count: 1 },
      ],
    });
    expect(
      (openingBoundary.state.recruitmentSnapshot as Record<string, unknown>)
        .recruitmentBuildings,
    ).toMatchObject({
      identities: [{ id: barracks.id, type: BuildingType.BARRACKS }],
    });

    useGameStore.setState({ turn: 83, phase: GamePhase.GAME_OVER, gameOverCause: 'ENEMY' });
    useGameStore.getState().saveGame();
    const terminalRun = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.boundaries)
        .some((boundary) => boundary.checkpointKind === 'TERMINAL')).toBe(true);
      return currentRun;
    });
    const terminalBoundary = terminalRun.gameplaySegments.flatMap((segment) => segment.boundaries)
      .find((boundary) => boundary.checkpointKind === 'TERMINAL')!;
    expect(terminalBoundary.turn).toBe(83);
    expect(terminalBoundary.state.recruitmentSnapshot).toMatchObject({
      snapshotStatus: 'observed',
    });
  });

  it('records one canonical player attack and death before animation replay, without AI rows', async () => {
    const slotId = 'slot_canonical_attack';
    const attacker = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 7);
    const defender = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 6, {
      stats: { ...UNIT_DEFINITIONS[UnitType.LAVA_GRUNT], currentHp: 1 },
    } as Partial<Unit>);
    const buildings = [
      makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
      makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
    ];
    useAnimationStore.getState().clear();
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({ units: [attacker, defender], buildings, turn: 8 }));
    const baselineStats = makeGameStats();
    await recordGameplayCommit({
      slotId,
      turn: 8,
      phase: 'PLAYER',
      kind: 'RECORDING_STATUS',
      payload: { enabled: true, recordingBaseline: true, gameStats: baselineStats },
      commitId: 'ledger-baseline',
      boundary: {
        turn: 8,
        phase: 'PLAYER',
        gamePhase: 'PLAYER_TURN',
        stateToken: 'ledger-baseline',
        lastCommittedEventSequence: 0,
        state: { gameStats: baselineStats },
        snapshotRole: 'recording-baseline',
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });

    useGameStore.getState().attackUnit(attacker.id, defender.id);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledgerEvents = run.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER');
    expect(ledgerEvents).toHaveLength(1);
    const ledger = ledgerEvents[0].payload;
    const action = ledger.action as Record<string, unknown>;
    expect(action).toMatchObject({
      actionKind: 'ATTACK_UNIT',
      turn: 8,
      phase: 'PLAYER',
      playerInitiated: true,
    });
    expect((action.actor as Record<string, unknown>)).toMatchObject({
      id: attacker.id,
      type: UnitType.SPEARMAN,
      faction: Faction.PLAYER,
      entityKind: 'unit',
    });
    expect((ledger.exits as Record<string, unknown>[]).filter((exit) => exit.id === defender.id)).toHaveLength(1);
    expect((ledger.damage as Record<string, unknown>[]).find((hit) =>
      (hit.target as Record<string, unknown>).id === defender.id,
    )).toMatchObject({ hpLost: 1, mechanism: 'direct', actualHpDeltaKnown: true });

    const deathEvent = useAnimationStore.getState().eventQueue.find(
      (event) => event.type === 'UNIT_DEATH' && event.unitId === defender.id,
    );
    expect(deathEvent).toBeDefined();
    useGameStore.getState().applyEvent(deathEvent!);
    const resolvedState = useAnimationStore.getState().resolvedState;
    if (resolvedState) {
      useGameStore.getState().setGameState(resolvedState, { gameplayAlreadyRecorded: true });
    }
    const finalStats = useGameStore.getState().gameStats;
    await recordGameplayCommit({
      slotId,
      turn: 8,
      phase: 'TRANSITION',
      kind: 'SAVE_BOUNDARY',
      payload: { gameStats: finalStats },
      commitId: 'ledger-checkpoint',
      boundary: {
        turn: 8,
        phase: 'TRANSITION',
        gamePhase: 'ENEMY_TURN',
        stateToken: 'ledger-checkpoint',
        lastCommittedEventSequence: 0,
        state: { gameStats: finalStats },
        snapshotRole: 'checkpoint',
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: true,
      },
    });
    const savedCheckpoint = await getTraceCheckpoint(slotId);
    await saveSlot({
      id: slotId,
      name: 'ledger checkpoint',
      state: { ...makeState({ turn: 8 }), gameStats: finalStats },
      checkpoint: savedCheckpoint,
    });

    const exported = JSON.parse(await (await buildTraceExport(slotId, 'full'))!.blob.text()) as {
      rows: unknown[];
      gameplay: {
        ledgerSummary: {
          perTurn: Array<Record<string, unknown>>;
          legacyGameStats: {
            boundaryDelta: Record<string, number> | null;
            eventDeltas: Record<string, number> | null;
          };
        };
      };
    };
    expect(exported.rows).toHaveLength(0);
    expect(exported.gameplay.ledgerSummary.perTurn[0]).toMatchObject({
      playerInitiatedAttackCount: 1,
      creditedPlayerKills: 1,
    });
    expect(exported.gameplay.ledgerSummary.legacyGameStats.boundaryDelta?.unitsKilled).toBe(1);
    expect(exported.gameplay.ledgerSummary.legacyGameStats.eventDeltas?.unitsKilled).toBe(1);
  });

  it('records counterattack and splash damage with their actual sources', async () => {
    const slotId = 'slot_counter_splash_attribution';
    const attacker = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 7);
    attacker.tags.push(UnitTag.SPLASH);
    const defender = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 6);
    defender.stats.maxHp = 100;
    defender.stats.currentHp = 100;
    const splashTarget = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 3, 6);
    splashTarget.stats.maxHp = 100;
    splashTarget.stats.currentHp = 100;
    const buildings = [
      makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
      makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
    ];
    useAnimationStore.getState().clear();
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({ units: [attacker, defender, splashTarget], buildings, turn: 8 }));

    useGameStore.getState().attackUnit(attacker.id, defender.id);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    const damage = ledger.damage as Record<string, unknown>[];
    expect(damage).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: expect.objectContaining({ id: attacker.id }),
        target: expect.objectContaining({ id: defender.id }),
        mechanism: 'direct',
        actualHpDeltaKnown: true,
      }),
      expect.objectContaining({
        source: expect.objectContaining({ id: attacker.id }),
        target: expect.objectContaining({ id: splashTarget.id }),
        mechanism: 'splash',
        actualHpDeltaKnown: true,
      }),
      expect.objectContaining({
        source: expect.objectContaining({ id: defender.id }),
        target: expect.objectContaining({ id: attacker.id }),
        mechanism: 'counter',
        actualHpDeltaKnown: true,
      }),
    ]));
  });

  it('does not count an unconfirmed unit removal as a combat kill', async () => {
    const slotId = 'slot_unknown_unit_removal';
    const unit = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 6);
    const state = makeState({ units: [unit] });
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(state);
    const removedState = {
      ...state,
      units: {},
      grid: state.grid.map((row) => row.map((tile) =>
        tile.unitId === unit.id ? { ...tile, unitId: null } : tile)),
    };

    useGameStore.getState().setGameState(removedState);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    expect(ledger.exits).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: unit.id,
        cause: 'unknown',
        exitKind: 'unknown-exit',
        creditedSource: null,
        credited: false,
      }),
    ]));
  });

  it('records one successful spell cast with cost and excludes a failed cast', async () => {
    const slotId = 'slot_canonical_spell';
    const mage = makeUnit(UnitType.CRYSTAL_MAGE, Faction.PLAYER, 4, 7);
    const target = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 5, 7);
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState({
      ...makeState({
        units: [mage, target],
        buildings: [
          makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
          makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
        ],
        turn: 9,
      }),
      unlockedSpells: ['STONE_SKIN'],
      arcaneCrystals: MAGE.SPELL_CAST_CRYSTAL_COST,
      pendingSpellCast: { mageId: mage.id, spellId: 'STONE_SKIN' },
    });

    useGameStore.getState().castSpell({ x: target.position.x, y: target.position.y });

    const successfulRun = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    let actions = successfulRun.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER')
      .flatMap((event) => event.payload.action ? [event.payload.action as Record<string, unknown>] : []);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      actionKind: 'CAST_SPELL',
      spellId: 'STONE_SKIN',
      playerInitiated: true,
      cost: MAGE.SPELL_CAST_CRYSTAL_COST,
    });

    useGameStore.setState({
      pendingSpellCast: { mageId: mage.id, spellId: 'STONE_SKIN' },
      arcaneCrystals: MAGE.SPELL_CAST_CRYSTAL_COST,
      unlockedSpells: ['STONE_SKIN'],
    });
    useGameStore.getState().castSpell({ x: 0, y: 0 });
    const failedRun = await readRun(slotId);
    actions = failedRun.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER')
      .flatMap((event) => event.payload.action ? [event.payload.action as Record<string, unknown>] : []);
    expect(actions).toHaveLength(1);
  });

  it('records a spell cost separately from multiple crystal rewards committed by the spell', async () => {
    const slotId = 'slot_spell_crystal_transactions';
    const mage = makeUnit(UnitType.CRYSTAL_MAGE, Faction.PLAYER, 4, 8);
    const chamber = makeBuilding(BuildingType.CRYSTAL_CHAMBER, Faction.PLAYER, 4, 7);
    const demons = [
      makeUnit(UnitType.EMBER_DEMON, Faction.ENEMY, 3, 7),
      makeUnit(UnitType.EMBER_DEMON, Faction.ENEMY, 5, 7),
    ];
    for (const demon of demons) demon.stats.currentHp = 1;
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState({
      ...makeState({
        units: [mage, ...demons],
        buildings: [
          chamber,
          makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
          makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
        ],
      }),
      unlockedSpells: ['CRYSTAL_LIGHTNING'],
      arcaneCrystals: MAGE.SPELL_CAST_CRYSTAL_COST,
      pendingSpellCast: { mageId: mage.id, spellId: 'CRYSTAL_LIGHTNING' },
    });

    useGameStore.getState().castSpell({ x: chamber.position.x, y: chamber.position.y });

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledgers = run.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER');
    expect(ledgers).toHaveLength(1);
    const ledger = ledgers[0].payload;
    const transactions = ledger.resourceTransactions as Record<string, unknown>[];
    expect(transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        resource: 'CRYSTALS',
        amount: -MAGE.SPELL_CAST_CRYSTAL_COST,
        source: 'SPELL_CAST',
        entityId: mage.id,
      }),
      ...demons.map((demon) => expect.objectContaining({
        resource: 'CRYSTALS',
        amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
        source: 'EMBER_DEMON_KILL',
        entityId: demon.id,
      })),
    ]));
    expect(transactions.filter((transaction) => transaction.source === 'SPELL_CAST')).toHaveLength(1);
    expect(transactions.filter((transaction) => transaction.source === 'EMBER_DEMON_KILL')).toHaveLength(2);
    expect((ledger.action as Record<string, unknown>).cost).toBe(MAGE.SPELL_CAST_CRYSTAL_COST);
    expect(ledger.resourceStockDelta).toMatchObject({
      CRYSTALS: 2 * MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD - MAGE.SPELL_CAST_CRYSTAL_COST,
    });
  });

  it('records debug resource grants and both gross legs of a market trade', async () => {
    const slotId = 'slot_resource_transactions';
    const trader = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 7);
    const market = makeBuilding(BuildingType.MARKET, Faction.PLAYER, 4, 7, {
      marketOffersInitialized: true,
      marketResourceSlots: [{
        give: { currency: 'IRON', amount: 3 },
        gain: { currency: 'WOOD', amount: 2 },
      }],
      marketSpecialistSlots: [],
    });
    const state = makeState({ units: [trader], buildings: [market] });
    state.resources = { iron: 10, wood: 1 };
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(state);

    useGameStore.getState().debugAddResources();
    useGameStore.getState().openMarket(trader.id, market.id);
    useGameStore.getState().buyMarketOffer(market.id, 0);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      const ledgerEvents = currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .filter((event) => event.kind === 'GAMEPLAY_LEDGER');
      expect(ledgerEvents.length).toBeGreaterThanOrEqual(2);
      return currentRun;
    });
    const transactions = run.gameplaySegments.flatMap((segment) => segment.events)
      .filter((event) => event.kind === 'GAMEPLAY_LEDGER')
      .flatMap((event) => event.payload.resourceTransactions as Record<string, unknown>[]);

    expect(transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource: 'IRON', amount: 10, source: 'DEBUG' }),
      expect.objectContaining({ resource: 'WOOD', amount: 10, source: 'DEBUG' }),
      expect.objectContaining({ resource: 'IRON', amount: -3, source: 'MARKET', entityId: market.id }),
      expect.objectContaining({ resource: 'WOOD', amount: 2, source: 'MARKET', entityId: market.id }),
    ]));
    const marketTransactions = transactions.filter((entry) => entry.source === 'MARKET');
    expect(marketTransactions).toHaveLength(2);
    expect(marketTransactions.every((entry) => typeof entry.actionId === 'string')).toBe(true);

    const exported = JSON.parse(await (await buildTraceExport(slotId, 'full'))!.blob.text()) as {
      rows: unknown[];
      gameplay: {
        ledgerSummary: {
          resourceLedger: {
            schemaVersion: number;
            transactions: Array<Record<string, unknown>>;
            commitDiscrepancies: unknown[];
          };
        };
      };
    };
    expect(exported.rows).toHaveLength(0);
    expect(exported.gameplay.ledgerSummary.resourceLedger.schemaVersion).toBe(RESOURCE_LEDGER_SCHEMA_VERSION);
    expect(exported.gameplay.ledgerSummary.resourceLedger.transactions).toHaveLength(4);
    expect(exported.gameplay.ledgerSummary.resourceLedger.commitDiscrepancies).toHaveLength(0);
  });

  it('records shield absorption separately from actual HP loss', async () => {
    const slotId = 'slot_canonical_shield';
    const attacker = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 7);
    const shielded = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 6, { arcaneShieldHp: 1000 });
    const buildings = [
      makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
      makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
    ];
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({ units: [attacker, shielded], buildings, turn: 10 }));
    useGameStore.getState().attackUnit(attacker.id, shielded.id);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    const shieldHit = (ledger.damage as Record<string, unknown>[]).find((entry) =>
      (entry.target as Record<string, unknown>).id === shielded.id,
    );
    expect(shieldHit).toMatchObject({ hpLost: 0, actualHpDeltaKnown: true });
    expect(shieldHit!.shieldAbsorbed).toBeGreaterThan(0);
  });

  it('records a neutralized watchtower as a distinct building exit', async () => {
    const slotId = 'slot_watchtower_neutralized';
    const attacker = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 7);
    const watchtower = makeBuilding(BuildingType.WATCHTOWER, Faction.ENEMY, 4, 6, { hp: 1 });
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({
      units: [attacker],
      buildings: [
        watchtower,
        makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
        makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
      ],
      turn: 13,
    }));

    useGameStore.getState().attackBuilding(attacker.id, watchtower.id);

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    expect((ledger.buildingExits as Record<string, unknown>[]).find((exit) => exit.id === watchtower.id))
      .toMatchObject({ cause: 'neutralization', exitKind: 'neutralization' });
  });

  it('records an Explode sacrifice as an exit without fabricated damage', async () => {
    const slotId = 'slot_explode_sacrifice';
    const mage = makeUnit(UnitType.EMBER_CULTIST, Faction.PLAYER, 4, 7);
    const sacrifice = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 6);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 5, 6, {
      stats: { ...UNIT_DEFINITIONS[UnitType.LAVA_GRUNT], currentHp: 1 },
    } as Partial<Unit>);
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState({
      ...makeState({
        units: [mage, sacrifice, enemy],
        buildings: [
          makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
          makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
        ],
        turn: 11,
      }),
      unlockedSpells: ['EXPLODE'],
      arcaneCrystals: MAGE.SPELL_CAST_CRYSTAL_COST,
      pendingSpellCast: { mageId: mage.id, spellId: 'EXPLODE' },
    });

    useGameStore.getState().castSpell({ ...sacrifice.position });
    expect(useGameStore.getState().units[sacrifice.id]).toBeUndefined();

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      return currentRun;
    });
    const ledger = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER')!.payload;
    expect((ledger.exits as Record<string, unknown>[]).find((exit) => exit.id === sacrifice.id))
      .toMatchObject({ cause: 'sacrifice', exitKind: 'death', credited: false });
    expect((ledger.damage as Record<string, unknown>[]).some((entry) =>
      (entry.target as Record<string, unknown>).id === sacrifice.id,
    )).toBe(false);
    expect((ledger.damage as Record<string, unknown>[]).find((entry) =>
      (entry.target as Record<string, unknown>).id === enemy.id,
    )).toMatchObject({ hpLost: 1, mechanism: 'spell' });
  });

  it('keeps enemy-phase damage and deaths on the turn where the enemy resolution began', async () => {
    const slotId = 'slot_enemy_lifecycle';
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 5, {
      stats: { ...UNIT_DEFINITIONS[UnitType.SPEARMAN], currentHp: 1 },
    } as Partial<Unit>);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    useDevOptionsStore.setState({ recordAiTrace: true });
    useMenuStore.setState({ activeSaveId: slotId });
    useGameStore.setState(makeState({
      units: [player, enemy],
      buildings: [
        makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10),
        makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1),
      ],
      turn: 12,
    }));

    useGameStore.getState().endPlayerTurn();

    const run = await vi.waitFor(async () => {
      const currentRun = await readRun(slotId);
      expect(currentRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER' && event.phase === 'ENEMY')).toBe(true);
      return currentRun;
    });
    const enemyLedgerEvent = run.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'GAMEPLAY_LEDGER' && event.phase === 'ENEMY')!;
    expect(enemyLedgerEvent.id).toContain(':12:');
    expect((enemyLedgerEvent.payload.exits as Record<string, unknown>[]).find((exit) => exit.id === player.id))
      .toMatchObject({ exitKind: 'death', cause: 'combat' });
    expect((enemyLedgerEvent.payload.damage as Record<string, unknown>[]).some((entry) =>
      (entry.target as Record<string, unknown>).id === player.id,
    )).toBe(true);
  });

  it('pins ACTION_TABLE to the EnemyActionType order', () => {
    expect(ACTION_TABLE.slice(0, 26)).toEqual([...ENEMY_ACTION_TYPES]);
  });

  it('returns trace null with tracking off and leaves STORE_TRACE empty', async () => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    const stronghold = makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10);
    const result = runEnemyTurn(makeState({ units: [enemy], buildings: [stronghold] }));
    expect(result.trace).toBeNull();
    expect(await countTraceRecords()).toBe(0);
  });

  it('records one row per executed action and uses slot 1 then 2 for a unit that acts twice', () => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4, {
      stats: { ...UNIT_DEFINITIONS[UnitType.LAVA_GRUNT], currentHp: UNIT_DEFINITIONS[UnitType.LAVA_GRUNT].maxHp },
    } as Partial<Unit>);
    enemy.stats.moveRange = 1;
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 6);
    const result = runEnemyTurn(makeState({ units: [enemy, player] }), { trace: true, slotId: 'slot_slots' });
    expect(result.trace).not.toBeNull();
    const rows = getTraceRows(result.trace!);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row[1])).toEqual([1, 2]);
  });

  it('writes full-width rows and fixed-width ctx arrays', () => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    const stronghold = makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 10);
    const result = runEnemyTurn(makeState({ units: [enemy], buildings: [stronghold] }), { trace: true, slotId: 'slot_shape' });
    const rows = getTraceRows(result.trace!);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toHaveLength(AI_ROW_COLUMNS.length);
      expect(row[24]).toHaveLength(8);
    }
  });

  it('captures the required movement stop reasons', () => {
    const col = 4;
    const blockers = {
      [`${col - 1},5`]: { terrainType: TileType.CANYON },
      [`${col + 1},5`]: { terrainType: TileType.CANYON },
    } satisfies Record<string, Partial<Tile>>;

    const noPathEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, 4);
    const noPathState = makeState({
      units: [noPathEnemy],
      buildings: [makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, col, 12)],
      tileOverrides: {
        [`${col - 1},3`]: { terrainType: TileType.CANYON },
        [`${col},3`]: { terrainType: TileType.CANYON },
        [`${col + 1},3`]: { terrainType: TileType.CANYON },
        [`${col - 1},4`]: { terrainType: TileType.CANYON },
        [`${col + 1},4`]: { terrainType: TileType.CANYON },
        [`${col - 1},5`]: { terrainType: TileType.CANYON },
        [`${col},5`]: { terrainType: TileType.CANYON },
        [`${col + 1},5`]: { terrainType: TileType.CANYON },
      },
    });
    const noPath = runEnemyTurn(noPathState, { trace: true, slotId: 'slot_no_path' }).trace!.rows[0][18];
    expect(noPath).toBe(getStopCode('NO_PATH'));

    const blockedEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, 4);
    blockedEnemy.stats.attackRange = 0;
    const blockedPlayer = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, col, 5);
    const blocked = runEnemyTurn(makeState({
      units: [blockedEnemy, blockedPlayer],
      tileOverrides: blockers,
    }), { trace: true, slotId: 'slot_blocked' }).trace!.rows[0][18];
    expect(blocked).toBe(getStopCode('BLOCKED_UNIT'));

    const rangeEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, 4);
    rangeEnemy.stats.moveRange = 1;
    const ranged = runEnemyTurn(makeState({
      units: [rangeEnemy],
      buildings: [makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, col, 12)],
      tileOverrides: blockers,
    }), { trace: true, slotId: 'slot_range' }).trace!.rows[0][18];
    expect(ranged).toBe(getStopCode('RANGE'));

    const lockoutRow = Array.from({ length: MAP.GRID_HEIGHT - 1 }, (_, y) => y).find((y) => getZoneForRow(y) > getZoneForRow(y + 1) && getZoneForRow(y + 1) > 0) ?? 10;
    const lockoutEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, lockoutRow);
    const lockoutZone = getZoneForRow(lockoutRow + 1);
    const zoneLocked = runEnemyTurn(makeState({
      units: [lockoutEnemy],
      buildings: [makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, col, lockoutRow + 8)],
      tileOverrides: blockers,
      zoneLockoutUntilTurn: { [lockoutZone]: 999 },
    }), { trace: true, slotId: 'slot_lockout' }).trace!.rows[0][18];
    expect(zoneLocked).toBe(getStopCode('ZONE_LOCKOUT'));

    const slideEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, 28);
    slideEnemy.stats.moveRange = 1;
    const slid = runEnemyTurn(makeState({
      units: [slideEnemy],
      buildings: [makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, col, 70)],
      tileOverrides: {
        [`${col - 1},29`]: { terrainType: TileType.CANYON },
        [`${col + 1},29`]: { terrainType: TileType.CANYON },
        [`${col},29`]: { status: TileStatus.FROZEN },
      },
    }), { trace: true, slotId: 'slot_slide' }).trace!.rows[0][18];
    expect(slid).toBe(getStopCode('SLID'));

    const alreadyThereEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, col, 4);
    alreadyThereEnemy.stats.moveRange = 0;
    const alreadyThere = runEnemyTurn(makeState({ units: [alreadyThereEnemy] }), { trace: true, slotId: 'slot_already' }).trace!.rows[0][18];
    expect(alreadyThere).toBe(getStopCode('ALREADY_THERE'));
  });

  it('records the terrain string for entered tiles including bridge crossings', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    enemy.stats.moveRange = 2;
    const stronghold = makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 8);
    const bridge = makeBuilding(BuildingType.BRIDGE, null, 4, 5, { bridgeOrientation: 'NS' });
    const result = runEnemyTurn(makeState({
      units: [enemy],
      buildings: [stronghold, bridge],
      tileOverrides: {
        ['4,5']: { terrainType: TileType.CANYON },
        ['4,6']: { status: TileStatus.BURNING },
        ['3,5']: { terrainType: TileType.CANYON },
        ['5,5']: { terrainType: TileType.CANYON },
        ['3,6']: { terrainType: TileType.CANYON },
        ['5,6']: { terrainType: TileType.CANYON },
      },
    }), { trace: true, slotId: 'slot_terrain' });
    expect(result.trace!.rows[0][20]).toBe('BPb');
    randomSpy.mockRestore();
  });

  it('records cave monster pseudo-actions with null scores', () => {
    const mountain = { x: 4, y: 10 };
    const monster = makeUnit(UnitType.CAVE_MONSTER, Faction.ENEMY, mountain.x, mountain.y - 1);
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, mountain.x, mountain.y);
    const result = runEnemyTurn(makeState({
      units: [monster, player],
      activeCaveEncounters: [{ mountainTileId: `${mountain.x},${mountain.y}`, monsterId: monster.id }],
      tileOverrides: { [`${mountain.x},${mountain.y}`]: { terrainType: TileType.MOUNTAIN, hasCaveMonster: true } },
    }), { trace: true, slotId: 'slot_cave' });
    const row = result.trace!.rows[0];
    expect(ACTION_TABLE[row[3]]).toMatch(/^CM_/);
    expect(row[4]).toBeNull();
    expect(row[5]).toBeNull();
  });

  it('persists appended turns and reads them back in order after reopening', async () => {
    const slotId = 'slot_persist';
    await appendChunk(slotId, makeChunk(slotId, 3, [3, 1, 0, 0, 5, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotId, makeChunk(slotId, 1, [1, 1, 1, 0, 4, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotId, makeChunk(slotId, 2, [2, 1, 2, 0, 6, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    (await openSaveDb()).close();
    const { chunks } = await readRun(slotId);
    expect(chunks.map((chunk) => chunk.turn)).toEqual([1, 2, 3]);
  });

  it('keeps unit indices stable across a simulated restart seeded from meta', async () => {
    const slotId = 'slot_seed';
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 6);
    const first = runEnemyTurn(makeState({ units: [enemy, player] }), { trace: true, slotId });
    await appendChunk(slotId, first.trace!);
    const meta = await readMeta(slotId);
    expect(meta).not.toBeNull();

    const persistedEnemy = { ...enemy, position: { x: 4, y: 5 } };
    const persistedPlayer = { ...player, position: { x: 4, y: 6 } };
    const freshEnemy = makeUnit(UnitType.LAVA_ARCHER, Faction.ENEMY, 6, 4);
    const second = runEnemyTurn(makeState({ units: [persistedEnemy, persistedPlayer, freshEnemy] }), {
      trace: true,
      slotId,
      unitIndexSeed: {
        nextUnitIndex: meta!.nextUnitIndex,
        nextBuildingIndex: meta!.nextBuildingIndex,
        unitIds: meta!.unitIds,
        buildingIds: meta!.buildingIds,
        buildingTypes: meta!.buildingTypes,
      },
    });
    const secondRows = second.trace!.rows;
    expect(secondRows.some((row) => row[2] === meta!.unitIds[enemy.id])).toBe(true);
    expect(secondRows.some((row) => row[2] >= meta!.nextUnitIndex)).toBe(true);
  });

  it('preserves canonical identity when an indexed unit dies the next turn after reload', async () => {
    const slotId = 'slot_death_after_reload';
    const unit = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4, { level: 2 });
    const firstCollector = new AiTraceCollector(12, slotId);
    firstCollector.registerUnit(unit);
    const firstChunk = firstCollector.finish(makeChunk(slotId, 12, [
      12, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], unit.id).summary);
    await appendChunk(slotId, firstChunk);
    const persisted = await readMeta(slotId);
    expect(persisted?.knownUnitRows['0']?.[2]).toBe(UnitType.LAVA_GRUNT);

    const resumedCollector = new AiTraceCollector(13, slotId, {
      nextUnitIndex: persisted!.nextUnitIndex,
      nextBuildingIndex: persisted!.nextBuildingIndex,
      unitIds: persisted!.unitIds,
      buildingIds: persisted!.buildingIds,
      knownUnitRows: persisted!.knownUnitRows,
      unitRegistry: persisted!.unitRegistry,
      buildingTypes: persisted!.buildingTypes,
    });
    resumedCollector.markDeath(unit.id, 'KILLED');
    const deathChunk = resumedCollector.finish(makeChunk(slotId, 13, [
      13, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], unit.id).summary);
    await appendChunk(slotId, deathChunk);

    expect(deathChunk.rows).toHaveLength(0);
    expect(deathChunk.units).toEqual([
      [0, unit.id, UnitType.LAVA_GRUNT, 12, null, 4, 4, 13, 'KILLED', 2],
    ]);
  });

  it('records a complete identity when a new unit dies before acting or being indexed', () => {
    const slotId = 'slot_unindexed_death';
    const unit = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 6, 8, { level: 3 });
    const collector = new AiTraceCollector(21, slotId);
    collector.markDeath(unit.id, 'KILLED', unit);
    const chunk = collector.finish(makeChunk(slotId, 21, [
      21, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], unit.id).summary);
    expect(chunk.rows).toHaveLength(0);
    expect(chunk.units[0]).toEqual([0, unit.id, UnitType.SPEARMAN, 21, null, 6, 8, 21, 'KILLED', 3]);
    expect(chunk.unitRegistry?.[0]).toMatchObject({
      id: unit.id,
      type: UnitType.SPEARMAN,
      faction: Faction.PLAYER,
      exitCause: 'KILLED',
      exitKind: 'death',
    });
  });

  it('separates first observation from a confirmed recruitment turn', () => {
    const slotId = 'slot_late_first_observation';
    const guard = makeUnit(UnitType.GUARD, Faction.PLAYER, 7, 9, { recruitedOnTurn: 1 });
    const collector = new AiTraceCollector(33, slotId);
    collector.registerUnit(guard);
    const chunk = collector.finish(makeChunk(slotId, 33, [
      33, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], guard.id).summary);

    expect(chunk.unitRegistry?.[0]).toMatchObject({
      id: guard.id,
      firstObservedTurn: 33,
      spawnTurn: 1,
      faction: Faction.PLAYER,
    });
  });

  it('registers a living non-acting unit in the traced run roster', () => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    const untouched = makeUnit(UnitType.CRYSTAL_KHYRON, Faction.PLAYER, 8, 12);
    const result = runEnemyTurn(makeState({ units: [enemy, untouched] }), {
      trace: true,
      slotId: 'slot_surviving_khyron',
    });
    const identity = result.trace?.unitRegistry?.find((entry) => entry.id === untouched.id);

    expect(identity).toMatchObject({
      type: UnitType.CRYSTAL_KHYRON,
      faction: Faction.PLAYER,
      exitTurn: null,
    });
    expect(result.trace?.rows.some((row) => row[2] === identity?.uIdx)).toBe(false);
  });

  it('deleteTurnsAfter removes later chunks and leaves earlier ones', async () => {
    const slotId = 'slot_trim';
    await appendChunk(slotId, makeChunk(slotId, 1, [1, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotId, makeChunk(slotId, 2, [2, 1, 1, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotId, makeChunk(slotId, 3, [3, 1, 2, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await deleteTurnsAfter(slotId, 1);
    const { chunks } = await readRun(slotId);
    expect(chunks.map((chunk) => chunk.turn)).toEqual([1]);
  });

  it('unseals a terminal run when rollback removes its terminal boundary', async () => {
    const slotId = 'slot_rollback_terminal_trace';
    await saveSlot({ id: slotId, name: 'Rollback terminal', state: makeState({ turn: 1 }) });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'SAVE_BOUNDARY',
      payload: {},
      commitId: 'player-checkpoint',
      boundary: {
        turn: 1,
        phase: 'PLAYER',
        gamePhase: GamePhase.PLAYER_TURN,
        stateToken: 'player-checkpoint',
        lastCommittedEventSequence: 0,
        state: { units: [], buildings: [] },
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    await recordGameplayCommit({
      slotId,
      turn: 2,
      phase: 'TRANSITION',
      kind: 'TERMINAL',
      payload: { cause: 'ENEMY' },
      commitId: 'terminal-event',
      boundary: {
        turn: 2,
        phase: 'TRANSITION',
        gamePhase: GamePhase.GAME_OVER,
        stateToken: 'terminal-checkpoint',
        lastCommittedEventSequence: 1,
        state: { units: [], buildings: [] },
        terminalCause: 'ENEMY',
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    await sealRun(slotId, 'DEFEAT', 2);

    await deleteTurnsAfter(slotId, 1, { lastCommittedEventSequence: 1 });

    expect((await readMeta(slotId))?.sealed).toBe(false);
    expect(await listSealedRuns()).not.toContainEqual(expect.objectContaining({ slotId }));
  });

  it('rollback removes future death and maximum-level metadata without changing the unit index', async () => {
    const slotId = 'slot_identity_rollback';
    const unit = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 3, 3, { level: 2 });
    const firstCollector = new AiTraceCollector(1, slotId);
    firstCollector.registerUnit(unit);
    await appendChunk(slotId, firstCollector.finish(makeChunk(slotId, 1, [
      1, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], unit.id).summary));
    const persisted = await readMeta(slotId);
    const futureUnit = { ...unit, level: 5 };
    const futureCollector = new AiTraceCollector(2, slotId, {
      nextUnitIndex: persisted!.nextUnitIndex,
      nextBuildingIndex: persisted!.nextBuildingIndex,
      unitIds: persisted!.unitIds,
      buildingIds: persisted!.buildingIds,
      knownUnitRows: persisted!.knownUnitRows,
      unitRegistry: persisted!.unitRegistry,
      buildingTypes: persisted!.buildingTypes,
    });
    futureCollector.unitIndex(futureUnit);
    futureCollector.markDeath(unit.id, 'KILLED');
    await appendChunk(slotId, futureCollector.finish(makeChunk(slotId, 2, [
      2, 1, 0, 0, null, null, [], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ], unit.id).summary));

    await deleteTurnsAfter(slotId, 1);
    const rolledBackMeta = await readMeta(slotId);
    expect(rolledBackMeta?.unitIds[unit.id]).toBe(0);
    expect(rolledBackMeta?.knownUnitRows['0']?.[7]).toBe(-1);
    expect(rolledBackMeta?.knownUnitRows['0']?.[9]).toBe(2);
    expect(rolledBackMeta?.unitRegistry[unit.id]?.exitTurn).toBeNull();
    expect(rolledBackMeta?.unitRegistry[unit.id]?.maxLevel).toBe(2);
  });

  it('deleteSlot on an unsealed trace clears trace chunks and the meta record', async () => {
    const slotId = 'slot_delete';
    await appendChunk(slotId, makeChunk(slotId, 1, [1, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await deleteSlot(slotId);
    const { meta, chunks } = await readRun(slotId);
    expect(meta).toBeNull();
    expect(chunks).toHaveLength(0);
  });

  it('sealRun stores archive fields and is idempotent', async () => {
    const slotId = 'slot_sealed';
    const state = makeState({ turn: 12 });
    await saveSlot({ id: slotId, name: 'Archive Run', state });
    await appendChunk(slotId, makeChunk(slotId, 12, [12, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    await sealRun(slotId, 'VICTORY', 12);
    const firstSeal = await readMeta(slotId);
    vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
    await sealRun(slotId, 'DEFEAT', 99);
    const meta = await readMeta(slotId);
    expect(meta).not.toBeNull();
    expect(meta).toMatchObject({
      sealed: true,
      outcome: 'VICTORY',
      endTurn: 12,
      sealedAt: firstSeal?.sealedAt,
      slotName: 'Archive Run',
    });
  });

  it('deleteSlot on a sealed trace removes the save and keeps every trace record', async () => {
    const slotId = 'slot_keep_sealed';
    const state = makeState({ turn: 4 });
    await saveSlot({ id: slotId, name: 'Finished Run', state });
    await appendChunk(slotId, makeChunk(slotId, 3, [3, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotId, makeChunk(slotId, 4, [4, 1, 1, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await sealRun(slotId, 'DEFEAT', 4);
    await deleteSlot(slotId);
    const { meta, chunks } = await readRun(slotId);
    expect(await getSlotMeta(slotId)).toBeNull();
    expect(meta?.sealed).toBe(true);
    expect(chunks.map((chunk) => chunk.turn)).toEqual([3, 4]);
  });

  it('sets STOPPED_QUOTA on write failure and does not throw into the caller', async () => {
    const spy = vi.spyOn(saveSystem, 'openSaveDb').mockRejectedValue(new DOMException('quota', 'QuotaExceededError'));
    await expect(appendChunk('slot_quota', makeChunk('slot_quota', 1, [1, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]))).resolves.toBeUndefined();
    await expect(recordGameplayCommit({
      slotId: 'slot_quota',
      turn: 1,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { committed: true },
    })).resolves.toBeUndefined();
    expect(getTraceStatus()).toBe('STOPPED_QUOTA');
    spy.mockRestore();
  });

  it('exports unavailable coverage after a failed write within an otherwise recorded period', async () => {
    const slotId = 'slot_unavailable_interval';
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { turn: 1 },
      commitId: 'turn-1',
    });
    await recordGameplayCommit({
      slotId,
      turn: 3,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { turn: 3 },
      commitId: 'turn-3',
    });
    const openSpy = vi.spyOn(saveSystem, 'openSaveDb').mockRejectedValue(
      new DOMException('quota', 'QuotaExceededError'),
    );
    await recordGameplayCommit({
      slotId,
      turn: 2,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { turn: 2 },
      commitId: 'turn-2',
    });
    openSpy.mockRestore();

    const result = await buildTraceExport(slotId, 'full');
    const json = JSON.parse(await result!.blob.text()) as {
      meta: { traceWriteStatus: string };
      gameplay: { coverageIntervals: Array<{ turn: number; player: string }> };
    };
    expect(json.meta.traceWriteStatus).toBe('STOPPED_QUOTA');
    expect(json.gameplay.coverageIntervals.find((entry) => entry.turn === 2)?.player).toBe('unavailable');
  });

  it('isolates gameplay streams by slot and marks disabled coverage explicitly', async () => {
    await recordGameplayCommit({
      slotId: 'slot_enabled',
      turn: 1,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { action: 'move' },
      commitId: 'same-local-id',
    });
    await recordGameplayCommit({
      slotId: 'slot_disabled',
      turn: 1,
      phase: 'PLAYER',
      kind: 'RECORDING_STATUS',
      payload: { enabled: false },
      commitId: 'same-local-id',
      enabled: false,
      coverage: 'disabled',
      coverageReason: 'Recording disabled for this period.',
    });

    const enabled = await readRun('slot_enabled');
    const disabled = await readRun('slot_disabled');
    expect(enabled.gameplaySegments[0].events).toHaveLength(1);
    expect(enabled.gameplaySegments[0].coverage.player).toBe('partial');
    expect(disabled.gameplaySegments[0].coverage.enabled).toBe(false);
    expect(disabled.gameplaySegments[0].coverage.player).toBe('disabled');
    expect(disabled.gameplaySegments[0].coverage.reasons).toContain('Recording disabled for this period.');
  });

  it('distinguishes a continuously observed completed phase from a partial phase', async () => {
    await recordGameplayCommit({
      slotId: 'slot_complete_coverage',
      turn: 1,
      phase: 'ENEMY',
      kind: 'TURN_BOUNDARY',
      payload: { boundary: 'ENEMY_START' },
      commitId: 'enemy-start',
      completePhases: ['PLAYER'],
    });
    await recordGameplayCommit({
      slotId: 'slot_partial_coverage',
      turn: 1,
      phase: 'ENEMY',
      kind: 'TURN_BOUNDARY',
      payload: { boundary: 'ENEMY_START' },
      commitId: 'enemy-start-partial',
      coverageReason: 'Recording enabled at this point, earlier turns may be missing.',
      completePhases: ['PLAYER'],
    });

    expect((await readRun('slot_complete_coverage')).gameplaySegments[0].coverage.player).toBe('complete');
    expect((await readRun('slot_partial_coverage')).gameplaySegments[0].coverage.player).toBe('partial');
  });

  it('quantifies gameplay storage for a 175-turn mobile-sized action stream', async () => {
    const slotId = 'slot_gameplay_mobile_sized';
    const turns = 175;
    const actionsPerTurn = 20;
    for (let turn = 1; turn <= turns; turn += 1) {
      for (let action = 0; action < actionsPerTurn; action += 1) {
        await recordGameplayCommit({
          slotId,
          turn,
          phase: 'PLAYER',
          kind: 'STATE_PATCH',
          payload: {
            changes: {
              [`unit-${action}`]: {
                position: { x: action % MAP.GRID_WIDTH, y: turn % MAP.GRID_HEIGHT },
                hp: 10 - (action % 4),
              },
            },
          },
          commitId: `${turn}-${action}`,
        });
      }
    }

    const { meta, gameplaySegments } = await readRun(slotId);
    const serializedBytes = gameplaySegments.reduce(
      (sum, segment) => sum + new TextEncoder().encode(JSON.stringify(segment)).byteLength,
      0,
    );
    expect(meta?.gameplayEventCount).toBe(turns * actionsPerTurn);
    expect(meta?.gameplayByteEstimate).toBe(serializedBytes);
    expect(meta?.gameplayByteEstimate).toBeLessThan(AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES);
  });

  it('caps detailed gameplay bytes without dropping a boundary or hiding the coverage gap', async () => {
    const slotId = 'slot_gameplay_capped';
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'TRANSITION',
      kind: 'SAVE_BOUNDARY',
      payload: { details: 'x'.repeat(AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES) },
      commitId: 'over-cap-boundary',
      boundary: {
        turn: 1,
        phase: 'TRANSITION',
        gamePhase: GamePhase.PLAYER_TURN,
        stateToken: 'boundary-kept-after-cap',
        lastCommittedEventSequence: 0,
        state: { units: [], buildings: [] },
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });

    const { meta, gameplaySegments } = await readRun(slotId);
    expect(gameplaySegments[0].events).toHaveLength(0);
    expect(gameplaySegments[0].boundaries).toHaveLength(1);
    expect(gameplaySegments[0].coverage.transition).toBe('capped');
    expect(meta?.gameplayCapped).toBe(true);
    expect(meta?.gameplayCapBytes).toBe(AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES);
    expect(getTraceStatus()).toBe('CAPPED');
  });

  it('snapshots commit payloads before asynchronous writes can retain caller references', async () => {
    const payload = { target: 'unit-before' };
    const pending = recordGameplayCommit({
      slotId: 'slot_payload_snapshot',
      turn: 1,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload,
      commitId: 'snapshot-payload',
    });
    payload.target = 'unit-after';
    await pending;

    const { gameplaySegments } = await readRun('slot_payload_snapshot');
    expect(gameplaySegments[0].events[0].payload).toEqual({ target: 'unit-before' });
  });

  it('uses the exact saved boundary when multiple capped checkpoints share one event sequence', async () => {
    const slotId = 'slot_capped_same_sequence';
    const originalCap = AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES;
    (AI_TRACE as { MAX_GAMEPLAY_EVENT_BYTES: number }).MAX_GAMEPLAY_EVENT_BYTES = 1;
    try {
      for (const checkpointId of ['cap-1', 'cap-2', 'cap-3']) {
        await recordGameplayCommit({
          slotId,
          turn: 8,
          phase: 'PLAYER',
          kind: 'SAVE_BOUNDARY',
          payload: { reason: checkpointId },
          commitId: checkpointId,
          boundary: {
            turn: 8,
            phase: 'PLAYER',
            gamePhase: GamePhase.PLAYER_TURN,
            stateToken: checkpointId,
            lastCommittedEventSequence: 0,
            state: { checkpointId },
            terminalCause: null,
            includesPlayerPhase: true,
            pendingTransition: false,
          },
        });
      }

      await deleteTurnsAfter(slotId, 8, {
        checkpointId: 'cap-2',
        lastCommittedEventSequence: 0,
      });
      const { gameplaySegments } = await readRun(slotId);
      expect(gameplaySegments[0].boundaries.map((boundary) => boundary.stateToken)).toEqual(['cap-1', 'cap-2']);
    } finally {
      (AI_TRACE as { MAX_GAMEPLAY_EVENT_BYTES: number }).MAX_GAMEPLAY_EVENT_BYTES = originalCap;
    }
  });

  it('correlates a T176 player checkpoint with a preceding T175 AI summary', async () => {
    const slotId = 'slot_gameplay_checkpoint';
    const t175 = makeState({ turn: 175 });
    await saveSlot({ id: slotId, name: 'checkpoint', state: t175 });
    const aiChunk = makeChunk(slotId, 175, [
      175, 1, 0, 0, 1, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ]);
    await appendChunk(slotId, aiChunk);
    const t176Boundary = {
      turn: 176,
      phase: 'PLAYER' as const,
      gamePhase: GamePhase.PLAYER_TURN,
      stateToken: 'checkpoint-t176',
      lastCommittedEventSequence: 0,
      state: { units: [], buildings: [], resources: {} },
      terminalCause: null,
      includesPlayerPhase: true,
      pendingTransition: false,
    };
    await recordGameplayCommit({
      slotId,
      turn: 176,
      phase: 'PLAYER',
      kind: 'SAVE_BOUNDARY',
      payload: { savedState: true },
      commitId: t176Boundary.stateToken,
      boundary: t176Boundary,
    });
    const checkpoint = await getTraceCheckpoint(slotId);
    const savedT176 = makeState({ turn: 176 });
    await saveSlot({ id: slotId, name: 'checkpoint', state: savedT176, checkpoint: checkpoint ?? undefined });

    expect((await readRun(slotId)).chunks.map((chunk) => chunk.turn)).toEqual([175]);
    expect(await getSlotCheckpoint(slotId)).toMatchObject({
      runId: checkpoint?.runId,
      turn: 176,
      phase: GamePhase.PLAYER_TURN,
      lastCommittedEventSequence: checkpoint?.lastCommittedEventSequence,
      includesPlayerPhase: true,
      pendingTransition: false,
      verified: true,
    });
  });

  it('persists terminal enemy cause and a terminal player action without an AI chunk', async () => {
    const slotId = 'slot_terminal_player';
    await saveSlot({ id: slotId, name: 'terminal', state: makeState({ turn: 34 }) });
    const boundary = {
      turn: 34,
      phase: 'TRANSITION' as const,
      gamePhase: GamePhase.GAME_OVER,
      stateToken: 'terminal-enemy-boundary',
      lastCommittedEventSequence: 0,
      state: { units: [], buildings: [] },
      terminalCause: 'ENEMY',
      runCompleted: true,
      runOutcome: 'DEFEAT' as const,
      includesPlayerPhase: true,
      pendingTransition: false,
    };
    await recordGameplayCommit({
      slotId,
      turn: 34,
      phase: 'PLAYER',
      kind: 'COMMITTED_EVENTS',
      payload: { events: [{ type: 'PLAYER_ATTACK', attackerId: 'player', defenderId: 'last-stronghold' }] },
      commitId: 'terminal-action',
      boundary,
    });
    const { meta, chunks, gameplaySegments } = await readRun(slotId);
    expect(meta?.firstTurn).toBe(-1);
    expect(chunks).toHaveLength(0);
    expect(gameplaySegments[0].events[0]).toMatchObject({
      phase: 'PLAYER',
      kind: 'COMMITTED_EVENTS',
      sequence: 1,
    });
    expect(gameplaySegments[0].boundaries[0]).toMatchObject({
      turn: 34,
      gamePhase: GamePhase.GAME_OVER,
      terminalCause: 'ENEMY',
      runCompleted: true,
      runOutcome: 'DEFEAT',
      includesPlayerPhase: true,
      pendingTransition: false,
      lastCommittedEventSequence: 1,
    });
    expect(await getTraceCheckpoint(slotId)).toMatchObject({
      runCompleted: true,
      runOutcome: 'DEFEAT',
      terminalCause: 'ENEMY',
    });
  });

  it('deduplicates repeated commits and rewinds only events after the same-turn checkpoint', async () => {
    const slotId = 'slot_gameplay_rollback';
    await saveSlot({ id: slotId, name: 'rollback', state: makeState({ turn: 34 }) });
    const write = (commitId: string, stateToken: string) => recordGameplayCommit({
      slotId,
      turn: 34,
      phase: 'PLAYER',
      kind: 'STATE_PATCH',
      payload: { action: commitId },
      commitId,
      boundary: {
        turn: 34,
        phase: 'PLAYER',
        gamePhase: GamePhase.PLAYER_TURN,
        stateToken,
        lastCommittedEventSequence: 0,
        state: { action: commitId },
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    await write('action-1', 'checkpoint-1');
    await write('action-1', 'checkpoint-1');
    await write('action-2', 'checkpoint-2');
    await deleteTurnsAfter(slotId, 34, { lastCommittedEventSequence: 1 });
    let timeline = await readRun(slotId);
    expect(timeline.gameplaySegments[0].events.map((event) => event.commitId)).toEqual(['action-1']);
    await write('replayed-action-2', 'replay-checkpoint');
    timeline = await readRun(slotId);
    expect(timeline.gameplaySegments[0].events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(timeline.gameplaySegments[0].events.map((event) => event.commitId)).toEqual([
      'action-1',
      'replayed-action-2',
    ]);
    expect(timeline.meta?.gameplayEventCount).toBe(2);
    expect(timeline.meta?.gameplayRewindHistory).toEqual([
      { turn: 34, removedAiChunks: 0, removedGameplayEvents: 1, removedBoundaries: 1 },
    ]);
  });

  it('keeps gameplay events independently available beyond the AI-row cap across 175 turns', async () => {
    const slotId = 'slot_gameplay_175';
    await saveSlot({ id: slotId, name: 'long run', state: makeState({ turn: 1 }) });
    for (let turn = 1; turn <= 175; turn += 1) {
      await recordGameplayCommit({
        slotId,
        turn,
        phase: turn === 175 ? 'PLAYER' : 'TRANSITION',
        kind: 'STATE_PATCH',
        payload: { turn },
        commitId: `turn-${turn}`,
      });
    }
    const aiChunk = makeChunk(slotId, 1, [
      1, 1, 0, 0, 1, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ]);
    aiChunk.rows = Array.from({ length: AI_TRACE.MAX_ROWS }, () => [...aiChunk.rows[0]] as AiRow);
    await appendChunk(slotId, aiChunk);
    const oversizedAiChunk = makeChunk(slotId, 2, [
      2, 1, 1, 0, 1, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0,
      [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null,
    ]);
    await appendChunk(slotId, oversizedAiChunk);
    await recordGameplayCommit({
      slotId,
      turn: 175,
      phase: 'TRANSITION',
      kind: 'FINAL_TRANSITION',
      payload: { afterAiRowCap: true },
      commitId: 'after-ai-cap',
    });

    const { meta, chunks, gameplaySegments } = await readRun(slotId);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].rows).toHaveLength(AI_TRACE.MAX_ROWS);
    expect(meta?.capped).toBe(true);
    expect(gameplaySegments.reduce((sum, segment) => sum + segment.events.length, 0)).toBe(176);
    expect(meta?.gameplayByteEstimate).toBeGreaterThan(0);
    expect(meta?.firstGameplayTurn).toBe(1);
    expect(meta?.lastGameplayTurn).toBe(175);
  });

  it('caps recording at MAX_ROWS without losing stored rows', async () => {
    const originalMaxRows = AI_TRACE.MAX_ROWS;
    (AI_TRACE as { MAX_ROWS: number }).MAX_ROWS = 1;
    try {
      const slotId = 'slot_cap';
      await appendChunk(slotId, makeChunk(slotId, 1, [1, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
      await appendChunk(slotId, makeChunk(slotId, 2, [2, 1, 1, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
      const { meta, chunks } = await readRun(slotId);
      expect(meta?.capped).toBe(true);
      expect(chunks.map((chunk) => chunk.turn)).toEqual([1]);
      expect(getTraceStatus()).toBe('CAPPED');
    } finally {
      (AI_TRACE as { MAX_ROWS: number }).MAX_ROWS = originalMaxRows;
    }
  });

  it('listSealedRuns returns newest first and excludes unsealed runs', async () => {
    const slotA = 'slot_archive_a';
    const slotB = 'slot_archive_b';
    const slotC = 'slot_archive_c';
    await saveSlot({ id: slotA, name: 'Run A', state: makeState({ turn: 2 }) });
    await saveSlot({ id: slotB, name: 'Run B', state: makeState({ turn: 3 }) });
    await saveSlot({ id: slotC, name: 'Run C', state: makeState({ turn: 4 }) });
    await appendChunk(slotA, makeChunk(slotA, 2, [2, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotB, makeChunk(slotB, 3, [3, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await appendChunk(slotC, makeChunk(slotC, 4, [4, 1, 0, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000);
    await sealRun(slotA, 'DEFEAT', 2);
    nowSpy.mockReturnValueOnce(3000);
    await sealRun(slotB, 'VICTORY', 3);
    const sealed = await listSealedRuns();
    expect(sealed.map((meta) => meta.slotId)).toEqual([slotB, slotA]);
    expect(sealed.some((meta) => meta.slotId === slotC)).toBe(false);
  });

  it('pruneSealedRuns keeps the newest archived runs and drops the oldest chunks', async () => {
    const originalCap = AI_TRACE.MAX_ARCHIVED_RUNS;
    (AI_TRACE as { MAX_ARCHIVED_RUNS: number }).MAX_ARCHIVED_RUNS = 2;
    try {
      const slots = ['slot_prune_1', 'slot_prune_2', 'slot_prune_3'] as const;
      for (const [index, slotId] of slots.entries()) {
        await saveSlot({ id: slotId, name: `Run ${index + 1}`, state: makeState({ turn: index + 1 }) });
        await appendChunk(slotId, makeChunk(slotId, index + 1, [index + 1, 1, index, 0, 1, null, [0], 0, 0, 0, 0, 10, 0, -1, -1, -1, -1, 0, -1, 0, '', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
      }
      const nowSpy = vi.spyOn(Date, 'now');
      nowSpy.mockReturnValueOnce(1000);
      await sealRun(slots[0], 'DEFEAT', 1);
      nowSpy.mockReturnValueOnce(2000);
      await sealRun(slots[1], 'DEFEAT', 2);
      nowSpy.mockReturnValueOnce(3000);
      await sealRun(slots[2], 'VICTORY', 3);
      await pruneSealedRuns();
      const sealed = await listSealedRuns();
      expect(sealed.map((meta) => meta.slotId)).toEqual([slots[2], slots[1]]);
      expect((await readRun(slots[0])).chunks).toHaveLength(0);
      expect((await readRun(slots[1])).chunks).toHaveLength(1);
      expect((await readRun(slots[2])).chunks).toHaveLength(1);
    } finally {
      (AI_TRACE as { MAX_ARCHIVED_RUNS: number }).MAX_ARCHIVED_RUNS = originalCap;
    }
  });

  it('buildTraceExport works after a sealed run save slot has been deleted', async () => {
    const slotId = 'slot_export_after_delete';
    await saveSlot({ id: slotId, name: 'Sealed Export Run', state: makeState({ turn: 9 }) });
    await appendChunk(slotId, makeChunk(slotId, 9, [9, 1, 0, 0, 4, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    await sealRun(slotId, 'VICTORY', 9);
    await deleteSlot(slotId);
    const result = await buildTraceExport(slotId, 'full');
    expect(result).not.toBeNull();
    expect(result!.filename).toContain('Sealed Export Run');
  });

  it('seals finished runs on endPlayerTurn and discardFinishedGame preserves the trace', async () => {
    const slotId = 'slot_finished_trace';
    await saveSlot({ id: slotId, name: 'Finished Trace', state: makeState({ turn: 7 }) });
    await appendChunk(slotId, makeChunk(slotId, 7, [7, 1, 0, 0, 4, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    useDevOptionsStore.setState({ showAiScores: false, showRecruitingScores: false, recordAiTrace: true });
    useMenuStore.setState({ screen: 'GAME', panel: 'ROOT', navDir: 'forward', activeSaveId: slotId });
    useGameStore.setState({
      ...makeState({ turn: 7 }),
      phase: GamePhase.PLAYER_TURN,
      buildings: {},
    });
    useGameStore.getState().endPlayerTurn();
    await vi.waitFor(async () => {
      expect((await readMeta(slotId))?.sealed).toBe(true);
    });
    expect((await readMeta(slotId))?.outcome).toBe('DEFEAT');
    await useGameStore.getState().discardFinishedGame();
    expect(await getSlotMeta(slotId)).toBeNull();
    expect((await readMeta(slotId))?.sealed).toBe(true);
    expect(await buildTraceExport(slotId, 'full')).not.toBeNull();
  });

  it('builds byte-identical trace exports for repeated requests of the same run and mode', async () => {
    const slotId = 'slot_same_export';
    await saveSlot({ id: slotId, name: 'Same Export', state: makeState({ turn: 5 }) });
    await appendChunk(slotId, makeChunk(slotId, 5, [5, 1, 0, 0, 4, null, [0], 0, 0, 1, 1, 10, 0, -1, -1, -1, -1, 1, 0, 1, 'P', 0, 0, 0, [0, 0, 0, 0, 0, -1, 0, -1], -1, null, null]));
    const first = await buildTraceExport(slotId, 'flaggedOnly');
    const second = await buildTraceExport(slotId, 'flaggedOnly');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(await first!.blob.text()).toBe(await second!.blob.text());
  });

  it('persists devOptionsStore and tolerates corrupt localStorage entries', async () => {
    const first = await import('../devOptionsStore');
    expect(first.useDevOptionsStore.getState().recordAiTrace).toBe(true);
    first.useDevOptionsStore.getState().setShowAiScores(true);
    first.useDevOptionsStore.getState().setShowRecruitingScores(true);
    first.useDevOptionsStore.getState().setRecordAiTrace(false);

    vi.resetModules();
    const second = await import('../devOptionsStore');
    expect(second.useDevOptionsStore.getState().showAiScores).toBe(true);
    expect(second.useDevOptionsStore.getState().showRecruitingScores).toBe(true);
    expect(second.useDevOptionsStore.getState().recordAiTrace).toBe(false);

    localStorage.setItem('volcanae_dev_options', JSON.stringify({
      showAiScores: false,
      showRecruitingScores: false,
      recordAiTrace: false,
    }));
    vi.resetModules();
    const migratedLegacyOptOut = await import('../devOptionsStore');
    expect(migratedLegacyOptOut.useDevOptionsStore.getState().recordAiTrace).toBe(false);

    localStorage.setItem('volcanae_dev_options', '{bad json');
    vi.resetModules();
    const third = await import('../devOptionsStore');
    expect(third.useDevOptionsStore.getState().recordAiTrace).toBe(true);
    expect(third.useDevOptionsStore.getState().showAiScores).toBe(false);
  });

  it('records recording-off and re-enabled boundaries without deleting earlier trace data', async () => {
    const slotId = 'slot_recording_toggle_lifecycle';
    await saveSlot({ id: slotId, name: 'Toggle lifecycle', state: makeState({ turn: 4 }) });
    useMenuStore.setState({ screen: 'GAME', panel: 'ROOT', navDir: 'forward', activeSaveId: slotId });
    useGameStore.setState({ ...makeState({ turn: 4 }), phase: GamePhase.PLAYER_TURN });
    useDevOptionsStore.setState({ recordAiTrace: true });

    useDevOptionsStore.getState().setRecordAiTrace(false);
    await flushTraceWrites(slotId);
    const afterDisable = await readRun(slotId);
    expect(afterDisable.gameplaySegments.flatMap((segment) => segment.events)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'RECORDING_STATUS',
          payload: expect.objectContaining({ enabled: false }),
        }),
      ]),
    );
    expect(afterDisable.gameplaySegments.at(-1)?.coverage.enabled).toBe(false);

    useDevOptionsStore.getState().setRecordAiTrace(true);
    await flushTraceWrites(slotId);
    const afterEnable = await readRun(slotId);
    expect(afterEnable.gameplaySegments.flatMap((segment) => segment.events)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'RECORDING_STATUS',
          payload: expect.objectContaining({ enabled: true, recordingBaseline: true }),
        }),
      ]),
    );
    expect(afterEnable.gameplaySegments).toHaveLength(1);
    expect(afterEnable.gameplaySegments[0].events).toHaveLength(2);
    expect(afterEnable.gameplaySegments[0].coverage.enabled).toBe(true);
  });

  it('creates a correlated initial checkpoint and explicit disabled coverage for a new run', async () => {
    useDevOptionsStore.setState({ showAiScores: false, showRecruitingScores: false, recordAiTrace: false });
    useMenuStore.setState({ screen: 'MENU', panel: 'ROOT', navDir: 'forward', activeSaveId: null });
    await useGameStore.getState().newGameInSlot('Telemetry baseline', Difficulty.STANDARD);

    const slotId = useMenuStore.getState().activeSaveId;
    expect(slotId).toBeTruthy();
    const checkpoint = await getSlotCheckpoint(slotId!);
    const { meta, gameplaySegments } = await readRun(slotId!);

    expect(checkpoint).toMatchObject({
      runId: meta?.runId,
      turn: 1,
      phase: GamePhase.PLAYER_TURN,
      verified: true,
      includesPlayerPhase: true,
      pendingTransition: false,
      runCompleted: false,
      runOutcome: null,
    });
    expect(gameplaySegments[0].coverage.enabled).toBe(false);
    expect(gameplaySegments[0].coverage.player).toBe('disabled');
    expect((gameplaySegments[0].boundaries[0].state.units as unknown[]).length).toBeGreaterThan(0);
    expect(await buildTraceExport(slotId!, 'full')).not.toBeNull();
  });

  it('keeps GameState identical with tracing on and off', () => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 4, 4);
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 4, 6);
    const state = makeState({ units: [enemy, player] });
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.25);
    const withoutTrace = runEnemyTurn(state).finalState;
    randomSpy.mockReturnValue(0.25);
    const withTrace = runEnemyTurn(state, { trace: true, slotId: 'slot_neutral' }).finalState;
    expect(withTrace).toEqual(withoutTrace);
    randomSpy.mockRestore();
  });

  it('records a live multi-turn campaign without changing player actions or enemy simulation', async () => {
    const slotId = 'slot_live_multiturn';
    const seededState = (): GameState => {
      const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 8, 7, { id: 'live-player' });
      const mage = makeUnit(UnitType.CRYSTAL_MAGE, Faction.PLAYER, 4, 8, { id: 'live-mage' });
      const weakEnemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 8, 6, { id: 'live-weak-enemy' });
      weakEnemy.stats.currentHp = 1;
      const enemy = makeUnit(UnitType.LAVA_GRUNT, Faction.ENEMY, 8, 4, { id: 'live-enemy' });
      const demons = [
        makeUnit(UnitType.EMBER_DEMON, Faction.ENEMY, 3, 7, { id: 'live-demon-a' }),
        makeUnit(UnitType.EMBER_DEMON, Faction.ENEMY, 5, 7, { id: 'live-demon-b' }),
      ];
      demons.forEach((unit) => { unit.stats.currentHp = 1; });
      const barracks = makeBuilding(BuildingType.BARRACKS, Faction.PLAYER, 2, 2, { id: 'live-barracks' });
      const farm = makeBuilding(BuildingType.FARM, Faction.PLAYER, 4, 2, {
        id: 'live-farm',
        populationCount: 10,
      });
      const state = makeState({
        units: [player, mage, weakEnemy, enemy, ...demons],
        buildings: [
          barracks,
          farm,
          makeBuilding(BuildingType.CRYSTAL_CHAMBER, Faction.PLAYER, 4, 7, { id: 'live-chamber' }),
          makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 4, 12, { id: 'live-player-stronghold' }),
          makeBuilding(BuildingType.STRONGHOLD, Faction.ENEMY, 4, 1, { id: 'live-enemy-stronghold' }),
        ],
        turn: 1,
      });
      state.resources = { iron: 100, wood: 100 };
      state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST;
      state.unlockedSpells = ['CRYSTAL_LIGHTNING'];
      state.spawnFreezeUntilTurn = 100;
      state.turnsUntilLavaAdvance = 10;
      return state;
    };
    const outcomeSnapshots: Array<{
      phase: GamePhase;
      turn: number;
      units: GameState['units'];
      buildings: GameState['buildings'];
      grid: GameState['grid'];
      resources: GameState['resources'];
      crystals: number;
      gameStats: GameState['gameStats'];
      ember: number;
      lavaFrontRow: number;
      turnsUntilLavaAdvance: number;
      gameOverCause: GameState['gameOverCause'];
    }> = [];
    const recruitmentCost = getUnitRecruitCost(seededState(), UnitType.SPEARMAN)!;
    let randomState = 0x51f15e;
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      return randomState / 0x1_0000_0000;
    });

    const snapshot = () => {
      const state = useGameStore.getState();
      outcomeSnapshots.push({
        phase: state.phase,
        turn: state.turn,
        units: state.units,
        buildings: state.buildings,
        grid: state.grid,
        resources: state.resources,
        crystals: state.arcaneCrystals,
        gameStats: state.gameStats,
        ember: state.ember,
        lavaFrontRow: state.lavaFrontRow,
        turnsUntilLavaAdvance: state.turnsUntilLavaAdvance,
        gameOverCause: state.gameOverCause,
      });
    };
    const normalizeGeneratedRecruitmentId = (value: unknown): unknown => {
      const replace = (item: unknown, inheritedId: string | undefined = undefined): unknown => {
        const recruitId = item && typeof item === 'object' && 'units' in item
          ? Object.keys((item as { units: Record<string, unknown> }).units)
            .find((entityId) => entityId.startsWith('unit_recruited_')) ?? inheritedId
          : inheritedId;
        if (item === recruitId && recruitId) return '<generated-recruit-id>';
        if (Array.isArray(item)) return item.map((child) => replace(child, recruitId));
        if (item && typeof item === 'object') {
          return Object.fromEntries(Object.entries(item).map(([key, child]) => [
            key === recruitId && recruitId ? '<generated-recruit-id>' : key,
            replace(child, recruitId),
          ]));
        }
        return item;
      };
      return replace(value);
    };
    const applyCommittedAnimationState = () => {
      const resolved = useAnimationStore.getState().resolvedState;
      if (resolved) {
        useGameStore.getState().setGameState(resolved, {
          deferAutosave: true,
          gameplayAlreadyRecorded: true,
        });
      }
      useAnimationStore.getState().clear();
    };
    const executeScenario = async (recordingEnabled: boolean) => {
      useAnimationStore.getState().clear();
      useDevOptionsStore.setState({ recordAiTrace: recordingEnabled });
      useMenuStore.setState({ activeSaveId: slotId });
      const initialState = seededState();
      useGameStore.setState(initialState);
      await saveSlot({ id: slotId, name: 'Live telemetry scenario', state: initialState });
      useGameStore.getState().saveGame();
      await vi.waitFor(async () => {
        expect(await getSlotCheckpoint(slotId)).toMatchObject({
          turn: 1,
          phase: GamePhase.PLAYER_TURN,
          verified: true,
        });
      });
      const initialCheckpoint = await getSlotCheckpoint(slotId);

      useGameStore.getState().recruitUnit('live-barracks', UnitType.SPEARMAN);
      snapshot();

      useGameStore.getState().attackUnit('live-player', 'live-weak-enemy');
      applyCommittedAnimationState();
      expect(useGameStore.getState().phase).toBe(GamePhase.PLAYER_TURN);
      snapshot();

      useGameStore.setState({
        pendingSpellCast: { mageId: 'live-mage', spellId: 'CRYSTAL_LIGHTNING' },
      });
      useGameStore.getState().castSpell({ x: 4, y: 7 });
      applyCommittedAnimationState();
      snapshot();

      for (let turn = 0; turn < 2; turn += 1) {
        useGameStore.getState().endPlayerTurn();
        applyCommittedAnimationState();
        snapshot();
      }
      const finalState = useGameStore.getState();
      const finalOutcome = {
        phase: finalState.phase,
        turn: finalState.turn,
        units: finalState.units,
        buildings: finalState.buildings,
        grid: finalState.grid,
        resources: finalState.resources,
        crystals: finalState.arcaneCrystals,
        gameStats: finalState.gameStats,
        ember: finalState.ember,
        lavaFrontRow: finalState.lavaFrontRow,
        turnsUntilLavaAdvance: finalState.turnsUntilLavaAdvance,
        gameOverCause: finalState.gameOverCause,
      };
      const completedRandomState = randomState;
      await flushTraceWrites(slotId);
      const run = await readRun(slotId);
      return {
        initialCheckpoint,
        finalOutcome,
        completedRandomState,
        run,
      };
    };

    let recorded: Awaited<ReturnType<typeof executeScenario>>;
    try {
      recorded = await executeScenario(true);
      const liveExport = await buildTraceExport(slotId, 'full');
      expect(liveExport).not.toBeNull();
      const exported = JSON.parse(await liveExport!.blob.text()) as {
        rows: unknown[][];
        gameplay: {
          events: Array<{ kind: string; payload: Record<string, unknown> }>;
          boundaries: Array<Record<string, unknown>>;
          ledgerSummary: { perTurn: Array<Record<string, unknown>> };
        };
        validation: { overallStatus: string };
      };
      const liveEvents = recorded.run.gameplaySegments.flatMap((segment) => segment.events);
      const ledgers = liveEvents.filter((event) => event.kind === 'GAMEPLAY_LEDGER');
      expect(ledgers.length).toBeGreaterThanOrEqual(3);
      expect(ledgers.flatMap((event) => event.payload.acquisitions as Record<string, unknown>[]))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ id: expect.any(String), type: UnitType.SPEARMAN, acquisitionKind: 'PAID_RECRUITMENT' }),
        ]));
      expect(ledgers.flatMap((event) => event.payload.damage as Record<string, unknown>[]))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({
            source: expect.objectContaining({ id: 'live-player' }),
            target: expect.objectContaining({ id: 'live-weak-enemy' }),
            mechanism: 'direct',
            actualHpDeltaKnown: true,
          }),
        ]));
      expect(ledgers.flatMap((event) => event.payload.action ? [event.payload.action as Record<string, unknown>] : []))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ actionKind: 'CAST_SPELL', spellId: 'CRYSTAL_LIGHTNING' }),
        ]));
      expect(ledgers.flatMap((event) => event.payload.resourceTransactions as Record<string, unknown>[]))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ resource: 'IRON', source: 'RECRUITMENT', amount: -recruitmentCost.iron }),
          expect.objectContaining({ resource: 'WOOD', source: 'RECRUITMENT', amount: -recruitmentCost.wood }),
          expect.objectContaining({ resource: 'CRYSTALS', source: 'SPELL_CAST', amount: -MAGE.SPELL_CAST_CRYSTAL_COST }),
          expect.objectContaining({ resource: 'CRYSTALS', source: 'EMBER_DEMON_KILL', amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD }),
        ]));
      expect(ledgers.flatMap((event) => event.payload.resourceTransactions as Record<string, unknown>[])
        .filter((transaction) => transaction.source === 'EMBER_DEMON_KILL')).toHaveLength(2);
      expect(recorded.run.chunks.flatMap((chunk) => chunk.rows).length).toBeGreaterThan(0);
      expect(exported.rows.length).toBeGreaterThan(0);
      expect(exported.gameplay.events.some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      expect(exported.gameplay.boundaries.some((boundary) => boundary.checkpointKind === 'PRE_ENEMY')).toBe(true);
      expect(exported.gameplay.boundaries.some((boundary) => boundary.checkpointKind === 'TURN_CLOSING')).toBe(true);
      expect(exported.gameplay.ledgerSummary.perTurn.length).toBeGreaterThan(0);
      expect(exported.validation.overallStatus, JSON.stringify(exported.validation)).not.toBe('mismatch');

      const recordedFinalState = recorded.finalOutcome;
      const recordedFinalRandomState = recorded.completedRandomState;
      const initialState = seededState();
      await saveSlot({
        id: slotId,
        name: 'Live telemetry scenario',
        state: initialState,
        checkpoint: recorded.initialCheckpoint,
      });
      await useGameStore.getState().loadIntoGame(slotId);
      await flushTraceWrites(slotId);
      expect(useGameStore.getState().turn).toBe(1);
      const afterRollback = await readRun(slotId);
      expect(afterRollback.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.turn > 1 && event.kind === 'GAMEPLAY_LEDGER')).toBe(false);
      expect(afterRollback.chunks.every((chunk) => chunk.turn <= 1)).toBe(true);

      randomState = 0x51f15e;
      useDevOptionsStore.setState({ recordAiTrace: false });
      useMenuStore.setState({ activeSaveId: `${slotId}_unrecorded` });
      const unrecordedState = seededState();
      useGameStore.setState(unrecordedState);
      useAnimationStore.getState().clear();
      const unrecordedSnapshotsStart = outcomeSnapshots.length;
      useGameStore.getState().recruitUnit('live-barracks', UnitType.SPEARMAN);
      snapshot();
      useGameStore.getState().attackUnit('live-player', 'live-weak-enemy');
      applyCommittedAnimationState();
      snapshot();
      useGameStore.setState({ pendingSpellCast: { mageId: 'live-mage', spellId: 'CRYSTAL_LIGHTNING' } });
      useGameStore.getState().castSpell({ x: 4, y: 7 });
      applyCommittedAnimationState();
      snapshot();
      for (let turn = 0; turn < 2; turn += 1) {
        useGameStore.getState().endPlayerTurn();
        applyCommittedAnimationState();
        snapshot();
      }
      const unrecordedFinalState = outcomeSnapshots.slice(unrecordedSnapshotsStart);
      expect(normalizeGeneratedRecruitmentId(unrecordedFinalState))
        .toEqual(normalizeGeneratedRecruitmentId(outcomeSnapshots.slice(0, unrecordedSnapshotsStart)));
      expect(normalizeGeneratedRecruitmentId(unrecordedFinalState.at(-1)))
        .toEqual(normalizeGeneratedRecruitmentId(recordedFinalState));
      expect(randomState).toBe(recordedFinalRandomState);
    } finally {
      randomSpy.mockRestore();
      useAnimationStore.getState().clear();
    }
  });

  it('summarizes threatened enemy buildings with def 0 when nearby units do not respond', () => {
    const enemyBuilding = makeBuilding(BuildingType.WATCHTOWER, Faction.ENEMY, 6, 10, {
      combatStats: { attack: 5, defense: 5, attackRange: 2, maxHp: 50 },
      hp: 50,
      maxHp: 50,
    } as Partial<Building>);
    const idleEnemy = makeUnit(UnitType.CAVE_MONSTER, Faction.ENEMY, 6, 8);
    const player = makeUnit(UnitType.SPEARMAN, Faction.PLAYER, 6, 11);
    const result = runEnemyTurn(makeState({
      units: [idleEnemy, player],
      activeCaveEncounters: [{ mountainTileId: '6,6', monsterId: idleEnemy.id }],
      buildings: [enemyBuilding, makeBuilding(BuildingType.STRONGHOLD, Faction.PLAYER, 2, 20)],
      tileOverrides: {
        ['6,6']: { terrainType: TileType.MOUNTAIN, hasCaveMonster: true },
        ['5,7']: { terrainType: TileType.CANYON },
        ['6,7']: { terrainType: TileType.CANYON },
        ['7,7']: { terrainType: TileType.CANYON },
        ['5,8']: { terrainType: TileType.CANYON },
        ['7,8']: { terrainType: TileType.CANYON },
        ['5,9']: { terrainType: TileType.CANYON },
        ['6,9']: { terrainType: TileType.CANYON },
        ['7,9']: { terrainType: TileType.CANYON },
      },
    }), { trace: true, slotId: 'slot_threat' });
    expect(result.trace!.summary.threats).toHaveLength(1);
    expect(result.trace!.summary.threats[0]).toMatchObject({ b: enemyBuilding.id, def: 0 });
  });
});
