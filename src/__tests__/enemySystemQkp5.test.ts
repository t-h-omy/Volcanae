import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_ROW_COLUMNS, TERM_CODES, getActionCode, getOutcomeBitMask } from '../aiTrace';
import { computeUnitAiScores, runEnemyTurn } from '../enemySystem';
import { AI_SCORING, BUILDING_DEFINITIONS, CRYSTAL_CAVE_CONFIG, LEVEL_UP_VALUES, MAP, UNIT_DEFINITIONS, XP } from '../gameConfig';
import { edgeCircleDistance } from '../rangeUtils';
import { createInitialSpecialists } from '../specialistSystem';
import { useGameStore } from '../gameStore';
import { BuildingType, DestroyBehavior, Faction, GamePhase, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Position, Tile, Unit } from '../types';
import * as unitActions from '../unitActions';

let nextId = 0;

function makeUnit(type: UnitType, position: Position, faction: Faction = Faction.PLAYER): Unit {
  const definition = UNIT_DEFINITIONS[type];
  return {
    id: `qkp5-unit-${++nextId}`,
    type,
    faction,
    position: { ...position },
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
    tags: [...definition.tags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
  };
}

function makeCave(position: Position): Building {
  return {
    id: `qkp5-cave-${++nextId}`,
    type: BuildingType.CRYSTAL_CAVE,
    faction: Faction.PLAYER,
    position: { ...position },
    hp: CRYSTAL_CAVE_CONFIG.MAX_HP,
    maxHp: CRYSTAL_CAVE_CONFIG.MAX_HP,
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
    destroyBehavior: DestroyBehavior.RUIN,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  };
}

function makePlayerBuilding(type: BuildingType, position: Position): Building {
  const definition = BUILDING_DEFINITIONS[type];
  const maxHp = definition.maxHp ?? definition.combatStats?.maxHp ?? 1;
  return {
    id: `qkp5-building-${++nextId}`,
    type,
    faction: Faction.PLAYER,
    position: { ...position },
    hp: maxHp,
    maxHp,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: definition.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: definition.combatStats ? { ...definition.combatStats } : null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: definition.destroyBehavior,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  };
}

function makeState(units: Unit[], buildings: Building[] = []): GameState {
  const grid: Tile[][] = Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => ({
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
    })),
  );
  for (const unit of units) grid[unit.position.y][unit.position.x].unitId = unit.id;
  for (const building of buildings) grid[building.position.y][building.position.x].buildingId = building.id;
  return {
    turn: 7,
    phase: GamePhase.PLAYER_TURN,
    grid,
    units: Object.fromEntries(units.map(unit => [unit.id, unit])),
    buildings: Object.fromEntries(buildings.map(building => [building.id, building])),
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [],
    resources: { iron: 0, wood: 0 },
    arcaneCrystals: 0,
    ember: 0,
    emberLevelSources: { turns: 0, emberlingSacrifices: 0, other: 0 },
    zonesUnlocked: [],
    zoneLockoutUntilTurn: {},
    techNodes: {},
    techFlags: [],
    unlockedBuildings: [],
    unlockedUnits: [],
    unlockedSpells: [],
    pendingBrandmarkTransforms: [],
    activeCaveEncounters: [],
    portals: {},
    gameStats: {
      unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0,
      unitsRecruited: 0, buildingsConstructed: 0, buildingsConverted: 0,
      techsUnlocked: 0, enemyBuildingsDestroyed: 0, enemyBuildingsCaptured: 0,
      buildingsDestroyedByEnemy: 0, buildingsCapturedByEnemy: 0, buildingsDestroyedByLava: 0,
    },
    lavaFrontRow: MAP.GRID_HEIGHT,
    turnsUntilLavaAdvance: 99,
    seenHints: [],
    enemyUnitsSpawnedLastTurn: 0,
    difficulty: 'NORMAL',
    spawnFreezeUntilTurn: 0,
    lavaFreezeUntilTurn: 0,
    gameOverCause: null,
    specialistSlotCap: 2,
    fortifiedGarrisonActive: false,
  } as unknown as GameState;
}

afterEach(() => vi.restoreAllMocks());

