/**
 * VG-12 repro tests: XP banked at 7, max-level display, and level-up healing.
 *
 * Tests:
 *   (a) A level-1 unit with 7 banked XP satisfies canLevelUp semantics and
 *       levelUpUnit heals it to full HP on each level gained.
 *   (b) A unit that already qualifies for MAX_LEVEL receives no further XP from
 *       grantXp (verifying the early-return guard and canGrantXp helper).
 *   (c) Level-up while the unit has UNTRAINED / HOMELESS tags applies boosts,
 *       heals to maxHp, and a subsequent tag revoke restores stats correctly
 *       without corrupting HP.
 */

import { describe, it, expect } from 'vitest';
import { produce } from 'immer';
import { UnitType, Faction, GamePhase, UnitTag, TileType } from '../types';
import { BuildingType } from '../types';
import type { Building, GameState, Unit, Tile, GameStats } from '../types';
import { BUILDING_DEFINITIONS, UNIT_DEFINITIONS, XP, LEVEL_UP_VALUES, POPULATION, TRAINING, MAGE } from '../gameConfig';
import {
  computeLevelFromXp,
  canGrantXp,
  applyLevelUps,
  grantXp,
  processEnemyLevelUps,
  processEnemyLevelUpsAtActionBoundary,
} from '../levelSystem';
import { applyTagStatEffects, revokeTagStatEffects } from '../techSystem';
import { applyUnitDamage } from '../unitDamage';
import { useGameStore } from '../gameStore';
import { initiateCapture } from '../captureSystem';

// ── Helpers ──────────────────────────────────────────────────────────────────

let _id = 0;
function nextId(prefix: string) { return `${prefix}_${++_id}`; }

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

function makePlayerUnit(
  type: UnitType,
  x: number,
  y: number,
  extraTags: UnitTag[] = [],
  xpOverride = 0,
  levelOverride = 1,
): Unit {
  const def = UNIT_DEFINITIONS[type as keyof typeof UNIT_DEFINITIONS] as {
    maxHp: number; attack: number; defense: number; moveRange: number;
    discoverRadius: number; triggerRange: number; movementActions: number;
    attackRange: number; tags: UnitTag[];
  };
  const id = nextId(`p_${type}`);
  return {
    id,
    type,
    faction: Faction.PLAYER,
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
    tags: [...def.tags, ...extraTags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: xpOverride,
    level: levelOverride,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
  };
}

function makeEnemyUnit(
  type: UnitType,
  x: number,
  y: number,
  xp = 0,
  level = 1,
): Unit {
  const unit = makePlayerUnit(type, x, y, [], xp, level);
  unit.faction = Faction.ENEMY;
  return unit;
}

function makeState(units: Unit[]): GameState {
  const unitsMap: Record<string, Unit> = {};
  for (const u of units) unitsMap[u.id] = u;
  const grid: Tile[][] = Array.from({ length: 6 }, (_, y) =>
    Array.from({ length: 6 }, (_, x) => makeTile(x, y)),
  );
  for (const u of units) {
    grid[u.position.y][u.position.x].unitId = u.id;
  }
  return {
    units: unitsMap,
    buildings: {},
    grid,
    techFlags: [],
    gameStats: makeGameStats(),
    turn: 1,
    arcaneCrystals: 0,
    pendingBrandmarkTransforms: [],
  } as unknown as GameState;
}

// ── (a) XP banked at 7: canLevelUp and heal-to-full ──────────────────────────

describe('(a) XP=7 banked at level 1 shows canLevelUp and heals on level-up', () => {
  it('computeLevelFromXp returns MAX_LEVEL (3) for XP=7 regardless of unit.level', () => {
    expect(computeLevelFromXp(UnitType.GUARD, LEVEL_UP_VALUES.XP_TO_LEVEL_3)).toBe(XP.MAX_LEVEL);
    expect(computeLevelFromXp(UnitType.GUARD, LEVEL_UP_VALUES.XP_TO_LEVEL_3)).toBeGreaterThan(1);
  });

  it('canLevelUp semantics: targetLevel 3 > unit.level 1 → button should be available', () => {
    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3, 1);
    const targetLevel = computeLevelFromXp(unit.type, unit.xp);
    expect(targetLevel).toBe(XP.MAX_LEVEL);
    expect(targetLevel).toBeGreaterThan(unit.level); // canLevelUp === true
  });

  it('applyLevelUps from level 1 to 3 heals unit to maxHp on each step', () => {
    const guardDef = UNIT_DEFINITIONS[UnitType.GUARD];
    const baseMaxHp = guardDef.maxHp;
    // Level-2 boost: +HP_BOOST_DEFAULT, level-3 boost: +HP_BOOST_DEFAULT2
    const expectedMaxHp = baseMaxHp + LEVEL_UP_VALUES.HP_BOOST_DEFAULT + LEVEL_UP_VALUES.HP_BOOST_DEFAULT2;

    // Damage the unit before leveling up
    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3, 1);
    const damagedHp = Math.floor(baseMaxHp / 2);
    const state = makeState([unit]);
    const resolved = produce(state, (draft) => {
      draft.units[unit.id].stats.currentHp = damagedHp;
      applyLevelUps(draft, unit.id, XP.MAX_LEVEL, true);
    });

    const after = resolved.units[unit.id];
    expect(after.level).toBe(XP.MAX_LEVEL);
    expect(after.stats.maxHp).toBe(expectedMaxHp);
    // HP must be fully restored to new maxHp (the reported "never healed" bug)
    expect(after.stats.currentHp).toBe(expectedMaxHp);
  });
});

