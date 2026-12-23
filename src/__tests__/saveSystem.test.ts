import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { generateInitialGameState } from '../mapGenerator';
import { clearStaleTileUnitRefs } from '../saveRepair';
import {
  getNextDefaultSlotName,
  getSlotCheckpoint,
  exportSlot,
  importSlotFromFile,
  isSlotCompatible,
  loadSlot,
  migrateState,
  openSaveDb,
  saveSlotStrict,
  SAVE_VERSION,
} from '../saveSystem';
import { SAVE, SPECIALIST_DEFINITIONS } from '../gameConfig';
import { useLocaleStore } from '../i18n/localeStore';
import { BuildingType, GamePhase, TileStatus, TileType, UnitTag, UnitType } from '../types';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

function makeStateWithStaleTileRefs() {
  const state = generateInitialGameState();
  const [unit] = Object.values(state.units);
  const valid = state.grid[unit.position.y][unit.position.x];
  const [missing, mismatch] = state.grid.flat().filter((tile) => tile.unitId === null);
  missing.unitId = 'missing_unit';
  mismatch.unitId = unit.id;
  return { state, unit, valid, missing, mismatch };
}

describe('tile unit reference repair', () => {
  it('clears missing and mismatched references while preserving the living unit', () => {
    const { state, unit, valid, missing, mismatch } = makeStateWithStaleTileRefs();

    clearStaleTileUnitRefs(state);

    expect(missing.unitId).toBeNull();
    expect(mismatch.unitId).toBeNull();
    expect(valid.unitId).toBe(unit.id);
    expect(state.units[unit.id]).toBe(unit);
  });

  describe('Lumber Mill save compatibility', () => {
    it('backfills its tech and specialist while preserving researched Crossbowmen', () => {
      const state = generateInitialGameState();
      state.techNodes.CROSSBOWMEN.unlocked = true;
      state.unlockedUnits.push(UnitType.CROSSBOWMAN);
      state.unlockedBuildings.push(BuildingType.ARCHER_CAMP);
      delete state.techNodes.LUMBER_MILL;
      delete state.specialists.spec_27;

      const migrated = migrateState({ version: SAVE_VERSION - 1, state });

      expect(migrated?.techNodes.CROSSBOWMEN.unlocked).toBe(true);
      expect(migrated?.unlockedUnits).toContain(UnitType.CROSSBOWMAN);
      expect(migrated?.unlockedBuildings).toContain(BuildingType.ARCHER_CAMP);
      expect(migrated?.techNodes.LUMBER_MILL).toMatchObject({ unlocked: false });
      expect(migrated?.specialists.spec_27?.effects).toEqual(SPECIALIST_DEFINITIONS.spec_27.effects);
    });
  });

  const loadableVersions = Array.from(
    { length: SAVE_VERSION - SAVE.MIN_LOADABLE_VERSION + 1 },
    (_, index) => SAVE.MIN_LOADABLE_VERSION + index,
  );

  it.each(loadableVersions)('repairs stale references when migrating save version %i', (version) => {
    const { state, unit, valid, missing, mismatch } = makeStateWithStaleTileRefs();

    const migrated = migrateState({ version, state });

    expect(migrated).not.toBeNull();
    const tileAt = ({ x, y }: typeof valid.position) => migrated?.grid[y][x];
    expect(tileAt(missing.position)?.unitId).toBeNull();
    expect(tileAt(mismatch.position)?.unitId).toBeNull();
    expect(tileAt(valid.position)?.unitId).toBe(unit.id);
  });
});

