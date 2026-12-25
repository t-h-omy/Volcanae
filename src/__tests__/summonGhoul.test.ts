import { beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { GHOUL, MAGE, TECH_TREE, UNIT_DEFINITIONS } from '../gameConfig';
import { ARCANE_RESEARCH_COST_BY_DEPTH } from '../../config/tech';
import { generateInitialGameState } from '../mapGenerator';
import { useGameStore } from '../gameStore';
import { useAnimationStore } from '../animationStore';
import { runEnemyTurn } from '../enemySystem';
import { useFloaterStore } from '../floaterStore';
import { resolveAttack } from '../combatSystem';
import { resolveInfestedDeath } from '../infestedSystem';
import { moveUnit as moveUnitLogic } from '../movementSystem';
import { canGrantXp, grantXp, processEnemyLevelUps, usesGravestoneProgression, usesNonXpProgression } from '../levelSystem';
import { canUnitAttack, canUnitConsumeGravestone, canUnitMove, explainInvalidHealTarget, getHealTargets, isUnitDisplayExhausted } from '../unitActions';
import { shouldLeaveGravestone } from '../combatSystem';
import { castSpell, getValidSpellTargets } from '../spellSystem';
import { createInitialSpecialists } from '../specialistSystem';
import { applyTagStatEffects } from '../techSystem';
import { loadSlot, migrateState, SAVE_VERSION, saveSlotStrict } from '../saveSystem';
import {
  BuildingType,
  DestroyBehavior,
  Faction,
  GamePhase,
  SpellId,
  TileType,
  UnitTag,
  UnitType,
} from '../types';
import type { Building, GameState, Position, Unit } from '../types';
import type { GameEvent } from '../gameEvents';

let nextId = 0;

function makeUnit(
  type: UnitType,
  position: Position,
  faction: Faction = Faction.PLAYER,
  tags: UnitTag[] = [],
  overrides: Partial<Unit> = {},
): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id: `ghoul-unit-${++nextId}`,
    type,
    faction,
    position: { ...position },
    stats: {
      maxHp: def.maxHp,
      currentHp: def.maxHp,
      attack: def.attack,
      defense: def.defense,
      moveRange: def.moveRange,
      discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange ?? 0,
      movementActions: def.movementActions ?? 1,
      attackRange: def.attackRange,
    },
    tags: [...def.tags, ...tags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
    ...overrides,
  };
}

function makeGravestone(position: Position, faction: Faction = Faction.PLAYER): Building {
  return {
    id: `ghoul-grave-${++nextId}`,
    type: BuildingType.GRAVESTONE,
    faction,
    position: { ...position },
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
    destroyBehavior: DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  } as Building;
}

function makeState(units: Unit[] = [], buildings: Building[] = []): GameState {
  const state = generateInitialGameState();
  for (const row of state.grid) {
    for (const tile of row) {
      tile.unitId = null;
      tile.buildingId = null;
      tile.terrainType = TileType.PLAINS;
      tile.isRevealed = true;
    }
  }
  state.portals = {};
  state.units = Object.fromEntries(units.map((unit) => [unit.id, unit]));
  state.buildings = Object.fromEntries(buildings.map((building) => [building.id, building]));
  for (const unit of units) state.grid[unit.position.y][unit.position.x].unitId = unit.id;
  for (const building of buildings) state.grid[building.position.y][building.position.x].buildingId = building.id;
  state.phase = GamePhase.PLAYER_TURN;
  state.unlockedSpells = [SpellId.SUMMON_GHOUL];
  state.arcaneCrystals = 20;
  return state;
}

function makeWoundedSpearman(tags: UnitTag[], faction: Faction = Faction.PLAYER): Unit {
  const unit = makeUnit(UnitType.SPEARMAN, { x: 5, y: 5 }, faction, [], { tags });
  unit.stats.currentHp -= 1;
  return unit;
}

describe('Ghoul inherent tags', () => {
  const inherent = [UnitTag.GRAVE_CONSUME, UnitTag.GRAVE_HEAL, UnitTag.KILL_HEAL];

  it('defines all three inherent tags', () => {
    expect(UNIT_DEFINITIONS[UnitType.GHOUL].tags).toEqual(inherent);
  });

  it.each([SAVE_VERSION - 1, SAVE_VERSION])('repairs version %i saves without losing other tags or duplicating tags', (version) => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [], {
      tags: [UnitTag.NUMB, UnitTag.GRAVE_HEAL],
    });
    const other = makeUnit(UnitType.SPEARMAN, { x: 6, y: 5 }, Faction.ENEMY, [], {
      tags: [UnitTag.NUMB],
    });
    const migrated = migrateState({ version, state: makeState([ghoul, other]) })!;
    expect(migrated.units[ghoul.id].tags).toEqual([UnitTag.NUMB, UnitTag.GRAVE_HEAL, UnitTag.GRAVE_CONSUME, UnitTag.KILL_HEAL]);
    expect(migrated.units[other.id].tags).toEqual([UnitTag.NUMB]);
    expect(migrateState({ version: SAVE_VERSION, state: migrated })!.units[ghoul.id].tags)
      .toEqual([UnitTag.NUMB, UnitTag.GRAVE_HEAL, UnitTag.GRAVE_CONSUME, UnitTag.KILL_HEAL]);
  });
});

