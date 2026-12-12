import { describe, expect, it } from 'vitest';
import { computeRecruitmentBoundarySnapshot } from '../resourceSystem';
import { BuildingType, Faction, UnitTag, UnitType } from '../types';
import type { Building, GameState, Unit } from '../types';
import { computeRecruitmentBuildingUsage } from '../resourceSystem';

function unit(id: string, type: UnitType, faction: Faction = Faction.PLAYER, tags?: UnitTag[]): Unit {
  return {
    id,
    type,
    faction,
    position: { x: 1, y: 1 },
    stats: {
      maxHp: 1,
      currentHp: 1,
      attack: 0,
      defense: 0,
      moveRange: 0,
      discoverRadius: 0,
      triggerRange: 0,
      movementActions: 0,
      attackRange: 0,
    },
    tags: tags ?? [],
    hasMovedThisTurn: true,
    hasAttackedThisTurn: true,
    hasConstructedThisTurn: true,
    hasDestroyedThisTurn: true,
    hasCapturedThisTurn: true,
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

function building(
  id: string,
  type: BuildingType,
  extra: Partial<Building> = {},
): Building {
  return {
    id,
    type,
    faction: Faction.PLAYER,
    position: { x: 1, y: 1 },
    hp: 1,
    maxHp: 1,
    isDisabledForTurns: 0,
    resonanceTurnsRemaining: 1,
    lastRecruitmentTurn: 0,
    populationCount: 0,
    populationGrowthCounter: 0,
    populationCap: 0,
    strongholdNobles: 0,
    ...extra,
  } as Building;
}

function state(units: Unit[], buildings: Building[]): GameState {
  return {
    units: Object.fromEntries(units.map((entry) => [entry.id, entry])),
    buildings: Object.fromEntries(buildings.map((entry) => [entry.id, entry])),
    specialists: {},
    globalSpecialistStorage: [],
  } as unknown as GameState;
}

describe('computeRecruitmentBoundarySnapshot', () => {
  it('captures complete faction/type roster and helper-derived population and building limits', () => {
    const chamber = building('chamber', BuildingType.CRYSTAL_CHAMBER);
    const caveA = building('cave-a', BuildingType.CRYSTAL_CAVE);
    const caveB = building('cave-b', BuildingType.CRYSTAL_CAVE, { isDisabledForTurns: 1 });
    const untouchedBarracks = building('untouched-barracks', BuildingType.BARRACKS);
    const targetedBarracks = building('targeted-barracks', BuildingType.BARRACKS);
    const mage = unit('mage', UnitType.CRYSTAL_MAGE);
    const drake = unit('drake', UnitType.CRYSTAL_DRAKE, Faction.PLAYER, [UnitTag.SUMMONED]);
    drake.roostBuildingId = caveA.id;
    const guard = unit('guard', UnitType.GUARD);
    const khyron = unit('khyron', UnitType.CRYSTAL_KHYRON, Faction.PLAYER, [UnitTag.MECH]);
    const enemy = unit('enemy', UnitType.LAVA_GRUNT, Faction.ENEMY);
    const snapshot = computeRecruitmentBoundarySnapshot(
      state(
        [mage, drake, guard, khyron, enemy],
        [chamber, caveA, caveB, untouchedBarracks, targetedBarracks],
      ),
    );

    expect(snapshot.snapshotStatus).toBe('observed');
    expect(snapshot.rosterComposition).toEqual([
      { faction: Faction.ENEMY, type: UnitType.LAVA_GRUNT, count: 1 },
      { faction: Faction.PLAYER, type: UnitType.CRYSTAL_DRAKE, count: 1 },
      { faction: Faction.PLAYER, type: UnitType.CRYSTAL_KHYRON, count: 1 },
      { faction: Faction.PLAYER, type: UnitType.CRYSTAL_MAGE, count: 1 },
      { faction: Faction.PLAYER, type: UnitType.GUARD, count: 1 },
    ]);
    expect(snapshot.rosterExemptions).toEqual({
      populationFreeUnits: 2,
      recruitmentLimitExcludedUnits: 1,
    });
    expect(snapshot.recruitmentBuildings.identities.map((entry) => entry.id)).toContain(untouchedBarracks.id);
    expect(snapshot.recruitmentBuildings.identities.map((entry) => entry.id)).toContain(targetedBarracks.id);

    const chamberUsage = computeRecruitmentBuildingUsage(
      state(
        [mage, drake, guard, khyron, enemy],
        [chamber, caveA, caveB, untouchedBarracks, targetedBarracks],
      ),
      BuildingType.CRYSTAL_CHAMBER,
    );
    expect(snapshot.recruitmentBuildings.capacityGroups.find(
      (row) => row.type === BuildingType.CRYSTAL_CHAMBER,
    )).toMatchObject({
      buildingIds: [chamber.id],
      buildingCount: 1,
      currentUsage: chamberUsage.current,
      effectiveLimit: chamberUsage.limit,
      limitScope: 'shared',
    });
    expect(snapshot.recruitmentBuildings.perInstanceUsage).toEqual(
      [caveA, caveB].map((cave) => {
        const usage = computeRecruitmentBuildingUsage(
          state([mage, drake, enemy], [chamber, caveA, caveB]),
          BuildingType.CRYSTAL_CAVE,
          cave.id,
        );
        return {
          buildingId: cave.id,
          type: BuildingType.CRYSTAL_CAVE,
          currentUsage: usage.current,
          effectiveLimit: usage.limit,
          unbounded: !Number.isFinite(usage.limit),
        };
      }),
    );
    expect(snapshot.recruitmentBuildings.perInstanceUsage.map((row) => row.currentUsage)).toEqual([1, 0]);
    expect(snapshot.recruitmentBuildings.capacityGroups.find(
      (row) => row.type === BuildingType.CRYSTAL_CAVE,
    )?.limitScope).toBe('per-instance-aggregate');
    expect(snapshot.recruitmentBuildings.identities.find((row) => row.id === caveB.id)?.active).toBe(false);
  });

  it('retains zero-building rows and reports surviving over-cap units after building loss', () => {
    const recruits = [unit('spear-a', UnitType.SPEARMAN), unit('spear-b', UnitType.SPEARMAN)];
    const snapshot = computeRecruitmentBoundarySnapshot(state(recruits, []));
    const barracks = snapshot.recruitmentBuildings.capacityGroups.find(
      (row) => row.type === BuildingType.BARRACKS,
    );

    expect(barracks).toMatchObject({
      buildingCount: 0,
      buildingIds: [],
      currentUsage: 2,
      effectiveLimit: 0,
      unbounded: false,
    });
    expect(snapshot.population.farmersUsed).toBeGreaterThan(0);
    expect(snapshot.overcapacity.untrainedUnits).toBe(2);
  });

  it('uses observed zero values only for an observed empty state', () => {
    const snapshot = computeRecruitmentBoundarySnapshot(state([], []));

    expect(snapshot.snapshotStatus).toBe('observed');
    expect(snapshot.rosterComposition).toEqual([]);
    expect(snapshot.population).toMatchObject({
      farmersUsed: 0,
      noblesUsed: 0,
      farmerCapacity: 0,
      nobleCapacity: 0,
      farmerAvailableCapacity: 0,
      nobleAvailableCapacity: 0,
    });
  });
});
