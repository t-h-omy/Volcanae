import { describe, expect, it } from 'vitest';
import HUD_TSX from '../components/HUD.tsx?raw';
import HUD_CSS from '../components/HUD.css?raw';
import { useGameStore } from '../gameStore';
import { generateInitialGameState } from '../mapGenerator';
import { applySpawnActionFlags, getActionablePlayerUnits, getNextActionablePlayerUnit } from '../unitActions';
import { MAGE, UNIT_DEFINITIONS } from '../gameConfig';
import { useNextUnitCursorStore } from '../nextUnitCursorStore';
import { BuildingType, Faction, GamePhase, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Unit } from '../types';

function makeState(): GameState {
  const state = generateInitialGameState();
  state.units = {};
  state.buildings = {};
  state.phase = GamePhase.PLAYER_TURN;
  state.turn = 1;
  state.resources = { iron: 1000, wood: 1000 };
  state.arcaneCrystals = 1000;
  state.unlockedSpells = [];
  for (const row of state.grid) {
    for (const tile of row) {
      tile.isRevealed = true;
      tile.buildingId = null;
      tile.unitId = null;
      tile.isLava = false;
      tile.isRuin = false;
      tile.isStrongholdRuin = false;
      tile.status = null;
      tile.terrainType = TileType.PLAINS;
    }
  }
  return state;
}

function makeUnit(
  state: GameState,
  id: string,
  type: UnitType,
  x: number,
  y: number,
  overrides: Partial<Unit> = {},
): Unit {
  const definition = UNIT_DEFINITIONS[type];
  const unit = {
    id,
    type,
    faction: Faction.PLAYER,
    position: { x, y },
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
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasConsumedGravestoneThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0,
    concentrationCastsThisTurn: 0,
    concentrationCharges: 0,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    lastMovedTurn: 0,
    ...overrides,
  } as Unit;
  state.units[id] = unit;
  state.grid[y][x].unitId = id;
  return unit;
}

function makeEnemy(state: GameState, id: string, x: number, y: number): Unit {
  return makeUnit(state, id, UnitType.LAVA_GRUNT, x, y, { faction: Faction.ENEMY });
}

