import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { resolveAttack, resolveAttackOnBuilding } from '../combatSystem';
import { MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { BuildingType, DestroyBehavior, Faction, TileStatus, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Position, Tile, Unit } from '../types';

function unit(id: string, type: UnitType, faction: Faction, position: Position): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id, type, faction, position,
    stats: {
      maxHp: def.maxHp, currentHp: def.maxHp, attack: def.attack, defense: def.defense,
      attackRange: def.attackRange, moveRange: def.moveRange, discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange, movementActions: def.movementActions,
    },
    tags: [...def.tags],
    hasMovedThisTurn: false, hasAttackedThisTurn: false, hasCapturedThisTurn: false,
    hasConstructedThisTurn: false, hasDestroyedThisTurn: false, hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false, bloodlustAttackAvailable: false,
    xp: 0, level: 1, pinnedUntilTurn: 0, distractionDefPenalty: 0, lastMovedTurn: 0,
  };
}

function setup() {
  const skeleton = unit('skeleton', UnitType.SKELETON, Faction.PLAYER, { x: 3, y: 5 });
  const grunt = unit('grunt', UnitType.LAVA_GRUNT, Faction.ENEMY, { x: 4, y: 5 });
  const grid: Tile[][] = Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => ({
      position: { x, y }, isRevealed: true, buildingId: null, unitId: null,
      isLava: false, isLavaPreview: false, isRuin: false, isStrongholdRuin: false,
      terrainType: TileType.PLAINS, status: null,
    })),
  );
  grid[skeleton.position.y][skeleton.position.x].unitId = skeleton.id;
  grid[grunt.position.y][grunt.position.x].unitId = grunt.id;
  const state = {
    units: { [skeleton.id]: skeleton, [grunt.id]: grunt }, grid, buildings: {}, portals: {},
    turn: 1, ember: 0, arcaneCrystals: 0, techFlags: [], pendingBrandmarkTransforms: [],
    activeCaveEncounters: [],
    gameStats: { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0, enemyBuildingsDestroyed: 0 },
  } as unknown as GameState;
  return { state, skeleton, grunt };
}

describe('Numb', () => {
  it('prevents retaliation without changing damage to the defender', () => {
    const { state, skeleton, grunt } = setup();
    let numbResult: ReturnType<typeof resolveAttack>;
    const numbState = produce(state, (draft) => {
      numbResult = resolveAttack(draft, skeleton.id, grunt.id, true);
    });
    let normalResult: ReturnType<typeof resolveAttack>;
    const normalState = produce(state, (draft) => {
      draft.units[skeleton.id].tags = draft.units[skeleton.id].tags.filter((tag) => tag !== UnitTag.NUMB);
      normalResult = resolveAttack(draft, skeleton.id, grunt.id, true);
    });
    expect(numbResult!.attackerDamage).toBe(0);
    expect(numbState.units[skeleton.id].stats.currentHp).toBe(skeleton.stats.currentHp);
    expect(normalResult!.attackerDamage).toBeGreaterThan(0);
    expect(normalState.units[skeleton.id].stats.currentHp).toBeLessThan(skeleton.stats.currentHp);
    expect(numbResult!.defenderDamage).toBe(normalResult!.defenderDamage);
    expect(numbState.units[grunt.id].stats.currentHp).toBe(normalState.units[grunt.id].stats.currentHp);
  });

  it('prevents retaliation from an enemy building', () => {
    const { state, skeleton, grunt } = setup();
    const tower: Building = {
      id: 'tower', type: BuildingType.WATCHTOWER, faction: Faction.ENEMY, position: grunt.position,
      hp: 100, maxHp: 100, combatStats: { attack: 40, defense: 40, attackRange: 2 },
      tags: [], destroyBehavior: DestroyBehavior.RUIN, specialistSlot: null, isDisabledForTurns: 0,
      wasAttackedLastEnemyTurn: false, captureProgress: 0, isBeingCapturedBy: null, discoverRadius: 0,
      turnCapturedByPlayer: null, wasEnemyOwnedBeforeCapture: false, hasAttackedThisTurn: false,
      consumesUnitOnCapture: false, populationCount: 0, populationCap: 0, populationGrowthCounter: 0,
      strongholdNobles: 0, emberSpawnCounter: 0, recruitmentQueue: null, resonanceTurnsRemaining: 0,
      spawnCooldownRemaining: 0, lastRecruitmentTurn: 0,
    };
    delete state.units[grunt.id];
    state.grid[grunt.position.y][grunt.position.x].unitId = null;
    state.grid[tower.position.y][tower.position.x].buildingId = tower.id;
    state.buildings[tower.id] = tower;
    let result: ReturnType<typeof resolveAttackOnBuilding>;
    const next = produce(state, (draft) => {
      result = resolveAttackOnBuilding(draft, skeleton.id, tower.id, true);
    });
    expect(result!.attackerDamage).toBe(0);
    expect(result!.buildingDamage).toBeGreaterThan(0);
    expect(next.units[skeleton.id].stats.currentHp).toBe(skeleton.stats.currentHp);
    let normalResult: ReturnType<typeof resolveAttackOnBuilding>;
    produce(state, (draft) => {
      draft.units[skeleton.id].tags = draft.units[skeleton.id].tags.filter((tag) => tag !== UnitTag.NUMB);
      normalResult = resolveAttackOnBuilding(draft, skeleton.id, tower.id, true);
    });
    expect(normalResult!.attackerDamage).toBeGreaterThan(0);
    expect(normalResult!.buildingDamage).toBe(result!.buildingDamage);
  });

  it('still prevents retaliation on a Corrupted tile', () => {
    const { state, skeleton, grunt } = setup();
    state.grid[skeleton.position.y][skeleton.position.x].status = TileStatus.CORRUPTED;
    let result: ReturnType<typeof resolveAttack>;
    const next = produce(state, (draft) => {
      result = resolveAttack(draft, skeleton.id, grunt.id, true);
    });
    expect(next.units[skeleton.id].tags).toContain(UnitTag.NUMB);
    expect(result!.attackerDamage).toBe(0);
    expect(next.units[skeleton.id].stats.currentHp).toBe(skeleton.stats.currentHp);
  });
});