// ── (b) Unit at MAX_LEVEL XP receives no further XP ──────────────────────────

describe('(b) grantXp refuses XP when unit already qualifies for MAX_LEVEL', () => {
  it('canGrantXp returns false at XP=7 (qualifies for level 3)', () => {
    expect(canGrantXp(UnitType.GUARD, LEVEL_UP_VALUES.XP_TO_LEVEL_3)).toBe(false);
  });

  it('canGrantXp returns true at XP=6 (below level-3 threshold)', () => {
    expect(canGrantXp(UnitType.GUARD, LEVEL_UP_VALUES.XP_TO_LEVEL_3 - 1)).toBe(true);
  });

  it('grantXp does not increase xp when unit is already MAX_LEVEL qualified', () => {
    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3, 1);
    const state = makeState([unit]);
    const resolved = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
    });
    // XP must remain at 7 -- grantXp early-returned
    expect(resolved.units[unit.id].xp).toBe(LEVEL_UP_VALUES.XP_TO_LEVEL_3);
  });

  it('grantXp does increase xp when unit is below MAX_LEVEL threshold', () => {
    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3 - 1, 1);
    const state = makeState([unit]);
    const resolved = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
    });
    expect(resolved.units[unit.id].xp).toBe(LEVEL_UP_VALUES.XP_TO_LEVEL_3);
  });
});