describe('enemy PREP retaliation scoring', () => {
  it.each([
    ['normal counter', null, false, false, false],
    ['no defense', null, true, false, true],
    ['assassin', UnitTag.ASSASSIN, false, false, true],
    ['numb', UnitTag.NUMB, false, false, true],
    ['cover', UnitTag.COVER, false, false, true],
    ['bloodlust', null, false, true, true],
  ] as const)('scores %s consistently with the combat preview', (_label, tag, noDefense, bloodlust, safe) => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    attacker.tags.push(UnitTag.RANGED, UnitTag.PREP);
    if (tag) attacker.tags.push(tag);
    attacker.stats.attackRange = 2;
    attacker.bloodlustAttackAvailable = bloodlust;
    const defender = makeUnit(UnitType.RIFT_LORD, { x: 5, y: 5 });
    defender.stats.attackRange = 2;
    defender.stats.defense = noDefense ? 0 : 100;
    const state = makeState([attacker, defender]);
    const action = computeUnitAiScores(state, attacker.id, true).find(candidate => candidate.type === 'RANGED_ATTACK_UNIT');
    const tagScore = action?.traceTerms?.find(([code]) => code === TERM_CODES.TAG)?.[1];
    expect(tagScore).toBe(AI_SCORING.BONUS_RANGED_SAFE_ATTACK + (safe ? AI_SCORING.BONUS_PREP_UNCOUNTERABLE_TARGET : 0));
  });

  it('treats a lethal attack as uncounterable', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    attacker.tags.push(UnitTag.RANGED, UnitTag.PREP);
    attacker.stats.attackRange = 2;
    const defender = makeUnit(UnitType.RIFT_LORD, { x: 5, y: 5 });
    defender.stats.attackRange = 2;
    defender.stats.currentHp = 1;
    const action = computeUnitAiScores(makeState([attacker, defender]), attacker.id, true)
      .find(candidate => candidate.type === 'RANGED_ATTACK_UNIT');
    expect(action?.traceTerms?.find(([code]) => code === TERM_CODES.TAG)?.[1])
      .toBe(AI_SCORING.BONUS_RANGED_SAFE_ATTACK + AI_SCORING.BONUS_PREP_UNCOUNTERABLE_TARGET);
  });
});

describe('enemy building counter-risk scoring', () => {
  it.each([
    ['surviving building', null, false, false, false, 2, false, true],
    ['full-health assassin', UnitTag.ASSASSIN, false, false, false, 2, false, false],
    ['wounded assassin', UnitTag.ASSASSIN, true, false, false, 2, false, true],
    ['numb', UnitTag.NUMB, false, false, false, 2, false, false],
    ['bloodlust', null, false, true, false, 2, false, false],
    ['cover against ranged', UnitTag.COVER, false, false, false, 2, false, false],
    ['cover against melee', UnitTag.COVER, false, false, false, 1, false, true],
    ['destroyed building', null, false, false, true, 2, false, false],
    ['out of range', null, false, false, false, 0, false, false],
    ['shielded attacker', null, false, false, false, 2, true, false],
  ] as const)('scores %s', (_label, tag, wounded, bloodlust, lethal, range, shielded, risk) => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    attacker.stats.currentHp = 1;
    if (tag) attacker.tags.push(tag);
    attacker.bloodlustAttackAvailable = bloodlust;
    if (shielded) attacker.arcaneShieldHp = 1000;
    const building = makeCave({ x: 5, y: 5 });
    building.type = BuildingType.WATCHTOWER;
    building.maxHp = 100;
    building.hp = lethal ? 1 : wounded ? 99 : 100;
    building.combatStats = { attack: 20, defense: 100, attackRange: range };
    const state = makeState([attacker], [building]);
    const scoring = AI_SCORING as { DEATH_RISK_PENALTY: number };
    const originalPenalty = scoring.DEATH_RISK_PENALTY;
    scoring.DEATH_RISK_PENALTY = 100;
    try {
      const action = computeUnitAiScores(state, attacker.id, true).find(candidate => candidate.type === 'ATTACK_BUILDING');
      const combatScore = action?.traceTerms?.find(([code]) => code === TERM_CODES.COMBAT)?.[1];
      expect(combatScore).toBe(
        (lethal ? AI_SCORING.KILL_BONUS : 0) -
        (risk ? scoring.DEATH_RISK_PENALTY * AI_SCORING.LOW_HP_RISK_FACTOR : 0),
      );
    } finally {
      scoring.DEATH_RISK_PENALTY = originalPenalty;
    }
  });
});

