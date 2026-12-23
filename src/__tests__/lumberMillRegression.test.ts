import { beforeAll, describe, expect, it } from 'vitest';
import { produce } from 'immer';
import {
  ABILITIES,
  BUILDING_DEFINITIONS,
  RESOURCES,
  SPECIALIST_DEFINITIONS,
  TECH_TREE,
  UNIT_DEFINITIONS,
} from '../gameConfig';
import {
  canConstructAt,
  constructBuilding,
  convertBuilding,
  getConversionTargetsForTile,
  getConstructionOptionsForTile,
} from '../constructionSystem';
import {
  collectResources,
  computeResourceIncome,
  computeResourceIncomeBreakdown,
  getLumberMillAffectedWoodcutterCount,
  getLumberMillEffectiveRadius,
  getWoodcutterLumberMillBonusCount as getLumberMillWoodcutterBonusCount,
  getMineKilnBonusCount,
  getRecruitableUnitTypes,
  isLumberMillWoodcutterPairEligible,
} from '../resourceSystem';
import { getAvailableTechs, unlockTech } from '../techSystem';
import { t } from '../i18n/i18n';
import { useLocaleStore } from '../i18n/localeStore';
import {
  BuildingType,
  DestroyBehavior,
  Faction,
  TileType,
  UnitTag,
  UnitType,
} from '../types';
import type { Building, GameState, GameStats, Specialist, Tile, Unit } from '../types';
import type { GameplayResourceTransaction } from '../aiTrace';