describe('enemy XP progression simulation boundaries', () => {
  it('banks enemy XP during the player turn without changing level-dependent stats', () => {
    const xpToLevelTwo = UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired;
    const unit = makeEnemyUnit(UnitType.GUARD, 0, 0, xpToLevelTwo - XP.KILL_UNIT);
    const state = makeState([unit]);
    state.phase = GamePhase.PLAYER_TURN;
    const beforeStats = { ...unit.stats };

    const resolved = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
    });

    expect(resolved.units[unit.id].xp).toBe(xpToLevelTwo);
    expect(resolved.units[unit.id].level).toBe(1);
    expect(resolved.units[unit.id].stats).toEqual(beforeStats);
  });

  it('does not level or revive an enemy killed before the enemy-turn boundary', () => {
    const unit = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired - XP.KILL_UNIT,
    );
    const state = makeState([unit]);

    const resolved = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
      applyUnitDamage(draft.units[unit.id], draft.units[unit.id].stats.currentHp);
      const earnedXp = draft.units[unit.id].xp;
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
      expect(draft.units[unit.id].xp).toBe(earnedXp);
      processEnemyLevelUps(draft);
      expect(draft.units[unit.id].level).toBe(1);
      expect(draft.units[unit.id].stats.currentHp).toBe(0);
      draft.grid[unit.position.y][unit.position.x].unitId = null;
      delete draft.units[unit.id];
      processEnemyLevelUps(draft);
    });

    expect(resolved.units[unit.id]).toBeUndefined();
    expect(resolved.grid[unit.position.y][unit.position.x].unitId).toBeNull();
  });

  it('applies multiple banked levels to living enemies before the enemy turn actions', () => {
    const multiLevel = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      LEVEL_UP_VALUES.XP_TO_LEVEL_3,
    );
    const oneLevel = makeEnemyUnit(
      UnitType.GUARD,
      1,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    const state = makeState([multiLevel, oneLevel]);

    const levelEvents: import('../gameEvents').GameEvent[] = [];
    const resolved = produce(state, (draft) => {
      draft.units[multiLevel.id].stats.currentHp = 1;
      processEnemyLevelUps(draft, levelEvents);
    });

    expect(resolved.units[multiLevel.id].level).toBe(XP.MAX_LEVEL);
    expect(resolved.units[multiLevel.id].stats.currentHp).toBe(
      resolved.units[multiLevel.id].stats.maxHp,
    );
    expect(resolved.units[oneLevel.id].level).toBe(2);
    expect(levelEvents).toHaveLength(3);
    expect(levelEvents.map((event) => event.type)).toEqual([
      'UNIT_LEVEL_UP',
      'UNIT_LEVEL_UP',
      'UNIT_LEVEL_UP',
    ]);
    expect(levelEvents.map((event) => event.type === 'UNIT_LEVEL_UP' ? event.level : 0))
      .toEqual([2, 3, 2]);
    expect(levelEvents.map((event) => event.type === 'UNIT_LEVEL_UP' ? event.xp : 0))
      .toEqual(levelEvents.map((event) =>
        event.type === 'UNIT_LEVEL_UP' ? state.units[event.unitId].xp : 0));

    useGameStore.setState({
      units: { [multiLevel.id]: { ...multiLevel, xp: 0, stats: { ...multiLevel.stats } } },
      grid: state.grid,
    });
    for (const event of levelEvents.slice(0, 2)) {
      useGameStore.getState().applyEvent(event);
      const replayed = useGameStore.getState().units[multiLevel.id];
      expect(replayed.level).toBe(event.type === 'UNIT_LEVEL_UP' ? event.level : 0);
      expect(replayed.xp).toBe(multiLevel.xp);
      expect(replayed.stats).toEqual(event.type === 'UNIT_LEVEL_UP' ? event.stats : {});
    }
    const beforeDuplicate = {
      level: useGameStore.getState().units[multiLevel.id].level,
      xp: useGameStore.getState().units[multiLevel.id].xp,
      stats: { ...useGameStore.getState().units[multiLevel.id].stats },
    };
    useGameStore.getState().applyEvent(levelEvents[1]);
    expect(useGameStore.getState().units[multiLevel.id].level).toBe(beforeDuplicate.level);
    expect(useGameStore.getState().units[multiLevel.id].xp).toBe(beforeDuplicate.xp);
    expect(useGameStore.getState().units[multiLevel.id].stats).toEqual(beforeDuplicate.stats);

    const staleXpEvent = {
      ...levelEvents[1],
      unitId: multiLevel.id,
      level: beforeDuplicate.level + 1,
      xp: beforeDuplicate.xp - 1,
    };
    useGameStore.getState().applyEvent(staleXpEvent);
    expect(useGameStore.getState().units[multiLevel.id].xp).toBe(beforeDuplicate.xp);
  });

  it('applies earned enemy levels at an explicit post-action boundary despite suppressed XP effects', () => {
    const xpToLevelTwo = UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired;
    const unit = makeEnemyUnit(UnitType.GUARD, 0, 0, xpToLevelTwo - XP.KILL_UNIT);
    const state = makeState([unit]);
    state.phase = GamePhase.ENEMY_TURN;

    const resolved = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
      const levelEvents: import('../gameEvents').GameEvent[] = [];
      processEnemyLevelUpsAtActionBoundary(draft, [unit.id], levelEvents);

      expect(draft.units[unit.id].level).toBe(2);
      expect(draft.units[unit.id].stats.currentHp).toBe(
        draft.units[unit.id].stats.maxHp,
      );
      expect(levelEvents).toHaveLength(1);
      expect(levelEvents[0]).toMatchObject({
        type: 'UNIT_LEVEL_UP',
        unitId: unit.id,
        level: 2,
        xp: xpToLevelTwo,
        hpRestored: draft.units[unit.id].stats.maxHp - unit.stats.currentHp,
      });
    });

    expect(resolved.units[unit.id].level).toBe(2);
  });

  it('replays enemy capture XP before its resulting level-up without applying the floater delta twice', () => {
    const position = { x: 2, y: 2 };
    const xpToLevelTwo = UNIT_DEFINITIONS[UnitType.LAVA_GRUNT].levelUp[0].xpRequired;
    const enemy = makeEnemyUnit(
      UnitType.LAVA_GRUNT,
      position.x,
      position.y,
      xpToLevelTwo - XP.CAPTURE_BUILDING,
    );
    const building = {
      id: 'captured-barracks',
      type: BuildingType.BARRACKS,
      faction: Faction.PLAYER,
      position,
      destroyBehavior: BUILDING_DEFINITIONS.BARRACKS.destroyBehavior,
    } as Building;
    const state = makeState([enemy]);
    state.buildings[building.id] = building;
    state.grid[position.y][position.x].buildingId = building.id;
    const levelEvents: import('../gameEvents').GameEvent[] = [];
    const resolved = produce(state, (draft) => {
      initiateCapture(draft, enemy.id, building.id, true);
      processEnemyLevelUpsAtActionBoundary(draft, [enemy.id], levelEvents);
    });
    const levelEvent = levelEvents[0];
    expect(levelEvent?.type).toBe('UNIT_LEVEL_UP');
    if (!levelEvent || levelEvent.type !== 'UNIT_LEVEL_UP') return;

    useGameStore.setState({
      units: { [enemy.id]: { ...enemy, stats: { ...enemy.stats } } },
      buildings: { [building.id]: building },
      grid: state.grid,
    });
    useGameStore.getState().applyEvent({
      type: 'BUILDING_CAPTURE',
      buildingId: building.id,
      position,
      newFaction: Faction.ENEMY,
      buildingType: building.type,
      xpGained: XP.CAPTURE_BUILDING,
      capturingUnitId: enemy.id,
      capturingUnitXp: resolved.units[enemy.id].xp,
    });
    expect(useGameStore.getState().units[enemy.id].xp).toBe(resolved.units[enemy.id].xp);

    useGameStore.getState().applyEvent(levelEvent);
    const replayed = useGameStore.getState().units[enemy.id];
    expect(replayed.xp).toBe(resolved.units[enemy.id].xp);
    expect(replayed.level).toBe(resolved.units[enemy.id].level);
    expect(replayed.stats).toEqual(resolved.units[enemy.id].stats);
  });

  it('does not resurrect a dead or removed unit when replaying a level-up event', () => {
    const unit = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    const state = makeState([unit]);
    const events: import('../gameEvents').GameEvent[] = [];
    produce(state, (draft) => processEnemyLevelUps(draft, events));
    const levelEvent = events[0];
    expect(levelEvent?.type).toBe('UNIT_LEVEL_UP');
    if (!levelEvent || levelEvent.type !== 'UNIT_LEVEL_UP') return;

    useGameStore.setState({
      units: { [unit.id]: { ...unit, stats: { ...unit.stats, currentHp: 0 } } },
      grid: state.grid,
    });
    useGameStore.getState().applyEvent(levelEvent, { silent: true });
    expect(useGameStore.getState().units[unit.id].level).toBe(1);
    expect(useGameStore.getState().units[unit.id].stats.currentHp).toBe(0);

    useGameStore.setState({ units: {} });
    useGameStore.getState().applyEvent(levelEvent, { silent: true });
    expect(useGameStore.getState().units[unit.id]).toBeUndefined();
  });

  it('does not level a unit killed by action damage before the action boundary', () => {
    const unit = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    const state = makeState([unit]);

    const resolved = produce(state, (draft) => {
      applyUnitDamage(draft.units[unit.id], draft.units[unit.id].stats.currentHp);
      processEnemyLevelUpsAtActionBoundary(draft, [unit.id]);
    });

    expect(resolved.units[unit.id].level).toBe(1);
    expect(resolved.units[unit.id].stats.currentHp).toBe(0);
  });

  it('levels surviving shielded and Deathless units after damage resolution', () => {
    const shielded = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    shielded.stats.currentHp = 1;
    shielded.arcaneShieldHp = 1;
    const deathless = makeEnemyUnit(
      UnitType.GUARD,
      1,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    deathless.tags.push(UnitTag.DEATHLESS);
    deathless.stats.currentHp = MAGE.DEATHLESS_MINIMUM_HP + 1;
    const state = makeState([shielded, deathless]);

    const resolved = produce(state, (draft) => {
      applyUnitDamage(draft.units[shielded.id], 1);
      applyUnitDamage(
        draft.units[deathless.id],
        deathless.stats.maxHp * XP.MAX_LEVEL,
      );
      processEnemyLevelUpsAtActionBoundary(draft, [shielded.id, deathless.id]);
    });

    expect(resolved.units[shielded.id].level).toBe(2);
    expect(resolved.units[shielded.id].stats.currentHp).toBe(
      resolved.units[shielded.id].stats.maxHp,
    );
    expect(resolved.units[deathless.id].stats.currentHp).toBe(
      resolved.units[deathless.id].stats.maxHp,
    );
    expect(resolved.units[deathless.id].level).toBe(2);
  });

  it('restores a Brandmarked enemy to its resulting maximum HP on level-up', () => {
    const unit = makeEnemyUnit(
      UnitType.GUARD,
      0,
      0,
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired,
    );
    unit.tags.push(UnitTag.BRANDMARKED);
    unit.stats.currentHp = 1;
    const state = makeState([unit]);

    const resolved = produce(state, (draft) => {
      processEnemyLevelUpsAtActionBoundary(draft, [unit.id]);
    });

    expect(resolved.units[unit.id].stats.currentHp).toBe(
      resolved.units[unit.id].stats.maxHp,
    );
  });

  it('keeps player XP banked until the existing manual level-up action', () => {
    const unit = makePlayerUnit(
      UnitType.GUARD,
      0,
      0,
      [],
      UNIT_DEFINITIONS[UnitType.GUARD].levelUp[0].xpRequired - XP.KILL_UNIT,
    );
    const state = makeState([unit]);

    const banked = produce(state, (draft) => {
      grantXp(draft, unit.id, XP.KILL_UNIT, true);
      processEnemyLevelUpsAtActionBoundary(draft, [unit.id]);
    });
    expect(banked.units[unit.id].level).toBe(1);

    const manuallyLeveled = produce(banked, (draft) => {
      applyLevelUps(
        draft,
        unit.id,
        computeLevelFromXp(unit.type, draft.units[unit.id].xp),
        true,
      );
    });
    expect(manuallyLeveled.units[unit.id].level).toBe(2);
  });
});