function gravestoneState(level = 1, hp?: number): { state: GameState; ghoul: Unit; grave: Building } {
  const position = { x: 5, y: 5 };
  const stats = [
    { maxHp: GHOUL.BASE_MAX_HP, attack: GHOUL.BASE_ATTACK, defense: GHOUL.BASE_DEFENSE },
    {
      maxHp: GHOUL.BASE_MAX_HP + GHOUL.LEVEL_2_MAX_HP_BOOST,
      attack: GHOUL.BASE_ATTACK + GHOUL.LEVEL_2_ATTACK_BOOST,
      defense: GHOUL.BASE_DEFENSE + GHOUL.LEVEL_2_DEFENSE_BOOST,
    },
    {
      maxHp: GHOUL.BASE_MAX_HP + GHOUL.LEVEL_2_MAX_HP_BOOST + GHOUL.LEVEL_3_MAX_HP_BOOST,
      attack: GHOUL.BASE_ATTACK + GHOUL.LEVEL_2_ATTACK_BOOST + GHOUL.LEVEL_3_ATTACK_BOOST,
      defense: GHOUL.BASE_DEFENSE + GHOUL.LEVEL_2_DEFENSE_BOOST + GHOUL.LEVEL_3_DEFENSE_BOOST,
    },
  ][level - 1];
  const ghoul = makeUnit(UnitType.GHOUL, position, Faction.PLAYER, [UnitTag.SUMMONED], {
    level,
    stats: {
      ...UNIT_DEFINITIONS.GHOUL,
      currentHp: hp ?? stats.maxHp,
      ...stats,
      moveRange: UNIT_DEFINITIONS.GHOUL.moveRange + (level - 1) * GHOUL.MOVE_RANGE_BOOST_PER_LEVEL,
      attackRange: 1,
      discoverRadius: 1,
      triggerRange: 0,
      movementActions: 1,
    },
  });
  const grave = makeGravestone(position);
  return { state: makeState([ghoul], [grave]), ghoul, grave };
}