beforeAll(async () => {
  await useLocaleStore.getState().setLocale('en');
});

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${idCounter}`;
}

function makeBuilding(
  type: BuildingType,
  faction: Faction | null,
  x: number,
  y: number,
  overrides: Partial<Building> = {},
): Building {
  return {
    id: nextId(`building_${type}`),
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

function makeUnit(): Unit {
  const definition = UNIT_DEFINITIONS[UnitType.SPEARMAN];
  return {
    id: 'builder',
    type: UnitType.SPEARMAN,
    faction: Faction.PLAYER,
    position: { x: 0, y: 0 },
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange,
      movementActions: definition.movementActions,
      attackRange: definition.attackRange,
    },
    tags: [UnitTag.BUILDANDCAPTURE],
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
  };
}

function makeTile(x: number, y: number): Tile {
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
  };
}

function makeStats(): GameStats {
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

function makeState(buildings: Building[] = []): GameState {
  const grid = Array.from({ length: 24 }, (_, y) =>
    Array.from({ length: 24 }, (_, x) => makeTile(x, y)),
  );
  const buildingMap: Record<string, Building> = {};
  for (const building of buildings) {
    buildingMap[building.id] = building;
    grid[building.position.y][building.position.x].buildingId = building.id;
  }
  const unit = makeUnit();
  grid[unit.position.y][unit.position.x].unitId = unit.id;
  return {
    units: { [unit.id]: unit },
    buildings: buildingMap,
    grid,
    techFlags: [],
    gameStats: makeStats(),
    turn: 3,
    arcaneCrystals: 0,
    pendingBrandmarkTransforms: [],
    activeCaveEncounters: [],
    specialists: {},
    globalSpecialistStorage: [],
    resources: { iron: 0, wood: 0, food: 0 },
    lavaFrontRow: 100,
    turnsUntilLavaAdvance: 5,
    selectedUnitId: null,
    selectedBuildingId: null,
    selectedTilePos: null,
    pendingHealerId: null,
    ember: 0,
    emberLevelSources: { turns: 0, emberlingSacrifices: 0, other: 0 },
    zonesUnlocked: [0],
    techNodes: Object.fromEntries(TECH_TREE.map((definition) => [
      definition.id, { id: definition.id, unlocked: false },
    ])),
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

function activateForestrySteward(state: GameState, dormant = false): void {
  const definition = SPECIALIST_DEFINITIONS.spec_27;
  state.specialists = {
    spec_27: {
      id: 'spec_27',
      effects: definition.effects as Specialist['effects'],
      assignedBuildingId: null,
      upkeepIron: definition.upkeepIron,
      upkeepWood: definition.upkeepWood,
      dormant,
    },
  };
  state.globalSpecialistStorage = ['spec_27'];
}

describe('Lumber Mill construction', () => {
  it('is an unlocked standard-ruin option and does not replace terrain building paths', () => {
    const state = makeState();
    state.grid[0][0].isRuin = true;
    state.unlockedBuildings = [BuildingType.LUMBER_MILL, BuildingType.CHARCOAL_KILN, BuildingType.DEEP_MINE];
    expect(getConstructionOptionsForTile(state, { x: 0, y: 0 }).map((option) => option.buildingType))
      .toContain(BuildingType.LUMBER_MILL);

    state.grid[0][0].isRuin = false;
    state.grid[0][0].terrainType = TileType.FOREST;
    expect(getConstructionOptionsForTile(state, { x: 0, y: 0 }).map((option) => option.buildingType))
      .toEqual([BuildingType.WOODCUTTER, BuildingType.CHARCOAL_KILN]);

    state.grid[0][0].terrainType = TileType.MOUNTAIN;
    expect(getConstructionOptionsForTile(state, { x: 0, y: 0 }).map((option) => option.buildingType))
      .toEqual([BuildingType.MINE, BuildingType.DEEP_MINE]);

    state.grid[0][0].isRuin = true;
    state.grid[0][0].isStrongholdRuin = true;
    expect(getConstructionOptionsForTile(state, { x: 0, y: 0 }).map((option) => option.buildingType))
      .toEqual([BuildingType.STRONGHOLD]);
  });

  it('charges exactly the configured wood and iron cost on standard-ruin construction', () => {
    const state = makeState();
    const cost = BUILDING_DEFINITIONS.LUMBER_MILL.constructionCost;
    state.grid[0][0].isRuin = true;
    state.resources = { iron: cost.iron, wood: cost.wood };
    state.unlockedBuildings = [BuildingType.LUMBER_MILL];
    const ledger: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];

    const result = produce(state, (draft) => {
      expect(canConstructAt(draft, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL)).toBe(true);
      constructBuilding(draft, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL, ledger);
    });

    const mill = Object.values(result.buildings).find((building) => building.type === BuildingType.LUMBER_MILL);
    expect(mill).toMatchObject({
      faction: Faction.PLAYER,
      destroyBehavior: DestroyBehavior.RUIN,
      isDisabledForTurns: 0,
    });
    expect(result.resources).toMatchObject({ iron: 0, wood: 0 });
    expect(result.gameStats.buildingsConstructed).toBe(1);
    expect(ledger).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource: 'IRON', amount: -cost.iron, source: 'CONSTRUCTION' }),
      expect.objectContaining({ resource: 'WOOD', amount: -cost.wood, source: 'CONSTRUCTION' }),
    ]));
  });

  it('rejects insufficient iron, insufficient wood, plain terrain, and Stronghold ruins', () => {
    const cost = BUILDING_DEFINITIONS.LUMBER_MILL.constructionCost;
    const state = makeState();
    state.unlockedBuildings = [BuildingType.LUMBER_MILL];
    state.resources = { iron: cost.iron - 1, wood: cost.wood };
    state.grid[0][0].isRuin = true;
    expect(canConstructAt(state, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL)).toBe(false);

    state.resources = { iron: cost.iron, wood: cost.wood - 1 };
    expect(canConstructAt(state, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL)).toBe(false);

    state.resources = { iron: cost.iron, wood: cost.wood };
    state.grid[0][0].isRuin = false;
    expect(canConstructAt(state, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL)).toBe(false);

    state.grid[0][0].isStrongholdRuin = true;
    expect(canConstructAt(state, 'builder', { x: 0, y: 0 }, BuildingType.LUMBER_MILL)).toBe(false);
  });

  it('converts an existing ruin building and charges the Lumber Mill cost only once', () => {
    const barracks = makeBuilding(BuildingType.BARRACKS, Faction.PLAYER, 0, 0);
    const state = makeState([barracks]);
    const cost = BUILDING_DEFINITIONS.LUMBER_MILL.constructionCost;
    state.resources = { iron: cost.iron, wood: cost.wood };
    state.unlockedBuildings = [BuildingType.LUMBER_MILL];
    state.grid[0][0].isRuin = false;
    const conversionTargets = getConversionTargetsForTile(state, { x: 0, y: 0 }, BuildingType.BARRACKS);
    expect(conversionTargets.map((option) => option.buildingType)).toContain(BuildingType.LUMBER_MILL);

    const result = produce(state, (draft) => {
      convertBuilding(draft, 'builder', BuildingType.LUMBER_MILL);
    });
    expect(Object.values(result.buildings).map((building) => building.type)).toEqual([BuildingType.LUMBER_MILL]);
    expect(result.resources).toMatchObject({ iron: 0, wood: 0 });
    expect(result.gameStats.buildingsConstructed).toBe(0);
    expect(result.gameStats.buildingsConverted).toBe(1);
  });
});

describe('Lumber Mill production and Forestry Steward', () => {
  it('adds +2 and +4 wood from one and two active in-range mills', () => {
    const radius = RESOURCES.LUMBER_MILL_RADIUS;
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const millA = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 10 + radius);
    const millB = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + radius, 10);
    const oneMillState = makeState([woodcutter, millA]);
    const twoMillState = makeState([woodcutter, millA, millB]);

    const oneMillResult = produce(oneMillState, (draft) => { collectResources(draft); });
    const twoMillResult = produce(twoMillState, (draft) => { collectResources(draft); });
    const expectedBase = RESOURCES.WOODCUTTER_WOOD_PER_TURN;
    const millBonus = RESOURCES.LUMBER_MILL_WOOD_BONUS;
    expect(oneMillResult.resources.wood).toBe(expectedBase + millBonus);
    expect(twoMillResult.resources.wood).toBe(expectedBase + millBonus * 2);
    expect(computeResourceIncome(twoMillState).woodPerTurn).toBe(twoMillResult.resources.wood);

    const bonusEntry = computeResourceIncomeBreakdown(twoMillState)
      .find((entry) => entry.label.key === 'breakdown.lumberMillBonus');
    expect(bonusEntry?.wood).toBe(millBonus * 2);
    expect(t(bonusEntry!.label)).toBe('Lumber Mill bonus ×2');
  });

  it('uses the edge-circle boundary and one shared eligibility rule for display and income', () => {
    const radius = RESOURCES.LUMBER_MILL_RADIUS;
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const edgeMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + radius, 10);
    const beyondMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + radius + 1, 10);
    const state = makeState([woodcutter, edgeMill, beyondMill]);

    expect(isLumberMillWoodcutterPairEligible(state, edgeMill, woodcutter)).toBe(true);
    expect(isLumberMillWoodcutterPairEligible(state, beyondMill, woodcutter)).toBe(false);
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(1);
    expect(getLumberMillAffectedWoodcutterCount(state, edgeMill)).toBe(1);
    expect(computeResourceIncome(state).woodPerTurn).toBe(
      RESOURCES.WOODCUTTER_WOOD_PER_TURN + RESOURCES.LUMBER_MILL_WOOD_BONUS,
    );
  });

  it('extends range by Forestry Steward without changing its per-mill bonus', () => {
    const baseRadius = RESOURCES.LUMBER_MILL_RADIUS;
    const extendedRadius = baseRadius + ABILITIES.LUMBER_MILL_RADIUS_BONUS;
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const edgeMill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10 + extendedRadius, 10);
    const state = makeState([woodcutter, edgeMill]);
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);

    activateForestrySteward(state, true);
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    activateForestrySteward(state);
    expect(getLumberMillEffectiveRadius(state)).toBe(extendedRadius);
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(1);
    const result = produce(state, (draft) => { collectResources(draft); });
    expect(result.resources.wood).toBe(
      RESOURCES.WOODCUTTER_WOOD_PER_TURN + RESOURCES.LUMBER_MILL_WOOD_BONUS,
    );
  });

  it('ignores inactive pairs and an empty forest, without changing Kiln effects', () => {
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const mill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 10);
    const state = makeState([woodcutter, mill]);
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(1);

    mill.isDisabledForTurns = 1;
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    mill.isDisabledForTurns = 0;
    mill.faction = Faction.ENEMY;
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    mill.faction = Faction.PLAYER;
    woodcutter.isDisabledForTurns = 1;
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    woodcutter.isDisabledForTurns = 0;
    woodcutter.faction = Faction.ENEMY;
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    woodcutter.faction = Faction.PLAYER;

    delete state.buildings[mill.id];
    expect(getLumberMillWoodcutterBonusCount(state, woodcutter)).toBe(0);
    const emptyForest = makeState([makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 10)]);
    emptyForest.grid[10][10].terrainType = TileType.FOREST;
    expect(computeResourceIncome(emptyForest).woodPerTurn).toBe(0);
    const result = produce(emptyForest, (draft) => { collectResources(draft); });
    expect(result.resources.wood).toBe(0);

    const mine = makeBuilding(BuildingType.MINE, Faction.PLAYER, 10, 10);
    const kiln = makeBuilding(BuildingType.CHARCOAL_KILN, Faction.PLAYER, 10, 10);
    const millRangeState = makeState([mine, kiln]);
    activateForestrySteward(millRangeState);
    expect(getMineKilnBonusCount(millRangeState, mine)).toBe(1);

    const distantWoodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const distantMill = makeBuilding(
      BuildingType.LUMBER_MILL,
      Faction.PLAYER,
      10 + RESOURCES.LUMBER_MILL_RADIUS + ABILITIES.KILN_RADIUS_BONUS,
      10,
    );
    const kilnSpecialistOnly = makeState([distantWoodcutter, distantMill]);
    const kilnSpecialist = SPECIALIST_DEFINITIONS.spec_07;
    kilnSpecialistOnly.specialists = {
      spec_07: {
        id: 'spec_07',
        effects: kilnSpecialist.effects as Specialist['effects'],
        assignedBuildingId: null,
        upkeepIron: kilnSpecialist.upkeepIron,
        upkeepWood: kilnSpecialist.upkeepWood,
        dormant: false,
      },
    };
    kilnSpecialistOnly.globalSpecialistStorage = ['spec_07'];
    expect(getLumberMillWoodcutterBonusCount(kilnSpecialistOnly, distantWoodcutter)).toBe(0);
  });

  it('records Lumber Mill income against the producing Woodcutter', () => {
    const woodcutter = makeBuilding(BuildingType.WOODCUTTER, Faction.PLAYER, 10, 10);
    const mill = makeBuilding(BuildingType.LUMBER_MILL, Faction.PLAYER, 10, 10);
    const state = makeState([woodcutter, mill]);
    const ledger: Array<Omit<GameplayResourceTransaction, 'id' | 'phase' | 'actionId'>> = [];

    produce(state, (draft) => { collectResources(draft, undefined, ledger); });
    expect(ledger).toContainEqual(expect.objectContaining({
      resource: 'WOOD',
      amount: RESOURCES.LUMBER_MILL_WOOD_BONUS,
      source: 'LUMBER_MILL_BONUS',
      entityId: woodcutter.id,
      entityKind: 'building',
    }));
  });

  it('makes Lumber Mill research lead to Crossbowmen without requiring a built mill', () => {
    const state = makeState();
    state.techNodes.FAR_REACH.unlocked = true;
    state.arcaneCrystals = 20;
    expect(getAvailableTechs(state)).toContain('LUMBER_MILL');
    expect(getAvailableTechs(state)).not.toContain('CROSSBOWMEN');

    const researchedMill = produce(state, (draft) => { unlockTech(draft, 'LUMBER_MILL'); });
    expect(researchedMill.buildings).toEqual({});
    expect(researchedMill.unlockedBuildings).toContain(BuildingType.LUMBER_MILL);
    expect(getAvailableTechs(researchedMill)).toContain('CROSSBOWMEN');

    const researchedCrossbowmen = produce(researchedMill, (draft) => { unlockTech(draft, 'CROSSBOWMEN'); });
    expect(researchedCrossbowmen.unlockedUnits).toContain(UnitType.CROSSBOWMAN);
    expect(getRecruitableUnitTypes(BuildingType.ARCHER_CAMP)).toContain(UnitType.CROSSBOWMAN);
  });
});
