/**
 * Tests for combat-math fixes:
 *   Change 4 — SPLASH damage is applied even when the primary target dies.
 *   Change 5 — PIERCE deals fullPrimaryDamage to the rear unit without
 *               subtracting the rear unit's defense a second time.
 *
 * These tests operate entirely on the resolved game state — no animation
 * plumbing (stores, floaters) is involved. `suppressFloaters = true` is
 * passed to resolveAttack so all visual side-effects are skipped.
 *
 * Grid layout used by most tests (9 columns × 12 rows):
 *
 *   (1,5) = SIEGE/LANCER attacker  →  (4,5) = primary defender  →  (5,5) = pierce rear
 *                                      (3,5),(5,5),(4,4),(4,6) = splash adjacents
 *
 * MAP.GRID_WIDTH = 9, MAP.GRID_HEIGHT = 76. Units placed at y=3–6 satisfy all
 * in-bounds checks (nx/ny < MAP.GRID_WIDTH/HEIGHT) without needing a full 76-row grid.
 */

import { describe, it, expect } from 'vitest';
import { produce } from 'immer';
import { getLanceChargeAttackBonus, getRageAttackContext, resolveAttack, resolveAttackOnBuilding } from '../combatSystem';
import { BuildingType, DestroyBehavior, UnitType, Faction, UnitTag, TileType, TileStatus } from '../types';
import type { GameState, Unit, Tile, Building, GameStats } from '../types';
import type { GameEvent } from '../gameEvents';
import { ABILITIES, UNIT_DEFINITIONS } from '../gameConfig';

// ── Helpers ──────────────────────────────────────────────────────────────────

let _id = 0;
function nextId(prefix: string) { return `${prefix}_${++_id}`; }

/** Create a minimal tile at the given position with no occupants. */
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

/**
 * Create a 9×12 grid (enough for all test positions).
 * Returns a mutable 2-D array of Tile.
 */
function makeGrid(
  unitPlacements: { id: string; x: number; y: number }[] = [],
): Tile[][] {
  const COLS = 9;
  const ROWS = 12;
  const grid: Tile[][] = Array.from({ length: ROWS }, (_, y) =>
    Array.from({ length: COLS }, (_, x) => makeTile(x, y)),
  );
  for (const { id, x, y } of unitPlacements) {
    grid[y][x].unitId = id;
  }
  return grid;
}

/** Create a minimal GameStats object with all counters zeroed. */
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