describe('enemy AI bridge capture exclusions', () => {
  it.each(['same tile', 'nearby', 'outside trigger range'])('ignores a bridge %s as a capture objective', (location) => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    enemy.tags.push(UnitTag.BUILDANDCAPTURE);
    const offset = location === 'same tile' ? 0 : location === 'nearby' ? 1 : enemy.stats.triggerRange + 1;
    const bridge: Building = {
      ...makeCave({ x: 5, y: 5 + offset }),
      type: BuildingType.BRIDGE,
      faction: null,
      destroyBehavior: DestroyBehavior.NONE,
      bridgeOrientation: 'NS',
    };
    const state = makeState([enemy], [bridge]);
    state.grid[bridge.position.y][bridge.position.x].terrainType = TileType.CANYON;

    const scores = computeUnitAiScores(state, enemy.id);
    expect(scores.some(action => action.targetBuildingId === bridge.id)).toBe(false);
    expect(scores.some(action => action.type === 'PUSH_TO_ZONE_EDGE')).toBe(true);
  });
});

describe('enemy AI Taunt execution', () => {
  it('replays a Brandmarked defender replacement without an enemy advance', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    attacker.stats.attack = 100;
    const victim = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    victim.tags.push(UnitTag.TAUNT, UnitTag.BRANDMARKED);
    victim.stats.currentHp = 1;
    const initial = makeState([attacker, victim]);
    const { events, finalState } = runEnemyTurn(initial);
    const attackIndex = events.findIndex(
      event => event.type === 'ENEMY_ATTACK' && event.attackerId === attacker.id && event.defenderId === victim.id,
    );
    const deathIndex = events.findIndex(event => event.type === 'UNIT_DEATH' && event.unitId === victim.id);
    expect(attackIndex).toBeGreaterThanOrEqual(0);
    expect(deathIndex).toBeGreaterThan(attackIndex);
    expect(events[attackIndex]).toMatchObject({ advancedToPosition: null });
    expect(events[deathIndex]).toMatchObject({ brandmarkSpawnPosition: victim.position });
    expect(finalState.units[attacker.id].position).toEqual(attacker.position);
    expect(finalState.grid[attacker.position.y][attacker.position.x].unitId).toBe(attacker.id);
    const resolvedDemonId = finalState.grid[victim.position.y][victim.position.x].unitId!;
    const resolvedDemon = finalState.units[resolvedDemonId];
    expect(resolvedDemon?.type).toBe(UnitType.EMBER_DEMON);
    expect(Object.values(finalState.units).filter(unit => unit.type === UnitType.EMBER_DEMON)).toHaveLength(1);
    expect(finalState.gameStats.unitsLost).toBe(initial.gameStats.unitsLost + 1);
    expect(finalState.units[attacker.id].xp).toBe(initial.units[attacker.id].xp + XP.KILL_UNIT);
    expect(events.some(event =>
      event.type === 'ENEMY_MOVE' && event.unitId === resolvedDemonId)).toBe(false);
    expect(events.some(event =>
      event.type === 'ENEMY_ATTACK' && event.attackerId === resolvedDemonId)).toBe(false);

    const storeBefore = useGameStore.getState();
    try {
      useGameStore.setState(initial);
      useGameStore.getState().applyEvent(events[attackIndex], { silent: true });
      expect(useGameStore.getState().grid[attacker.position.y][attacker.position.x].unitId).toBe(attacker.id);
      expect(useGameStore.getState().grid[victim.position.y][victim.position.x].unitId).toBe(victim.id);
      useGameStore.getState().applyEvent(events[deathIndex], { silent: true });
      const replay = useGameStore.getState();
      const replayDemonId = replay.grid[victim.position.y][victim.position.x].unitId!;
      expect(replay.units[replayDemonId]?.type).toBe(UnitType.EMBER_DEMON);
      expect(replay.units[replayDemonId]?.position).toEqual(resolvedDemon.position);
      expect(replay.units[attacker.id].position).toEqual(finalState.units[attacker.id].position);
      expect(replay.grid[attacker.position.y][attacker.position.x].unitId).toBe(attacker.id);
      expect(replay.units[victim.id]).toBeUndefined();
      expect(Object.values(replay.units).filter(unit => unit.type === UnitType.EMBER_DEMON)).toHaveLength(1);
      useGameStore.getState().setGameState(finalState);
      expect(useGameStore.getState().grid[victim.position.y][victim.position.x].unitId).toBe(resolvedDemonId);
      expect(useGameStore.getState().units[attacker.id].position).toEqual(attacker.position);
    } finally {
      useGameStore.setState(storeBefore);
    }
  });

  it('replays a lethal enemy attack and its earned level at the same event beats', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    attacker.xp = LEVEL_UP_VALUES.XP_TO_LEVEL_2 - XP.KILL_UNIT;
    attacker.stats.attack = 100;
    const victim = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    victim.tags.push(UnitTag.TAUNT);
    victim.stats.currentHp = 1;
    const initial = makeState([attacker, victim]);

    const { events, finalState } = runEnemyTurn(initial);
    const attackIndex = events.findIndex(
      event => event.type === 'ENEMY_ATTACK' && event.attackerId === attacker.id,
    );
    const deathIndex = events.findIndex(
      event => event.type === 'UNIT_DEATH' && event.unitId === victim.id,
    );
    const levelIndex = events.findIndex(
      event => event.type === 'UNIT_LEVEL_UP' && event.unitId === attacker.id,
    );

    expect(attackIndex).toBeGreaterThanOrEqual(0);
    expect(deathIndex).toBeGreaterThan(attackIndex);
    expect(levelIndex).toBeGreaterThan(deathIndex);
    expect(finalState.units[victim.id]).toBeUndefined();
    expect(finalState.units[attacker.id].level).toBe(2);
    const levelEvent = events[levelIndex];
    expect(levelEvent).toMatchObject({
      type: 'UNIT_LEVEL_UP',
      unitId: attacker.id,
      level: 2,
      xp: finalState.units[attacker.id].xp,
      stats: finalState.units[attacker.id].stats,
    });

    useGameStore.setState({
      units: Object.fromEntries(
        Object.entries(initial.units).map(([id, unit]) => [id, { ...unit, stats: { ...unit.stats } }]),
      ),
      grid: initial.grid,
    });
    for (const event of [events[attackIndex], events[deathIndex], levelEvent]) {
      useGameStore.getState().applyEvent(event, { silent: true });
      if (event.type === 'ENEMY_ATTACK') {
        expect(useGameStore.getState().units[attacker.id].level).toBe(1);
        expect(useGameStore.getState().units[victim.id].stats.currentHp).toBe(0);
      } else if (event.type === 'UNIT_DEATH') {
        expect(useGameStore.getState().units[victim.id]).toBeUndefined();
        expect(useGameStore.getState().units[attacker.id].level).toBe(1);
      } else if (event.type === 'UNIT_LEVEL_UP') {
        const replayed = useGameStore.getState().units[attacker.id];
        expect(replayed.level).toBe(finalState.units[attacker.id].level);
        expect(replayed.xp).toBe(finalState.units[attacker.id].xp);
        expect(replayed.stats).toEqual(finalState.units[attacker.id].stats);
      }
    }
  });

  it('replays banked enemy levels before the first enemy action', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    attacker.xp = LEVEL_UP_VALUES.XP_TO_LEVEL_2;
    const victim = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    victim.tags.push(UnitTag.TAUNT);
    const { events, finalState } = runEnemyTurn(makeState([attacker, victim]));
    const levelIndex = events.findIndex(
      event => event.type === 'UNIT_LEVEL_UP' && event.unitId === attacker.id,
    );
    const actionIndex = events.findIndex(
      event => (event.type === 'ENEMY_ATTACK' && event.attackerId === attacker.id)
        || (event.type === 'ENEMY_MOVE' && event.unitId === attacker.id),
    );

    expect(levelIndex).toBe(0);
    expect(actionIndex).toBeGreaterThan(levelIndex);
    expect(finalState.units[attacker.id].level).toBe(2);
  });

  it('excludes an in-range captor and actually attacks Taunt instead', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    const captor = makeUnit(UnitType.GUARD, { x: 6, y: 5 });
    const taunt = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    captor.hasCapturedThisTurn = true;
    taunt.tags.push(UnitTag.TAUNT);
    const state = makeState([attacker, captor, taunt]);

    expect(computeUnitAiScores(state, attacker.id).some(action => action.type === 'INTERCEPT_CAPTOR')).toBe(false);
    const { events, finalState } = runEnemyTurn(state);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'ENEMY_ATTACK', attackerId: attacker.id, defenderId: taunt.id,
    }));
    expect(events.some(event => event.type === 'ENEMY_ATTACK' && event.defenderId === captor.id)).toBe(false);
    expect(finalState.units[captor.id].stats.currentHp).toBe(captor.stats.currentHp);
  });

  it('retains outside-range captors as movement targets despite nearby Taunt', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    const captor = makeUnit(UnitType.GUARD, { x: 7, y: 5 });
    const taunt = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    captor.hasCapturedThisTurn = true;
    taunt.tags.push(UnitTag.TAUNT);
    const state = makeState([attacker, captor, taunt]);
    const scores = computeUnitAiScores(state, attacker.id);

    expect(scores.find(action => action.type === 'INTERCEPT_CAPTOR')?.targetUnitId).toBe(captor.id);
    const { events, trace } = runEnemyTurn(state, { trace: true, slotId: 'qkp5' });
    expect(events.some(event => event.type === 'ENEMY_MOVE' && event.unitId === attacker.id)).toBe(true);
    expect(trace!.rows[0][AI_ROW_COLUMNS.indexOf('act')]).toBe(getActionCode('INTERCEPT_CAPTOR'));
  });

  it.each([
    { trace: false, intercept: false },
    { trace: true, intercept: false },
    { trace: false, intercept: true },
    { trace: true, intercept: true },
  ])('revalidates stale selections and emits nearest allowed metadata ($trace, $intercept)', ({ trace, intercept }) => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    const ordinary = makeUnit(UnitType.GUARD, { x: 6, y: 5 });
    const farther = makeUnit(UnitType.GUARD, { x: 7, y: 6 });
    const nearer = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    attacker.stats.attackRange = 2;
    ordinary.hasCapturedThisTurn = intercept;
    farther.tags.push(UnitTag.TAUNT);
    nearer.tags.push(UnitTag.TAUNT);
    nearer.stats.currentHp = 1;
    const state = makeState([attacker, ordinary, farther, nearer]);
    vi.spyOn(unitActions, 'getTauntRestrictedAttackTargets').mockReturnValueOnce([ordinary]);

    const result = runEnemyTurn(state, { trace, slotId: 'qkp5' });
    expect(result.events).toContainEqual(expect.objectContaining({
      type: 'ENEMY_ATTACK',
      attackerId: attacker.id,
      defenderId: nearer.id,
      defenderPosition: nearer.position,
    }));
    expect(result.events).toContainEqual(expect.objectContaining({
      type: 'UNIT_DEATH', unitId: nearer.id, position: nearer.position, faction: Faction.PLAYER,
    }));
    expect(result.finalState.units[ordinary.id].stats.currentHp).toBe(ordinary.stats.currentHp);
    if (result.trace) {
      const row = result.trace.rows[0];
      const targetIndex = row[AI_ROW_COLUMNS.indexOf('tgtIdx')];
      expect(result.trace.units.find(unit => unit[0] === targetIndex)?.[1]).toBe(nearer.id);
      expect(row[AI_ROW_COLUMNS.indexOf('tgtX')]).toBe(nearer.position.x);
      expect(row[AI_ROW_COLUMNS.indexOf('tgtY')]).toBe(nearer.position.y);
      expect(row[AI_ROW_COLUMNS.indexOf('dmg')]).toBe(nearer.stats.currentHp);
      expect(Number(row[AI_ROW_COLUMNS.indexOf('flags')]) & getOutcomeBitMask(['KILL'])).not.toBe(0);
    }
  });

  it('does not emit an attack when a selected in-range target is no longer legal', () => {
    const attacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    const underground = makeUnit(UnitType.GUARD, { x: 6, y: 5 });
    underground.tunnelState = 'UNDERGROUND';
    const { events, finalState } = runEnemyTurn(makeState([attacker, underground]));

    expect(events.some(event => event.type === 'ENEMY_ATTACK')).toBe(false);
    expect(finalState.units[underground.id].stats.currentHp).toBe(underground.stats.currentHp);
    expect(finalState.units[attacker.id].hasAttackedThisTurn).toBe(false);
  });
});

