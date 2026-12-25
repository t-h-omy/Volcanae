import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_RECRUITMENT, ENEMY_WAVE_THEME, MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { triggerSanctumCollapse } from '../captureSystem';
import { BuildingType, DestroyBehavior, Faction, TileType, UnitType } from '../types';
import type { Building, GameState, Tile, Unit } from '../types';
import {
  applyThemeToFoggedUnits,
  assignPercents,
  generateReadPlayerTheme,
  generateRandomTheme,
  pickUnitFromTheme,
  scoreCountersForPlayer,
  rollNextWaveTheme,
  setWaveThemeRandomSource,
  signature,
} from '../waveThemeSystem';

const LOOKAHEAD_TEST_ITERATIONS = 250;

function sequenceRng(values: number[]): () => number {
  let idx = 0;
  return () => {
    if (values.length === 0) return 0.5;
    const value = values[idx % values.length];
    idx += 1;
    return value;
  };
}

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeTile(x: number, y: number, isRevealed = true): Tile {
  return {
    position: { x, y },
    isRevealed,
    buildingId: null,
    unitId: null,
    isLava: false,
    isLavaPreview: false,
    isRuin: false,
    isStrongholdRuin: false,
    terrainType: TileType.PLAINS,
  };
}

function makeGrid(): Tile[][] {
  return Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => makeTile(x, y, true)),
  );
}

function makeEnemyUnit(id: string, type: UnitType, x: number, y: number): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id,
    type,
    faction: Faction.ENEMY,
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
  };
}

function makeSanctum(id: string, y: number, faction: Faction = Faction.ENEMY): Building {
  return {
    id,
    type: BuildingType.INFERNALSANCTUM,
    faction,
    position: { x: 4, y },
    hp: 100,
    maxHp: 100,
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
    destroyBehavior: DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  };
}

function makeState(ember: number): GameState {
  return {
    ember,
    units: {},
    buildings: {},
    grid: makeGrid(),
    turn: 1,
    activeWaveTheme: { entries: [], isReadPlayer: false },
    readPlayerThemeCount: 0,
    lastThemeSignature: null,
    portals: {},
  } as unknown as GameState;
}

function addFoggedEnemy(state: GameState, unit: Unit): void {
  const { x, y } = unit.position;
  state.units[unit.id] = unit;
  state.grid[y][x].unitId = unit.id;
  state.grid[y][x].isRevealed = false;
}

function expectValidTileUnitRefs(state: GameState): void {
  for (const tile of state.grid.flat()) {
    if (tile.unitId !== null) {
      expect(state.units[tile.unitId]?.position).toEqual(tile.position);
    }
  }
}

const gruntTheme = { entries: [{ type: UnitType.LAVA_GRUNT, percent: 100 }], isReadPlayer: false };

function findLookaheadScenario(): { ember: number; unlocked: UnitType; locked: UnitType } {
  const lookahead = ENEMY_WAVE_THEME.UNLOCK_LOOKAHEAD;
  const allTypes = Object.entries(UNIT_DEFINITIONS) as [UnitType, typeof UNIT_DEFINITIONS[UnitType]][];
  const unlockLevels = [...new Set(allTypes
    .map(([, def]) => def.enemyUnlockEmber)
    .filter((unlock): unlock is number => unlock !== undefined))]
    .sort((a, b) => a - b);

  for (const ember of unlockLevels) {
    const locked = allTypes.find(
      ([, def]) => def.themeEligible !== false && def.enemyUnlockEmber === ember + lookahead,
    )?.[0];
    const unlocked = allTypes.find(
      ([, def]) => def.themeEligible !== false && def.enemyUnlockEmber !== undefined && def.enemyUnlockEmber <= ember,
    )?.[0];
    if (locked && unlocked) return { ember, locked, unlocked };
  }
  throw new Error('Expected unlock tiers with at least one lookahead-locked unit type for test setup');
}

