import { afterEach, describe, expect, it, vi } from 'vitest';
import { recruitUnit } from '../resourceSystem';
import { MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { createInitialSpecialists } from '../specialistSystem';
import {
  canUnitAttack,
  canUnitBuildBridge,
  canUnitCapture,
  canUnitConstruct,
  canUnitConsumeGravestone,
  canUnitExtinguish,
  canUnitFieldwork,
  canUnitHeal,
  canUnitMove,
  canUnitSetTrap,
  canUnitTrade,
  getRemainingActions,
  isUnitDisplayExhausted,
  tookNoActionThisTurn,
} from '../unitActions';
import { canUnitCast } from '../spellSystem';
import { useAnimationStore } from '../animationStore';
import { useGameStore } from '../gameStore';
import { useMarketPanelStore } from '../marketPanelStore';
import { BuildingType, DestroyBehavior, Faction, GamePhase, SpellId, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Tile, Unit } from '../types';

const initialGameStoreState = useGameStore.getState();

afterEach(() => {
  useAnimationStore.getState().clear();
  useMarketPanelStore.getState().closePanel();
  useGameStore.setState(initialGameStoreState);
  vi.restoreAllMocks();
});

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

function makeBuilding(
  id: string,
  type: BuildingType,
  x: number,
  y: number,
  overrides: Partial<Building> = {},
): Building {
  return {
    id,
    type,
    faction: Faction.PLAYER,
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

function makeRecruitState(globalSpecialistStorage: string[] = []): { state: GameState; barracksId: string } {
  const barracks = makeBuilding('barracks', BuildingType.BARRACKS, 0, 0);
  const stronghold = makeBuilding('stronghold', BuildingType.STRONGHOLD, 1, 0, {
    populationCount: 3,
  });
  const grid: Tile[][] = Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => makeTile(x, y)),
  );
  grid[0][0].buildingId = barracks.id;
  grid[0][1].buildingId = stronghold.id;

  const state = {
    units: {},
    buildings: {
      [barracks.id]: barracks,
      [stronghold.id]: stronghold,
    },
    grid,
    resources: { iron: 200, wood: 200 },
    arcaneCrystals: 0,
    techNodes: {} as GameState['techNodes'],
    specialists: createInitialSpecialists(),
    globalSpecialistStorage,
    gameStats: {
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
    },
    turn: 3,
  } as unknown as GameState;

  return { state, barracksId: barracks.id };
}

function makeRecruitStateFor(
  buildingType: BuildingType,
  globalSpecialistStorage: string[] = [],
): { state: GameState; buildingId: string } {
  const building = makeBuilding('recruitment-building', buildingType, 0, 0, {
    populationCount: buildingType === BuildingType.STRONGHOLD ? 3 : 0,
    strongholdNobles: buildingType === BuildingType.STRONGHOLD ? 3 : 0,
    resonanceTurnsRemaining: buildingType === BuildingType.CRYSTAL_CHAMBER ? 3 : 0,
  });
  const housing = makeBuilding('housing-stronghold', BuildingType.STRONGHOLD, 2, 0, {
    populationCount: 3,
    strongholdNobles: 3,
  });
  const grid = [[makeTile(0, 0), makeTile(1, 0), makeTile(2, 0)]];
  grid[0][0].buildingId = building.id;
  grid[0][2].buildingId = housing.id;
  const state = {
    units: {},
    buildings: { [building.id]: building, [housing.id]: housing },
    grid,
    resources: { iron: 200, wood: 200 },
    arcaneCrystals: 200,
    techNodes: {} as GameState['techNodes'],
    specialists: createInitialSpecialists(),
    globalSpecialistStorage,
    gameStats: {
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
    },
    turn: 3,
    phase: GamePhase.PLAYER_TURN,
  } as unknown as GameState;
  return { state, buildingId: building.id };
}

function makeUnit(type: UnitType, overrides: Partial<Unit> = {}): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id: `unit_${type}`,
    type,
    faction: Faction.PLAYER,
    position: { x: 0, y: 0 },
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
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    spellsCastThisTurn: 0,
    ...overrides,
  };
}

function makeDisplayState(unit: Unit): GameState {
  const tile = makeTile(0, 0);
  tile.unitId = unit.id;
  return {
    turn: 3,
    units: { [unit.id]: unit },
    buildings: {},
    grid: [[tile]],
    arcaneCrystals: 0,
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [],
    techNodes: {},
  } as unknown as GameState;
}

