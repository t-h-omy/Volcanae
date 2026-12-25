/**
 * Regression tests for multi-slot save serialization and current-version state.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { generateInitialGameState } from '../mapGenerator';
import {
  SAVE_VERSION,
  migrateState,
  saveSlot,
  saveSlotStrict,
  loadSlot,
  listSlots,
  saveSeenHintsForSlot,
} from '../saveSystem';
import { BuildingType, DestroyBehavior, UnitTag, UnitType } from '../types';
import { MARKET, SAVE, UNIT_DEFINITIONS } from '../gameConfig';
import type { GameState } from '../types';
import { getRemainingActions } from '../unitActions';
import { ABILITIES } from '../../config/abilities';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('saveSlot round-trip', () => {
  it('normalizes legacy Rider tags and obsolete Hit and Run research without refunding crystals', async () => {
    const state = generateInitialGameState();
    const rider = Object.values(state.units).find((unit) => unit.faction === 'PLAYER')!;
    rider.type = UnitType.RIDER;
    rider.tags = UNIT_DEFINITIONS[UnitType.RIDER].tags.filter((tag) => tag !== UnitTag.HIT_AND_RUN);
    rider.stats.defense = UNIT_DEFINITIONS[UnitType.RIDER].defense - ABILITIES.HIT_AND_RUN_DEFENSE_MOD;
    const taggedRider = structuredClone(rider);
    taggedRider.id = 'legacy-tagged-rider';
    taggedRider.tags.push(UnitTag.HIT_AND_RUN);
    taggedRider.stats.defense = UNIT_DEFINITIONS[UnitType.RIDER].defense;
    state.units[taggedRider.id] = taggedRider;
    (state.techNodes as Record<string, { id: string; unlocked: boolean }>).HIT_AND_RUN = {
      id: 'HIT_AND_RUN',
      unlocked: true,
    };
    const crystalsBefore = state.arcaneCrystals;
    const techCountBefore = state.gameStats.techsUnlocked;

    await saveSlotStrict({ id: 'legacy_rider', name: 'Legacy Riders', state });
    const loaded = await loadSlot('legacy_rider');

    expect(loaded?.units[rider.id].tags).toContain(UnitTag.HIT_AND_RUN);
    expect(loaded?.units[rider.id].stats.defense).toBe(UNIT_DEFINITIONS[UnitType.RIDER].defense);
    expect(loaded?.units[taggedRider.id].tags).toContain(UnitTag.HIT_AND_RUN);
    expect(loaded?.units[taggedRider.id].stats.defense).toBe(UNIT_DEFINITIONS[UnitType.RIDER].defense);
    expect(loaded?.techNodes).not.toHaveProperty('HIT_AND_RUN');
    expect(loaded?.arcaneCrystals).toBe(crystalsBefore);
    expect(loaded?.gameStats.techsUnlocked).toBe(techCountBefore);
  });

  it('persists the full state even when the object carries action functions', async () => {
    const base = generateInitialGameState();
    const laterTurn = { ...base, turn: 50 } as GameState & Record<string, unknown>;
    laterTurn.moveUnit = () => {};
    laterTurn.endPlayerTurn = () => {};
    laterTurn.newGameInSlot = async () => {};

    await saveSlotStrict({ id: 'slot_a', name: 'Campaign 1', state: laterTurn as GameState });

    const slots = await listSlots();
    expect(slots).toHaveLength(1);
    expect(slots[0].turn).toBe(50);

    const loaded = await loadSlot('slot_a');
    expect(loaded?.turn).toBe(50);
    expect(typeof (loaded as unknown as Record<string, unknown>).moveUnit).not.toBe('function');
  });

  it('overwrites the previous state record when saving the same slot again', async () => {
    const s1 = { ...generateInitialGameState(), turn: 1 } as GameState;
    const s2 = { ...generateInitialGameState(), turn: 7 } as GameState & Record<string, unknown>;
    s2.selectUnit = () => {};

    await saveSlot({ id: 'slot_b', name: 'Campaign 1', state: s1 });
    await saveSlot({ id: 'slot_b', name: 'Campaign 1', state: s2 as GameState });

    expect((await loadSlot('slot_b'))?.turn).toBe(7);
  });

  it('round-trips seenHints and patches them without overwriting other state', async () => {
    const state: GameState = {
      ...generateInitialGameState(),
      turn: 9,
      seenHints: ['H01_BUILD_WOODCUTTER', 'H05_ATTACK_ENDS_TURN'],
    };
    await saveSlot({ id: 'slot_seen', name: 'Hints', state });
    await saveSeenHintsForSlot('slot_seen', ['H10_HOMELESS']);

    const loaded = await loadSlot('slot_seen');
    expect(loaded?.turn).toBe(9);
    expect(loaded?.seenHints).toEqual(['H10_HOMELESS']);
  });

  it('round-trips a non-zero spawnAccumulator intact', async () => {
    const state: GameState = { ...generateInitialGameState(), spawnAccumulator: 2.75 };
    await saveSlot({ id: 'slot_accumulator', name: 'Accumulator Test', state });
    expect((await loadSlot('slot_accumulator'))?.spawnAccumulator).toBe(2.75);
  });

  it('round-trips active recruitment locks and discards stale or invalid locks without guessing legacy flags', async () => {
    const state = generateInitialGameState();
    const unit = Object.values(state.units).find((candidate) => candidate.faction === 'PLAYER');
    expect(unit).toBeDefined();
    unit!.type = UnitType.SWORDSMAN;
    unit!.tags = [...UNIT_DEFINITIONS[UnitType.SWORDSMAN].tags];
    unit!.recruitmentActionGrants = { turn: state.turn, actions: ['move', 'attack'] };
    unit!.hasMovedThisTurn = true;
    await saveSlotStrict({ id: 'slot_recruitment_lock', name: 'Recruitment lock', state });

    const loadedGrantedUnit = (await loadSlot('slot_recruitment_lock'))?.units[unit!.id];
    expect(loadedGrantedUnit).toBeDefined();
    expect(loadedGrantedUnit?.recruitmentActionGrants)
      .toEqual({ turn: state.turn, actions: ['move', 'attack'] });
    expect(loadedGrantedUnit?.hasMovedThisTurn).toBe(true);
    const loadedState = {
      ...state,
      units: { ...state.units, [unit!.id]: loadedGrantedUnit! },
    };
    expect(getRemainingActions(loadedState, loadedGrantedUnit!)).toEqual({
      move: false,
      attack: true,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });

    const spent = structuredClone(state);
    spent.units[unit!.id].hasAttackedThisTurn = true;
    await saveSlotStrict({ id: 'slot_recruitment_lock', name: 'Recruitment lock', state: spent });
    const loadedSpentState = await loadSlot('slot_recruitment_lock');
    expect(loadedSpentState?.units[unit!.id].recruitmentActionGrants)
      .toEqual({ turn: state.turn, actions: ['move', 'attack'] });
    expect(getRemainingActions(loadedSpentState!, loadedSpentState!.units[unit!.id]!)).toEqual({
      move: false,
      attack: false,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });

    const stale = structuredClone(state);
    stale.units[unit!.id].recruitmentActionGrants = { turn: state.turn - 1, actions: [] };
    const loadedStale = migrateState({ version: SAVE_VERSION, state: stale });
    expect(loadedStale?.units[unit!.id].recruitmentActionGrants).toBeUndefined();

    const malformed = structuredClone(state);
    malformed.units[unit!.id].recruitmentActionGrants = {
      turn: state.turn,
      actions: ['heal'] as never[],
    };
    const loadedMalformed = migrateState({ version: SAVE_VERSION, state: malformed });
    expect(loadedMalformed?.units[unit!.id].recruitmentActionGrants).toBeUndefined();

    const legacy = structuredClone(state);
    delete legacy.units[unit!.id].recruitmentActionGrants;
    legacy.units[unit!.id].hasMovedThisTurn = true;
    const loadedLegacy = migrateState({ version: SAVE_VERSION, state: legacy });
    expect(loadedLegacy?.units[unit!.id].recruitmentActionGrants).toBeUndefined();
    expect(loadedLegacy?.units[unit!.id].hasMovedThisTurn).toBe(true);
  });

  it('loads current saves with the obsolete marketRefillCountdown field intact', async () => {
    const state = generateInitialGameState() as GameState;
    const marketId = 'm_legacy_refill_countdown';
    const offer = { give: { currency: 'WOOD' as const, amount: 2 }, gain: { currency: 'IRON' as const, amount: 1 } };
    state.buildings[marketId] = {
      id: marketId,
      type: BuildingType.MARKET,
      faction: null,
      position: { x: 2, y: 0 },
      hp: MARKET.MAX_HP,
      maxHp: MARKET.MAX_HP,
      specialistSlot: null,
      isDisabledForTurns: 0,
      wasAttackedLastEnemyTurn: false,
      captureProgress: 0,
      isBeingCapturedBy: null,
      discoverRadius: 2,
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
      marketResourceSlots: [offer, null],
      marketSpecialistSlots: [null],
      marketOffersInitialized: true,
      ...({ marketRefillCountdown: 2 } as Record<string, unknown>),
    };
    state.grid[0][2].buildingId = marketId;

    await saveSlotStrict({ id: 'slot_legacy_refill', name: 'Legacy', state });
    const market = (await loadSlot('slot_legacy_refill'))!.buildings[marketId];
    expect(market.marketOffersInitialized).toBe(true);
    expect(market.marketResourceSlots).toEqual([offer, null]);
    expect(market.marketSpecialistSlots).toEqual([null]);
    expect(SAVE.MIN_LOADABLE_VERSION).toBe(24);
  });
});