/** Build a minimal player unit from UNIT_DEFINITIONS, with override tags. */
function makePlayerUnit(
  type: UnitType,
  x: number,
  y: number,
  extraTags: UnitTag[] = [],
  overrides: Partial<Unit['stats']> = {},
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

/** Build a minimal enemy unit. */
function makeEnemyUnit(
  type: UnitType,
  x: number,
  y: number,
  overrides: Partial<Unit['stats']> = {},
): Unit {
  const def = UNIT_DEFINITIONS[type as keyof typeof UNIT_DEFINITIONS] as {
    maxHp: number; attack: number; defense: number; moveRange: number;
    discoverRadius: number; triggerRange: number; movementActions: number;
    attackRange: number; tags: UnitTag[];
  };
  const id = nextId(`e_${type}`);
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
      ...overrides,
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

function makeNoncombatBuilding(x: number, y: number, overrides: Partial<Building> = {}): Building {
  const id = nextId('noncombat');
  return {
    id,
    type: BuildingType.EMBERNEST,
    faction: Faction.ENEMY,
    position: { x, y },
    hp: 80,
    maxHp: 80,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: 1,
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
    ...overrides,
  };
}

/**
 * Assemble a minimal GameState.
 * Only the fields accessed by resolveAttack and its callees are populated;
 * the rest are satisfied by the `as unknown as GameState` cast.
 */
function makeState(
  units: Unit[],
  buildings: Building[] = [],
): GameState {
  const unitsMap: Record<string, Unit> = {};
  for (const u of units) unitsMap[u.id] = u;
  const buildingsMap: Record<string, Building> = {};
  for (const b of buildings) buildingsMap[b.id] = b;

  const grid = makeGrid(units.map((u) => ({ id: u.id, x: u.position.x, y: u.position.y })));

  return {
    units: unitsMap,
    buildings: buildingsMap,
    grid,
    techFlags: [],
    gameStats: makeGameStats(),
    turn: 1,
    arcaneCrystals: 0,
    pendingBrandmarkTransforms: [],
  } as unknown as GameState;
}

function setTileStatus(state: GameState, x: number, y: number, status: TileStatus | null): GameState {
  state.grid[y][x].status = status;
  return state;
}

// ── CHANGE 4: SPLASH damage tests ────────────────────────────────────────────

describe('Change 4 – SPLASH damage', () => {
  /**
   * 4.1 Primary survives: splash targets take damage.
   *
   * Setup: SIEGE (SPLASH, PLAYER) at (1,5) attacks LAVA_GRUNT at (4,5).
   * Adjacent splash targets: LAVA_GRUNT at (3,5), (5,5), (4,6).
   * Primary defender has full HP so it survives. Splash targets should lose HP.
   */
  it('applies splash damage to surrounding enemies when the primary survives', () => {
    const siege = makePlayerUnit(UnitType.SIEGE, 1, 5, [UnitTag.SPLASH]);
    const primary = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const splash1 = makeEnemyUnit(UnitType.LAVA_GRUNT, 3, 5);
    const splash2 = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);
    const splash3 = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 6);

    const initialHp1 = splash1.stats.currentHp;
    const initialHp2 = splash2.stats.currentHp;
    const initialHp3 = splash3.stats.currentHp;

    const initialState = makeState([siege, primary, splash1, splash2, splash3]);
    const outEvents: GameEvent[] = [];
    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, siege.id, primary.id, true, outEvents);
    });

    // Primary should have taken damage (survived since it has 100 HP)
    expect(nextState.units[primary.id]).toBeDefined();

    // Each splash target must have lost HP
    expect(nextState.units[splash1.id]!.stats.currentHp).toBeLessThan(initialHp1);
    expect(nextState.units[splash2.id]!.stats.currentHp).toBeLessThan(initialHp2);
    expect(nextState.units[splash3.id]!.stats.currentHp).toBeLessThan(initialHp3);

    // SPLASH_DAMAGE events should be present in outEvents for each target
    const splashEvents = outEvents.filter((e) => e.type === 'SPLASH_DAMAGE');
    expect(splashEvents.length).toBe(3);
    const splashTargetIds = splashEvents.map((e) => (e as { unitId: string }).unitId);
    expect(splashTargetIds).toContain(splash1.id);
    expect(splashTargetIds).toContain(splash2.id);
    expect(splashTargetIds).toContain(splash3.id);
  });

  /**
   * 4.2 Primary dies: splash damage is still applied.
   *
   * The primary defender has currentHp = 1 so the SIEGE attack kills it.
   * SPLASH should still fire because the only suppression condition is
   * `attackerDead` (counter never happens vs a full-HP ranged attacker
   * against a target 3 tiles away). Surrounding enemies must take HP loss.
   */
  it('applies splash damage to surrounding enemies when the primary dies', () => {
    const siege = makePlayerUnit(UnitType.SIEGE, 1, 5, [UnitTag.SPLASH]);
    // Primary with only 1 HP — guaranteed kill.
    const primary = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5, { currentHp: 1, maxHp: 100 });
    const splash1 = makeEnemyUnit(UnitType.LAVA_GRUNT, 3, 5);
    const splash2 = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);

    const initialHp1 = splash1.stats.currentHp;
    const initialHp2 = splash2.stats.currentHp;

    const initialState = makeState([siege, primary, splash1, splash2]);
    const outEvents: GameEvent[] = [];
    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, siege.id, primary.id, true, outEvents);
    });

    // Primary must be dead (removed from state)
    expect(nextState.units[primary.id]).toBeUndefined();

    // SIEGE attacker must still be alive (no counter from 3 tiles away)
    expect(nextState.units[siege.id]).toBeDefined();

    // Splash targets must have taken damage even though the primary died
    expect(nextState.units[splash1.id]!.stats.currentHp).toBeLessThan(initialHp1);
    expect(nextState.units[splash2.id]!.stats.currentHp).toBeLessThan(initialHp2);
  });

  /**
   * 4.3 Regression: SPLASH_DAMAGE events appear in outEvents when primary dies.
   *
   * The animation layer (Change 1) relies on these events being present in the
   * event queue to play inline splash VFX. This test pins that the events are
   * emitted even in the primary-dies case.
   *
   * Note: `outEvents` (the secondary event array passed to resolveAttack) does NOT
   * contain the primary defender's UNIT_DEATH — that event is assembled by
   * gameStore.ts/attackUnit after resolveAttack returns. Only SPLASH_DAMAGE
   * (and any splash-target UNIT_DEATH events) live in outEvents.
   */
  it('emits SPLASH_DAMAGE events in outEvents when the primary dies (regression)', () => {
    const siege = makePlayerUnit(UnitType.SIEGE, 1, 5, [UnitTag.SPLASH]);
    const primary = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5, { currentHp: 1, maxHp: 100 });
    const splash1 = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 4);
    const splash2 = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 6);

    const initialState = makeState([siege, primary, splash1, splash2]);
    const outEvents: GameEvent[] = [];
    produce(initialState, (draft) => {
      resolveAttack(draft, siege.id, primary.id, true, outEvents);
    });

    const splashEvents = outEvents.filter((e) => e.type === 'SPLASH_DAMAGE');
    expect(splashEvents.length).toBeGreaterThan(0);

    // Every SPLASH_DAMAGE must carry a non-zero amount
    for (const evt of splashEvents) {
      expect((evt as { amount: number }).amount).toBeGreaterThan(0);
    }

    // Each splash target must appear in the event list
    const splashTargetIds = splashEvents.map((e) => (e as { unitId: string }).unitId);
    expect(splashTargetIds).toContain(splash1.id);
    expect(splashTargetIds).toContain(splash2.id);
  });
});