describe('Lumber Mill save compatibility', () => {
  it('backfills Forestry Steward into saves created before the specialist existed', () => {
    const state = generateInitialGameState();
    delete state.specialists.spec_27;

    const migrated = migrateState({ version: SAVE_VERSION - 1, state });
    const definition = SPECIALIST_DEFINITIONS.spec_27;

    expect(migrated?.specialists.spec_27).toEqual({
      id: 'spec_27',
      effects: definition.effects,
      assignedBuildingId: null,
      upkeepIron: definition.upkeepIron ?? 0,
      upkeepWood: definition.upkeepWood ?? 0,
      dormant: false,
    });
  });

  it('backfills Lumber Mill research without losing existing Crossbowman research or recruitment', () => {
    const state = generateInitialGameState();
    state.techNodes.CROSSBOWMEN.unlocked = true;
    state.unlockedUnits.push(UnitType.CROSSBOWMAN);
    delete state.techNodes.LUMBER_MILL;

    const migrated = migrateState({ version: SAVE_VERSION, state });

    expect(migrated?.techNodes.LUMBER_MILL).toEqual({
      id: 'LUMBER_MILL',
      unlocked: false,
    });
    expect(migrated?.techNodes.CROSSBOWMEN.unlocked).toBe(true);
    expect(migrated?.unlockedUnits).toContain(UnitType.CROSSBOWMAN);
    expect(migrated?.unlockedBuildings).not.toContain(BuildingType.LUMBER_MILL);
  });
});

