import { describe, expect, it } from 'vitest';
import { getRecruitAbilityTags, getUnitAbilityTags } from '../abilityTags';
import { ABILITIES, UNIT_DEFINITIONS } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { createInitialSpecialists } from '../specialistSystem';
import { AbilityTag, Faction, TechFlag, TileStatus, UnitTag, UnitType, type Unit } from '../types';

function setup(type: UnitType) {
  const state = generateInitialGameState();
  const unit = Object.values(state.units).find((candidate) => candidate.faction === Faction.PLAYER)!;
  unit.type = type;
  unit.tags = [...UNIT_DEFINITIONS[type].tags];
  state.techFlags = [TechFlag.HOLD_GROUND, TechFlag.TO_THE_FRONT, TechFlag.ARCANE_SHIELD, TechFlag.CONCENTRATION];
  state.specialists = createInitialSpecialists();
  state.globalSpecialistStorage = ['spec_06', 'spec_08', 'spec_10', 'spec_11', 'spec_19', 'spec_24'];
  return { state, unit };
}

describe('ability tags', () => {
  const common = [AbilityTag.HOLD_GROUND, AbilityTag.TO_THE_FRONT, AbilityTag.FIELD_CHIRURGEON];
  it.each([
    { type: UnitType.CRYSTAL_MAGE, extra: [AbilityTag.ARCANE_SHIELD, AbilityTag.CONCENTRATION, AbilityTag.ARCHMAGE] },
    { type: UnitType.NECROMANCER, extra: [AbilityTag.ARCANE_SHIELD, AbilityTag.CONCENTRATION, AbilityTag.ARCHMAGE] },
    { type: UnitType.EMBER_CULTIST, extra: [AbilityTag.ARCANE_SHIELD, AbilityTag.CONCENTRATION, AbilityTag.ARCHMAGE] },
    { type: UnitType.SCOUT, extra: [AbilityTag.TRAPSMITH, AbilityTag.CINDER_WARDEN, AbilityTag.FARSIGHT_MARSHAL] },
    { type: UnitType.ARCHER, extra: [AbilityTag.WALLBREAKER] },
    { type: UnitType.CROSSBOWMAN, extra: [] },
  ])('lists the eligible abilities in order for $type', ({ type, extra }) => {
    const { state, unit } = setup(type);
    const expected = [...common, ...extra];
    expect(getRecruitAbilityTags(state, type)).toEqual(expected);
    const live = getUnitAbilityTags(state, unit);
    expect(live.map(({ ability }) => ability)).toEqual(expected);
    expect(live.slice(common.length).every(({ active }) => !active)).toBe(true);
  });

  it.each([UnitTag.SUMMONED, UnitTag.MECH])('excludes %s units from Field Chirurgeon in previews and live', (tag) => {
    const type = Object.values(UnitType).find((candidate) => UNIT_DEFINITIONS[candidate].tags.includes(tag))!;
    const { state, unit } = setup(type);
    expect(getRecruitAbilityTags(state, type)).not.toContain(AbilityTag.FIELD_CHIRURGEON);
    expect(getUnitAbilityTags(state, unit).map(({ ability }) => ability)).not.toContain(AbilityTag.FIELD_CHIRURGEON);
  });

  it('updates existing units as sources are gained or become dormant', () => {
    const { state, unit } = setup(UnitType.SCOUT);
    state.techFlags = [];
    state.globalSpecialistStorage = [];
    expect(getUnitAbilityTags(state, unit)).toEqual([]);
    state.techFlags.push(TechFlag.HOLD_GROUND);
    state.globalSpecialistStorage.push('spec_08');
    expect(getUnitAbilityTags(state, unit).map(({ ability }) => ability)).toEqual([AbilityTag.HOLD_GROUND, AbilityTag.TRAPSMITH]);
    state.specialists.spec_08.dormant = true;
    expect(getRecruitAbilityTags(state, unit.type)).toEqual([AbilityTag.HOLD_GROUND]);
    expect(getUnitAbilityTags(state, unit).map(({ ability }) => ability)).toEqual([AbilityTag.HOLD_GROUND]);
  });

  it('uses the unit’s own building, frontline distance, and idle damage state even on corruption', () => {
    const { state, unit } = setup(UnitType.ARCHER);
    const building = Object.values(state.buildings).find((candidate) => candidate.faction === Faction.PLAYER)!;
    const { x, y } = building.position;
    unit.position = { x, y };
    const frontline: Unit = {
      ...unit,
      id: 'frontline',
      position: { x, y: y - ABILITIES.TO_THE_FRONT_MIN_DISTANCE },
    };
    state.units = { [unit.id]: unit, [frontline.id]: frontline };
    const tile = state.grid[y][x];
    tile.status = TileStatus.CORRUPTED;
    unit.stats.currentHp = unit.stats.maxHp;
    const active = () => getUnitAbilityTags(state, unit).filter((pill) => pill.active).map((pill) => pill.ability);
    expect(active()).toEqual([AbilityTag.HOLD_GROUND]);
    frontline.position.y -= 1;
    unit.stats.currentHp -= 1;
    expect(active()).toEqual(common);
    unit.hasMovedThisTurn = true;
    building.faction = Faction.ENEMY;
    expect(active()).toEqual([AbilityTag.TO_THE_FRONT]);
    expect(getUnitAbilityTags(state, unit).map(({ ability }) => ability)).toEqual([...common, AbilityTag.WALLBREAKER]);
  });

  it('replaces Concentration with the Concentrated unit tag and grants no enemy abilities', () => {
    const { state, unit } = setup(UnitType.CRYSTAL_MAGE);
    unit.tags.push(UnitTag.CONCENTRATED);
    expect(getUnitAbilityTags(state, unit).map(({ ability }) => ability)).not.toContain(AbilityTag.CONCENTRATION);
    expect(getRecruitAbilityTags(state, unit.type)).toContain(AbilityTag.CONCENTRATION);
    unit.faction = Faction.ENEMY;
    expect(getUnitAbilityTags(state, unit)).toEqual([]);
  });
});