describe('RAGE attack helper', () => {
  it('returns a positive rage bonus when a rage unit is adjacent to an enemy on a normal tile', () => {
    const rager = makePlayerUnit(UnitType.SWORDSMAN, 4, 5, [UnitTag.RAGE]);
    const enemy = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);

    const result = getRageAttackContext(makeState([rager, enemy]), rager);

    expect(result.rageAdjacentCount).toBe(1);
    expect(result.rageBonus).toBeGreaterThan(0);
  });

  it('returns zero rage bonus on a corrupted tile for a player rage unit', () => {
    const rager = makePlayerUnit(UnitType.SWORDSMAN, 4, 5, [UnitTag.RAGE]);
    const enemy = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);
    const state = setTileStatus(makeState([rager, enemy]), 4, 5, TileStatus.CORRUPTED);

    expect(getRageAttackContext(state, rager)).toEqual({ rageBonus: 0, rageAdjacentCount: 0 });
  });

  it('matches corruption semantics for enemy rage units by leaving the bonus active', () => {
    const enemyRager = { ...makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5), tags: [...UNIT_DEFINITIONS[UnitType.LAVA_GRUNT].tags, UnitTag.RAGE] };
    const player = makePlayerUnit(UnitType.SWORDSMAN, 5, 5);
    const state = setTileStatus(makeState([enemyRager, player]), 4, 5, TileStatus.CORRUPTED);

    const result = getRageAttackContext(state, enemyRager);

    expect(result.rageAdjacentCount).toBe(1);
    expect(result.rageBonus).toBeGreaterThan(0);
  });
});

// ── CHANGE 5: PIERCE double-defense-subtraction fix ──────────────────────────

describe('Change 5 – PIERCE rear-unit damage', () => {
  function computeFullPrimaryDamage(attackerAttack: number, defenderDefense: number): number {
    return Math.round(attackerAttack * (attackerAttack / (attackerAttack + defenderDefense)));
  }

  /**
   * 5.1 Rear unit with high defense takes fullPrimaryDamage × ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER, NOT 1.
   *
   * Before the fix: Math.max(1, 45 − 50) = 1.
   * After the fix:  Math.max(1, 45)       = 45.
   */
  it('deals fullPrimaryDamage to a high-defense rear unit (no second defense subtraction)', () => {
    const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
    const frontDef = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5); // defense = 50, survives
    // Rear unit with defense=50 — bug would collapse this to 1 dmg
    const rearUnit = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);

    const rearInitialHp = rearUnit.stats.currentHp; // 100

    const initialState = makeState([lancer, frontDef, rearUnit]);
    const outEvents: GameEvent[] = [];
    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, lancer.id, frontDef.id, true, outEvents);
    });

    // Rear unit must still exist (100 − 45 = 55)
    expect(nextState.units[rearUnit.id]).toBeDefined();
    const hpLost = rearInitialHp - nextState.units[rearUnit.id]!.stats.currentHp;

    const expectedFullPrimaryDamage = computeFullPrimaryDamage(
      lancer.stats.attack,
      frontDef.stats.defense,
    );
    const expectedRearDamage = Math.max(
      1,
      Math.round(expectedFullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER),
    );

    // HP lost must match the full-primary-based rear damage path, not a rear-defense subtraction.
    expect(hpLost).toBe(expectedRearDamage);
  });

  /**
   * 5.2 Rear unit damage is independent of the rear unit's defense value.
   *
   * Two scenarios with identical attacker + front defender but different rear
   * unit defense values must yield identical HP loss on the rear unit.
   */
  it('rear-unit HP loss is independent of the rear unit defense stat', () => {
    function pierceScenario(rearDefense: number): number {
      const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
      const frontDef = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
      const rearUnit = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5, {
        defense: rearDefense,
        currentHp: 100,
        maxHp: 100,
      });

      const initialState = makeState([lancer, frontDef, rearUnit]);
      const nextState = produce(initialState, (draft) => {
        resolveAttack(draft, lancer.id, frontDef.id, true);
      });

      const rear = nextState.units[rearUnit.id];
      if (!rear) return 100; // killed — HP lost = 100
      return 100 - rear.stats.currentHp;
    }

    const hpLostLowDef  = pierceScenario(0);   // rear def = 0
    const hpLostHighDef = pierceScenario(50);   // rear def = 50 (was giving 1 before fix)

    const attacker = makePlayerUnit(UnitType.LANCER, 0, 0);
    const frontDefender = makeEnemyUnit(UnitType.LAVA_GRUNT, 1, 0);
    const expectedFullPrimaryDamage = computeFullPrimaryDamage(
      attacker.stats.attack,
      frontDefender.stats.defense,
    );
    const expectedRearDamage = Math.max(
      1,
      Math.round(expectedFullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER),
    );

    expect(hpLostLowDef).toBe(expectedRearDamage);
    expect(hpLostHighDef).toBe(expectedRearDamage);
    // Identical regardless of rear unit's defense
    expect(hpLostLowDef).toBe(hpLostHighDef);
  });

  /**
   * 5.3 PIERCE_DAMAGE event is emitted with the correct (full) amount.
   */
  it('emits a PIERCE_DAMAGE event with amount equal to fullPrimaryDamage', () => {
    const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
    const frontDef = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const rearUnit = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5, {
      defense: 50, // high defense — would give wrong value before the fix
      currentHp: 100,
      maxHp: 100,
    });

    const initialState = makeState([lancer, frontDef, rearUnit]);
    const outEvents: GameEvent[] = [];
    produce(initialState, (draft) => {
      resolveAttack(draft, lancer.id, frontDef.id, true, outEvents);
    });

    const pierceEvt = outEvents.find((e) => e.type === 'PIERCE_DAMAGE');
    expect(pierceEvt).toBeDefined();
    const expectedFullPrimaryDamage = computeFullPrimaryDamage(
      lancer.stats.attack,
      frontDef.stats.defense,
    );
    const expectedRearDamage = Math.max(
      1,
      Math.round(expectedFullPrimaryDamage * ABILITIES.PIERCE_SECONDARY_DAMAGE_MULTIPLIER),
    );
    expect((pierceEvt as { amount: number }).amount).toBe(expectedRearDamage);
  });

  /**
   * 5.4 Front unit still takes the reduced (ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER) damage.
   * The fix must not change the front defender's damage.
   *
   * Front damage must match floor(fullPrimaryDamage × ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER)
   * with fullPrimaryDamage derived from the active combat stats.
   */
  it('front unit still takes pierce-multiplier-reduced damage', () => {
    const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
    const frontDef = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const rearUnit = makeEnemyUnit(UnitType.LAVA_GRUNT, 5, 5);

    const frontInitialHp = frontDef.stats.currentHp; // 100
    const initialState = makeState([lancer, frontDef, rearUnit]);
    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, lancer.id, frontDef.id, true);
    });

    const frontHpLost = frontInitialHp - nextState.units[frontDef.id]!.stats.currentHp;
    const expectedFullPrimaryDamage = computeFullPrimaryDamage(
      lancer.stats.attack,
      frontDef.stats.defense,
    );
    const expectedFrontDamage = Math.floor(
      expectedFullPrimaryDamage * ABILITIES.PIERCE_PRIMARY_DAMAGE_MULTIPLIER,
    );
    expect(frontHpLost).toBe(expectedFrontDamage);
  });
});