describe('cave monster movement attack Taunt targeting', () => {
  it.each([false, true])('attacks Taunt after chasing an ordinary player and traces the attacked unit (kill=%s)', kill => {
    const monster = makeUnit(UnitType.CAVE_MONSTER, { x: 5, y: 5 }, Faction.ENEMY);
    const ordinary = makeUnit(UnitType.GUARD, { x: 7, y: 5 });
    const taunt = makeUnit(UnitType.GUARD, { x: 7, y: 6 });
    taunt.tags.push(UnitTag.TAUNT);
    if (kill) taunt.stats.currentHp = 1;
    const state = makeState([monster, ordinary, taunt]);
    state.activeCaveEncounters = [{ mountainTileId: '5,5', monsterId: monster.id }];
    for (let y = 4; y <= 6; y++) {
      for (let x = 4; x <= 6; x++) {
        if ((x === 5 && y === 5) || (x === 6 && y === 5)) continue;
        state.grid[y][x].terrainType = TileType.CANYON;
      }
    }

    const { events, finalState, trace } = runEnemyTurn(state, { trace: true, slotId: 'qkp5' });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'ENEMY_MOVE', unitId: monster.id, to: { x: 6, y: 5 },
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: 'ENEMY_ATTACK', attackerId: monster.id, defenderId: taunt.id, defenderPosition: taunt.position,
    }));
    expect(finalState.units[ordinary.id].stats.currentHp).toBe(ordinary.stats.currentHp);
    const row = trace!.rows.find(row => row[3] === getActionCode('CM_MOVE_AND_ATTACK'))!;
    expect(row).toBeDefined();
    expect(trace!.units.find(unit => unit[0] === row[13])?.[1]).toBe(taunt.id);
    expect([row[14], row[15]]).toEqual([taunt.position.x, taunt.position.y]);
    expect(row[16]).toBe(edgeCircleDistance(monster.position.x, monster.position.y, taunt.position.x, taunt.position.y));
    expect(row[21]).toBe(taunt.stats.currentHp - (finalState.units[taunt.id]?.stats.currentHp ?? 0));
    expect(row[23] & getOutcomeBitMask(['KILL'])).toBe(kill ? getOutcomeBitMask(['KILL']) : 0);
    if (kill) expect(trace!.units.find(unit => unit[1] === taunt.id)?.[8]).toBe('KILLED');
  });
});

