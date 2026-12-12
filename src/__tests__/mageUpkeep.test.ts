import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { MAGE, UNIT_DEFINITIONS } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { collectResources, computeResourceIncomeBreakdown, computeUnitUpkeep } from '../resourceSystem';
import { Faction, UnitType } from '../types';
import type { GameState, Unit } from '../types';

function makeState(iron = 0, wood = 0): GameState {
  const state = generateInitialGameState();
  state.units = {};
  state.buildings = {};
  state.globalSpecialistStorage = [];
  state.resources.iron = iron;
  state.resources.wood = wood;
  for (const row of state.grid) {
    for (const tile of row) {
      tile.unitId = null;
      tile.buildingId = null;
    }
  }
  return state;
}

function makeUnit(type: UnitType, id: string, currentHp = UNIT_DEFINITIONS[type].maxHp, faction = Faction.PLAYER): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id,
    type,
    faction,
    position: { x: 1, y: 1 },
    stats: {
      maxHp: def.maxHp,
      currentHp,
      attack: def.attack,
      defense: def.defense,
      moveRange: def.moveRange,
      discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange,
      movementActions: def.movementActions,
      attackRange: def.attackRange,
    },
    tags: [...def.tags],
  } as Unit;
}

describe('Mage upkeep', () => {
  it('deducts upkeep for each living player Mage', () => {
    const state = makeState(8, 8);
    state.units.mage1 = makeUnit(UnitType.CRYSTAL_MAGE, 'mage1');
    state.units.mage2 = makeUnit(UnitType.NECROMANCER, 'mage2');

    const result = produce(state, (draft) => collectResources(draft));

    expect(result.resources.iron).toBe(8 - MAGE.UPKEEP_IRON * 2);
    expect(result.resources.wood).toBe(8 - MAGE.UPKEEP_WOOD * 2);
  });

  it('floors iron and wood independently', () => {
    const state = makeState(0, 5);
    state.units.mage1 = makeUnit(UnitType.CRYSTAL_MAGE, 'mage1');
    state.units.mage2 = makeUnit(UnitType.EMBER_CULTIST, 'mage2');

    const result = produce(state, (draft) => collectResources(draft));

    expect(result.resources.iron).toBe(0);
    expect(result.resources.wood).toBe(5 - MAGE.UPKEEP_WOOD * 2);
  });

  it('records clamped unit upkeep due, paid, and unpaid without changing the clamp', () => {
    const state = makeState(0, 5);
    state.units.mage = makeUnit(UnitType.CRYSTAL_MAGE, 'mage');
    const transactions: Array<{
      resource: 'IRON' | 'WOOD' | 'CRYSTALS';
      amount: number;
      source: string;
      entityId: string | null;
      entityKind: string | null;
      upkeepDue?: number;
      upkeepPaid?: number;
      upkeepUnpaid?: number;
    }> = [];

    const result = produce(state, (draft) => collectResources(draft, undefined, transactions));

    expect(result.resources.iron).toBe(0);
    expect(transactions).toContainEqual(expect.objectContaining({
      resource: 'IRON',
      amount: 0,
      source: 'UNIT_UPKEEP',
      upkeepDue: MAGE.UPKEEP_IRON,
      upkeepPaid: 0,
      upkeepUnpaid: MAGE.UPKEEP_IRON,
    }));
    expect(transactions).toContainEqual(expect.objectContaining({
      resource: 'WOOD',
      amount: -MAGE.UPKEEP_WOOD,
      source: 'UNIT_UPKEEP',
      upkeepDue: MAGE.UPKEEP_WOOD,
      upkeepPaid: MAGE.UPKEEP_WOOD,
      upkeepUnpaid: 0,
    }));
  });

  it('does not charge Crystal Khyron or a Mage that died before collection', () => {
    const state = makeState(5, 5);
    state.units.khyron = makeUnit(UnitType.CRYSTAL_KHYRON, 'khyron');
    state.units.deadMage = makeUnit(UnitType.CRYSTAL_MAGE, 'deadMage', 0);

    expect(computeUnitUpkeep(state)).toEqual({ ironUpkeep: 0, woodUpkeep: 0 });
    const result = produce(state, (draft) => collectResources(draft));
    expect(result.resources.iron).toBe(5);
    expect(result.resources.wood).toBe(5);
  });

  it('keeps Mage upkeep unchanged while the Matriarch is active', () => {
    const state = makeState(5, 5);
    state.globalSpecialistStorage.push('spec_23');
    state.units.mage = makeUnit(UnitType.CRYSTAL_MAGE, 'mage');

    expect(computeUnitUpkeep(state)).toEqual({
      ironUpkeep: MAGE.UPKEEP_IRON,
      woodUpkeep: MAGE.UPKEEP_WOOD,
    });
    const result = produce(state, (draft) => collectResources(draft));
    expect(result.resources.iron).toBe(5 - MAGE.UPKEEP_IRON);
    expect(result.resources.wood).toBe(5 - MAGE.UPKEEP_WOOD);
  });

  it('matches deterministic income breakdown totals to the applied resource change', () => {
    const state = makeState(10, 10);
    state.units.crystalMage = makeUnit(UnitType.CRYSTAL_MAGE, 'crystalMage');
    state.units.necromancer = makeUnit(UnitType.NECROMANCER, 'necromancer');
    state.units.emberCultist = makeUnit(UnitType.EMBER_CULTIST, 'emberCultist');
    const breakdown = computeResourceIncomeBreakdown(state);
    const expectedIron = breakdown.reduce((total, entry) => total + entry.iron, 0);
    const expectedWood = breakdown.reduce((total, entry) => total + entry.wood, 0);

    const result = produce(state, (draft) => collectResources(draft));

    expect(result.resources.iron - state.resources.iron).toBe(expectedIron);
    expect(result.resources.wood - state.resources.wood).toBe(expectedWood);
    const upkeepEntries = breakdown.filter((entry) => entry.label.key === 'breakdown.unitUpkeep');
    expect(upkeepEntries).toHaveLength(3);
    expect(upkeepEntries.every((entry) => entry.iron === -MAGE.UPKEEP_IRON && entry.wood === -MAGE.UPKEEP_WOOD)).toBe(true);
  });
});