describe('PIERCE rear-building eligibility', () => {
  it.each(['unit', 'building'] as const)(
    'leaves invalid or protected rear buildings undamaged and emits VFX when the primary target is a %s',
    (primaryKind) => {
      const rearBuildingCases = [
        { label: 'noncombat building', overrides: {} as Partial<Building>, revealed: true },
        {
          label: 'Infernal Sanctum',
          overrides: {
            type: BuildingType.INFERNALSANCTUM,
            combatStats: { attack: 30, defense: 30, attackRange: 1 },
          } as Partial<Building>,
          revealed: true,
        },
        {
          label: 'building with invalid max HP',
          overrides: {
            combatStats: { attack: 30, defense: 30, attackRange: 1 },
            maxHp: 0,
          } as Partial<Building>,
          revealed: true,
        },
        {
          label: 'unrevealed building',
          overrides: {
            combatStats: { attack: 30, defense: 30, attackRange: 1 },
          } as Partial<Building>,
          revealed: false,
        },
      ];

      for (const rearCase of rearBuildingCases) {
        const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
        const rearBuilding = makeNoncombatBuilding(5, 5, rearCase.overrides);
        const rearBuildingHp = rearBuilding.hp;
        const primaryUnit = primaryKind === 'unit'
          ? makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5)
          : null;
        const primaryBuilding = primaryKind === 'building'
          ? makeNoncombatBuilding(4, 5, {
            type: BuildingType.WATCHTOWER,
            hp: 100,
            maxHp: 100,
            combatStats: { attack: 30, defense: 30, attackRange: 1 },
          })
          : null;
        const initialState = makeState(
          primaryUnit ? [lancer, primaryUnit] : [lancer],
          [rearBuilding, ...(primaryBuilding ? [primaryBuilding] : [])],
        );
        initialState.grid[5][5].buildingId = rearBuilding.id;
        initialState.grid[5][5].isRevealed = rearCase.revealed;
        if (primaryBuilding) initialState.grid[5][4].buildingId = primaryBuilding.id;

        const outEvents: GameEvent[] = [];
        const nextState = produce(initialState, (draft) => {
          if (primaryUnit) {
            resolveAttack(draft, lancer.id, primaryUnit.id, true, outEvents);
          } else if (primaryBuilding) {
            resolveAttackOnBuilding(draft, lancer.id, primaryBuilding.id, true, outEvents);
          }
        });

        expect(nextState.buildings[rearBuilding.id]?.hp, rearCase.label).toBe(rearBuildingHp);
        const pierceEvent = outEvents.find(
          (event) => event.type === 'PIERCE_DAMAGE' && event.buildingId === rearBuilding.id,
        );
        expect(pierceEvent, rearCase.label).toBeDefined();
        expect(
          pierceEvent?.type === 'PIERCE_DAMAGE' ? pierceEvent.amount : -1,
          rearCase.label,
        ).toBe(0);
      }
    },
  );

  it('keeps normal lethal watchtower neutralization and destroy XP for a PIERCE primary building hit', () => {
    const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
    const tower = {
      ...makeNoncombatBuilding(4, 5),
      type: BuildingType.WATCHTOWER,
      hp: 1,
      maxHp: 100,
      combatStats: { attack: 30, defense: 30, attackRange: 1 },
    };
    const initialState = makeState([lancer], [tower]);
    initialState.grid[5][4].buildingId = tower.id;
    const outEvents: GameEvent[] = [];

    const nextState = produce(initialState, (draft) => {
      resolveAttackOnBuilding(draft, lancer.id, tower.id, true, outEvents);
    });

    expect(nextState.buildings[tower.id]?.faction).toBeNull();
    expect(nextState.buildings[tower.id]?.hp).toBe(tower.maxHp);
    expect(nextState.gameStats.enemyBuildingsDestroyed).toBe(1);
    expect(nextState.units[lancer.id]?.xp).toBeGreaterThan(0);
    expect(outEvents.some((event) => event.type === 'PIERCE_DAMAGE')).toBe(true);
  });

  it.each(['unit', 'building'] as const)(
    'neutralizes a lethal rear watchtower with normal stats and XP when the primary target is a %s',
    (primaryKind) => {
      const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
      const rearTower = makeNoncombatBuilding(5, 5, {
        type: BuildingType.WATCHTOWER,
        hp: 1,
        maxHp: 100,
        combatStats: { attack: 30, defense: 30, attackRange: 1 },
      });
      const primaryUnit = primaryKind === 'unit'
        ? makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5)
        : null;
      const primaryBuilding = primaryKind === 'building'
        ? makeNoncombatBuilding(4, 5, {
          type: BuildingType.WATCHTOWER,
          hp: 100,
          maxHp: 100,
          combatStats: { attack: 30, defense: 30, attackRange: 1 },
        })
        : null;
      const initialState = makeState(
        primaryUnit ? [lancer, primaryUnit] : [lancer],
        [rearTower, ...(primaryBuilding ? [primaryBuilding] : [])],
      );
      initialState.grid[5][5].buildingId = rearTower.id;
      if (primaryBuilding) initialState.grid[5][4].buildingId = primaryBuilding.id;
      const outEvents: GameEvent[] = [];

      const nextState = produce(initialState, (draft) => {
        if (primaryUnit) {
          resolveAttack(draft, lancer.id, primaryUnit.id, true, outEvents);
        } else if (primaryBuilding) {
          resolveAttackOnBuilding(draft, lancer.id, primaryBuilding.id, true, outEvents);
        }
      });

      expect(nextState.buildings[rearTower.id]?.faction).toBeNull();
      expect(nextState.buildings[rearTower.id]?.hp).toBe(rearTower.maxHp);
      expect(nextState.gameStats.enemyBuildingsDestroyed).toBe(1);
      expect(nextState.units[lancer.id]?.xp).toBeGreaterThan(0);
      expect(outEvents.some(
        (event) => event.type === 'PIERCE_DAMAGE' && event.buildingId === rearTower.id && event.amount > 0,
      )).toBe(true);
    },
  );

  it.each([BuildingType.OUTPOST, BuildingType.CRYSTAL_TOWER] as const)(
    'removes a lethal hostile %s hit by PIERCE and awards normal destroy credit',
    (buildingType) => {
      const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
      const primary = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
      const rearBuilding = makeNoncombatBuilding(5, 5, {
        type: buildingType,
        hp: 1,
        maxHp: 100,
        combatStats: { attack: 30, defense: 30, attackRange: 1 },
      });
      const initialState = makeState([lancer, primary], [rearBuilding]);
      initialState.grid[5][5].buildingId = rearBuilding.id;
      const outEvents: GameEvent[] = [];

      const nextState = produce(initialState, (draft) => {
        resolveAttack(draft, lancer.id, primary.id, true, outEvents);
      });

      expect(nextState.buildings[rearBuilding.id]).toBeUndefined();
      expect(nextState.grid[5][5].buildingId).toBeNull();
      expect(nextState.gameStats.enemyBuildingsDestroyed).toBe(1);
      expect(nextState.units[lancer.id]?.xp).toBeGreaterThan(0);
      expect(outEvents.some(
        (event) => event.type === 'PIERCE_DAMAGE' && event.buildingId === rearBuilding.id && event.amount > 0,
      )).toBe(true);
    },
  );

  it('removes a player outpost hit lethally by an enemy PIERCE attack', () => {
    const enemyLancer = makeEnemyUnit(UnitType.LANCER, 3, 5);
    const primary = makePlayerUnit(UnitType.RIDER, 4, 5, [], {
      attack: 0,
      defense: 100,
      currentHp: 100,
      maxHp: 100,
    });
    const rearOutpost = makeNoncombatBuilding(5, 5, {
      type: BuildingType.OUTPOST,
      faction: Faction.PLAYER,
      hp: 1,
      maxHp: 100,
      combatStats: { attack: 30, defense: 30, attackRange: 1 },
    });
    const initialState = makeState([enemyLancer, primary], [rearOutpost]);
    initialState.grid[5][5].buildingId = rearOutpost.id;
    const outEvents: GameEvent[] = [];

    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, enemyLancer.id, primary.id, true, outEvents);
    });

    expect(nextState.buildings[rearOutpost.id]).toBeUndefined();
    expect(nextState.grid[5][5].buildingId).toBeNull();
    expect(nextState.gameStats.buildingsDestroyedByEnemy).toBe(0);
    expect(outEvents.some(
      (event) => event.type === 'PIERCE_DAMAGE' && event.buildingId === rearOutpost.id && event.amount > 0,
    )).toBe(true);
  });

  it('clears corrupted terrain when PIERCE destroys a RESOURCE building', () => {
    const lancer = makePlayerUnit(UnitType.LANCER, 3, 5);
    const primary = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const rearBuilding = makeNoncombatBuilding(5, 5, {
      type: BuildingType.OUTPOST,
      hp: 1,
      maxHp: 100,
      combatStats: { attack: 30, defense: 30, attackRange: 1 },
      destroyBehavior: DestroyBehavior.RESOURCE,
    });
    const initialState = makeState([lancer, primary], [rearBuilding]);
    initialState.grid[5][5].buildingId = rearBuilding.id;
    initialState.grid[5][5].status = TileStatus.CORRUPTED;

    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, lancer.id, primary.id, true);
    });

    expect(nextState.buildings[rearBuilding.id]).toBeUndefined();
    expect(nextState.grid[5][5].buildingId).toBeNull();
    expect(nextState.grid[5][5].status).toBeNull();
  });
});

