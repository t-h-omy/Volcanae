import { describe, expect, it } from 'vitest';
import { isCorruptionBoundDrainActive } from '../corruptedQorkSystem';
import { TAG_INFO, UNIT_DEFINITIONS } from '../gameConfig';
import { getTagPillState, getUnitTagPills, hasUnitDebuffMarker } from '../tagPillState';
import { Faction, TileStatus, TileType, UnitTag, UnitType, type GameState, type Tile, type Unit } from '../types';

function makeUnit(
  tags: UnitTag[],
  faction: Faction = Faction.PLAYER,
  position = { x: 1, y: 1 },
  overrides: Partial<Unit> = {},
): Unit {
  const type = UnitType.SWORDSMAN;
  const definition = UNIT_DEFINITIONS[type];
  return {
    id: `test-${type}-${faction}-${position.x}-${position.y}`,
    type,
    faction,
    position,
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      attackRange: definition.attackRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange,
      movementActions: definition.movementActions,
    },
    tags,
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0,
    xp: 0,
    level: 1,
    lastMovedTurn: 0,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    ...overrides,
  };
}

function makeState(units: Unit[], status: TileStatus | null = null): GameState {
  const grid: Tile[][] = Array.from({ length: 3 }, (_, y) =>
    Array.from({ length: 3 }, (_, x) => ({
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
    })),
  );
  const unitMap = Object.fromEntries(units.map((unit) => [unit.id, unit]));
  for (const unit of units) {
    grid[unit.position.y][unit.position.x].unitId = unit.id;
  }
  if (status) {
    const unit = units[0];
    grid[unit.position.y][unit.position.x].status = status;
  }
  return {
    turn: 3,
    grid,
    units: unitMap,
    buildings: {},
    techFlags: [],
    arcaneCrystals: 0,
    phase: 'PLAYER_TURN',
  } as unknown as GameState;
}

describe('Corruption-Bound display state', () => {
  it('uses the shared tile and life checks for its drain', () => {
    const unit = makeUnit([UnitTag.CORRUPTION_BOUND]);
    const state = makeState([unit]);
    expect(isCorruptionBoundDrainActive(state, unit)).toBe(true);

    state.grid[1][1].status = TileStatus.CORRUPTED;
    expect(isCorruptionBoundDrainActive(state, unit)).toBe(false);
  });

  it('uses the configured rose icon', () => {
    expect(TAG_INFO[UnitTag.CORRUPTION_BOUND]?.icon).toBe('🥀');
  });

  it('shows Corruption-Bound as a debuff only while its drain is active', () => {
    const unit = makeUnit([UnitTag.CORRUPTION_BOUND]);
    const state = makeState([unit]);
    expect(getTagPillState(state, unit, UnitTag.CORRUPTION_BOUND)).toBe('debuff');

    state.grid[1][1].status = TileStatus.CORRUPTED;
    expect(getTagPillState(state, unit, UnitTag.CORRUPTION_BOUND)).toBe('neutral');
  });
});