describe('enemy AI lost roost provenance', () => {
  it.each(['attack', 'capture', 'return-home'] as const)('snapshots removed building type on %s', mode => {
    const cave = makeCave({ x: 5, y: 5 });
    const drake = makeUnit(UnitType.CRYSTAL_DRAKE, { x: 5, y: 15 });
    drake.roostBuildingId = cave.id;
    const attacker = makeUnit(
      mode === 'return-home' ? UnitType.CAVE_MONSTER : UnitType.LAVA_GRUNT,
      mode === 'attack' ? { x: 4, y: 5 } : cave.position,
      Faction.ENEMY,
    );
    if (mode === 'attack') {
      cave.hp = 1;
      cave.combatStats = { attack: 0, defense: 0, attackRange: 1 };
    }
    const state = makeState([attacker, drake], [cave]);
    if (mode === 'return-home') {
      state.activeCaveEncounters = [{ mountainTileId: '5,5', monsterId: attacker.id }];
      state.grid[5][5].terrainType = TileType.MOUNTAIN;
    }

    const { events, finalState } = runEnemyTurn(state);
    expect(finalState.buildings[cave.id]).toBeUndefined();
    expect(finalState.units[drake.id]).toBeUndefined();
    const deathIndex = events.findIndex(event => event.type === 'UNIT_DEATH' && event.unitId === drake.id);
    expect(events[deathIndex]).toMatchObject({
      type: 'UNIT_DEATH',
      unitId: drake.id,
      position: drake.position,
      faction: Faction.PLAYER,
      lostRoostBuildingType: BuildingType.CRYSTAL_CAVE,
    });
    const causeIndex = events.findIndex(event =>
      mode === 'attack' ? event.type === 'UNIT_ATTACK_BUILDING'
        : mode === 'capture' ? event.type === 'BUILDING_CAPTURE'
          : event.type === 'CAVE_MONSTER_RETREAT');
    expect(causeIndex).toBeGreaterThanOrEqual(0);
    expect(mode === 'return-home' ? deathIndex < causeIndex : deathIndex > causeIndex).toBe(true);
  });
});