// ── CHANGE 6: CLEAVE no-defense-subtraction fix ──────────────────────────────

describe('Change 6 – CLEAVE AoE damage', () => {
  /**
   * Compute expected values for SWORDSMAN (att=60, hp=120) vs LAVA_GRUNT (def=45, hp=100):
   *   eff_att = 60 × (0.5 + 0.5 × 1) = 60
   *   eff_def = 45 × (0.5 + 0.5 × 1) = 45
   *   total   = 105
   *   damage  = round(60 × 60/105) = round(34.28) = 34
   * cleaveDamage = floor(34 × 0.5) = 17
   *
   * Bug:   Math.max(1, 17 − 45) = 1
   * Fixed: Math.max(1, 17)      = 17
   *
   * Grid layout (9 × 12):
   *   (3,5) = SWORDSMAN (CLEAVE, PLAYER)
   *   (4,5) = LAVA_GRUNT primary defender
   *   (4,4) = LAVA_GRUNT cleave target — adjacent to both (3,5) and (4,5)
   */
  const EXPECTED_PRIMARY_DAMAGE = 34;
  const EXPECTED_CLEAVE_DAMAGE  = 17; // Math.floor(34 × 0.5)

  /**
   * 6.1 Cleave target with high defense takes 50% of primary damage, not 1.
   */
  it('deals 50% of primary damage to a high-defense cleave target, not 1', () => {
    const swordsman   = makePlayerUnit(UnitType.SWORDSMAN, 3, 5, [UnitTag.CLEAVE]);
    const primary     = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const cleaveTarget = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 4);

    const cleaveInitialHp = cleaveTarget.stats.currentHp; // 100

    const initialState = makeState([swordsman, primary, cleaveTarget]);
    const outEvents: GameEvent[] = [];
    const nextState = produce(initialState, (draft) => {
      resolveAttack(draft, swordsman.id, primary.id, true, outEvents);
    });

    // Swordsman must survive (melee counter ~19 dmg, 120 − 19 = 101 HP remaining)
    expect(nextState.units[swordsman.id]).toBeDefined();

    // Primary must have taken the expected HP loss
    expect(nextState.units[primary.id]!.stats.currentHp).toBe(
      primary.stats.currentHp - EXPECTED_PRIMARY_DAMAGE,
    );

    // Cleave target must still be alive (100 − 17 = 83 HP)
    expect(nextState.units[cleaveTarget.id]).toBeDefined();

    // HP lost must be 50% of primary damage, not 1
    const cleaveHpLost = cleaveInitialHp - nextState.units[cleaveTarget.id]!.stats.currentHp;
    expect(cleaveHpLost).toBe(EXPECTED_CLEAVE_DAMAGE);
  });

  /**
   * 6.2 Cleave HP loss is independent of the cleave target's defense stat.
   *
   * Before the fix the defense was subtracted a second time, collapsing the
   * result to 1 for any target with defense ≥ cleaveDamage.
   */
  it('cleave HP loss is independent of the cleave target defense stat', () => {
    function cleaveScenario(cleaveTargetDefense: number): number {
      const swordsman    = makePlayerUnit(UnitType.SWORDSMAN, 3, 5, [UnitTag.CLEAVE]);
      const primary      = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
      const ct = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 4, {
        defense: cleaveTargetDefense,
        currentHp: 100,
        maxHp: 100,
      });

      const initialState = makeState([swordsman, primary, ct]);
      const nextState = produce(initialState, (draft) => {
        resolveAttack(draft, swordsman.id, primary.id, true);
      });

      const cleaveUnit = nextState.units[ct.id];
      if (!cleaveUnit) return 100; // killed — HP lost = 100
      return 100 - cleaveUnit.stats.currentHp;
    }

    const hpLostLowDef      = cleaveScenario(0);   // no defense
    const hpLostHighDef     = cleaveScenario(45);   // high defense (was giving 1 before fix)
    const hpLostVeryHighDef = cleaveScenario(99);   // very high defense

    expect(hpLostLowDef).toBe(EXPECTED_CLEAVE_DAMAGE);
    expect(hpLostHighDef).toBe(EXPECTED_CLEAVE_DAMAGE);
    expect(hpLostVeryHighDef).toBe(EXPECTED_CLEAVE_DAMAGE);
  });

  /**
   * 6.3 CLEAVE_DAMAGE event is emitted with the correct (50%) amount.
   */
  it('emits a CLEAVE_DAMAGE event with amount equal to 50% of primary damage', () => {
    const swordsman    = makePlayerUnit(UnitType.SWORDSMAN, 3, 5, [UnitTag.CLEAVE]);
    const primary      = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 5);
    const cleaveTarget = makeEnemyUnit(UnitType.LAVA_GRUNT, 4, 4, {
      defense: 45, // high defense — would give wrong amount before fix
      currentHp: 100,
      maxHp: 100,
    });

    const initialState = makeState([swordsman, primary, cleaveTarget]);
    const outEvents: GameEvent[] = [];
    produce(initialState, (draft) => {
      resolveAttack(draft, swordsman.id, primary.id, true, outEvents);
    });

    const cleaveEvt = outEvents.find((e) => e.type === 'CLEAVE_DAMAGE');
    expect(cleaveEvt).toBeDefined();
    expect((cleaveEvt as { amount: number }).amount).toBe(EXPECTED_CLEAVE_DAMAGE);
  });
});

