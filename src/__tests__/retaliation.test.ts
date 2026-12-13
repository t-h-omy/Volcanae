import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { calculateBuildingCombat, calculateCombat, resolveAttack, resolveAttackOnBuilding, resolveBuildingAttack } from '../combatSystem';
import { ABILITIES, MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { applySpecialistEffects, createInitialSpecialists } from '../specialistSystem';
import { getAttackTargets, getUnitAttackRange } from '../unitActions';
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

function setup(attackerPosition: Position = { x: 4, y: 5 }) {
  const attacker = unit('scout', UnitType.SCOUT, Faction.PLAYER, attackerPosition);
  const defender = unit('lord', UnitType.RIFT_LORD, Faction.ENEMY, { x: 3, y: 5 });
  const grid: Tile[][] = Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => ({
      position: { x, y }, isRevealed: true, buildingId: null, unitId: null,
      isLava: false, isLavaPreview: false, isRuin: false, isStrongholdRuin: false,
      terrainType: TileType.PLAINS, status: null,
    })),
  );
  grid[attacker.position.y][attacker.position.x].unitId = attacker.id;
  grid[defender.position.y][defender.position.x].unitId = defender.id;
  const state = {
    units: { [attacker.id]: attacker, [defender.id]: defender }, grid, buildings: {}, portals: {},
    turn: 1, ember: 0, arcaneCrystals: 0, techFlags: [], pendingBrandmarkTransforms: [],
    activeCaveEncounters: [], specialists: createInitialSpecialists(), globalSpecialistStorage: [],
    gameStats: { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0, enemyBuildingsDestroyed: 0 },
  } as unknown as GameState;
  return { state, attacker, defender };
}

function expectCounter(state: GameState, attacker: Unit, defender: Unit, counters: boolean) {
  const preview = calculateCombat(attacker, defender, state);
  let result: ReturnType<typeof resolveAttack>;
  produce(state, draft => { result = resolveAttack(draft, attacker.id, defender.id, true); });
  expect(result!.attackerDamage).toBe(preview.attackerHpLost);
  expect(result!.attackerDamage > 0).toBe(counters);
}