describe('tag pill state rules', () => {
  it.each([UnitTag.HOMELESS, UnitTag.UNTRAINED, UnitTag.INFESTED, UnitTag.BRANDMARKED])(
    '%s is a debuff while present',
    (tag) => {
      const unit = makeUnit([tag]);
      expect(getTagPillState(makeState([unit]), unit, tag)).toBe('debuff');
    },
  );

  it('uses neutral for tags with no active rule', () => {
    const unit = makeUnit([UnitTag.RANGED]);
    expect(getTagPillState(makeState([unit]), unit, UnitTag.RANGED)).toBe('neutral');
  });

  it('marks PREP active only after a real move this turn', () => {
    const moved = makeUnit([UnitTag.PREP], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      lastMovedTurn: 3,
    });
    const recruited = makeUnit([UnitTag.PREP], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      lastMovedTurn: 0,
      recruitedOnTurn: 3,
    });
    const attacked = makeUnit([UnitTag.PREP], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      lastMovedTurn: 3,
    });
    expect(getTagPillState(makeState([moved]), moved, UnitTag.PREP)).toBe('active');
    expect(getTagPillState(makeState([recruited]), recruited, UnitTag.PREP)).toBe('neutral');
    expect(getTagPillState(makeState([attacked]), attacked, UnitTag.PREP)).toBe('neutral');
  });

  it.each([
    [UnitTag.BATTERY, UnitTag.BATTERY],
    [UnitTag.PHALANX, UnitTag.PHALANX],
  ])('%s is active when its attack bonus is positive', (tag, allyTag) => {
    const unit = makeUnit([tag]);
    const ally = makeUnit([allyTag], Faction.PLAYER, { x: 1, y: 0 }, { id: 'ally' });
    expect(getTagPillState(makeState([unit, ally]), unit, tag)).toBe('active');
  });

  it('marks HIT_AND_RUN active while a real post-attack move remains open', () => {
    const unit = makeUnit([UnitTag.HIT_AND_RUN], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      hasAttackedThisTurn: true,
      lastAttackTurn: 3,
    });
    const state = makeState([unit]);
    expect(getTagPillState(state, unit, UnitTag.HIT_AND_RUN)).toBe('active');

    unit.hasUsedPostAttackMoveThisTurn = true;
    expect(getTagPillState(state, unit, UnitTag.HIT_AND_RUN)).toBe('neutral');
  });

  it('shows Reload as a debuff only after a real attack this turn', () => {
    const unit = makeUnit([UnitTag.RELOAD], Faction.PLAYER, undefined, {
      hasAttackedThisTurn: true,
      recruitedOnTurn: 3,
    });
    const state = makeState([unit]);
    expect(getTagPillState(state, unit, UnitTag.RELOAD)).toBe('neutral');

    unit.lastAttackTurn = 3;
    expect(getTagPillState(state, unit, UnitTag.RELOAD)).toBe('debuff');
  });

  it('prioritizes suppression over an active conditional tag', () => {
    const unit = makeUnit([UnitTag.BLOODLUST], Faction.PLAYER, undefined, {
      bloodlustAttackAvailable: true,
    });
    const state = makeState([unit], TileStatus.CORRUPTED);
    expect(getTagPillState(state, unit, UnitTag.BLOODLUST)).toBe('inactive');
    expect(getUnitTagPills(state, unit)[0]).toEqual({ tag: UnitTag.CORRUPTED, state: 'debuff' });
  });
});

describe('shared debuff marker', () => {
  it.each([UnitTag.INFESTED, UnitTag.BRANDMARKED])(
    'marks a player unit with %s',
    (tag) => {
      const unit = makeUnit([tag]);
      expect(hasUnitDebuffMarker(makeState([unit]), unit)).toBe(true);
    },
  );

  it('does not mark an active PREP unit as debuffed', () => {
    const unit = makeUnit([UnitTag.PREP], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      lastMovedTurn: 3,
    });
    const state = makeState([unit]);
    expect(getTagPillState(state, unit, UnitTag.PREP)).toBe('active');
    expect(hasUnitDebuffMarker(state, unit)).toBe(false);
  });

  it('marks Reload after attack but ignores attack-slot flags from non-attacks', () => {
    const unit = makeUnit([UnitTag.RELOAD], Faction.PLAYER, undefined, {
      hasAttackedThisTurn: true,
    });
    const state = makeState([unit]);
    expect(hasUnitDebuffMarker(state, unit)).toBe(false);

    unit.lastAttackTurn = state.turn;
    expect(hasUnitDebuffMarker(state, unit)).toBe(true);
  });

  it('does not mark an enemy Infested unit as debuffed', () => {
    const unit = makeUnit([UnitTag.INFESTED], Faction.ENEMY);
    expect(hasUnitDebuffMarker(makeState([unit]), unit)).toBe(false);
  });

  it('marks a pinned player unit and an enemy with a suppressed tag', () => {
    const pinned = makeUnit([], Faction.PLAYER, undefined, { pinnedUntilTurn: 3 });
    expect(hasUnitDebuffMarker(makeState([pinned]), pinned)).toBe(true);

    const enemy = makeUnit([UnitTag.RAGE], Faction.ENEMY);
    const state = makeState([enemy], TileStatus.CRYSTALLINE);
    expect(hasUnitDebuffMarker(state, enemy)).toBe(true);
  });

  it('returns a consistent pill list for both unit information views', () => {
    const unit = makeUnit([UnitTag.PREP, UnitTag.INFESTED], Faction.PLAYER, undefined, {
      hasMovedThisTurn: true,
      lastMovedTurn: 3,
    });
    const state = makeState([unit]);
    const panelPills = getUnitTagPills(state, unit);
    const popupPills = getUnitTagPills(state, unit);
    expect(panelPills).toEqual(popupPills);
    expect(panelPills.map(({ tag, state: pillState }) => [tag, pillState])).toEqual([
      [UnitTag.PREP, 'active'],
      [UnitTag.INFESTED, 'debuff'],
    ]);
  });
});