describe('Crystalline combat-tag suppression', () => {
  it('suppresses Reaper Rage and Cleave only while it stands on Crystalline', () => {
    const reaper = makeEnemyUnit(UnitType.REAPER, 3, 5);
    const primary = makePlayerUnit(UnitType.GUARD, 4, 5);
    const cleaveTarget = makePlayerUnit(UnitType.GUARD, 4, 4);
    const state = makeState([reaper, primary, cleaveTarget]);
    expect(getRageAttackContext(state, reaper).rageBonus).toBeGreaterThan(0);

    const normal = produce(state, (draft) => {
      resolveAttack(draft, reaper.id, primary.id, true);
    });
    expect(cleaveTarget.stats.currentHp - normal.units[cleaveTarget.id]!.stats.currentHp).toBeGreaterThan(0);

    const crystalReaper = { ...reaper, id: 'crystalline-reaper' };
    const crystalPrimary = { ...primary, id: 'crystalline-primary' };
    const crystalCleaveTarget = { ...cleaveTarget, id: 'crystalline-cleave-target' };
    const crystallineState = makeState([crystalReaper, crystalPrimary, crystalCleaveTarget]);
    crystallineState.grid[5][3].status = TileStatus.CRYSTALLINE;
    expect(getRageAttackContext(crystallineState, crystalReaper).rageBonus).toBe(0);

    const suppressed = produce(crystallineState, (draft) => {
      resolveAttack(draft, crystalReaper.id, crystalPrimary.id, true);
    });
    expect(crystalCleaveTarget.stats.currentHp - suppressed.units[crystalCleaveTarget.id]!.stats.currentHp).toBe(0);
  });

  it('suppresses Lancer Pierce and Bullwark Lance Charge and Puncture on Crystalline', () => {
    const lancer = makeEnemyUnit(UnitType.LANCER, 3, 5);
    const front = makePlayerUnit(UnitType.GUARD, 4, 5);
    const rear = makePlayerUnit(UnitType.GUARD, 5, 5);
    const state = makeState([lancer, front, rear]);
    const normal = produce(state, (draft) => {
      resolveAttack(draft, lancer.id, front.id, true);
    });
    expect(rear.stats.currentHp - normal.units[rear.id]!.stats.currentHp).toBeGreaterThan(0);

    const crystalLancer = { ...lancer, id: 'crystal-lancer' };
    const crystalFront = { ...front, id: 'crystal-front' };
    const crystalRear = { ...rear, id: 'crystal-rear' };
    const crystallineState = makeState([crystalLancer, crystalFront, crystalRear]);
    crystallineState.grid[5][3].status = TileStatus.CRYSTALLINE;
    const suppressed = produce(crystallineState, (draft) => {
      resolveAttack(draft, crystalLancer.id, crystalFront.id, true);
    });
    expect(crystalRear.stats.currentHp - suppressed.units[crystalRear.id]!.stats.currentHp).toBe(0);

    const bullwark = makeEnemyUnit(UnitType.BULLWARK, 3, 5);
    expect(getLanceChargeAttackBonus(makeState([bullwark]), bullwark)).toBeGreaterThan(0);
    const crystalBullwark = { ...bullwark, id: 'crystal-bullwark' };
    const crystalState = makeState([crystalBullwark]);
    crystalState.grid[5][3].status = TileStatus.CRYSTALLINE;
    expect(getLanceChargeAttackBonus(crystalState, crystalBullwark)).toBe(0);

    const highDefenseTarget = makePlayerUnit(UnitType.GUARD, 4, 5, [], {
      defense: ABILITIES.PUNCTURE_STUN_BASE_DEF_THRESHOLD + 1,
    });
    const normalBullwark = makeEnemyUnit(UnitType.BULLWARK, 3, 5);
    const normalStun = produce(makeState([normalBullwark, highDefenseTarget]), (draft) => {
      resolveAttack(draft, normalBullwark.id, highDefenseTarget.id, true);
    });
    expect(normalStun.units[highDefenseTarget.id]!.pinnedUntilTurn).toBeGreaterThan(0);

    const crystalTarget = { ...highDefenseTarget, id: 'crystal-target' };
    const crystalPuncture = { ...normalBullwark, id: 'crystal-puncture' };
    const crystalPunctureState = makeState([crystalPuncture, crystalTarget]);
    crystalPunctureState.grid[5][3].status = TileStatus.CRYSTALLINE;
    const noPunctureStun = produce(crystalPunctureState, (draft) => {
      resolveAttack(draft, crystalPuncture.id, crystalTarget.id, true);
    });
    expect(noPunctureStun.units[crystalTarget.id]!.pinnedUntilTurn).toBe(0);
  });

  it('suppresses Bullwark Block and Grimbeak Ironblood while standing on Crystalline', () => {
    function bullwarkDamage(status: TileStatus | null): number {
      const attacker = makePlayerUnit(UnitType.SWORDSMAN, 3, 5, [], { attack: 100 });
      const defender = makeEnemyUnit(UnitType.BULLWARK, 4, 5);
      const state = makeState([attacker, defender]);
      state.grid[5][4].status = status;
      const next = produce(state, (draft) => {
        resolveAttack(draft, attacker.id, defender.id, true);
      });
      return defender.stats.currentHp - next.units[defender.id]!.stats.currentHp;
    }

    expect(bullwarkDamage(TileStatus.CRYSTALLINE)).toBeGreaterThan(bullwarkDamage(null));

    function grimbeakDamage(status: TileStatus | null): number {
      const attacker = makePlayerUnit(UnitType.SWORDSMAN, 3, 5, [UnitTag.SUMMONED], { attack: 100 });
      const defender = makeEnemyUnit(UnitType.GRIMBEAK, 4, 5);
      const state = makeState([attacker, defender]);
      state.grid[5][4].status = status;
      const next = produce(state, (draft) => {
        resolveAttack(draft, attacker.id, defender.id, true);
      });
      return defender.stats.currentHp - next.units[defender.id]!.stats.currentHp;
    }

    expect(grimbeakDamage(TileStatus.CRYSTALLINE)).toBeGreaterThan(grimbeakDamage(null));
  });

  it('suppresses Kindler Burn while standing on Crystalline', () => {
    function targetStatus(attackerStatus: TileStatus | null): TileStatus | null {
      const kindler = makeEnemyUnit(UnitType.KINDLER, 1, 5);
      const target = makePlayerUnit(UnitType.GUARD, 3, 5);
      const state = makeState([kindler, target]);
      state.grid[5][1].status = attackerStatus;
      const next = produce(state, (draft) => {
        resolveAttack(draft, kindler.id, target.id, true);
      });
      return next.grid[5][3].status ?? null;
    }

    expect(targetStatus(null)).toBe(TileStatus.BURNING);
    expect(targetStatus(TileStatus.CRYSTALLINE)).toBeNull();
  });
});