describe('enemy capture objectives', () => {
  it('ranks capture or approach first in the controlled safe-opportunity set', () => {
    const scenarios = [
      {
        name: 'empty economy building',
        unitPosition: { x: 3, y: 5 },
        buildings: [makePlayerBuilding(BuildingType.MINE, { x: 4, y: 5 })],
        expectedBuildingIndex: 0,
      },
      {
        name: 'farther Stronghold over nearby economy',
        unitPosition: { x: 2, y: 5 },
        buildings: [
          makePlayerBuilding(BuildingType.MINE, { x: 3, y: 5 }),
          makePlayerBuilding(BuildingType.STRONGHOLD, { x: 4, y: 5 }),
        ],
        expectedBuildingIndex: 1,
      },
      {
        name: 'Stronghold',
        unitPosition: { x: 3, y: 5 },
        buildings: [makePlayerBuilding(BuildingType.STRONGHOLD, { x: 4, y: 5 })],
        expectedBuildingIndex: 0,
      },
      {
        name: 'Crystal Cave',
        unitPosition: { x: 3, y: 5 },
        buildings: [makeCave({ x: 4, y: 5 })],
        expectedBuildingIndex: 0,
      },
    ];
    let captureRankedFirst = 0;
    let strongholdRankedFirst = 0;
    let otherBuildingRankedFirst = 0;

    for (const scenario of scenarios) {
      const builder = makeUnit(UnitType.LAVA_GRUNT, scenario.unitPosition, Faction.ENEMY);
      const state = makeState([builder], scenario.buildings);
      const ranked = computeUnitAiScores(state, builder.id, true);
      const expectedBuilding = scenario.buildings[scenario.expectedBuildingIndex];
      const objective = ranked.find((candidate) =>
        candidate.type === 'MOVE_TO_PLAYER_BUILDING'
        && candidate.targetBuildingId === expectedBuilding.id);

      expect(objective, scenario.name).toBeDefined();
      expect(objective!.traceTerms!.reduce((sum, [, value]) => sum + value, 0))
        .toBe(objective!.score);
      if (
        ranked[0]?.type === 'MOVE_TO_PLAYER_BUILDING'
        && ranked[0].targetBuildingId === expectedBuilding.id
      ) {
        captureRankedFirst++;
        if (expectedBuilding.type === BuildingType.STRONGHOLD) strongholdRankedFirst++;
        else otherBuildingRankedFirst++;
      }
    }

    const strongholdCount = scenarios.filter(scenario =>
      scenario.buildings[scenario.expectedBuildingIndex].type === BuildingType.STRONGHOLD,
    ).length;
    const otherBuildingCount = scenarios.length - strongholdCount;
    expect(captureRankedFirst).toBe(scenarios.length);
    expect(captureRankedFirst / scenarios.length).toBeGreaterThan(0.5);
    expect(strongholdRankedFirst).toBe(strongholdCount);
    expect(otherBuildingRankedFirst).toBe(otherBuildingCount);
  });

  it('does not approach an occupied or unreachable target and lets an immediate kill take priority', () => {
    const stronghold = makePlayerBuilding(BuildingType.STRONGHOLD, { x: 5, y: 5 });
    const defender = makeUnit(UnitType.GUARD, stronghold.position);
    const blockedBuilder = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    const occupiedState = makeState([blockedBuilder, defender], [stronghold]);
    expect(computeUnitAiScores(occupiedState, blockedBuilder.id)
      .some(candidate => candidate.type === 'MOVE_TO_PLAYER_BUILDING'
        && candidate.targetBuildingId === stronghold.id)).toBe(false);

    const cave = makeCave({ x: 4, y: 7 });
    const routeBuilder = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 4 }, Faction.ENEMY);
    const routeState = makeState([routeBuilder], [cave]);
    for (const tile of routeState.grid[5]) tile.terrainType = TileType.WATER;
    expect(computeUnitAiScores(routeState, routeBuilder.id)
      .some(candidate => candidate.type === 'MOVE_TO_PLAYER_BUILDING'
        && candidate.targetBuildingId === cave.id)).toBe(false);

    const caveForKill = makeCave({ x: 3, y: 4 });
    const combatBuilder = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 4 }, Faction.ENEMY);
    const vulnerablePlayer = makeUnit(UnitType.GUARD, { x: 5, y: 4 });
    vulnerablePlayer.stats.currentHp = 1;
    const combatState = makeState([combatBuilder, vulnerablePlayer], [caveForKill]);
    expect(computeUnitAiScores(combatState, combatBuilder.id)[0]?.type).toBe('ATTACK_UNIT');
  });

  it('moves onto a cave this turn and waits until the next turn to capture it', () => {
    const builder = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    const drake = makeUnit(UnitType.CRYSTAL_DRAKE, { x: 8, y: 10 });
    const cave = makeCave({ x: 4, y: 5 });
    drake.roostBuildingId = cave.id;
    const result = runEnemyTurn(makeState([builder, drake], [cave]));

    expect(result.finalState.units[builder.id].position).toEqual(cave.position);
    expect(result.finalState.buildings[cave.id].faction).toBe(Faction.PLAYER);
    expect(result.events.some(event => event.type === 'BUILDING_CAPTURE' && event.buildingId === cave.id))
      .toBe(false);

    const nextTurnBuilder = { ...result.finalState.units[builder.id], hasMovedThisTurn: false };
    const nextTurnState = {
      ...result.finalState,
      turn: result.finalState.turn + 1,
      units: { ...result.finalState.units, [builder.id]: nextTurnBuilder },
    };
    expect(computeUnitAiScores(nextTurnState, builder.id)[0]?.type).toBe('CAPTURE_BUILDING');
    const captureResult = runEnemyTurn(nextTurnState);
    expect(captureResult.finalState.buildings[cave.id]).toBeUndefined();
    expect(captureResult.events.some(event =>
      event.type === 'BUILDING_CAPTURE' && event.buildingId === cave.id,
    )).toBe(true);
    expect(captureResult.finalState.units[drake.id]).toBeUndefined();
    const captureIndex = captureResult.events.findIndex(event =>
      event.type === 'BUILDING_CAPTURE' && event.buildingId === cave.id,
    );
    const drakeDeathIndex = captureResult.events.findIndex(event =>
      event.type === 'UNIT_DEATH' && event.unitId === drake.id,
    );
    expect(captureResult.events[drakeDeathIndex]).toMatchObject({
      type: 'UNIT_DEATH',
      lostRoostBuildingType: BuildingType.CRYSTAL_CAVE,
    });
    expect(captureIndex).toBeLessThan(drakeDeathIndex);
  });

  it('ranks a legal Stronghold completion ahead of approach and incidental actions', () => {
    const stronghold = makePlayerBuilding(BuildingType.STRONGHOLD, { x: 4, y: 5 });
    const builder = makeUnit(UnitType.LAVA_GRUNT, stronghold.position, Faction.ENEMY);
    const ranked = computeUnitAiScores(makeState([builder], [stronghold]), builder.id, true);

    expect(ranked[0]).toMatchObject({
      type: 'CAPTURE_BUILDING',
      targetBuildingId: stronghold.id,
    });
  });
});
