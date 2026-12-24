import { beforeEach, describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { generateInitialGameState } from '../mapGenerator';
import { resolveAttack } from '../combatSystem';
import { prepareBrandmarkDeathEvents } from '../gameStore';
import { finishQueueResolution } from '../useAnimationEngine';
import { useGameStore } from '../gameStore';
import { Faction, TileType, UnitTag, UnitType } from '../types';
import type { GameEvent } from '../gameEvents';
import type { GameState, GameStats, Tile, Unit } from '../types';
import { UNIT_DEFINITIONS } from '../gameConfig';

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

function makeGrid(
  unitPlacements: { id: string; x: number; y: number }[] = [],
): Tile[][] {
  const grid: Tile[][] = Array.from({ length: 12 }, (_, y) =>
    Array.from({ length: 9 }, (_, x) => makeTile(x, y)),
  );
  for (const { id, x, y } of unitPlacements) {
    grid[y][x].unitId = id;
  }
  return grid;
}

function makeGameStats(): GameStats {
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
  id: string,
  type: UnitType,
  faction: Faction,
  x: number,
  y: number,
  overrides: Partial<Unit['stats']> = {},
  extraTags: UnitTag[] = [],
): Unit {
  const def = UNIT_DEFINITIONS[type as keyof typeof UNIT_DEFINITIONS] as {
    maxHp: number;
    attack: number;
    defense: number;
    moveRange: number;
    discoverRadius: number;
    triggerRange: number;
    movementActions: number;
    attackRange: number;
    tags: UnitTag[];
  };
  return {
    id,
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
      ...overrides,
    },
    tags: [...def.tags, ...extraTags],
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

function makeState(units: Unit[]): GameState {
  const unitsMap: Record<string, Unit> = {};
  for (const unit of units) unitsMap[unit.id] = unit;
  return {
    units: unitsMap,
    buildings: {},
    grid: makeGrid(units.map((unit) => ({ id: unit.id, x: unit.position.x, y: unit.position.y }))),
    techFlags: [],
    gameStats: makeGameStats(),
    turn: 1,
    arcaneCrystals: 0,
    pendingBrandmarkTransforms: [],
  } as unknown as GameState;
}

describe('Brandmark transform placement', () => {
  const attackerId = 'enemy_attacker';
  const defenderId = 'brandmarked_defender';

  function makeScenarioUnits(): Unit[] {
    const attacker = makeUnit(
      attackerId,
      UnitType.LAVA_GRUNT,
      Faction.ENEMY,
      3,
      5,
      { attack: 999, currentHp: 100, maxHp: 100, defense: 0 },
    );
    const defender = makeUnit(
      defenderId,
      UnitType.SPEARMAN,
      Faction.PLAYER,
      4,
      5,
      { currentHp: 1, maxHp: 100 },
      [UnitTag.BRANDMARKED],
    );
    return [attacker, defender];
  }

  beforeEach(() => {
    const [attacker, defender] = makeScenarioUnits();
    useGameStore.setState({
      units: {
        [attacker.id]: attacker,
        [defender.id]: defender,
      },
      buildings: {},
      grid: makeGrid([
        { id: attacker.id, x: attacker.position.x, y: attacker.position.y },
        { id: defender.id, x: defender.position.x, y: defender.position.y },
      ]),
      gameStats: makeGameStats(),
      pendingBrandmarkTransforms: [],
      turn: 1,
    });
  });

  it('replaces a killed defender on its tile without advancing the enemy', () => {
    const [attacker, defender] = makeScenarioUnits();
    const outEvents: GameEvent[] = [];
    let result: ReturnType<typeof resolveAttack>;

    const nextState = produce(makeState([attacker, defender]), (draft) => {
      result = resolveAttack(draft, attacker.id, defender.id, true, outEvents);
    });

    const demons = Object.values(nextState.units).filter((unit) => unit.type === UnitType.EMBER_DEMON);
    const demon = demons[0];
    expect(demons).toHaveLength(1);
    expect(result!.advancedTo).toBeNull();
    expect(demon).toBeDefined();
    expect(demon?.faction).toBe(Faction.ENEMY);
    expect(demon?.position).toEqual(defender.position);
    expect(nextState.grid[5][4].unitId).toBe(demon?.id);
    expect(nextState.grid[5][3].unitId).toBe(attacker.id);
    expect(nextState.units[attacker.id]?.position).toEqual(attacker.position);
    expect(demon?.hasAttackedThisTurn).toBe(true);
    expect(demon?.hasMovedThisTurn).toBe(true);
    expect(nextState.gameStats.unitsLost).toBe(1);
    expect(nextState.units[defender.id]).toBeUndefined();
  });

  it('spawns the replacement demon on the victim tile in live event application', () => {
    useGameStore.getState().applyEvent({
      type: 'ENEMY_ATTACK',
      attackerId,
      defenderId,
      attackerPosition: { x: 3, y: 5 },
      defenderPosition: { x: 4, y: 5 },
      attackerHpLost: 0,
      defenderHpLost: 1,
      advancedToPosition: null,
    });
    useGameStore.getState().applyEvent({
      type: 'UNIT_DEATH',
      unitId: defenderId,
      position: { x: 4, y: 5 },
      faction: Faction.PLAYER,
      brandmarkSpawnPosition: { x: 4, y: 5 },
    });

    const state = useGameStore.getState();
    const demon = Object.values(state.units).find((unit) => unit.type === UnitType.EMBER_DEMON);
    expect(demon).toBeDefined();
    expect(demon?.position).toEqual({ x: 4, y: 5 });
    expect(state.grid[5][4].unitId).toBe(demon?.id);
    expect(state.grid[5][3].unitId).toBe(attackerId);
    expect(state.units[attackerId]?.position).toEqual({ x: 3, y: 5 });
    expect(state.units[defenderId]).toBeUndefined();
  });

  it('retains the normal advance for an unmarked defender', () => {
    const [attacker, defender] = makeScenarioUnits();
    defender.tags = defender.tags.filter((tag) => tag !== UnitTag.BRANDMARKED);
    let result: ReturnType<typeof resolveAttack>;
    const next = produce(makeState([attacker, defender]), (draft) => {
      result = resolveAttack(draft, attacker.id, defender.id, true);
    });
    expect(result!.advancedTo).toEqual(defender.position);
    expect(next.units[attacker.id].position).toEqual(defender.position);
    expect(next.grid[defender.position.y][defender.position.x].unitId).toBe(attacker.id);
  });

  it('keeps ranged Brandmark kills on the defender tile', () => {
    const [attacker, defender] = makeScenarioUnits();
    attacker.tags.push(UnitTag.RANGED);
    attacker.stats.attackRange = 2;
    let result: ReturnType<typeof resolveAttack>;
    const next = produce(makeState([attacker, defender]), (draft) => {
      result = resolveAttack(draft, attacker.id, defender.id, true);
    });
    expect(result!.advancedTo).toBeNull();
    expect(next.units[attacker.id].position).toEqual(attacker.position);
    const demonId = next.grid[defender.position.y][defender.position.x].unitId!;
    expect(next.units[demonId]?.type).toBe(UnitType.EMBER_DEMON);
  });

  it('uses the existing fallback and never advances when the death tile is lava', () => {
    const [attacker, defender] = makeScenarioUnits();
    const state = makeState([attacker, defender]);
    state.grid[defender.position.y][defender.position.x].isLava = true;
    let result: ReturnType<typeof resolveAttack>;
    const next = produce(state, (draft) => {
      result = resolveAttack(draft, attacker.id, defender.id, true);
    });
    expect(result!.advancedTo).toBeNull();
    expect(next.units[attacker.id].position).toEqual(attacker.position);
    expect(next.grid[5][4].unitId).toBeNull();
    const demonId = next.grid[5][5].unitId!;
    expect(next.units[demonId]?.type).toBe(UnitType.EMBER_DEMON);
  });

  it('does not advance or spawn if every replacement tile is blocked', () => {
    const [attacker, defender] = makeScenarioUnits();
    const state = makeState([attacker, defender]);
    for (const pos of [defender.position, { x: 5, y: 5 }, { x: 4, y: 4 }, { x: 4, y: 6 }]) {
      state.grid[pos.y][pos.x].isLava = true;
    }
    let result: ReturnType<typeof resolveAttack>;
    const next = produce(state, (draft) => {
      result = resolveAttack(draft, attacker.id, defender.id, true);
    });
    expect(result!.advancedTo).toBeNull();
    expect(next.units[attacker.id].position).toEqual(attacker.position);
    expect(next.grid[5][4].unitId).toBeNull();
    expect(Object.values(next.units).some((unit) => unit.type === UnitType.EMBER_DEMON)).toBe(false);
    expect(next.gameStats.unitsLost).toBe(1);
  });

  it('adds a death presentation event for deferred end-turn transforms and predicts alternate spawns', () => {
    const branded = makeUnit(
      'brandmarked_tick',
      UnitType.SPEARMAN,
      Faction.PLAYER,
      4,
      5,
      { currentHp: 0 },
      [UnitTag.BRANDMARKED],
    );
    const previousState = makeState([branded]);
    const resolvedState = makeState([branded]);
    resolvedState.grid[5][4].isLava = true;
    resolvedState.pendingBrandmarkTransforms = [{
      unitId: branded.id,
      position: { ...branded.position },
    }];
    const damage: GameEvent = {
      type: 'TILE_DAMAGE',
      unitId: branded.id,
      position: branded.position,
      amount: branded.stats.maxHp,
      damageSource: 'TAG',
    };

    const prepared = prepareBrandmarkDeathEvents([damage], resolvedState, previousState);
    const damageIndex = prepared.findIndex((event) => event.type === 'TILE_DAMAGE');
    const death = prepared[damageIndex + 1];

    expect(death).toMatchObject({
      type: 'UNIT_DEATH',
      unitId: branded.id,
      brandmarkSpawnPosition: { x: 3, y: 5 },
    });
  });

  it('assigns distinct replacement tiles to consecutive deferred Brandmark deaths', () => {
    const first = makeUnit('brandmark_first', UnitType.SPEARMAN, Faction.PLAYER, 2, 5, { currentHp: 0 }, [UnitTag.BRANDMARKED]);
    const second = makeUnit('brandmark_second', UnitType.SPEARMAN, Faction.PLAYER, 6, 5, { currentHp: 0 }, [UnitTag.BRANDMARKED]);
    const previousState = makeState([first, second]);
    const resolvedState = makeState([first, second]);
    resolvedState.pendingBrandmarkTransforms = [
      { unitId: first.id, position: { ...first.position } },
      { unitId: second.id, position: { ...second.position } },
    ];
    const damageEvents: GameEvent[] = [first, second].map((unit) => ({
      type: 'TILE_DAMAGE',
      unitId: unit.id,
      position: unit.position,
      amount: unit.stats.maxHp,
      damageSource: 'TAG',
    }));

    const prepared = prepareBrandmarkDeathEvents(damageEvents, resolvedState, previousState);
    const deaths = prepared.filter((event) => event.type === 'UNIT_DEATH');

    expect(deaths).toHaveLength(2);
    expect(deaths.map((event) => event.type === 'UNIT_DEATH' ? event.brandmarkSpawnPosition : null))
      .toEqual([{ x: 2, y: 5 }, { x: 6, y: 5 }]);
  });

  it('finds the secondary Brandmark demon tile when the death event has no spawn position', () => {
    const branded = makeUnit('brandmark_pierce', UnitType.SPEARMAN, Faction.PLAYER, 5, 5, { currentHp: 0 }, [UnitTag.BRANDMARKED]);
    const demon = makeUnit('brandmark_pierce_demon', UnitType.EMBER_DEMON, Faction.ENEMY, 6, 5);
    const previousState = makeState([branded]);
    const resolvedState = makeState([demon]);
    const death: GameEvent = {
      type: 'UNIT_DEATH',
      unitId: branded.id,
      position: branded.position,
      faction: branded.faction,
    };

    const prepared = prepareBrandmarkDeathEvents([death], resolvedState, previousState);

    expect(prepared[0]).toMatchObject({
      type: 'UNIT_DEATH',
      brandmarkSpawnPosition: { x: 6, y: 5 },
    });
  });

  it('reconciles an animated deferred transform once without changing its spawned demon or stats', () => {
    const initial = generateInitialGameState();
    const position = initial.grid
      .flat()
      .find((tile) => !tile.unitId && !tile.isLava)!.position;
    const branded = makeUnit(
      'brandmark_deferred',
      UnitType.SPEARMAN,
      Faction.PLAYER,
      position.x,
      position.y,
      { currentHp: 0 },
      [UnitTag.BRANDMARKED],
    );
    initial.units[branded.id] = branded;
    initial.grid[position.y][position.x].unitId = branded.id;
    initial.pendingBrandmarkTransforms = [{ unitId: branded.id, position }];
    const resolved = produce(initial, (draft) => {
      draft.gameStats.unitsLost = 0;
    });
    useGameStore.setState(initial);
    const event: GameEvent = {
      type: 'UNIT_DEATH',
      unitId: branded.id,
      position,
      faction: Faction.PLAYER,
      brandmarkSpawnPosition: position,
    };

    useGameStore.getState().applyEvent(event);
    const demonId = useGameStore.getState().grid[position.y][position.x].unitId!;
    const spawnMap = new Map([[branded.id, position]]);
    finishQueueResolution(resolved, [], spawnMap);

    const finalState = useGameStore.getState();
    expect(finalState.units[branded.id]).toBeUndefined();
    expect(finalState.units[demonId]?.type).toBe(UnitType.EMBER_DEMON);
    expect(finalState.units[demonId]?.faction).toBe(Faction.ENEMY);
    expect(finalState.pendingBrandmarkTransforms).toEqual([]);
    expect(finalState.gameStats.unitsLost).toBe(1);
    expect(finalState.grid[position.y][position.x].unitId).toBe(demonId);
  });
});
