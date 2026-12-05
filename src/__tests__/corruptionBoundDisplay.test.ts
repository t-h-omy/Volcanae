import { describe, expect, it } from 'vitest';
import { generateInitialGameState } from '../mapGenerator';
import { getTagPillState, getUnitTagPills, hasUnitDebuffMarker } from '../tagPillState';
import { Faction, TileStatus, UnitTag, type GameState, type Unit } from '../types';

function makeFixture(
  tags: UnitTag[] = [],
  faction = Faction.PLAYER,
): { state: GameState; unit: Unit } {
  const state = generateInitialGameState();
  const unit = Object.values(state.units)[0];
  const x = Math.floor(state.grid[0].length / 2);
  const y = Math.floor(state.grid.length / 2);
  for (const tile of state.grid.flat()) tile.unitId = null;
  state.turn = 4;
  state.units = {};
  Object.assign(unit, {
    id: 'tag-state-unit',
    faction,
    position: { x, y },
    tags: [...tags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    lastMovedTurn: 0,
    lastAttackTurn: undefined,
    recruitedOnTurn: undefined,
    pinnedUntilTurn: 0,
  });
  state.units[unit.id] = unit;
  state.grid[y][x].unitId = unit.id;
  return { state, unit };
}

function addNeighbor(state: GameState, unit: Unit, faction: Faction): Unit {
  const position = { x: unit.position.x + 1, y: unit.position.y };
  const neighbor = {
    ...unit,
    id: `${unit.id}-neighbor`,
    faction,
    position,
    tags: [],
    stats: { ...unit.stats },
  };
  state.units[neighbor.id] = neighbor;
  state.grid[position.y][position.x].unitId = neighbor.id;
  return neighbor;
}

describe('tag pill states', () => {
  it('uses all four states and gives suppression priority over a live condition', () => {
    const { state, unit } = makeFixture([UnitTag.RANGED]);
    expect(getTagPillState(state, unit, UnitTag.RANGED)).toBe('neutral');

    unit.tags = [UnitTag.INFESTED];
    expect(getTagPillState(state, unit, UnitTag.INFESTED)).toBe('debuff');

    unit.tags = [UnitTag.RAGE];
    addNeighbor(state, unit, Faction.ENEMY);
    expect(getTagPillState(state, unit, UnitTag.RAGE)).toBe('active');

    state.grid[unit.position.y][unit.position.x].status = TileStatus.CORRUPTED;
    expect(getTagPillState(state, unit, UnitTag.RAGE)).toBe('inactive');
  });

  it('marks Corruption-Bound and suppression display tags as debuffs', () => {
    const { state, unit } = makeFixture([UnitTag.CORRUPTION_BOUND]);
    expect(getTagPillState(state, unit, UnitTag.CORRUPTION_BOUND)).toBe('debuff');
    expect(getTagPillState(state, unit, UnitTag.CORRUPTED)).toBe('debuff');
    expect(getTagPillState(state, unit, UnitTag.CRYSTALLINE)).toBe('debuff');

    state.grid[unit.position.y][unit.position.x].status = TileStatus.CORRUPTED;
    expect(getTagPillState(state, unit, UnitTag.CORRUPTION_BOUND)).toBe('neutral');
  });

  it('activates PREP only after a real move this turn and before attacking', () => {
    const { state, unit } = makeFixture([UnitTag.PREP]);
    unit.hasMovedThisTurn = true;
    unit.lastMovedTurn = state.turn;
    expect(getTagPillState(state, unit, UnitTag.PREP)).toBe('active');

    unit.lastMovedTurn = 0;
    unit.recruitedOnTurn = state.turn;
    expect(getTagPillState(state, unit, UnitTag.PREP)).toBe('neutral');

    unit.lastMovedTurn = state.turn;
    unit.hasAttackedThisTurn = true;
    expect(getTagPillState(state, unit, UnitTag.PREP)).toBe('neutral');
  });

  it('activates BATTERY and PHALANX only when their bonuses are positive', () => {
    const { state, unit } = makeFixture([UnitTag.BATTERY, UnitTag.PHALANX]);
    addNeighbor(state, unit, Faction.PLAYER);
    expect(getTagPillState(state, unit, UnitTag.BATTERY)).toBe('active');
    expect(getTagPillState(state, unit, UnitTag.PHALANX)).toBe('active');
  });

  it('activates HIT_AND_RUN only for an open real post-attack move', () => {
    const { state, unit } = makeFixture([UnitTag.HIT_AND_RUN]);
    unit.hasMovedThisTurn = true;
    unit.hasAttackedThisTurn = true;
    unit.lastAttackTurn = state.turn;
    expect(getTagPillState(state, unit, UnitTag.HIT_AND_RUN)).toBe('active');

    unit.hasUsedPostAttackMoveThisTurn = true;
    expect(getTagPillState(state, unit, UnitTag.HIT_AND_RUN)).toBe('neutral');

    unit.hasUsedPostAttackMoveThisTurn = false;
    unit.lastAttackTurn = undefined;
    unit.recruitedOnTurn = state.turn;
    expect(getTagPillState(state, unit, UnitTag.HIT_AND_RUN)).toBe('neutral');
  });

  it('returns the suppression display pill before unit tags', () => {
    const { state, unit } = makeFixture([UnitTag.RAGE, UnitTag.RANGED]);
    state.grid[unit.position.y][unit.position.x].status = TileStatus.CORRUPTED;
    expect(getUnitTagPills(state, unit).map(({ tag, state: pillState }) => [tag, pillState])).toEqual([
      [UnitTag.CORRUPTED, 'debuff'],
      [UnitTag.RAGE, 'inactive'],
      [UnitTag.RANGED, 'neutral'],
    ]);
  });

  it('uses one debuff-marker rule for player and enemy units', () => {
    const { state, unit } = makeFixture([UnitTag.INFESTED]);
    expect(hasUnitDebuffMarker(state, unit)).toBe(true);

    unit.tags = [UnitTag.BRANDMARKED];
    expect(hasUnitDebuffMarker(state, unit)).toBe(true);

    unit.tags = [UnitTag.PREP];
    unit.hasMovedThisTurn = true;
    unit.lastMovedTurn = state.turn;
    expect(hasUnitDebuffMarker(state, unit)).toBe(false);

    unit.tags = [UnitTag.RELOAD];
    unit.hasAttackedThisTurn = true;
    expect(hasUnitDebuffMarker(state, unit)).toBe(false);
    unit.lastAttackTurn = state.turn;
    expect(hasUnitDebuffMarker(state, unit)).toBe(true);

    unit.faction = Faction.ENEMY;
    unit.tags = [UnitTag.INFESTED];
    expect(hasUnitDebuffMarker(state, unit)).toBe(false);
    state.grid[unit.position.y][unit.position.x].status = TileStatus.CRYSTALLINE;
    unit.tags = [UnitTag.CLEAVE];
    expect(hasUnitDebuffMarker(state, unit)).toBe(true);
  });
});