function makeOpenDisplayState(unit: Unit, { revealed = true }: { revealed?: boolean } = {}): GameState {
  const grid: Tile[][] = [];
  for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
    const row: Tile[] = [];
    for (let x = 0; x < MAP.GRID_WIDTH; x++) {
      const tile = makeTile(x, y);
      tile.isRevealed = revealed;
      row.push(tile);
    }
    grid.push(row);
  }
  const ownTile = grid[unit.position.y][unit.position.x];
  ownTile.isRevealed = true;
  ownTile.unitId = unit.id;
  return {
    turn: 3,
    units: { [unit.id]: unit },
    buildings: {},
    portals: {},
    grid,
    arcaneCrystals: 0,
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [],
    techNodes: {},
    techFlags: [],
  } as unknown as GameState;
}

describe('isUnitDisplayExhausted', () => {
  it('does not exhaust Drill Sergeant READY recruits (SWORDSMAN and SPEARMAN)', () => {
    const { state: swordState, barracksId: swordBarracksId } = makeRecruitState(['spec_04']);
    recruitUnit(swordState, swordBarracksId, UnitType.SWORDSMAN);
    const swordsman = Object.values(swordState.units)[0];
    expect(swordsman.tags).toContain(UnitTag.READY);
    expect(isUnitDisplayExhausted(swordsman, swordState)).toBe(false);

    const { state: spearState, barracksId: spearBarracksId } = makeRecruitState(['spec_04']);
    recruitUnit(spearState, spearBarracksId, UnitType.SPEARMAN);
    const spearman = Object.values(spearState.units)[0];
    expect(spearman.tags).toContain(UnitTag.READY);
    expect(isUnitDisplayExhausted(spearman, spearState)).toBe(false);
  });

  it('exhausts non-READY same-turn recruits', () => {
    const { state, barracksId } = makeRecruitState([]);
    recruitUnit(state, barracksId, UnitType.SWORDSMAN);
    const recruited = Object.values(state.units)[0];
    expect(recruited.tags).not.toContain(UnitTag.READY);
    expect(isUnitDisplayExhausted(recruited, state)).toBe(true);
  });

  it('uses an empty recruitment whitelist instead of spent flags for a non-READY recruit', () => {
    const { state, barracksId } = makeRecruitState([]);
    recruitUnit(state, barracksId, UnitType.SWORDSMAN);
    const recruited = Object.values(state.units)[0];

    expect(recruited.recruitmentActionGrants).toEqual({ turn: state.turn, actions: [] });
    expect(recruited.hasMovedThisTurn).toBe(false);
    expect(recruited.hasAttackedThisTurn).toBe(false);
    expect(recruited.hasCapturedThisTurn).toBe(false);
    expect(recruited.hasConstructedThisTurn).toBe(false);
    expect(recruited.hasDestroyedThisTurn).toBe(false);
    expect(recruited.hasConsumedGravestoneThisTurn).toBe(false);
    expect(getRemainingActions(state, recruited)).toEqual({
      move: false,
      attack: false,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });
    expect(canUnitMove(recruited, state)).toBe(false);
    expect(canUnitAttack(recruited, state)).toBe(false);
    expect(canUnitCapture(recruited, state.turn)).toBe(false);
    expect(canUnitConstruct(recruited)).toBe(false);
    expect(canUnitTrade(recruited, state.turn)).toBe(false);
    expect(tookNoActionThisTurn(recruited)).toBe(false);
  });

  it('blocks Mage casting and independent Scout abilities for actual non-READY recruits', () => {
    const mageFixture = makeRecruitStateFor(BuildingType.CRYSTAL_CHAMBER);
    useGameStore.setState(mageFixture.state);
    useGameStore.getState().recruitUnit(mageFixture.buildingId, UnitType.CRYSTAL_MAGE);
    const mage = Object.values(useGameStore.getState().units)[0];
    expect(canUnitCast(mage, mageFixture.state)).toBe(false);
    useGameStore.getState().startSpellCast(mage.id, SpellId.FROSTCRAFT);
    expect(useGameStore.getState().pendingSpellCast).toBeNull();
    useGameStore.setState({ pendingSpellCast: { mageId: mage.id, spellId: SpellId.FROSTCRAFT } });
    const crystalsBeforeCast = useGameStore.getState().arcaneCrystals;
    useGameStore.getState().castSpell({ x: 1, y: 0 });
    expect(useGameStore.getState().arcaneCrystals).toBe(crystalsBeforeCast);
    expect(useGameStore.getState().units[mage.id].spellsCastThisTurn).toBe(0);

    const scoutFixture = makeRecruitStateFor(
      BuildingType.STRONGHOLD,
      ['spec_08', 'spec_10'],
    );
    useGameStore.setState(scoutFixture.state);
    useGameStore.getState().recruitUnit(scoutFixture.buildingId, UnitType.SCOUT);
    const scout = Object.values(useGameStore.getState().units)[0];
    useGameStore.setState((current) => {
      current.units[scout.id].tags.push(
        UnitTag.FIELDWORK,
        UnitTag.PATCHUP,
        UnitTag.BRIDGE_BUILDER,
        UnitTag.GRAVE_CONSUME,
      );
    });
    const scoutState = useGameStore.getState();
    const currentScout = scoutState.units[scout.id];
    expect(canUnitHeal(currentScout)).toBe(false);
    expect(canUnitFieldwork(currentScout)).toBe(false);
    expect(canUnitBuildBridge(currentScout, scoutState)).toBe(false);
    expect(canUnitSetTrap(currentScout, scoutState)).toBe(false);
    expect(canUnitExtinguish(currentScout, scoutState)).toBe(false);
    expect(canUnitConsumeGravestone(currentScout, scoutState)).toBe(false);
    const resourcesBeforeAbilities = { ...useGameStore.getState().resources };
    useGameStore.getState().startHealMode(scout.id);
    useGameStore.getState().startTrapSetMode(scout.id);
    useGameStore.getState().scoutExtinguish(scout.id);
    useGameStore.getState().fieldworkUnit(scout.id);
    useGameStore.getState().startBridgeBuildMode(scout.id);
    useGameStore.getState().consumeGravestone(scout.id);
    expect(useGameStore.getState().pendingHealerId).toBeNull();
    expect(useGameStore.getState().pendingTrapSetterId).toBeNull();
    expect(useGameStore.getState().pendingBridgeBuilderId).toBeNull();
    expect(useGameStore.getState().units[scout.id]).toBeDefined();
    expect(useGameStore.getState().resources).toEqual(resourcesBeforeAbilities);
  });

  it('keeps READY recruits and units without a recruitment lock on their normal action path', () => {
    const { state, barracksId } = makeRecruitState(['spec_04']);
    recruitUnit(state, barracksId, UnitType.SPEARMAN);
    const recruited = Object.values(state.units)[0];
    expect(recruited.tags).toContain(UnitTag.READY);
    expect(recruited.recruitmentActionGrants).toBeUndefined();
    expect(canUnitMove(recruited, state)).toBe(true);

    const existing = makeUnit(UnitType.SWORDSMAN);
    expect(canUnitMove(existing, state)).toBe(true);
    expect(getRemainingActions(state, existing).move).toBe(true);
  });

  it('rejects direct store movement and combat attempts without mutating a locked recruit', () => {
    const { state, barracksId } = makeRecruitState([]);
    useGameStore.setState(state);
    useGameStore.getState().recruitUnit(barracksId, UnitType.SWORDSMAN);
    const recruited = Object.values(useGameStore.getState().units)[0];
    const before = {
      position: { ...recruited.position },
      flags: [
        recruited.hasMovedThisTurn,
        recruited.hasAttackedThisTurn,
        recruited.hasCapturedThisTurn,
        recruited.hasConstructedThisTurn,
      ],
      resources: { ...useGameStore.getState().resources },
    };

    useGameStore.getState().moveUnit(recruited.id, { x: 1, y: 0 });
    useGameStore.getState().attackUnit(recruited.id, 'missing-target');
    useGameStore.getState().attackBuilding(recruited.id, 'stronghold');
    useGameStore.getState().captureBuilding(recruited.id, 'stronghold');
    useGameStore.getState().constructBuilding(recruited.id, { x: 0, y: 0 }, BuildingType.WOODCUTTER);
    useGameStore.getState().convertBuilding(recruited.id, BuildingType.WOODCUTTER);
    useMarketPanelStore.getState().closePanel();
    useGameStore.getState().openMarket(recruited.id, 'market');
    expect(useMarketPanelStore.getState().open).toBe(false);
    const market = makeBuilding('market', BuildingType.MARKET, recruited.position.x, recruited.position.y);
    useGameStore.setState((current) => {
      current.buildings[market.id] = market;
      current.grid[market.position.y][market.position.x].buildingId = market.id;
    });
    useMarketPanelStore.getState().openPanel(market.id, recruited.id);
    useGameStore.getState().buyMarketOffer(market.id, 0);

    const after = useGameStore.getState();
    expect(after.units[recruited.id].position).toEqual(before.position);
    expect([
      after.units[recruited.id].hasMovedThisTurn,
      after.units[recruited.id].hasAttackedThisTurn,
      after.units[recruited.id].hasCapturedThisTurn,
      after.units[recruited.id].hasConstructedThisTurn,
    ]).toEqual(before.flags);
    expect(after.resources).toEqual(before.resources);
    expect(after.units[recruited.id].hasTradedThisTurn).toBe(false);
    useMarketPanelStore.getState().closePanel();
  });

  it('clears the recruitment lock when the next player turn begins', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const state = generateInitialGameState();
    const unit = Object.values(state.units).find((candidate) => candidate.faction === Faction.PLAYER)!;
    unit.recruitmentActionGrants = { turn: state.turn, actions: ['move'] };
    unit.hasMovedThisTurn = true;
    useAnimationStore.getState().clear();
    useGameStore.setState(state);

    useGameStore.getState().endPlayerTurn();
    const resolved = useAnimationStore.getState().resolvedState;
    if (resolved) useGameStore.setState(resolved);
    useAnimationStore.getState().clear();

    const nextUnit = useGameStore.getState().units[unit.id];
    expect(nextUnit.recruitmentActionGrants).toBeUndefined();
    expect(nextUnit.hasMovedThisTurn).toBe(false);
    expect(canUnitMove(nextUnit, useGameStore.getState())).toBe(true);
  });

  it('exhausts moved units with no attack targets, even if READY', () => {
    const readyMoved = makeUnit(UnitType.SWORDSMAN, {
      hasMovedThisTurn: true,
      tags: [...UNIT_DEFINITIONS[UnitType.SWORDSMAN].tags, UnitTag.READY],
    });
    const state = makeDisplayState(readyMoved);
    expect(isUnitDisplayExhausted(readyMoved, state)).toBe(true);
  });

  it('exhausts units that already attacked', () => {
    const attackedUnit = makeUnit(UnitType.SWORDSMAN, { hasAttackedThisTurn: true });
    const state = makeDisplayState(attackedUnit);
    expect(isUnitDisplayExhausted(attackedUnit, state)).toBe(true);
  });

  it('does not exhaust a fresh READY gargoyle spawn', () => {
    const gargoyle = makeUnit(UnitType.GARGOYLE, {
      tags: [...UNIT_DEFINITIONS[UnitType.GARGOYLE].tags, UnitTag.SUMMONED, UnitTag.READY],
    });
    const state = makeDisplayState(gargoyle);
    expect(isUnitDisplayExhausted(gargoyle, state)).toBe(false);
  });

  it('does not exhaust a HIT_AND_RUN unit that attacked but still has a reachable post-attack move', () => {
    const drake = makeUnit(UnitType.CRYSTAL_DRAKE, {
      position: { x: 1, y: 1 },
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      lastAttackTurn: 3,
    });
    const state = makeOpenDisplayState(drake);
    expect(isUnitDisplayExhausted(drake, state)).toBe(false);
  });

  it('exhausts a HIT_AND_RUN unit once its post-attack move is used', () => {
    const drake = makeUnit(UnitType.CRYSTAL_DRAKE, {
      position: { x: 1, y: 1 },
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      lastAttackTurn: 3,
      hasUsedPostAttackMoveThisTurn: true,
    });
    const state = makeOpenDisplayState(drake);
    expect(isUnitDisplayExhausted(drake, state)).toBe(true);
  });

  it('does not exhaust a HIT_AND_RUN unit that attacked but has no reachable tile', () => {
    const drake = makeUnit(UnitType.CRYSTAL_DRAKE, {
      position: { x: 1, y: 1 },
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      lastAttackTurn: 3,
    });
    const state = makeOpenDisplayState(drake, { revealed: false });
    expect(isUnitDisplayExhausted(drake, state)).toBe(false);
  });

  it('exhausts a non-HIT_AND_RUN unit that attacked even with open tiles around it', () => {
    const swordsman = makeUnit(UnitType.SWORDSMAN, {
      position: { x: 1, y: 1 },
      hasAttackedThisTurn: true,
      lastAttackTurn: 3,
    });
    const state = makeOpenDisplayState(swordsman);
    expect(isUnitDisplayExhausted(swordsman, state)).toBe(true);
  });

  it('exhausts a moved non-HIT_AND_RUN unit with no attack targets even with open tiles around it', () => {
    const swordsman = makeUnit(UnitType.SWORDSMAN, {
      position: { x: 1, y: 1 },
      hasMovedThisTurn: true,
    });
    const state = makeOpenDisplayState(swordsman);
    expect(isUnitDisplayExhausted(swordsman, state)).toBe(true);
  });
});