// ── (c) Level-up with UNTRAINED / HOMELESS tags and stat round-trip ───────────

describe('(c) Level-up with overcapacity tags and tag-revoke stat integrity', () => {
  /**
   * Scenario: GUARD unit with UNTRAINED (-ATK) and HOMELESS (-DEF) tags levels
   * up from 1 to 3. After the level-up:
   *   - maxHp and currentHp must equal the fully-healed post-boost value.
   *   - Revoking UNTRAINED restores ATK to base.
   *   - Revoking HOMELESS restores DEF to base.
   *   - currentHp is NOT raised by the revoke (it was already at max from level-up).
   */
  it('applies boosts and heals during level-up; tag revoke restores stats without HP corruption', () => {
    const guardDef = UNIT_DEFINITIONS[UnitType.GUARD];
    const baseAtk = guardDef.attack;
    const baseDef = guardDef.defense;
    const baseMaxHp = guardDef.maxHp;
    const expectedMaxHp = baseMaxHp + LEVEL_UP_VALUES.HP_BOOST_DEFAULT + LEVEL_UP_VALUES.HP_BOOST_DEFAULT2;

    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3, 1);
    const state = makeState([unit]);

    const resolved = produce(state, (draft) => {
      const u = draft.units[unit.id];
      // Apply overcapacity tags (simulates syncOvercapacityTags)
      u.tags.push(UnitTag.UNTRAINED);
      applyTagStatEffects(u, UnitTag.UNTRAINED);
      u.tags.push(UnitTag.HOMELESS);
      applyTagStatEffects(u, UnitTag.HOMELESS);

      // Damage the unit before leveling up to verify HP is restored
      u.stats.currentHp = Math.floor(baseMaxHp / 2);

      // Player clicks Level Up
      applyLevelUps(draft, unit.id, XP.MAX_LEVEL, true);

      // Verify level-up healed to new maxHp (UNTRAINED/HOMELESS affect ATK/DEF,
      // not maxHp, so maxHp should equal the post-boost value)
      expect(u.level).toBe(XP.MAX_LEVEL);
      expect(u.stats.maxHp).toBe(expectedMaxHp);
      expect(u.stats.currentHp).toBe(expectedMaxHp);

      // ATK should still reflect the UNTRAINED penalty
      expect(u.stats.attack).toBe(baseAtk - TRAINING.UNTRAINED_ATK_PENALTY);
      // DEF should still reflect the HOMELESS penalty
      expect(u.stats.defense).toBe(baseDef - POPULATION.HOMELESS_DEF_PENALTY);

      // Now revoke the overcapacity tags (unit gets housed / trained)
      u.tags = u.tags.filter((t) => t !== UnitTag.UNTRAINED);
      revokeTagStatEffects(u, UnitTag.UNTRAINED);
      u.tags = u.tags.filter((t) => t !== UnitTag.HOMELESS);
      revokeTagStatEffects(u, UnitTag.HOMELESS);

      // Stats must round-trip cleanly
      expect(u.stats.attack).toBe(baseAtk);
      expect(u.stats.defense).toBe(baseDef);

      // HP must not be inflated by the revoke (currentHp was already at maxHp)
      expect(u.stats.currentHp).toBe(expectedMaxHp);
      expect(u.stats.currentHp).toBe(u.stats.maxHp);
    });

    // Confirm final state outside produce
    const finalUnit = resolved.units[unit.id];
    expect(finalUnit.stats.attack).toBe(baseAtk);
    expect(finalUnit.stats.defense).toBe(baseDef);
    expect(finalUnit.stats.currentHp).toBe(finalUnit.stats.maxHp);
  });

  it('UNTRAINED tag revoke after level-up does not corrupt HP below maxHp', () => {
    const guardDef = UNIT_DEFINITIONS[UnitType.GUARD];
    const unit = makePlayerUnit(UnitType.GUARD, 0, 0, [], LEVEL_UP_VALUES.XP_TO_LEVEL_3, 1);
    const state = makeState([unit]);

    const resolved = produce(state, (draft) => {
      const u = draft.units[unit.id];
      u.tags.push(UnitTag.UNTRAINED);
      applyTagStatEffects(u, UnitTag.UNTRAINED);
      applyLevelUps(draft, unit.id, XP.MAX_LEVEL, true);
      // Revoke tag — should not reduce currentHp (UNTRAINED only touches ATK, not maxHp)
      u.tags = u.tags.filter((t) => t !== UnitTag.UNTRAINED);
      revokeTagStatEffects(u, UnitTag.UNTRAINED);
    });

    const finalUnit = resolved.units[unit.id];
    expect(finalUnit.stats.currentHp).toBe(finalUnit.stats.maxHp);
    expect(finalUnit.stats.currentHp).toBeGreaterThan(guardDef.maxHp);
  });
});