describe('waveThemeSystem', () => {
  afterEach(() => {
    setWaveThemeRandomSource();
  });

  it('limits living enemy Siege globally and frees a slot after death', () => {
    setWaveThemeRandomSource(() => 0);
    const state = makeState(UNIT_DEFINITIONS.LAVA_SIEGE.enemyUnlockEmber!);
    state.activeWaveTheme = {
      entries: [
        { type: UnitType.LAVA_SIEGE, percent: 90 },
        { type: UnitType.LAVA_GRUNT, percent: 10 },
      ],
      isReadPlayer: false,
    };
    const building = { type: BuildingType.LAVALAIR, position: { x: 4, y: 5 } };
    for (let i = 0; i < ENEMY_WAVE_THEME.LAVA_SIEGE_GLOBAL_LIVE_CAP; i++) {
      expect(pickUnitFromTheme(state, building)).toBe(UnitType.LAVA_SIEGE);
      const siege = makeEnemyUnit(`siege-${i}`, UnitType.LAVA_SIEGE, i, 20 + i);
      state.units[siege.id] = siege;
    }
    expect(pickUnitFromTheme(state, building)).toBe(UnitType.LAVA_GRUNT);
    state.units['siege-0'].stats.currentHp = 0;
    expect(pickUnitFromTheme(state, building)).toBe(UnitType.LAVA_SIEGE);
  });

  it('keeps hidden Siege replacement net neutral even above the cap', () => {
    setWaveThemeRandomSource(() => 0);
    const state = makeState(UNIT_DEFINITIONS.LAVA_SIEGE.enemyUnlockEmber!);
    for (let i = 0; i < ENEMY_WAVE_THEME.LAVA_SIEGE_GLOBAL_LIVE_CAP + 1; i++) {
      const siege = makeEnemyUnit(`siege-${i}`, UnitType.LAVA_SIEGE, i, 20);
      state.units[siege.id] = siege;
      state.grid[20][i].unitId = siege.id;
    }
    state.grid[20][0].isRevealed = false;
    const grunt = makeEnemyUnit('grunt', UnitType.LAVA_GRUNT, 0, 21);
    addFoggedEnemy(state, grunt);
    applyThemeToFoggedUnits(state, {
      entries: [{ type: UnitType.LAVA_SIEGE, percent: 100 }],
      isReadPlayer: false,
    });
    expect(Object.values(state.units).filter((unit) => unit.type === UnitType.LAVA_SIEGE))
      .toHaveLength(ENEMY_WAVE_THEME.LAVA_SIEGE_GLOBAL_LIVE_CAP + 1);
    expect(state.units.grunt).toBeDefined();
    expect(state.units['siege-1']).toBeDefined();
    expect(state.units[state.grid[20][0].unitId!].type).toBe(UnitType.LAVA_SIEGE);
  });

  it('uses the normal fallback when the only theme type is capped', () => {
    const state = makeState(UNIT_DEFINITIONS.LAVA_SIEGE.enemyUnlockEmber!);
    state.activeWaveTheme = {
      entries: [{ type: UnitType.LAVA_SIEGE, percent: 100 }],
      isReadPlayer: false,
    };
    for (let i = 0; i < ENEMY_WAVE_THEME.LAVA_SIEGE_GLOBAL_LIVE_CAP; i++) {
      const siege = makeEnemyUnit(`siege-${i}`, UnitType.LAVA_SIEGE, i, 20);
      state.units[siege.id] = siege;
    }
    expect(pickUnitFromTheme(state, { type: BuildingType.LAVALAIR, position: { x: 4, y: 5 } }))
      .toBe(UnitType.LAVA_GRUNT);
    expect(pickUnitFromTheme(state, { type: BuildingType.INFERNALSANCTUM, position: { x: 4, y: 5 } }))
      .toBe(UnitType.LAVA_RIDER);
  });

  it('keeps theme shape in bounds and excludes EMBERLING/CAVE_MONSTER', () => {
    setWaveThemeRandomSource(sequenceRng([0.93, 0.11, 0.42, 0.8, 0.19, 0.77, 0.33]));
    const state = makeState(7);
    const theme = generateRandomTheme(state);

    expect(theme.entries.length).toBeGreaterThanOrEqual(ENEMY_WAVE_THEME.MIN_UNIT_TYPES);
    expect(theme.entries.length).toBeLessThanOrEqual(ENEMY_WAVE_THEME.MAX_UNIT_TYPES);
    expect(theme.entries.reduce((sum, entry) => sum + entry.percent, 0)).toBe(100);

    for (const entry of theme.entries) {
      const cap = UNIT_DEFINITIONS[entry.type].maxThemePercent ?? 100;
      expect(entry.percent).toBeGreaterThanOrEqual(ENEMY_WAVE_THEME.MIN_UNIT_PERCENT);
      expect(entry.percent).toBeLessThanOrEqual(cap);
      expect(entry.type).not.toBe(UnitType.EMBERLING);
      expect(entry.type).not.toBe(UnitType.CAVE_MONSTER);
    }
  });

  it('adds filler to single-type random themes using the 1-type filler range', () => {
    const range = ENEMY_WAVE_THEME.FILLER_PERCENT_RANGE_BY_THEME_SIZE[1];
    const rngSequences = [
      [0, 0.12, 0.74, 0.41, 0.27],
      [0, 0.83, 0.19, 0.66, 0.08],
    ];

    for (const sequence of rngSequences) {
      setWaveThemeRandomSource(sequenceRng(sequence));
      const state = makeState(10);
      const theme = generateRandomTheme(state);

      expect(theme.entries.length).toBe(2);
      const fillerEntries = theme.entries.filter(
        (entry) => entry.percent >= range.min && entry.percent <= range.max,
      );
      expect(fillerEntries).toHaveLength(1);
      expect(theme.entries.some((entry) => entry.percent > range.max)).toBe(true);
    }
  });

  it('keeps 2-type and 3-type random themes unchanged (no filler by default)', () => {
    const state = makeState(10);

    setWaveThemeRandomSource(sequenceRng([0.5, 0.12, 0.74, 0.41, 0.27]));
    const twoTypeTheme = generateRandomTheme(state);
    expect(twoTypeTheme.entries.length).toBe(2);

    setWaveThemeRandomSource(sequenceRng([0.95, 0.12, 0.74, 0.41, 0.27]));
    const threeTypeTheme = generateRandomTheme(state);
    expect(threeTypeTheme.entries.length).toBe(3);
  });

  it('supports lookahead picks, never exceeds lookahead, and keeps at least one unlocked type', () => {
    setWaveThemeRandomSource(lcg(12345));
    const scenario = findLookaheadScenario();
    const state = makeState(scenario.ember);
    const lookahead = ENEMY_WAVE_THEME.UNLOCK_LOOKAHEAD;
    let foundLookaheadPick = false;
    for (let i = 0; i < LOOKAHEAD_TEST_ITERATIONS; i++) {
      const theme = generateRandomTheme(state);
      let hasUnlocked = false;
      for (const entry of theme.entries) {
        const unlock = UNIT_DEFINITIONS[entry.type].enemyUnlockEmber;
        expect(unlock).toBeDefined();
        expect(unlock!).toBeLessThanOrEqual(state.ember + lookahead);
        if (unlock === state.ember + lookahead) foundLookaheadPick = true;
        if (unlock! <= state.ember) hasUnlocked = true;
      }
      expect(hasUnlocked).toBe(true);
    }
    expect(foundLookaheadPick).toBe(true);
  });

  it('read-player themes always keep at least one currently unlocked type', () => {
    setWaveThemeRandomSource(lcg(7));
    const state = makeState(findLookaheadScenario().ember);
    const theme = generateReadPlayerTheme(state);
    expect(theme.entries.some((entry) => {
      const unlock = UNIT_DEFINITIONS[entry.type].enemyUnlockEmber;
      return unlock !== undefined && unlock <= state.ember;
    })).toBe(true);
  });

  it('counts every Mage path in AI counter scoring', () => {
    const ember = 100;
    const baseline = makeState(ember);
    const spearman = makeEnemyUnit('player-spearman', UnitType.SPEARMAN, 4, 4);
    spearman.faction = Faction.PLAYER;
    baseline.units[spearman.id] = spearman;
    const baselineLancerScore = scoreCountersForPlayer(baseline)
      .find((entry) => entry.type === UnitType.LANCER)!.score;

    for (const mageType of [UnitType.CRYSTAL_MAGE, UnitType.NECROMANCER, UnitType.EMBER_CULTIST]) {
      const state = makeState(ember);
      const mage = makeEnemyUnit(`player-${mageType}`, mageType, 4, 4);
      mage.faction = Faction.PLAYER;
      state.units[spearman.id] = spearman;
      state.units[mage.id] = mage;

      expect(scoreCountersForPlayer(state).find((entry) => entry.type === UnitType.LANCER)!.score)
        .toBe(baselineLancerScore + AI_RECRUITMENT.LANCER_BONUS_MAGE_PRESENT);
    }
  });

  it('respects RIFT_LORD maxThemePercent and maxAlivePerZone cap', () => {
    setWaveThemeRandomSource(sequenceRng([0.25, 0.9, 0.4, 0.8, 0.2]));
    const state = makeState(9);
    const entries = assignPercents([UnitType.RIFT_LORD, UnitType.LAVA_GRUNT], state);
    const riftEntry = entries.find((entry) => entry.type === UnitType.RIFT_LORD);
    expect(riftEntry).toBeDefined();
    expect(riftEntry!.percent).toBeLessThanOrEqual(UNIT_DEFINITIONS[UnitType.RIFT_LORD].maxThemePercent!);

    const existingRift = makeEnemyUnit('rift_1', UnitType.RIFT_LORD, 4, 5);
    state.units[existingRift.id] = existingRift;
    state.activeWaveTheme = { entries: [{ type: UnitType.RIFT_LORD, percent: 100 }], isReadPlayer: false };
    const pick = pickUnitFromTheme(state, { type: BuildingType.LAVALAIR, position: { x: 4, y: 5 } });
    expect(pick).not.toBe(UnitType.RIFT_LORD);
  });

  it('avoids identical consecutive signatures except when forced and keeps read-player count in range', () => {
    setWaveThemeRandomSource(lcg(987654321));
    const state = makeState(10);
    const sanctums = [makeSanctum('s1', 5), makeSanctum('s2', 12), makeSanctum('s3', 19), makeSanctum('s4', 26)];
    for (const sanctum of sanctums) state.buildings[sanctum.id] = sanctum;

    for (let roll = 0; roll < sanctums.length; roll++) {
      const previousSignature = state.lastThemeSignature;
      const readBefore = state.readPlayerThemeCount;
      const remainingSanctums = Object.values(state.buildings).filter(
        (b) => b.faction === Faction.ENEMY && b.type === BuildingType.INFERNALSANCTUM,
      ).length;
      const forcedRead = readBefore < ENEMY_WAVE_THEME.READ_PLAYER_MAX_PER_GAME
        && (ENEMY_WAVE_THEME.READ_PLAYER_MIN_PER_GAME - readBefore) >= remainingSanctums;

      const next = rollNextWaveTheme(state);
      const nextSignature = signature(next);
      if (previousSignature !== null && previousSignature === nextSignature) {
        expect(forcedRead).toBe(true);
      }

      const toCapture = Object.values(state.buildings).find(
        (b) => b.faction === Faction.ENEMY && b.type === BuildingType.INFERNALSANCTUM,
      );
      if (toCapture) toCapture.faction = Faction.PLAYER;
    }

    expect(state.readPlayerThemeCount).toBeGreaterThanOrEqual(ENEMY_WAVE_THEME.READ_PLAYER_MIN_PER_GAME);
    expect(state.readPlayerThemeCount).toBeLessThanOrEqual(ENEMY_WAVE_THEME.READ_PLAYER_MAX_PER_GAME);
  });

  it('launders only fogged enemy units and never launders into excluded unit types', () => {
    setWaveThemeRandomSource(lcg(42));
    const state = makeState(10);
    const foggedEnemy = makeEnemyUnit('fogged_enemy', UnitType.LAVA_GRUNT, 1, 5);
    const revealedEnemy = makeEnemyUnit('revealed_enemy', UnitType.LAVA_ARCHER, 2, 5);
    const secondFoggedEnemy = makeEnemyUnit('fogged_enemy_2', UnitType.LAVA_SIEGE, 3, 5);
    state.units[foggedEnemy.id] = foggedEnemy;
    state.units[revealedEnemy.id] = revealedEnemy;
    state.units[secondFoggedEnemy.id] = secondFoggedEnemy;

    state.grid[5][1].isRevealed = false;
    state.grid[5][1].unitId = foggedEnemy.id;
    state.grid[5][2].isRevealed = true;
    state.grid[5][2].unitId = revealedEnemy.id;
    state.grid[5][3].isRevealed = false;
    state.grid[5][3].unitId = secondFoggedEnemy.id;

    const theme = generateRandomTheme(state);
    applyThemeToFoggedUnits(state, theme);

    expect(state.units[revealedEnemy.id]).toBeDefined();
    expect(state.grid[5][2].unitId).toBe(revealedEnemy.id);

    const foggedTileUnitIds = [state.grid[5][1].unitId, state.grid[5][3].unitId];
    for (const unitId of foggedTileUnitIds) {
      expect(unitId).toBeTruthy();
      const unitType = state.units[unitId!].type;
      expect(unitType).not.toBe(UnitType.EMBERLING);
      expect(unitType).not.toBe(UnitType.CAVE_MONSTER);
    }
  });

  it('does not overwrite a living unit with a legacy theme ID', async () => {
    vi.resetModules();
    const { applyThemeToFoggedUnits: convert } = await import('../waveThemeSystem');
    const state = makeState(10);
    const fogged = makeEnemyUnit('fogged', UnitType.LAVA_ARCHER, 1, 5);
    const legacy = makeEnemyUnit('wave_theme_enemy_1', UnitType.LAVA_GRUNT, 2, 5);
    addFoggedEnemy(state, fogged);
    addFoggedEnemy(state, legacy);
    state.grid[5][2].isRevealed = true;

    convert(state, gruntTheme);

    expect(state.units[legacy.id]).toBe(legacy);
    expect(state.units[fogged.id]).toBeUndefined();
    expect(Object.keys(state.units)).toHaveLength(2);
    expectValidTileUnitRefs(state);
  });

  it.each(['DIGGING_IN', 'UNDERGROUND', 'EMERGING'] as const)(
    'does not convert a fogged enemy in tunnel state %s',
    (tunnelState) => {
      const state = makeState(10);
      const unit = makeEnemyUnit('tunneling', UnitType.LAVA_ARCHER, 1, 5);
      unit.tunnelState = tunnelState;
      addFoggedEnemy(state, unit);

      applyThemeToFoggedUnits(state, gruntTheme);

      expect(state.units[unit.id]).toBe(unit);
      expect(state.grid[5][1].unitId).toBe(unit.id);
    },
  );

  it('does not convert a fogged enemy whose tile references another unit', () => {
    const state = makeState(10);
    const occupant = makeEnemyUnit('cave', UnitType.CAVE_MONSTER, 1, 5);
    const untracked = makeEnemyUnit('untracked', UnitType.LAVA_ARCHER, 1, 5);
    addFoggedEnemy(state, occupant);
    state.units[untracked.id] = untracked;

    applyThemeToFoggedUnits(state, gruntTheme);

    expect(state.units[untracked.id]).toBe(untracked);
    expect(state.grid[5][1].unitId).toBe(occupant.id);
  });

  it('keeps tile references valid across restarts and Sanctum collapse', async () => {
    vi.resetModules();
    const first = await import('../waveThemeSystem');
    const state = makeState(10);
    state.zoneLockoutUntilTurn = {};
    state.turnsUntilLavaAdvance = 1;
    const y = MAP.GRID_HEIGHT - MAP.LAVA_BUFFER_ROWS - MAP.ZONE_HEIGHT;
    for (const x of [1, 2, 3]) {
      addFoggedEnemy(state, makeEnemyUnit(`archer_${x}`, UnitType.LAVA_ARCHER, x, y));
    }
    const cave = makeEnemyUnit('cave', UnitType.CAVE_MONSTER, 4, y);
    addFoggedEnemy(state, cave);

    first.applyThemeToFoggedUnits(state, gruntTheme);
    const initialIds = [1, 2, 3].map((x) => state.grid[y][x].unitId);
    for (const id of initialIds) {
      expect(state.units[id!]?.type).toBe(UnitType.LAVA_GRUNT);
    }
    state.grid[y][1].isRevealed = true;

    vi.resetModules();
    const second = await import('../waveThemeSystem');
    second.applyThemeToFoggedUnits(state, gruntTheme);

    expect(state.grid[y][1].unitId).toBe(initialIds[0]);
    for (const x of [2, 3]) {
      expect(state.grid[y][x].unitId).not.toBe(initialIds[x - 1]);
    }
    expect(Object.keys(state.units)).toHaveLength(4);
    expectValidTileUnitRefs(state);

    triggerSanctumCollapse(state, { x: 0, y }, []);

    expect(Object.keys(state.units)).toEqual([cave.id]);
    const zoneTiles = state.grid.slice(y, y + MAP.ZONE_HEIGHT).flat();
    expect(zoneTiles.flatMap((tile) => tile.unitId === null ? [] : [tile.unitId])).toEqual([cave.id]);
    expectValidTileUnitRefs(state);
  });

  it('keeps locked lookahead entries out of spawn/laundering until ember reaches unlock', () => {
    const scenario = findLookaheadScenario();
    const state = makeState(scenario.ember);
    const { unlocked, locked } = scenario;
    const lockEmber = UNIT_DEFINITIONS[locked].enemyUnlockEmber!;

    state.activeWaveTheme = {
      entries: [
        { type: locked, percent: 99 },
        { type: unlocked, percent: 1 },
      ],
      isReadPlayer: false,
    };

    setWaveThemeRandomSource(sequenceRng([0]));
    const beforeSpawnPick = pickUnitFromTheme(state, { type: BuildingType.LAVALAIR, position: { x: 4, y: 5 } });
    expect(beforeSpawnPick).toBe(unlocked);

    const beforeUnit = makeEnemyUnit('before_launder', unlocked, 1, 5);
    state.units[beforeUnit.id] = beforeUnit;
    state.grid[5][1].isRevealed = false;
    state.grid[5][1].unitId = beforeUnit.id;
    setWaveThemeRandomSource(sequenceRng([0]));
    applyThemeToFoggedUnits(state, state.activeWaveTheme);
    const beforeUnitId = state.grid[5][1].unitId!;
    expect(state.units[beforeUnitId].type).toBe(unlocked);

    state.ember = lockEmber;

    setWaveThemeRandomSource(sequenceRng([0]));
    const afterSpawnPick = pickUnitFromTheme(state, { type: BuildingType.LAVALAIR, position: { x: 4, y: 5 } });
    expect(afterSpawnPick).toBe(locked);

    const afterUnit = makeEnemyUnit('after_launder', unlocked, 3, 5);
    state.units[afterUnit.id] = afterUnit;
    state.grid[5][3].isRevealed = false;
    state.grid[5][3].unitId = afterUnit.id;
    setWaveThemeRandomSource(sequenceRng([0]));
    applyThemeToFoggedUnits(state, state.activeWaveTheme);
    const afterUnitId = state.grid[5][3].unitId!;
    expect(state.units[afterUnitId].type).toBe(locked);
  });
});