describe('retaliation range', () => {
  it.each([
    ['adjacent', { x: 4, y: 5 }, true],
    ['diagonal', { x: 4, y: 6 }, true],
    ['distant', { x: 5, y: 5 }, false],
  ] as const)('handles a %s Scout attacking a Rift Lord', (_label, position, counters) => {
    const { state, attacker, defender } = setup(position);
    expectCounter(state, attacker, defender, counters);
  });

  describe('combat building retaliation preview', () => {
    it.each([
      ['normal', null, false, false, false, false, 2],
      ['full-health assassin', UnitTag.ASSASSIN, false, false, false, false, 2],
      ['wounded assassin', UnitTag.ASSASSIN, true, false, false, false, 2],
      ['corrupted assassin', UnitTag.ASSASSIN, false, true, false, false, 2],
      ['numb on corruption', UnitTag.NUMB, false, true, false, false, 2],
      ['bloodlust', null, false, false, true, false, 2],
      ['cover against ranged', UnitTag.COVER, false, false, false, false, 2],
      ['cover against melee', UnitTag.COVER, false, false, false, false, 1],
      ['destroyed building', null, false, false, false, true, 2],
      ['out of range', null, false, false, false, false, 0],
    ] as const)('matches resolution for %s', (_label, tag, wounded, corrupted, bloodlust, lethal, range) => {
      const { state, attacker, defender } = setup();
      delete state.units[defender.id];
      state.grid[defender.position.y][defender.position.x].unitId = null;
      const building = {
        id: 'target-tower', type: BuildingType.WATCHTOWER, faction: Faction.ENEMY,
        position: defender.position, hp: lethal ? 1 : wounded ? 99 : 100, maxHp: 100,
        combatStats: { attack: 20, defense: 30, attackRange: range },
        tags: [], destroyBehavior: DestroyBehavior.NONE,
      } as unknown as Building;
      state.buildings[building.id] = building;
      state.grid[building.position.y][building.position.x].buildingId = building.id;
      if (tag) attacker.tags.push(tag);
      attacker.bloodlustAttackAvailable = bloodlust;
      if (corrupted) state.grid[attacker.position.y][attacker.position.x].status = TileStatus.CORRUPTED;

      const preview = calculateBuildingCombat(attacker, building, state)!;
      let result: ReturnType<typeof resolveAttackOnBuilding>;
      produce(state, draft => { result = resolveAttackOnBuilding(draft, attacker.id, building.id, true); });
      expect(preview).toEqual({ attackerHpLost: result!.attackerDamage, defenderHpLost: result!.buildingDamage });
    });
  });

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])('handles Scout Assassin with marshal=%s and wounded=%s', (marshal, wounded) => {
    const { state, attacker, defender } = setup();
    attacker.tags.push(UnitTag.ASSASSIN);
    if (wounded) defender.stats.currentHp--;
    const equipped = produce(state, draft => {
      if (marshal) {
        draft.globalSpecialistStorage.push('spec_11');
        applySpecialistEffects(draft);
      }
    });
    const scout = equipped.units[attacker.id];
    expect(scout.tags.includes(UnitTag.RANGED)).toBe(marshal);
    expect(getUnitAttackRange(scout, equipped)).toBe(UNIT_DEFINITIONS.SCOUT.attackRange + (marshal ? ABILITIES.SCOUT_ATTACK_RANGE_BONUS : 0));
    expect(getAttackTargets(scout, equipped.units, equipped.buildings, equipped.grid, equipped)).toContain(`${defender.position.x},${defender.position.y}`);
    expectCounter(equipped, scout, equipped.units[defender.id], wounded);
  });

  it('uses the real Farsight Marshal effect for a distant Scout attack', () => {
    const { state, attacker, defender } = setup({ x: 5, y: 5 });
    const equipped = produce(state, draft => {
      draft.globalSpecialistStorage.push('spec_11');
      applySpecialistEffects(draft);
    });
    const scout = equipped.units[attacker.id];
    expect(getAttackTargets(scout, equipped.units, equipped.buildings, equipped.grid, equipped)).toContain(`${defender.position.x},${defender.position.y}`);
    expectCounter(equipped, scout, equipped.units[defender.id], false);
  });

  it.each([false, true])('preserves Scout defender base retaliation range, marshal=%s', marshal => {
    const { state, attacker, defender } = setup({ x: 5, y: 5 });
    attacker.faction = Faction.ENEMY;
    attacker.type = UnitType.LAVA_GRUNT;
    defender.faction = Faction.PLAYER;
    defender.type = UnitType.SCOUT;
    defender.stats.attackRange = UNIT_DEFINITIONS.SCOUT.attackRange;
    defender.tags = [];
    const equipped = produce(state, draft => {
      if (marshal) {
        draft.globalSpecialistStorage.push('spec_11');
        applySpecialistEffects(draft);
      }
    });
    expectCounter(equipped, equipped.units[attacker.id], equipped.units[defender.id], false);
  });

  it.each([
    ['assassin against full HP', [UnitTag.ASSASSIN], false, false, false, false],
    ['assassin against wounded', [UnitTag.ASSASSIN], true, false, false, true],
    ['assassin on corruption', [UnitTag.ASSASSIN], false, true, false, true],
    ['numb on corruption', [UnitTag.NUMB], false, true, false, false],
    ['bloodlust', [], false, false, true, false],
    ['cover against melee', [UnitTag.COVER], false, false, false, true],
  ] as const)('handles %s', (_label, tags, wounded, corrupted, bloodlust, counters) => {
    const { state, attacker, defender } = setup();
    attacker.tags.push(...tags);
    attacker.bloodlustAttackAvailable = bloodlust;
    if (wounded) defender.stats.currentHp--;
    if (corrupted) state.grid[attacker.position.y][attacker.position.x].status = TileStatus.CORRUPTED;
    expectCounter(state, attacker, defender, counters);
  });

  it.each(['zero defense', 'killed'] as const)('does not retaliate when %s', reason => {
    const { state, attacker, defender } = setup();
    if (reason === 'zero defense') defender.stats.defense = 0;
    else defender.stats.currentHp = 1;
    expectCounter(state, attacker, defender, false);
  });

  it('uses effective defense including a Phalanx ally', () => {
    const { state, attacker, defender } = setup();
    attacker.stats.attack = 1;
    defender.stats.defense = 0;
    const ally = unit('ally', UnitType.LAVA_GRUNT, Faction.ENEMY, { x: 2, y: 5 });
    ally.tags.push(UnitTag.PHALANX);
    state.units[ally.id] = ally;
    state.grid[5][2].unitId = ally.id;
    expectCounter(state, attacker, defender, true);
  });

  it.each([1, 2, 3])('preserves ranged defender retaliation at distance %s', distance => {
    const { state, attacker, defender } = setup({ x: 3 + distance, y: 5 });
    defender.stats.attackRange = 2;
    expectCounter(state, attacker, defender, distance <= defender.stats.attackRange);
  });

  it('still suppresses retaliation from a ranged defender with cover', () => {
    const { state, attacker, defender } = setup();
    defender.stats.attackRange = 2;
    attacker.tags.push(UnitTag.COVER);
    expectCounter(state, attacker, defender, false);
  });

  it.each([1, 2])('allows a surviving range-zero unit to counter a building at distance %s', distance => {
    const { state, attacker, defender } = setup({ x: 3 + distance, y: 5 });
    delete state.units[attacker.id];
    state.grid[attacker.position.y][attacker.position.x].unitId = null;
    const tower = {
      id: 'tower', type: BuildingType.WATCHTOWER, faction: Faction.PLAYER, position: attacker.position,
      hp: 100, maxHp: 100, combatStats: { attack: 20, defense: 20, attackRange: 2 },
      tags: [], destroyBehavior: DestroyBehavior.NONE,
    } as unknown as Building;
    state.buildings[tower.id] = tower;
    state.grid[tower.position.y][tower.position.x].buildingId = tower.id;
    const next = produce(state, draft => { resolveBuildingAttack(draft, tower.id, defender.id, true); });
    expect(next.buildings[tower.id].hp < tower.hp).toBe(distance === 1);
  });

  it('uses modified primary damage when deciding whether the defender survives', () => {
    const { state, attacker, defender } = setup();
    defender.tags.push(UnitTag.BLOCK);
    defender.stats.currentHp = 12;
    const preview = calculateCombat(attacker, defender, state);
    let result: ReturnType<typeof resolveAttack>;
    produce(state, draft => { result = resolveAttack(draft, attacker.id, defender.id, true); });
    expect(result!.defenderDamage).toBe(preview.defenderHpLost);
    expect(result!.attackerDamage).toBe(preview.attackerHpLost);
    expect(result!.attackerDamage).toBeGreaterThan(0);
  });

  it('lets a shielded defender retaliate after an otherwise lethal hit', () => {
    const { state, attacker, defender } = setup();
    defender.stats.currentHp = 1;
    defender.arcaneShieldHp = attacker.stats.attack;
    expectCounter(state, attacker, defender, true);
  });
});
