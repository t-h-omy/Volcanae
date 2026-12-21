import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { ABILITIES, RESOURCES, SPECIALIST_DEFINITIONS, TECH_TREE } from '../gameConfig';
import {
  collectResources,
  computeResourceIncome,
  computeResourceIncomeBreakdown,
  getLumberMillAffectedWoodcutterCount,
  getLumberMillEffectiveRadius,
  getWoodcutterLumberMillBonusCount,
} from '../resourceSystem';
import { BuildingType, DestroyBehavior, Faction, TileType } from '../types';
import type { Building, GameState, GameStats, Specialist } from '../types';

let id = 0;

function makeBuilding(
  type: BuildingType,
  faction: Faction | null,
  x: number,
  y: number,
  overrides: Partial<Building> = {},
): Building {
  return {
    id: `lumber-test-${++id}`,
    type,
    faction,
    position: { x, y },
    hp: 100,
    maxHp: 100,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: 2,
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
    destroyBehavior: DestroyBehavior.RUIN,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    ...overrides,
  };
}

function makeState(buildings: Building[], specialistId?: string, dormant = false): GameState {
  const buildingMap = Object.fromEntries(buildings.map((building) => [building.id, building]));
  const specialists: Record<string, Specialist> = {};
  const globalSpecialistStorage: string[] = [];
  if (specialistId) {
    const definition = SPECIALIST_DEFINITIONS[specialistId];
    specialists[specialistId] = {
      id: specialistId,
      effects: definition.effects as Specialist['effects'],
      assignedBuildingId: null,
      upkeepIron: definition.upkeepIron,
      upkeepWood: definition.upkeepWood,
      dormant,
    };
    globalSpecialistStorage.push(specialistId);
  }
  const gameStats: GameStats = {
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
  return {
    units: {},
    buildings: buildingMap,
    grid: [[{
      position: { x: 0, y: 0 },
      isRevealed: true,
      buildingId: null,
      unitId: null,
      isLava: false,
      isLavaPreview: false,
      isRuin: false,
      isStrongholdRuin: false,
      terrainType: TileType.PLAINS,
      status: null,
    }]],
    techFlags: [],
    gameStats,
    turn: 1,
    arcaneCrystals: 0,
    pendingBrandmarkTransforms: [],
    activeCaveEncounters: [],
    specialists,
    globalSpecialistStorage,
    resources: { gold: 0, iron: 0, wood: 0, food: 0 },
    lavaFrontRow: 100,
    turnsUntilLavaAdvance: 5,
    selectedUnitId: null,
    selectedBuildingId: null,
    selectedTilePos: null,
    pendingHealerId: null,
    ember: 0,
    emberLevelSources: { turns: 0, emberlingSacrifices: 0, other: 0 },
    zonesUnlocked: [0],
    techNodes: Object.fromEntries(TECH_TREE.map((node) => [node.id, { id: node.id, unlocked: false }])),
    unlockedBuildings: [],
    unlockedUnits: [],
    unlockedSpells: [],
    enemyUnitsSpawnedLastTurn: 0,
    difficulty: 'NORMAL',
    zoneLockoutUntilTurn: {},
    spawnFreezeUntilTurn: 0,
    lavaFreezeUntilTurn: 0,
    gameOverCause: null,
    specialistSlotCap: 2,
    fortifiedGarrisonActive: false,
    pendingSpellCast: null,
    pendingTransposeFirstUnitId: null,
    portals: {},
    phase: 'PLAYER_TURN',
  } as unknown as GameState;
}

describe('Lumber Mill production', () => {
  it('adds one wood bonus per active in-range mill to each active Woodcutter', () => {
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const millA = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 8);
    const millB = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 12, 10);
    const state = makeState([woodcutter, millA, millB]);
    const transactions: NonNullable<Parameters<typeof collectResources>[2]> = [];

    expect(getWoodcutterLumberMillBonusCount(state, woodcutter)).toBe(2);
    const collected = produce(state, (draft) => {
      collectResources(draft, undefined, transactions);
    });
    const expectedWood = RESOURCES.WOODCUTTER_WOOD_PER_TURN
      + RESOURCES.LUMBER_MILL_WOOD_BONUS * 2;
    expect(collected.resources.wood).toBe(expectedWood);
    expect(computeResourceIncome(state).woodPerTurn).toBe(expectedWood);

    const ledgerBonus = transactions.find((transaction) => transaction.source === 'LUMBER_MILL_BONUS');
    expect(ledgerBonus).toMatchObject({
      resource: 'WOOD',
      amount: RESOURCES.LUMBER_MILL_WOOD_BONUS * 2,
      entityId: woodcutter.id,
      entityKind: 'building',
    });
    const breakdown = computeResourceIncomeBreakdown(state);
    const millBonus = breakdown.find((entry) => entry.label.key === 'breakdown.lumberMillBonus');
    expect(millBonus?.wood).toBe(RESOURCES.LUMBER_MILL_WOOD_BONUS * 2);
  });

  it('uses the edge-circle boundary and specialist range, without changing each mill bonus', () => {
    const radius = RESOURCES.LUMBER_MILL_RADIUS;
    const extendedRadius = radius + ABILITIES.LUMBER_MILL_RADIUS_BONUS;
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const edgeMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + radius, 10);
    const baseRangeState = makeState([woodcutter, edgeMill]);
    expect(getWoodcutterLumberMillBonusCount(baseRangeState, woodcutter)).toBe(1);
    expect(getLumberMillAffectedWoodcutterCount(baseRangeState, edgeMill)).toBe(1);

    const extendedMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + extendedRadius, 10);
    const extendedState = makeState([woodcutter, extendedMill], 'spec_27');
    expect(getLumberMillEffectiveRadius(extendedState)).toBe(extendedRadius);
    expect(getWoodcutterLumberMillBonusCount(extendedState, woodcutter)).toBe(1);
    const collected = produce(extendedState, (draft) => { collectResources(draft); });
    expect(collected.resources.wood).toBe(
      RESOURCES.WOODCUTTER_WOOD_PER_TURN + RESOURCES.LUMBER_MILL_WOOD_BONUS,
    );

    const beyondRange = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + extendedRadius + 1, 10);
    expect(getWoodcutterLumberMillBonusCount(makeState([woodcutter, beyondRange], 'spec_27'), woodcutter)).toBe(0);
    expect(getWoodcutterLumberMillBonusCount(
      makeState([woodcutter, extendedMill], 'spec_27', true),
      woodcutter,
    )).toBe(0);
  });

  it('keeps specialist effects independent and excludes inactive or non-player pairs', () => {
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const farMill = makeBuilding(
      BuildingType.LUMBER_MILL,
      Faction.PLAYER,
      10 + RESOURCES.LUMBER_MILL_RADIUS + ABILITIES.KILN_RADIUS_BONUS,
      10,
    );
    expect(getWoodcutterLumberMillBonusCount(
      makeState([woodcutter, farMill], 'spec_07'),
      woodcutter,
    )).toBe(0);

    const enemyMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.ENEMY, 10, 9);
    const disabledMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 8, { isDisabledForTurns: 1 });
    const disabledWoodcutter = makeBuilding(
      BuildingType.WOODCUTTER,
      Faction.PLAYER,
      10,
      10,
      { isDisabledForTurns: 1 },
    );
    const noEligiblePairs = makeState([woodcutter, enemyMill, disabledMill, disabledWoodcutter]);
    expect(getWoodcutterLumberMillBonusCount(noEligiblePairs, woodcutter)).toBe(0);
    expect(getWoodcutterLumberMillBonusCount(noEligiblePairs, disabledWoodcutter)).toBe(0);

    const millOnlyState = makeState([makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 10)]);
    expect(computeResourceIncome(millOnlyState).woodPerTurn).toBe(0);
    const collected = produce(millOnlyState, (draft) => { collectResources(draft); });
    expect(collected.resources.wood).toBe(0);
  });
});