describe('Summon Ghoul', () => {
  beforeEach(() => {
    nextId = 0;
    globalThis.indexedDB = new IDBFactory();
  });

  it.each([
    ['player Ghoul', UnitType.GHOUL, TileType.PLAINS, true],
    ['player Ghoul on forest', UnitType.GHOUL, TileType.FOREST, false],
    ['other player unit', UnitType.SWORDSMAN, TileType.PLAINS, false],
  ])('creates a grave for a kill by %s when valid', (_label, type, terrain, expected) => {
    const attacker = makeUnit(type, { x: 3, y: 5 });
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    enemy.stats.currentHp = 1;
    const state = makeState([attacker, enemy]);
    state.grid[enemy.position.y][enemy.position.x].terrainType = terrain;
    state.grid[enemy.position.y][enemy.position.x].isRuin = false;
    state.grid[enemy.position.y][enemy.position.x].isStrongholdRuin = false;
    state.grid[enemy.position.y][enemy.position.x].isLava = false;
    const previousGraveIds = new Set(Object.keys(state.buildings));
    const result = produce(state, (draft) => { resolveAttack(draft, attacker.id, enemy.id, true); });
    const newGraveIds = Object.keys(result.buildings).filter((id) => !previousGraveIds.has(id));
    expect(newGraveIds).toHaveLength(expected ? 1 : 0);
    if (expected) {
      const graveId = result.grid[enemy.position.y][enemy.position.x].buildingId;
      expect(graveId).toBe(newGraveIds[0]);
      expect(result.buildings[graveId!]).toMatchObject({
        type: BuildingType.GRAVESTONE,
        position: enemy.position,
      });
    } else {
      expect(result.grid[enemy.position.y][enemy.position.x].buildingId).toBeNull();
    }
  });

  it('does not create a grave when a player Ghoul kills an unmarked attacker by counterattack', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 4, y: 5 });
    ghoul.stats.currentHp = GHOUL.BASE_MAX_HP - 10;
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    enemy.stats.currentHp = 20;
    enemy.stats.attack = 1;
    const state = makeState([ghoul, enemy]);
    const previousGraveIds = new Set(Object.keys(state.buildings));
    const events: GameEvent[] = [];
    const result = produce(state, (draft) => { resolveAttack(draft, enemy.id, ghoul.id, true, events); });
    expect(result.units[enemy.id]).toBeUndefined();
    expect(Object.keys(result.buildings).filter((id) => !previousGraveIds.has(id))).toEqual([]);
    expect(result.grid[enemy.position.y][enemy.position.x].buildingId).toBeNull();
    expect(result.units[ghoul.id].stats.currentHp).toBeGreaterThan(ghoul.stats.currentHp);
    expect(events.some((event) => event.type === 'UNIT_HEAL' && event.unitId === ghoul.id)).toBe(true);
  });

  it('replays consecutive enemy attacks without creating a phantom grave under a surviving Ghoul', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.TAUNT], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: GHOUL.BASE_MAX_HP - 10, attack: 100 },
    });
    const counterAttacker = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 6 }, Faction.ENEMY);
    counterAttacker.stats = { ...counterAttacker.stats, currentHp: 20, maxHp: 20, attack: 1, defense: 0 };
    const target = makeUnit(UnitType.SPEARMAN, { x: 8, y: 5 }, Faction.PLAYER, [
      UnitTag.TAUNT, UnitTag.LEAVES_GRAVESTONE,
    ]);
    target.stats.currentHp = 1;
    const rangedAttacker = makeUnit(UnitType.LAVA_GRUNT, { x: 8, y: 7 }, Faction.ENEMY);
    rangedAttacker.tags.push(UnitTag.RANGED);
    rangedAttacker.stats = { ...rangedAttacker.stats, attackRange: 2, attack: 100, defense: 0 };
    const initial = makeState([ghoul, counterAttacker]);
    const firstTurn = runEnemyTurn(initial);
    const secondInitial = produce(firstTurn.finalState, (draft) => {
      draft.units[target.id] = target;
      draft.units[rangedAttacker.id] = rangedAttacker;
      draft.grid[target.position.y][target.position.x].unitId = target.id;
      draft.grid[rangedAttacker.position.y][rangedAttacker.position.x].unitId = rangedAttacker.id;
      Object.assign(draft.grid[target.position.y][target.position.x], {
        terrainType: TileType.PLAINS,
        isRuin: false,
        isStrongholdRuin: false,
        isLava: false,
        isLavaPreview: false,
        status: null,
      });
      draft.turn += 1;
    });
    const secondTurn = runEnemyTurn(secondInitial);
    const events = [...firstTurn.events, ...secondTurn.events];
    const finalState = secondTurn.finalState;
    const existingGraveIds = new Set(
      Object.values(secondInitial.buildings)
        .filter((building) => building.type === BuildingType.GRAVESTONE)
        .map((building) => building.id),
    );
    const counterAttackIndex = events.findIndex(
      (event) => event.type === 'ENEMY_ATTACK' && event.attackerId === counterAttacker.id,
    );
    const counterDeathIndex = events.findIndex(
      (event) => event.type === 'UNIT_DEATH' && event.unitId === counterAttacker.id,
    );
    const targetAttackIndex = events.findIndex(
      (event) => event.type === 'ENEMY_ATTACK' && event.attackerId === rangedAttacker.id,
    );
    const targetDeathIndex = events.findIndex(
      (event) => event.type === 'UNIT_DEATH' && event.unitId === target.id,
    );
    expect(counterAttackIndex).toBeGreaterThanOrEqual(0);
    expect(counterDeathIndex).toBeGreaterThan(counterAttackIndex);
    expect(targetAttackIndex).toBeGreaterThan(counterDeathIndex);
    expect(targetDeathIndex).toBeGreaterThan(targetAttackIndex);
    expect(finalState.units[ghoul.id]).toBeDefined();
    expect(finalState.grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
    expect(finalState.units[counterAttacker.id]).toBeUndefined();
    expect(finalState.units[target.id]).toBeUndefined();
    const finalGraveId = finalState.grid[target.position.y][target.position.x].buildingId;
    expect(finalGraveId).toBeTruthy();
    expect(finalState.buildings[finalGraveId!]).toMatchObject({
      type: BuildingType.GRAVESTONE,
      position: target.position,
    });

    const gameStateBefore = useGameStore.getState();
    const animationStateBefore = useAnimationStore.getState();
    try {
      useGameStore.setState(initial);
      useAnimationStore.setState({ resolvedState: finalState });
      for (let index = 0; index < events.length; index += 1) {
        if (index === firstTurn.events.length) {
          useGameStore.getState().setGameState(secondInitial);
        }
        useGameStore.getState().applyEvent(events[index], { silent: true });
        const replay = useGameStore.getState();
        expect(replay.grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
        if (index < targetDeathIndex) {
          expect(replay.grid[target.position.y][target.position.x].buildingId).toBeNull();
        }
        if (index === counterDeathIndex) {
          expect(replay.units[ghoul.id]).toBeDefined();
          expect(Object.values(replay.buildings)
            .filter((building) => building.type === BuildingType.GRAVESTONE)
            .map((building) => building.id)).toEqual([...existingGraveIds]);
        }
        if (index === targetDeathIndex) {
          expect(replay.grid[target.position.y][target.position.x].buildingId).toBe(finalGraveId);
        }
      }
      expect(useGameStore.getState().units[ghoul.id]).toBeDefined();
      expect(useGameStore.getState().grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
      expect(useGameStore.getState().buildings[finalGraveId!]).toEqual(finalState.buildings[finalGraveId!]);
      useGameStore.getState().setGameState(finalState);
      expect(useGameStore.getState().grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
    } finally {
      useGameStore.setState(gameStateBefore);
      useAnimationStore.setState(animationStateBefore);
    }
  });

  it('still creates a grave for an independently marked counter-kill victim', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 4, y: 5 });
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY, [UnitTag.GRAVE_MARKED]);
    enemy.stats.currentHp = 1;
    const state = makeState([ghoul, enemy]);
    const previousGraveIds = new Set(Object.keys(state.buildings));
    const result = produce(state, (draft) => { resolveAttack(draft, enemy.id, ghoul.id, true); });
    const newGraveIds = Object.keys(result.buildings).filter((id) => !previousGraveIds.has(id));
    expect(newGraveIds).toHaveLength(1);
    const graveId = result.grid[enemy.position.y][enemy.position.x].buildingId;
    expect(graveId).toBe(newGraveIds[0]);
    expect(result.buildings[graveId!]).toMatchObject({
      type: BuildingType.GRAVESTONE,
      faction: Faction.PLAYER,
      position: enemy.position,
    });
  });

  it('does not create a grave when a Ghoul takes nonlethal damage', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 4, y: 5 });
    ghoul.stats.attack = 0;
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    enemy.stats.attack = 1;
    const state = makeState([ghoul, enemy]);
    const previousGraveIds = new Set(Object.keys(state.buildings));
    const result = produce(state, (draft) => { resolveAttack(draft, enemy.id, ghoul.id, true); });
    expect(result.units[ghoul.id]).toBeDefined();
    expect(result.units[enemy.id]).toBeDefined();
    expect(Object.keys(result.buildings).filter((id) => !previousGraveIds.has(id))).toEqual([]);
    expect(result.grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
  });

  it('preserves a pre-existing valid grave under a surviving Ghoul', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 4, y: 5 });
    ghoul.stats.attack = 0;
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 3, y: 5 }, Faction.ENEMY);
    enemy.stats.attack = 1;
    const grave = makeGravestone(ghoul.position);
    const state = makeState([ghoul, enemy], [grave]);
    const result = produce(state, (draft) => { resolveAttack(draft, enemy.id, ghoul.id, true); });
    expect(result.grid[ghoul.position.y][ghoul.position.x].buildingId).toBe(grave.id);
    expect(result.buildings[grave.id]).toEqual(grave);
    expect(Object.keys(result.buildings)).toEqual([grave.id]);
  });

  it('registers the seven-crystal tech as a child of Raise Skeleton and unlocks the spell', () => {
    const raise = TECH_TREE.findIndex((node) => node.id === 'RAISE_SKELETON');
    const node = TECH_TREE.find((candidate) => candidate.id === 'SUMMON_GHOUL');
    expect(node?.requires).toEqual(['RAISE_SKELETON']);
    expect(node?.cost).toBe(ARCANE_RESEARCH_COST_BY_DEPTH[2]);
    expect(node?.effects).toEqual([{ type: 'UNLOCK_SPELL', spellId: SpellId.SUMMON_GHOUL }]);
    expect(TECH_TREE[raise + 1].id).toBe('SUMMON_GHOUL');
  });

  it('targets only empty player Gravestones in normal Mage range and summons a ready Ghoul', () => {
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 });
    const grave = makeGravestone({ x: 5, y: 5 });
    const enemyGrave = makeGravestone({ x: 6, y: 5 }, Faction.ENEMY);
    const occupiedGrave = makeGravestone({ x: 5, y: 6 });
    const occupant = makeUnit(UnitType.GUARD, { x: 5, y: 6 });
    const farGrave = makeGravestone({ x: 8, y: 5 });
    const state = makeState([mage, occupant], [grave, enemyGrave, occupiedGrave, farGrave]);

    expect(getValidSpellTargets(state, mage.id, SpellId.SUMMON_GHOUL)).toEqual([{ x: 5, y: 5 }]);
    let castSucceeded = false;
    const after = produce(state, (draft) => {
      castSucceeded = castSpell(draft, mage.id, SpellId.SUMMON_GHOUL, grave.position);
    });

    const ghoul = Object.values(after.units).find((unit) => unit.type === UnitType.GHOUL);
    expect(castSucceeded).toBe(true);
    expect(after.buildings[grave.id]).toBeUndefined();
    expect(after.grid[5][5].buildingId).toBeNull();
    expect(after.arcaneCrystals).toBe(20 - MAGE.SPELL_CAST_CRYSTAL_COST);
    expect(ghoul).toBeDefined();
    expect(ghoul?.position).toEqual(grave.position);
    expect(ghoul?.level).toBe(1);
    expect(ghoul?.recruitmentActionGrants).toBeUndefined();
    expect(ghoul?.stats).toMatchObject({
      maxHp: GHOUL.BASE_MAX_HP, currentHp: GHOUL.BASE_MAX_HP, attack: 30, defense: 30,
      moveRange: 1, attackRange: 1,
    });
    expect(ghoul?.tags).toContain(UnitTag.SUMMONED);
    expect(ghoul?.tags).toContain(UnitTag.READY);
    expect(ghoul?.hasMovedThisTurn).toBe(false);
    expect(ghoul?.hasAttackedThisTurn).toBe(false);
    expect(canUnitMove(ghoul!, after)).toBe(true);
    expect(canUnitAttack(ghoul!, after)).toBe(true);
  });

  it('applies active SUMMONED-source specialist tags to the new Ghoul', () => {
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 });
    const grave = makeGravestone({ x: 5, y: 5 });
    const state = makeState([mage], [grave]);
    state.specialists = createInitialSpecialists();
    state.globalSpecialistStorage = ['spec_13'];
    let castSucceeded = false;
    const after = produce(state, (draft) => {
      castSucceeded = castSpell(draft, mage.id, SpellId.SUMMON_GHOUL, grave.position);
    });
    const ghoul = Object.values(after.units).find((unit) => unit.type === UnitType.GHOUL);
    expect(castSucceeded).toBe(true);
    expect(ghoul?.tags).toContain(UnitTag.RAGE);
    expect(ghoul?.tags).toContain(UnitTag.CLEAVE);
  });

  it('prevents recasting on an occupied Gravestone and excludes non-player Gravestones', () => {
    const mage = makeUnit(UnitType.EMBER_CULTIST, { x: 4, y: 5 });
    const grave = makeGravestone({ x: 5, y: 5 }, Faction.ENEMY);
    const occupant = makeUnit(UnitType.GHOUL, grave.position);
    const state = makeState([mage, occupant], [grave]);
    expect(getValidSpellTargets(state, mage.id, SpellId.SUMMON_GHOUL)).toEqual([]);
    let castSucceeded = true;
    const after = produce(state, (draft) => {
      castSucceeded = castSpell(draft, mage.id, SpellId.SUMMON_GHOUL, grave.position);
    });
    expect(castSucceeded).toBe(false);
    expect(after.buildings[grave.id]).toBeDefined();
    expect(Object.values(after.units).filter((unit) => unit.type === UnitType.GHOUL)).toHaveLength(1);
  });

  it('does not bank generic XP or expose manual XP progression for Ghoul or Khyron', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 3, y: 4 });
    const state = makeState([ghoul]);
    expect(usesGravestoneProgression(UnitType.GHOUL)).toBe(true);
    expect(usesNonXpProgression(UnitType.GHOUL)).toBe(true);
    expect(usesNonXpProgression(UnitType.CRYSTAL_KHYRON)).toBe(true);
    expect(canGrantXp(UnitType.GHOUL, 0)).toBe(false);

    const after = produce(state, (draft) => grantXp(draft, ghoul.id, 50));
    expect(after.units[ghoul.id].xp).toBe(0);
    expect(after.units[ghoul.id].level).toBe(1);

    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 4 }, Faction.ENEMY);
    useGameStore.setState(makeState([ghoul, enemy]));
    useGameStore.getState().applyEvent({
      type: 'PLAYER_ATTACK',
      attackerId: ghoul.id,
      defenderId: enemy.id,
      attackerPosition: ghoul.position,
      defenderPosition: enemy.position,
      attackerHpLost: 0,
      defenderHpLost: 0,
      advancedToPosition: null,
      attackerXpGained: 1,
    });
    expect(useGameStore.getState().units[ghoul.id].xp).toBe(0);

    useGameStore.setState({ units: { ...useGameStore.getState().units, [ghoul.id]: { ...ghoul, xp: 99 } } });
    useGameStore.getState().levelUpUnit(ghoul.id);
    expect(useGameStore.getState().units[ghoul.id].level).toBe(1);
    expect(UNIT_DEFINITIONS.GHOUL.levelUp).toHaveLength(GHOUL.MAX_LEVEL - 1);
  });

  it('offers Gravestone consumption only to an unspent player Ghoul on a player Gravestone', () => {
    const { state, ghoul } = gravestoneState();
    expect(canUnitConsumeGravestone(ghoul, state)).toBe(true);
    expect(canUnitConsumeGravestone({ ...ghoul, hasMovedThisTurn: true }, state)).toBe(true);
    expect(canUnitConsumeGravestone({ ...ghoul, hasAttackedThisTurn: true }, state)).toBe(false);
    expect(canUnitConsumeGravestone({ ...ghoul, faction: Faction.ENEMY }, state)).toBe(false);
    expect(canUnitConsumeGravestone({
      ...ghoul,
      type: UnitType.SKELETON,
      tags: ghoul.tags.filter((tag) => !(
        [UnitTag.GRAVE_CONSUME, UnitTag.GRAVE_HEAL, UnitTag.KILL_HEAL] as UnitTag[]
      ).includes(tag)),
    }, state)).toBe(false);

    const enemyGraveState = makeState([ghoul], [makeGravestone(ghoul.position, Faction.ENEMY)]);
    expect(canUnitConsumeGravestone(ghoul, enemyGraveState)).toBe(false);
    expect(canUnitConsumeGravestone(ghoul, makeState([ghoul]))).toBe(false);
  });

  it('uses grave tags independently and applies both effects from one grave consumption', () => {
    const graveHealOnly = makeWoundedSpearman([UnitTag.GRAVE_HEAL]);
    const healGrave = makeGravestone(graveHealOnly.position);
    const healingState = makeState([graveHealOnly], [healGrave]);
    expect(usesGravestoneProgression(graveHealOnly)).toBe(false);
    expect(canGrantXp(graveHealOnly.type, graveHealOnly.xp, graveHealOnly.tags)).toBe(true);
    expect(canUnitConsumeGravestone(graveHealOnly, healingState)).toBe(true);
    useGameStore.setState(healingState);
    useGameStore.getState().consumeGravestone(graveHealOnly.id);
    expect(useGameStore.getState().units[graveHealOnly.id]).toMatchObject({
      level: 1,
      stats: { currentHp: UNIT_DEFINITIONS.SPEARMAN.maxHp },
      hasConsumedGravestoneThisTurn: true,
    });
    expect(useGameStore.getState().buildings[healGrave.id]).toBeUndefined();

    const progressionOnly = makeWoundedSpearman([UnitTag.GRAVE_CONSUME]);
    const progressionGrave = makeGravestone(progressionOnly.position);
    const progressionState = makeState([progressionOnly], [progressionGrave]);
    expect(usesGravestoneProgression(progressionOnly)).toBe(true);
    expect(canGrantXp(progressionOnly.type, progressionOnly.xp, progressionOnly.tags)).toBe(false);
    expect(canUnitConsumeGravestone(progressionOnly, progressionState)).toBe(true);
    useGameStore.setState(progressionState);
    useGameStore.getState().consumeGravestone(progressionOnly.id);
    const progressed = useGameStore.getState();
    expect(progressed.units[progressionOnly.id]).toMatchObject({
      level: 2,
      stats: { currentHp: progressed.units[progressionOnly.id].stats.maxHp },
      hasConsumedGravestoneThisTurn: true,
    });
    expect(progressed.buildings[progressionGrave.id]).toBeUndefined();

    const dualPurpose = makeWoundedSpearman([UnitTag.GRAVE_CONSUME, UnitTag.GRAVE_HEAL]);
    const dualGrave = makeGravestone(dualPurpose.position);
    useGameStore.setState(makeState([dualPurpose], [dualGrave]));
    useGameStore.getState().consumeGravestone(dualPurpose.id);
    expect(useGameStore.getState().units[dualPurpose.id]).toMatchObject({
      level: 2,
      stats: { currentHp: useGameStore.getState().units[dualPurpose.id].stats.maxHp },
      hasConsumedGravestoneThisTurn: true,
    });
    expect(useGameStore.getState().buildings[dualGrave.id]).toBeUndefined();

    const blockedHealOnly = makeWoundedSpearman([UnitTag.GRAVE_HEAL, UnitTag.BRANDMARKED]);
    const blockedGrave = makeGravestone(blockedHealOnly.position);
    const blockedState = makeState([blockedHealOnly], [blockedGrave]);
    expect(canUnitConsumeGravestone(blockedHealOnly, blockedState)).toBe(false);
    useGameStore.setState(blockedState);
    useGameStore.getState().consumeGravestone(blockedHealOnly.id);
    expect(useGameStore.getState().buildings[blockedGrave.id]).toBeDefined();
    expect(useGameStore.getState().units[blockedHealOnly.id].stats.currentHp).toBe(blockedHealOnly.stats.currentHp);
  });

  it('consumes a Gravestone to reach level 2 with exact stats, a full heal, and an ended action', () => {
    const { state, ghoul, grave } = gravestoneState(1, 5);
    useGameStore.setState(state);
    useGameStore.getState().consumeGravestone(ghoul.id);
    const next = useGameStore.getState();
    const updated = next.units[ghoul.id];

    expect(next.buildings[grave.id]).toBeUndefined();
    expect(next.grid[ghoul.position.y][ghoul.position.x].buildingId).toBeNull();
    expect(updated).toMatchObject({
      level: 2,
      hasConsumedGravestoneThisTurn: true,
      stats: { maxHp: 140, currentHp: 140, attack: 55, defense: 45, moveRange: 2 },
    });
    expect(canUnitConsumeGravestone(updated, next)).toBe(false);
    expect(canUnitMove(updated, next)).toBe(false);
    expect(canUnitAttack(updated, next)).toBe(false);
  });

  it('consumes a Gravestone to reach level 3 with exact stats and a full heal', () => {
    const { state, ghoul } = gravestoneState(2, 20);
    useGameStore.setState(state);
    useGameStore.getState().consumeGravestone(ghoul.id);
    expect(useGameStore.getState().units[ghoul.id]).toMatchObject({
      level: 3,
      stats: { maxHp: 200, currentHp: 200, attack: 75, defense: 55, moveRange: 3 },
    });
  });

  it('moves onto a Gravestone before consuming it, then cannot attack', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED]);
    const grave = makeGravestone({ x: 6, y: 5 });
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 7, y: 5 }, Faction.ENEMY);
    const movedState = produce(makeState([ghoul, enemy], [grave]), (draft) => {
      moveUnitLogic(draft, ghoul.id, grave.position);
    });
    useGameStore.setState(movedState);
    const movedGhoul = movedState.units[ghoul.id];
    expect(movedGhoul.position).toEqual(grave.position);
    expect(movedGhoul.hasMovedThisTurn).toBe(true);
    expect(canUnitConsumeGravestone(movedGhoul, movedState)).toBe(true);
    expect(isUnitDisplayExhausted(movedGhoul, movedState)).toBe(false);

    useGameStore.getState().consumeGravestone(ghoul.id);
    const consumedState = useGameStore.getState();
    expect(consumedState.units[ghoul.id].hasConsumedGravestoneThisTurn).toBe(true);
    expect(canUnitAttack(consumedState.units[ghoul.id], consumedState)).toBe(false);
  });

  it('heals a Ghoul for half the victim HP before a lethal hit, capped at max HP', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 10, attack: 100 },
    });
    const victim = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    victim.stats = { ...victim.stats, maxHp: 20, currentHp: 20, attack: 0, defense: 0 };
    const events: GameEvent[] = [];
    const result = produce(makeState([ghoul, victim]), (draft) => {
      resolveAttack(draft, ghoul.id, victim.id, true, events);
    });

    expect(result.units[ghoul.id].stats.currentHp).toBe(20);
    expect(events.filter((event) => event.type === 'UNIT_HEAL')).toEqual([
      { type: 'UNIT_HEAL', unitId: ghoul.id, position: victim.position, amount: 10 },
    ]);

    const cappedGhoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: GHOUL.BASE_MAX_HP - 5, attack: 500 },
    });
    const highHpVictim = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    highHpVictim.stats = { ...highHpVictim.stats, maxHp: 100, currentHp: 100, attack: 0, defense: 0 };
    const cappedEvents: GameEvent[] = [];
    const cappedResult = produce(makeState([cappedGhoul, highHpVictim]), (draft) => {
      resolveAttack(draft, cappedGhoul.id, highHpVictim.id, true, cappedEvents);
    });
    expect(cappedResult.units[cappedGhoul.id].stats.currentHp).toBe(GHOUL.BASE_MAX_HP);
    expect(cappedEvents.filter((event) => event.type === 'UNIT_HEAL')).toMatchObject([{ amount: 5 }]);
  });

  it('uses KILL_HEAL on any eligible tag holder but never on a Brandmarked killer', () => {
    const killer = makeUnit(UnitType.SPEARMAN, { x: 5, y: 5 }, Faction.PLAYER, [], { tags: [UnitTag.KILL_HEAL] });
    killer.stats.currentHp -= 40;
    killer.stats.attack = 500;
    const victim = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    victim.stats.attack = 0;
    victim.stats.defense = 0;
    const victimHpBeforeHit = victim.stats.currentHp;
    const events: GameEvent[] = [];
    const result = produce(makeState([killer, victim]), (draft) => {
      resolveAttack(draft, killer.id, victim.id, true, events);
    });
    const expectedHeal = Math.min(
      killer.stats.maxHp - killer.stats.currentHp,
      Math.floor(victimHpBeforeHit * GHOUL.KILL_HEAL_PERCENT / 100),
    );
    expect(result.units[killer.id].stats.currentHp).toBe(killer.stats.currentHp + expectedHeal);
    expect(events.filter((event) => event.type === 'UNIT_HEAL')).toMatchObject([
      { unitId: killer.id, position: victim.position, amount: expectedHeal },
    ]);

    const brandedKiller = makeUnit(UnitType.SPEARMAN, { x: 5, y: 5 }, Faction.PLAYER, [], {
      tags: [UnitTag.KILL_HEAL, UnitTag.BRANDMARKED],
    });
    brandedKiller.stats.currentHp -= 40;
    brandedKiller.stats.attack = 500;
    const brandedVictim = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    brandedVictim.stats.attack = 0;
    brandedVictim.stats.defense = 0;
    const brandedEvents: GameEvent[] = [];
    const brandedResult = produce(makeState([brandedKiller, brandedVictim]), (draft) => {
      resolveAttack(draft, brandedKiller.id, brandedVictim.id, true, brandedEvents);
    });
    expect(brandedResult.units[brandedKiller.id].stats.currentHp).toBe(brandedKiller.stats.currentHp);
    expect(brandedEvents.some((event) => event.type === 'UNIT_HEAL')).toBe(false);
  });

  it('heals separately for Cleave kills and heals after a Ghoul counterattack kill during the enemy turn', () => {
    const ghoul = makeUnit(UnitType.GHOUL, { x: 3, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED, UnitTag.CLEAVE], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 10, attack: 100 },
    });
    const primary = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    primary.stats = { ...primary.stats, maxHp: 20, currentHp: 20, attack: 0, defense: 0 };
    const secondary = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 4 }, Faction.ENEMY);
    secondary.stats = { ...secondary.stats, maxHp: 20, currentHp: 20, attack: 0, defense: 0 };
    const cleaveEvents: GameEvent[] = [];
    const afterCleave = produce(makeState([ghoul, primary, secondary]), (draft) => {
      resolveAttack(draft, ghoul.id, primary.id, true, cleaveEvents);
    });
    expect(afterCleave.units[ghoul.id].stats.currentHp).toBe(30);
    expect(cleaveEvents.filter((event) => event.type === 'UNIT_HEAL')).toHaveLength(2);
    expect(cleaveEvents.filter((event) => event.type === 'UNIT_HEAL').map((event) => event.amount)).toEqual([10, 10]);
    expect(cleaveEvents.filter((event) => event.type === 'UNIT_HEAL').map((event) => event.position))
      .toEqual([{ x: 4, y: 5 }, { x: 4, y: 5 }]);

    const counterGhoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 40, attack: 100 },
    });
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    enemy.stats = { ...enemy.stats, maxHp: 20, currentHp: 20, attack: 5, defense: 0 };
    const counterEvents: GameEvent[] = [];
    const enemyTurn = produce(makeState([counterGhoul, enemy]), (draft) => {
      resolveAttack(draft, enemy.id, counterGhoul.id, true, counterEvents);
    });
    const replayEvents: GameEvent[] = [
      { type: 'UNIT_DEATH', unitId: enemy.id, position: enemy.position, faction: Faction.ENEMY },
      ...counterEvents,
    ];
    const deathIndex = replayEvents.findIndex((event) => event.type === 'UNIT_DEATH' && event.unitId === enemy.id);
    const healIndex = replayEvents.findIndex((event) => event.type === 'UNIT_HEAL' && event.unitId === counterGhoul.id);
    expect(deathIndex).toBeGreaterThanOrEqual(0);
    expect(healIndex).toBeGreaterThan(deathIndex);
    expect(replayEvents[healIndex]).toMatchObject({ amount: 10 });
    expect(enemyTurn.units[counterGhoul.id].stats.currentHp).toBeGreaterThan(40);
  });

  it('does not heal for non-Ghoul kills, Infested bursts, or Explode kills', () => {
    const swordsman = makeUnit(UnitType.SWORDSMAN, { x: 5, y: 5 });
    swordsman.stats.attack = 500;
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 4 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 50 },
    });
    const swordVictim = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    swordVictim.stats = { ...swordVictim.stats, maxHp: 20, currentHp: 20, attack: 0, defense: 0 };
    const swordEvents: GameEvent[] = [];
    const afterSword = produce(makeState([swordsman, ghoul, swordVictim]), (draft) => {
      resolveAttack(draft, swordsman.id, swordVictim.id, true, swordEvents);
    });
    expect(afterSword.units[ghoul.id].stats.currentHp).toBe(50);
    expect(swordEvents.some((event) => event.type === 'UNIT_HEAL')).toBe(false);

    const infestedGhoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 50 },
    });
    const infected = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY, [UnitTag.INFESTED]);
    const burstVictim = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 4 }, Faction.ENEMY);
    burstVictim.stats = { ...burstVictim.stats, currentHp: 0 };
    const infestedState = makeState([infestedGhoul, infected, burstVictim]);
    const beforeBurstHp = infestedGhoul.stats.currentHp;
    const afterBurst = produce(infestedState, (draft) => {
      const deceased = draft.units[infected.id];
      draft.grid[infected.position.y][infected.position.x].unitId = null;
      delete draft.units[infected.id];
      resolveInfestedDeath(draft, deceased);
    });
    expect(afterBurst.units[infestedGhoul.id].stats.currentHp).toBe(
      beforeBurstHp - MAGE.INFESTED_DEATH_BURST_DAMAGE,
    );
    expect(afterBurst.units[burstVictim.id].stats.currentHp).toBe(0);

    const mage = makeUnit(UnitType.EMBER_CULTIST, { x: 3, y: 5 });
    const sacrifice = makeUnit(UnitType.SPEARMAN, { x: 4, y: 5 });
    const explodeGhoul = makeUnit(UnitType.GHOUL, { x: 5, y: 4 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 50 },
    });
    const explosionVictim = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    explosionVictim.stats = { ...explosionVictim.stats, currentHp: 1 };
    const explodeState = makeState([mage, sacrifice, explodeGhoul, explosionVictim]);
    explodeState.unlockedSpells.push(SpellId.EXPLODE);
    let castSucceeded = false;
    const afterExplosion = produce(explodeState, (draft) => {
      castSucceeded = castSpell(draft, mage.id, SpellId.EXPLODE, sacrifice.position);
    });
    expect(castSucceeded).toBe(true);
    expect(afterExplosion.units[explodeGhoul.id].stats.currentHp).toBe(50);
    expect(afterExplosion.units[explosionVictim.id]).toBeUndefined();
  });

  it('blocks ordinary healing of Brandmarked units in targeting and replay', () => {
    const healer = makeUnit(UnitType.SCOUT, { x: 4, y: 5 }, Faction.PLAYER, [UnitTag.PATCHUP]);
    const branded = makeWoundedSpearman([UnitTag.BRANDMARKED]);
    const state = makeState([healer, branded]);
    expect(getHealTargets(state, healer.id)).not.toContain(branded.id);
    const unbrandedState = produce(state, (draft) => {
      draft.units[branded.id].tags = draft.units[branded.id].tags.filter((tag) => tag !== UnitTag.BRANDMARKED);
    });
    expect(getHealTargets(unbrandedState, healer.id)).toContain(branded.id);

    const floater = vi.spyOn(useFloaterStore.getState(), 'addFloater').mockImplementation(() => {});
    try {
      useGameStore.setState(state);
      useGameStore.getState().healUnit(healer.id, branded.id);
      expect(useGameStore.getState().units[healer.id].hasAttackedThisTurn).toBe(false);
      expect(useGameStore.getState().units[branded.id].stats.currentHp).toBe(branded.stats.currentHp);
      useGameStore.getState().applyEvent({
        type: 'UNIT_HEAL',
        unitId: branded.id,
        position: branded.position,
        amount: 1,
      });
      expect(useGameStore.getState().units[branded.id].stats.currentHp).toBe(branded.stats.currentHp);
      expect(floater).not.toHaveBeenCalled();
    } finally {
      floater.mockRestore();
    }
  });

  it('does not restore Brandmarked HP when a tag raises maximum HP', () => {
    const branded = makeWoundedSpearman([UnitTag.BRANDMARKED]);
    const beforeHp = branded.stats.currentHp;
    const beforeMaxHp = branded.stats.maxHp;
    const after = produce(makeState([branded]), (draft) => {
      draft.units[branded.id].tags.push(UnitTag.KNIGHT);
      applyTagStatEffects(draft.units[branded.id], UnitTag.KNIGHT);
    });
    expect(after.units[branded.id].stats.maxHp).toBeGreaterThan(beforeMaxHp);
    expect(after.units[branded.id].stats.currentHp).toBe(beforeHp);
  });

  it('restores Brandmarked units only on actual level-up for both factions and replays enemy HP', () => {
    const xpRequired = UNIT_DEFINITIONS.SPEARMAN.levelUp[0].xpRequired;
    const player = makeWoundedSpearman([UnitTag.BRANDMARKED]);
    player.xp = xpRequired;
    useGameStore.setState(makeState([player]));
    useGameStore.getState().levelUpUnit(player.id);
    expect(useGameStore.getState().units[player.id]).toMatchObject({
      level: 2,
      stats: { currentHp: useGameStore.getState().units[player.id].stats.maxHp },
    });

    const enemy = makeWoundedSpearman([UnitTag.BRANDMARKED], Faction.ENEMY);
    enemy.xp = xpRequired;
    const enemyState = makeState([enemy]);
    const events: GameEvent[] = [];
    const leveledState = produce(enemyState, (draft) => processEnemyLevelUps(draft, events));
    const levelEvent = events.find((event) => event.type === 'UNIT_LEVEL_UP');
    expect(levelEvent).toMatchObject({
      type: 'UNIT_LEVEL_UP',
      xp: enemy.xp,
      unitId: enemy.id,
      hpRestored: enemy.stats.maxHp - enemy.stats.currentHp + (
        leveledState.units[enemy.id].stats.maxHp - enemy.stats.maxHp
      ),
    });
    useGameStore.setState(enemyState);
    useGameStore.getState().applyEvent(levelEvent!);
    expect(useGameStore.getState().units[enemy.id].stats.currentHp).toBe(leveledState.units[enemy.id].stats.currentHp);

    const deadEnemy = { ...enemy, id: 'dead-branded', stats: { ...enemy.stats, currentHp: 0 } };
    const deadState = makeState([deadEnemy]);
    const deadEvents: GameEvent[] = [];
    const afterDeadLeveling = produce(deadState, (draft) => processEnemyLevelUps(draft, deadEvents));
    expect(afterDeadLeveling.units[deadEnemy.id]).toMatchObject({ level: 1, stats: { currentHp: 0 } });
    expect(deadEvents).toEqual([]);
  });

  it('consumes a Gravestone at level 3 for a full heal without changing stats or level', () => {
    const { state, ghoul } = gravestoneState(3, 10);
    const before = { ...ghoul.stats };
    useGameStore.setState(state);
    useGameStore.getState().consumeGravestone(ghoul.id);
    expect(useGameStore.getState().units[ghoul.id]).toMatchObject({
      level: 3,
      stats: { ...before, currentHp: before.maxHp },
      hasConsumedGravestoneThisTurn: true,
    });
  });

  it('keeps generic healing restrictions and prevents summoned Ghouls from leaving Gravestones', () => {
    const healer = makeUnit(UnitType.SCOUT, { x: 4, y: 5 }, Faction.PLAYER, [UnitTag.PATCHUP]);
    const ghoul = makeUnit(UnitType.GHOUL, { x: 5, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED], {
      stats: { ...UNIT_DEFINITIONS.GHOUL, currentHp: 20 },
    });
    const state = makeState([healer, ghoul]);
    expect(getHealTargets(state, healer.id)).not.toContain(ghoul.id);
    expect(explainInvalidHealTarget(state, healer.id, ghoul.position)).toEqual({ key: 'reason.heal.summoned' });
    expect(shouldLeaveGravestone(ghoul, { defaultOn: true })).toBe(false);

    const { state: actionState, ghoul: actionGhoul } = gravestoneState(1, 20);
    useGameStore.setState(actionState);
    useGameStore.getState().consumeGravestone(actionGhoul.id);
    expect(useGameStore.getState().units[actionGhoul.id].stats.currentHp).toBe(140);
  });

  it('preserves Ghoul level, stats, and action state through a save round-trip', async () => {
    const { state, ghoul } = gravestoneState(2, 80);
    ghoul.stats = { ...ghoul.stats, maxHp: 140, currentHp: 80, attack: 60, defense: 45 };
    ghoul.hasConsumedGravestoneThisTurn = true;
    await saveSlotStrict({ id: 'ghoul-save', name: 'Ghoul save', state });
    const loaded = await loadSlot('ghoul-save');
    expect(loaded?.units[ghoul.id]).toMatchObject({
      level: 2,
      hasConsumedGravestoneThisTurn: true,
      stats: { maxHp: 140, currentHp: 80, attack: 60, defense: 45 },
    });
  });
});