describe('remaining-action selector', () => {
  it('counts legal movement and attacks but excludes units without a legal target or remaining action', () => {
    const state = makeState();
    makeUnit(state, 'mover', UnitType.SWORDSMAN, 0, 4);
    makeUnit(state, 'attacker', UnitType.ARCHER, 4, 10, { hasMovedThisTurn: true });
    makeEnemy(state, 'target', 5, 10);
    const targetless = makeUnit(state, 'targetless', UnitType.SWORDSMAN, 0, 18, { hasMovedThisTurn: true });
    const stonebound = makeUnit(state, 'stonebound', UnitType.SWORDSMAN, 7, 24, {
      tags: [...UNIT_DEFINITIONS[UnitType.SWORDSMAN].tags, UnitTag.STONE_SKIN],
    });
    const exhausted = makeUnit(state, 'exhausted', UnitType.SWORDSMAN, 8, 18, {
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      hasCapturedThisTurn: true,
      hasTradedThisTurn: true,
      hasConstructedThisTurn: true,
      hasDestroyedThisTurn: true,
      hasConsumedGravestoneThisTurn: true,
    });
    const before = structuredClone(state);

    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toEqual(['mover', 'attacker']);
    expect(getActionablePlayerUnits(state).some(({ id }) => id === targetless.id)).toBe(false);
    expect(getActionablePlayerUnits(state).some(({ id }) => id === exhausted.id)).toBe(false);
    expect(getActionablePlayerUnits(state).some(({ id }) => id === stonebound.id)).toBe(false);
    expect(state).toEqual(before);
    state.units.mover.hasMovedThisTurn = true;
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toEqual(['attacker']);
  });

  it('counts a bonus attack and a HIT_AND_RUN post-attack move when they have legal targets', () => {
    const state = makeState();
    const bonus = makeUnit(state, 'bonus', UnitType.SWORDSMAN, 0, 5, {
      hasMovedThisTurn: true,
      bloodlustAttackAvailable: true,
    });
    makeEnemy(state, 'enemy', 1, 5);
    const hitAndRun = makeUnit(state, 'runner', UnitType.SCOUT, 5, 14, {
      tags: [...UNIT_DEFINITIONS[UnitType.SCOUT].tags, UnitTag.HIT_AND_RUN],
      hasAttackedThisTurn: true,
    });

    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toEqual(['bonus', 'runner']);
    expect(bonus.bloodlustAttackAvailable).toBe(true);
    expect(hitAndRun.hasAttackedThisTurn).toBe(true);
  });

  it('respects recruitment readiness, pinning, and remaining spell targets and resources', () => {
    const state = makeState();
    const fresh = makeUnit(state, 'fresh', UnitType.SWORDSMAN, 0, 3, { recruitedOnTurn: state.turn });
    applySpawnActionFlags(fresh);
    const ready = makeUnit(state, 'ready', UnitType.SWORDSMAN, 2, 8, {
      tags: [...UNIT_DEFINITIONS[UnitType.SWORDSMAN].tags, UnitTag.READY],
      recruitedOnTurn: state.turn,
    });
    applySpawnActionFlags(ready);
    const pinned = makeUnit(state, 'pinned', UnitType.SWORDSMAN, 5, 16, { pinnedUntilTurn: state.turn + 1 });
    const mage = makeUnit(state, 'mage', UnitType.CRYSTAL_MAGE, 4, 10, {
      tags: UNIT_DEFINITIONS[UnitType.CRYSTAL_MAGE].tags.filter((tag) => tag !== UnitTag.PREP),
      hasMovedThisTurn: true,
    });
    makeUnit(state, 'ally', UnitType.SWORDSMAN, 5, 10);
    state.unlockedSpells = ['TAUNT'];

    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toContain(ready.id);
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(fresh.id);
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(pinned.id);
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toContain(mage.id);

    mage.tags.push(UnitTag.TAUNT);
    const allies = Object.values(state.units).filter((unit) => unit.id !== mage.id);
    allies.forEach((unit) => unit.tags.push(UnitTag.TAUNT));
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(mage.id);
    allies.forEach((unit) => unit.tags.pop());
    mage.tags.pop();
    mage.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(mage.id);
    mage.spellsCastThisTurn = 0;

    state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST - 1;
    mage.tags.push(UnitTag.STONE_SKIN);
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(mage.id);
  });

  it('checks construction, capture, healing, trading, traps, fieldwork, and grave consumption', () => {
    const state = makeState();
    const builder = makeUnit(state, 'builder', UnitType.SPEARMAN, 1, 5, {
      tags: [UnitTag.BUILDANDCAPTURE, UnitTag.STONE_SKIN],
    });
    state.grid[5][1].terrainType = TileType.FOREST;
    const capturer = makeUnit(state, 'capturer', UnitType.SPEARMAN, 3, 5, {
      tags: [UnitTag.BUILDANDCAPTURE, UnitTag.STONE_SKIN],
    });
    const watchtower = {
      id: 'enemy-tower',
      type: BuildingType.WATCHTOWER,
      faction: Faction.ENEMY,
      position: { x: 3, y: 5 },
      combatStats: {},
    } as Building;
    state.buildings[watchtower.id] = watchtower;
    state.grid[5][3].buildingId = watchtower.id;

    const healer = makeUnit(state, 'healer', UnitType.SPEARMAN, 5, 5, {
      tags: [UnitTag.PATCHUP, UnitTag.STONE_SKIN],
    });
    const wounded = makeUnit(state, 'wounded', UnitType.SPEARMAN, 6, 5);
    wounded.stats.currentHp = 1;

    const trader = makeUnit(state, 'trader', UnitType.SPEARMAN, 0, 10, {
      tags: [UnitTag.STONE_SKIN],
    });
    const market = {
      id: 'market',
      type: BuildingType.MARKET,
      faction: Faction.PLAYER,
      position: { x: 0, y: 10 },
      marketResourceSlots: [{ give: { currency: 'WOOD', amount: 1 }, gain: { currency: 'IRON', amount: 1 } }],
      marketSpecialistSlots: [],
    } as unknown as Building;
    state.buildings[market.id] = market;
    state.grid[10][0].buildingId = market.id;

    const scout = makeUnit(state, 'scout', UnitType.SCOUT, 2, 20, {
      tags: [UnitTag.STONE_SKIN],
    });
    state.globalSpecialistStorage = ['spec_08'];
    const fieldworker = makeUnit(state, 'fieldworker', UnitType.SPEARMAN, 5, 30, {
      tags: [UnitTag.FIELDWORK, UnitTag.STONE_SKIN],
    });
    const ghoul = makeUnit(state, 'ghoul', UnitType.GHOUL, 6, 40);
    const gravestone = {
      id: 'grave',
      type: BuildingType.GRAVESTONE,
      faction: Faction.PLAYER,
      position: { x: 6, y: 40 },
    } as Building;
    state.buildings[gravestone.id] = gravestone;
    state.grid[40][6].buildingId = gravestone.id;

    const eligible = getActionablePlayerUnits(state).map(({ id }) => id);
    expect(eligible).toEqual(expect.arrayContaining([
      builder.id,
      capturer.id,
      healer.id,
      trader.id,
      scout.id,
      fieldworker.id,
      ghoul.id,
    ]));

    state.resources.wood = 0;
    expect(getActionablePlayerUnits(state).map(({ id }) => id)).not.toContain(trader.id);
  });

  it('orders eligible units by northing, then x and ID, and cycles with wraparound', () => {
    const state = makeState();
    makeUnit(state, 'east', UnitType.SWORDSMAN, 7, 4);
    makeUnit(state, 'west-z', UnitType.ARCHER, 3, 4);
    makeUnit(state, 'west-a', UnitType.ARCHER, 3, 4);
    makeEnemy(state, 'target', 4, 4);
    makeUnit(state, 'south', UnitType.SWORDSMAN, 1, 8);

    expect(getActionablePlayerUnits(state).map(({ id }) => id)).toEqual(['west-a', 'west-z', 'east', 'south']);
    expect(getNextActionablePlayerUnit(state, 'west-z')?.id).toBe('east');
    expect(getNextActionablePlayerUnit(state, 'south')?.id).toBe('west-a');
    expect(getNextActionablePlayerUnit(state, 'not-eligible')?.id).toBe('west-a');
    expect(getNextActionablePlayerUnit(state, 'west-a')?.id).toBe('west-z');

    const single = makeState();
    makeUnit(single, 'only', UnitType.SWORDSMAN, 2, 2);
    expect(getNextActionablePlayerUnit(single, 'only')?.id).toBe('only');
  });

  it('advances from a stored cursor through exhaustion, removal, movement, and turn changes', () => {
    const exhausted = makeState();
    makeUnit(exhausted, 'east', UnitType.SWORDSMAN, 7, 4);
    const previous = makeUnit(exhausted, 'west-z', UnitType.ARCHER, 3, 4, {
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
    });
    makeUnit(exhausted, 'west-a', UnitType.ARCHER, 3, 4);
    makeEnemy(exhausted, 'target', 4, 4);
    makeUnit(exhausted, 'south', UnitType.SWORDSMAN, 1, 8);
    const cursor = { unitId: previous.id, position: { ...previous.position } };

    expect(getNextActionablePlayerUnit(exhausted, cursor)?.id).toBe('east');
    exhausted.turn += 1;
    previous.hasMovedThisTurn = false;
    previous.hasAttackedThisTurn = false;
    expect(getNextActionablePlayerUnit(exhausted, cursor)?.id).toBe('east');

    const removed = makeState();
    makeUnit(removed, 'east', UnitType.SWORDSMAN, 7, 4);
    makeUnit(removed, 'west-a', UnitType.ARCHER, 3, 4);
    makeEnemy(removed, 'target', 4, 4);
    expect(getNextActionablePlayerUnit(removed, cursor)?.id).toBe('east');

    const moved = makeState();
    makeUnit(moved, 'east', UnitType.SWORDSMAN, 7, 4);
    const movingCursor = makeUnit(moved, 'west-z', UnitType.ARCHER, 3, 4);
    makeUnit(moved, 'west-a', UnitType.ARCHER, 3, 4);
    makeEnemy(moved, 'target', 4, 4);
    makeUnit(moved, 'south', UnitType.SWORDSMAN, 1, 8);
    movingCursor.position = { x: 1, y: 12 };
    expect(getNextActionablePlayerUnit(moved, cursor)?.id).toBe('west-a');
  });

  it('preserves the cycle cursor when another unit is selected manually', () => {
    const previousSelection = useGameStore.getState().selectedUnitId;
    const cursor = { unitId: 'last-visited', position: { x: 2, y: 5 } };
    useNextUnitCursorStore.getState().setCursor(cursor);

    try {
      useGameStore.getState().selectUnit('manual-selection');
      expect(useNextUnitCursorStore.getState().cursor).toEqual(cursor);
    } finally {
      useGameStore.setState({ selectedUnitId: previousSelection });
      useNextUnitCursorStore.getState().reset();
    }
  });

  it('does not count enemies or non-player turns and exposes the stable HUD control contract', () => {
    const state = makeState();
    makeEnemy(state, 'enemy', 4, 4);
    expect(getActionablePlayerUnits(state)).toEqual([]);
    state.phase = GamePhase.ENEMY_TURN;
    expect(getActionablePlayerUnits(state)).toEqual([]);

    const bottomBar = HUD_TSX.slice(HUD_TSX.indexOf('function BottomBar('), HUD_TSX.indexOf('// GAME OVER / VICTORY OVERLAYS'));
    expect(bottomBar).toContain("t('hud.bottomBar.nextUnit', { count: actionableUnits.length })");
    expect(bottomBar).toContain('disabled={actionableUnits.length === 0}');
    expect(bottomBar).toContain('onClick={endPlayerTurn}');
    expect(bottomBar).toContain('selectUnit(nextUnit.id)');
    expect(bottomBar).toContain('setCameraTarget(nextUnit.position)');
    expect(bottomBar).toContain('useNextUnitCursorStore.getState().cursor');
    expect(bottomBar).toContain('useNextUnitCursorStore.getState().setCursor');
    expect(bottomBar).toContain('gameState.phase !== GamePhase.PLAYER_TURN');
    expect(bottomBar).toContain('useAnimationStore.getState().isAnimating');
    expect(bottomBar).toContain('useHintStore.getState().activeHintId');
    expect(bottomBar).toContain('!isAnimating && !isHintBlocking');
    expect(HUD_CSS).toContain('grid-template-columns: 3fr 2fr');
    expect(HUD_CSS).toContain('grid-template-columns: 2fr 3fr');
    expect(HUD_CSS).toContain('min-height: 48px');
    expect(HUD_CSS).toContain('@media (max-width: 768px)');
    expect(HUD_CSS).toContain(':root.reduce-motion .hud-next-unit-btn--actionable');
    expect(HUD_CSS).toContain('hud-end-turn-btn--secondary');
  });
});