describe('getNextDefaultSlotName', () => {
  it('starts at Campaign 1 when no saves exist', () => {
    expect(getNextDefaultSlotName([])).toBe('Campaign 1');
  });

  describe('save version compatibility', () => {
    it('rejects version 23 loads and imports while marking version 24 compatible', async () => {
      const state = generateInitialGameState();
      const db = await openSaveDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SAVE.STORE_DATA, 'readwrite');
        tx.objectStore(SAVE.STORE_DATA).put({ id: 'old', version: 23, state });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();

      expect(SAVE_VERSION).toBe(29);
      expect(isSlotCompatible({ id: 'old', name: 'Old', version: 23, savedAt: 0, turn: 1, difficulty: 'STANDARD' })).toBe(false);
      expect(isSlotCompatible({ id: 'new', name: 'New', version: 24, savedAt: 0, turn: 1, difficulty: 'STANDARD' })).toBe(true);
      expect(await loadSlot('old')).toBeNull();

      const oldPayload = new Blob([JSON.stringify({ version: 23, state })], { type: 'application/json' });
      expect(await importSlotFromFile(Object.assign(oldPayload, { name: 'old.json' }) as File)).toBeNull();
    });

    it('loads a version 25 state with Crystalline tile status intact', async () => {
      const state = generateInitialGameState();
      const tile = state.grid.flat().find((candidate) =>
        candidate.terrainType === TileType.PLAINS && !candidate.isLava,
      )!;
      tile.status = TileStatus.CRYSTALLINE;
      const db = await openSaveDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SAVE.STORE_DATA, 'readwrite');
        tx.objectStore(SAVE.STORE_DATA).put({ id: 'legacy25', version: 25, state });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();

      const loaded = await loadSlot('legacy25');
      expect(loaded?.grid[tile.position.y][tile.position.x].status).toBe(TileStatus.CRYSTALLINE);
    });

    it('round-trips a version 24 state', async () => {
      const state = { ...generateInitialGameState(), turn: 24 };
      await saveSlotStrict({ id: 'current', name: 'Current', state });
      expect((await loadSlot('current'))?.turn).toBe(24);
    });

    it('exports checkpoint correlation and imports it as unverified', async () => {
      const state = { ...generateInitialGameState(), turn: 34, phase: GamePhase.GAME_OVER, gameOverCause: 'ENEMY' as const };
      await saveSlotStrict({ id: 'checkpoint-export', name: 'Checkpoint', state });
      const checkpoint = await getSlotCheckpoint('checkpoint-export');
      expect(checkpoint).toMatchObject({
        turn: 34,
        phase: 'GAME_OVER',
        lastCommittedEventSequence: null,
        terminalCause: 'ENEMY',
        verified: false,
      });

      const exported = await exportSlot('checkpoint-export');
      expect(exported).not.toBeNull();
      const exportedJson = JSON.parse(await exported!.text()) as { checkpoint: typeof checkpoint };
      expect(exportedJson.checkpoint?.checkpointId).toBe(checkpoint?.checkpointId);

      const imported = await importSlotFromFile(
        Object.assign(exported!, { name: 'checkpoint.json' }) as File,
      );
      expect(imported).not.toBeNull();
      const importedCheckpoint = await getSlotCheckpoint(imported!.id);
      expect(importedCheckpoint).toMatchObject({
        turn: 34,
        phase: 'GAME_OVER',
        lastCommittedEventSequence: null,
        terminalCause: 'ENEMY',
        verified: false,
      });
      expect(importedCheckpoint?.checkpointId).not.toBe(checkpoint?.checkpointId);
    });

    it('keeps imported saves without correlation metadata unverified and uncorrelated', async () => {
      const state = { ...generateInitialGameState(), turn: 8 };
      const payload = new Blob([JSON.stringify({ version: SAVE_VERSION, name: 'Legacy', state })], {
        type: 'application/json',
      });
      const imported = await importSlotFromFile(Object.assign(payload, { name: 'legacy.json' }) as File);

      expect(imported).not.toBeNull();
      expect(await loadSlot(imported!.id)).not.toBeNull();
      expect(await getSlotCheckpoint(imported!.id)).toBeNull();
    });

    it('migrates skeleton and legacy tags from version 27 idempotently', () => {
      const state = generateInitialGameState();
      const [skeleton, other] = Object.values(state.units);
      skeleton.type = UnitType.SKELETON;
      skeleton.tags = [];
      other.tags = ['REVIVABLE' as UnitTag, ...other.tags];

      const migrated = migrateState({ version: 27, state });
      expect(migrated).not.toBeNull();
      expect(migrated!.units[skeleton.id].tags).toEqual(expect.arrayContaining([UnitTag.READY, UnitTag.NUMB]));
      expect(Object.values(migrated!.units).every((unit) => !(unit.tags as string[]).includes('REVIVABLE'))).toBe(true);

      const again = migrateState({ version: SAVE_VERSION, state: migrated! });
      expect(again!.units[skeleton.id].tags.filter((tag) => tag === UnitTag.READY)).toHaveLength(1);
      expect(again!.units[skeleton.id].tags.filter((tag) => tag === UnitTag.NUMB)).toHaveLength(1);
    });

    it('migrates real attacks but excludes units recruited on the saved turn', () => {
      const state = generateInitialGameState();
      const [existingUnit] = Object.values(state.units);
      state.turn = 5;
      existingUnit.hasAttackedThisTurn = true;
      existingUnit.recruitedOnTurn = 0;
      const recruitedUnit = { ...existingUnit, id: 'recruited-this-turn', recruitedOnTurn: state.turn };
      state.units[recruitedUnit.id] = recruitedUnit;

      const migrated = migrateState({ version: 28, state });

      expect(migrated?.units[existingUnit.id].lastAttackTurn).toBe(state.turn);
      expect(migrated?.units[recruitedUnit.id].lastAttackTurn).toBeUndefined();
    });
  });

  it('uses the localized prefix when finding the next slot name', async () => {
    try {
      await useLocaleStore.getState().setLocale('de');
      expect(getNextDefaultSlotName([])).toBe('Kampagne 1');
      expect(getNextDefaultSlotName([{ name: 'Kampagne 1' }])).toBe('Kampagne 2');
    } finally {
      await useLocaleStore.getState().setLocale('en');
    }
  });

  it('fills the lowest missing campaign number', () => {
    expect(getNextDefaultSlotName([
      { name: 'Campaign 1' },
      { name: 'Campaign 3' },
      { name: 'Campaign 4' },
    ])).toBe('Campaign 2');
  });

  it('ignores non-default slot names', () => {
    expect(getNextDefaultSlotName([
      { name: 'Ironman Run' },
      { name: 'Campaign 2' },
    ])).toBe('Campaign 1');
  });
});
