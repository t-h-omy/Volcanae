import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { AI_ROW_COLUMNS, createEmptyTraceMeta, type AiRow, type AiTraceChunk, type AiTraceMeta } from '../aiTrace';
import { buildTraceExport } from '../aiTraceExport';
import { openSaveDb, importSlotFromFile, loadSlot } from '../saveSystem';
import { useDevOptionsStore } from '../devOptionsStore';
import { useGameStore } from '../gameStore';
import { readRun } from '../aiTraceStore';
import campaign1Trace from '../../Debug/volcanae-aitrace-Campaign 1-t175-20261211-2258.aitrace.json';
import campaign1Save from '../../Debug/Campaign 1.volcanae.json';
import campaign83Trace from '../../Debug/volcanae-aitrace-Campaign 83-t34-20261208-1827.aitrace.json';
import campaign83Save from '../../Debug/Campaign 83.volcanae.json';

type HistoricalTrace = {
  meta: {
    runId: string;
    game: string;
    schemaVersion: number;
    difficulty: string;
    turns: [number, number];
    rows: number;
    capped: boolean;
    grid: { w: number; h: number };
  };
  legend: Record<string, unknown>;
  config: Record<string, unknown>;
  unitDefs: Array<Record<string, unknown>>;
  units: { rows: Array<unknown[]> };
  buildings: { rows: Array<[number, string, string]> };
  summaries: { columns: string[]; rows: unknown[][] };
  columns: string[];
  rows: unknown[][];
};

type HistoricalSave = {
  version: number;
  state: {
    turn: number;
    phase: string;
    resources: Record<string, unknown>;
    arcaneCrystals: number;
    units: Record<string, Record<string, unknown>>;
    buildings: Record<string, Record<string, unknown>>;
  };
};

const HISTORICAL_CASES = [
  {
    trace: campaign1Trace as unknown as HistoricalTrace,
    save: campaign1Save as HistoricalSave,
    savePath: '../../Debug/Campaign 1.volcanae.json',
    expected: {
      gameVersion: '0.137.1',
      rows: 10270,
      turns: 175,
      registeredUnits: 581,
      unitsWithoutType: 108,
      unitsWithoutDeathAbsentFromSave: 453,
      saveUnitsAbsentFromRegistry: 10,
      deaths: 122,
      saveTurn: 176,
      savePhase: 'PLAYER_TURN',
    },
  },
  {
    trace: campaign83Trace as unknown as HistoricalTrace,
    save: campaign83Save as HistoricalSave,
    savePath: '../../Debug/Campaign 83.volcanae.json',
    expected: {
      gameVersion: '0.136.2',
      rows: 1897,
      turns: 34,
      registeredUnits: 84,
      unitsWithoutType: 3,
      unitsWithoutDeathAbsentFromSave: 43,
      saveUnitsAbsentFromRegistry: 3,
      deaths: 4,
      saveTurn: 34,
      savePhase: 'GAME_OVER',
    },
  },
] as const;

function rowsByTurn(trace: HistoricalTrace): AiTraceChunk[] {
  const grouped = new Map<number, Array<{ row: AiRow; flagNames: string[] }>>();
  for (const rawRow of trace.rows) {
    const row = rawRow.slice(0, AI_ROW_COLUMNS.length) as AiRow;
    const turnRows = grouped.get(row[0]) ?? [];
    turnRows.push({
      row,
      flagNames: Array.isArray(rawRow[AI_ROW_COLUMNS.length])
        ? [...rawRow[AI_ROW_COLUMNS.length] as string[]]
        : [],
    });
    grouped.set(row[0], turnRows);
  }
  const summaryByTurn = new Map(trace.summaries.rows.map((row) => [row[0] as number, row]));
  return [...summaryByTurn.entries()].sort(([a], [b]) => a - b).map(([turn, summaryRow], index) => {
    const entries = grouped.get(turn) ?? [];
    const summary = Object.fromEntries(
      trace.summaries.columns.map((column, columnIndex) => [column, summaryRow[columnIndex]]),
    ) as unknown as AiTraceChunk['summary'];
    return {
      key: `legacy:${String(turn).padStart(6, '0')}`,
      slotId: 'legacy',
      turn,
      gameVersion: trace.meta.game,
      rows: entries.map((entry) => entry.row),
      rowFlagNames: entries.map((entry) => entry.flagNames),
      units: index === 0 ? trace.units.rows as AiTraceChunk['units'] : [],
      unitRegistry: [],
      buildings: index === 0 ? trace.buildings.rows : [],
      summary,
    };
  });
}

async function seedHistoricalTrace(slotId: string, trace: HistoricalTrace): Promise<void> {
  const meta = {
    ...createEmptyTraceMeta(slotId),
    runId: trace.meta.runId,
    gameVersion: trace.meta.game,
    recordingGameVersion: trace.meta.game,
    schemaVersion: trace.meta.schemaVersion,
    difficulty: trace.meta.difficulty,
    gridWidth: trace.meta.grid.w,
    gridHeight: trace.meta.grid.h,
    firstTurn: trace.meta.turns[0],
    lastTurn: trace.meta.turns[1],
    rowCount: trace.meta.rows,
    capped: trace.meta.capped,
    legacyExportSnapshot: {
      config: trace.config,
      legend: trace.legend,
      unitDefs: trace.unitDefs,
    },
  } satisfies AiTraceMeta;
  const db = await openSaveDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('aiTrace', 'readwrite');
    const store = tx.objectStore('aiTrace');
    store.put(meta);
    for (const chunk of rowsByTurn(trace)) {
      store.put({ ...chunk, slotId, key: `${slotId}:${String(chunk.turn).padStart(6, '0')}` });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

async function clearRecordedVersions(slotId: string): Promise<void> {
  const { meta, chunks } = await readRun(slotId);
  if (!meta) throw new Error(`Missing trace metadata for ${slotId}`);
  const db = await openSaveDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('aiTrace', 'readwrite');
    const store = tx.objectStore('aiTrace');
    store.put({ ...meta, gameVersion: '', recordingGameVersion: null });
    for (const chunk of chunks) store.put({ ...chunk, gameVersion: undefined });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

async function importHistoricalSave(relativePath: string, contents: string) {
  const file = new File([contents], relativePath.split('/').pop() ?? 'legacy-save.json', { type: 'application/json' });
  const imported = await importSlotFromFile(file);
  if (!imported) throw new Error(`Could not import ${relativePath}`);
  return imported;
}

function saveCoreState(state: HistoricalSave['state']) {
  const units = Object.values(state.units).map((unit) => ({
    id: unit.id,
    type: unit.type,
    faction: unit.faction,
    position: unit.position,
    hp: (unit.stats as Record<string, unknown>)?.currentHp,
    level: unit.level,
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const buildings = Object.values(state.buildings).map((building) => ({
    id: building.id,
    type: building.type,
    faction: building.faction,
    position: building.position,
    hp: building.hp,
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return {
    turn: state.turn,
    phase: state.phase,
    resources: state.resources,
    arcaneCrystals: state.arcaneCrystals,
    units,
    buildings,
  };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  useDevOptionsStore.setState({ recordAiTrace: true });
});

describe('original legacy trace and save compatibility', () => {
  it('keeps absent recording and save versions unavailable', async () => {
    const slotId = 'legacy_missing_recording_metadata';
    await seedHistoricalTrace(slotId, campaign83Trace as unknown as HistoricalTrace);
    await clearRecordedVersions(slotId);

    const result = await buildTraceExport(slotId, 'full');
    expect(result).not.toBeNull();
    const exported = JSON.parse(await result!.blob.text()) as {
      meta: Record<string, unknown>;
    };
    expect(exported.meta).toMatchObject({
      game: null,
      recordingGameVersion: null,
      recordingGameVersionStatus: 'unavailable',
      exportGameVersion: __APP_VERSION__,
      saveFormatVersion: null,
      gameVersionHistory: [],
      gameVersionHistoryStatus: 'unavailable',
    });
  });

  it.each(HISTORICAL_CASES)('preserves Campaign fixture $expected.gameVersion and records the save load boundary', async (entry) => {
    const trace = entry.trace;
    const save = entry.save;
    expect(trace.meta).toMatchObject({
      game: entry.expected.gameVersion,
      schemaVersion: 1,
      turns: [1, entry.expected.turns],
      rows: entry.expected.rows,
    });
    expect(save.version).toBe(29);
    expect(save.state.turn).toBe(entry.expected.saveTurn);
    expect(save.state.phase).toBe(entry.expected.savePhase);
    expect(trace.summaries.rows).toHaveLength(entry.expected.turns);
    expect(trace.units.rows).toHaveLength(entry.expected.registeredUnits);
    expect(trace.units.rows.filter((unit) => !unit[2])).toHaveLength(entry.expected.unitsWithoutType);
    expect(trace.units.rows.filter((unit) => Number(unit[7]) >= 0)).toHaveLength(entry.expected.deaths);

    const traceIds = new Set(trace.units.rows.map((unit) => String(unit[1])));
    const saveIds = new Set(Object.keys(save.state.units));
    expect(trace.units.rows.filter((unit) => Number(unit[7]) < 0 && !saveIds.has(String(unit[1]))))
      .toHaveLength(entry.expected.unitsWithoutDeathAbsentFromSave);
    expect([...saveIds].filter((id) => !traceIds.has(id)))
      .toHaveLength(entry.expected.saveUnitsAbsentFromRegistry);

    const imported = await importHistoricalSave(entry.savePath, JSON.stringify(save));
    const loadedSave = await loadSlot(imported.id);
    expect(loadedSave).not.toBeNull();
    expect(saveCoreState(loadedSave as unknown as HistoricalSave['state'])).toEqual(saveCoreState(save.state));
    await seedHistoricalTrace(imported.id, trace);

    const initialExport = await buildTraceExport(imported.id, 'full');
    expect(initialExport).not.toBeNull();
    const initial = JSON.parse(await initialExport!.blob.text()) as {
      meta: Record<string, unknown>;
      rows: unknown[][];
      units: { rows: unknown[][] };
      unitRegistry: { rows: unknown[][] };
      summaries: { rows: unknown[][] };
      unitDefs: unknown[];
      gameplay: {
        coverageIntervals: Array<Record<string, unknown>>;
        ledgerSummary: { legacyGameStats: Record<string, unknown> };
      };
      validation: { coverage: Record<string, unknown> };
    };
    expect(initial.meta).toMatchObject({
      game: entry.expected.gameVersion,
      recordingGameVersion: entry.expected.gameVersion,
      exportGameVersion: __APP_VERSION__,
      saveFormatVersion: 29,
      schemaVersion: 1,
    });
    expect(initial.meta.exportGameVersion).not.toBe(initial.meta.recordingGameVersion);
    expect(initial.rows).toEqual(trace.rows);
    expect(initial.units.rows).toEqual(trace.units.rows);
    expect(initial.summaries.rows).toEqual(trace.summaries.rows);
    expect(initial.unitDefs).toEqual(trace.unitDefs);
    expect(initial.gameplay.coverageIntervals).toHaveLength(entry.expected.turns);
    expect(initial.gameplay.coverageIntervals.every((coverage) =>
      coverage.player === 'missing' && coverage.enemy === 'missing' && coverage.transition === 'missing',
    )).toBe(true);
    expect(initial.gameplay.ledgerSummary.legacyGameStats).toMatchObject({
      allObservedEventDeltas: null,
      allObservedEventDeltasCoverage: 'unavailable',
      allObservedEventDeltasCampaignTotal: false,
    });
    expect(initial.validation.coverage).toMatchObject({
      historicalGameplayUnavailable: true,
      checkpointMatched: false,
    });
    expect(initial.unitRegistry.rows.every((row) => row[5] === null && row[6] === null)).toBe(true);

    await useGameStore.getState().loadIntoGame(imported.id);
    const loadedState = useGameStore.getState();
    expect(loadedState.turn).toBe(entry.expected.saveTurn);
    expect(loadedState.phase).toBe(entry.expected.savePhase);
    const resumedRun = await readRun(imported.id);
    const loadEvent = resumedRun.gameplaySegments.flatMap((segment) => segment.events)
      .find((event) => event.kind === 'RECORDING_STATUS');
    expect(loadEvent?.payload).toMatchObject({
      resumed: true,
      recordingBaseline: true,
      loadedRosterObserved: true,
      checkpointAssociation: 'unavailable',
    });
    const observedLoadBoundary = resumedRun.gameplaySegments
      .flatMap((segment) => segment.boundaries)
      .find((boundary) => boundary.snapshotRole === 'recording-baseline');
    expect(observedLoadBoundary?.state.units).toHaveLength(Object.keys(save.state.units).length);

    const afterLoadExport = await buildTraceExport(imported.id, 'full');
    expect(afterLoadExport).not.toBeNull();
    const afterLoad = JSON.parse(await afterLoadExport!.blob.text()) as {
      meta: Record<string, unknown>;
      rows: unknown[][];
      summaries: { rows: unknown[][] };
      unitRegistry: { rows: unknown[][] };
      gameplay: {
        events: Array<Record<string, unknown>>;
        boundaries: Array<Record<string, unknown>>;
        coverageIntervals: Array<Record<string, unknown>>;
      };
      validation: { coverage: Record<string, unknown> };
    };
    expect(afterLoad.rows).toEqual(trace.rows);
    expect(afterLoad.summaries.rows).toEqual(trace.summaries.rows);
    expect(afterLoad.meta.recordingGameVersion).toBe(entry.expected.gameVersion);
    expect(afterLoad.meta.gameVersionHistory).toEqual(expect.arrayContaining([
      expect.objectContaining({ gameVersion: entry.expected.gameVersion }),
      expect.objectContaining({ gameVersion: __APP_VERSION__ }),
    ]));
    expect(afterLoad.validation.coverage).toMatchObject({
      historicalGameplayUnavailable: true,
      checkpointMatched: false,
    });
    const observedSaveOnlyUnits = afterLoad.unitRegistry.rows.filter((row) =>
      saveIds.has(String(row[1])) && !traceIds.has(String(row[1])),
    );
    expect(observedSaveOnlyUnits).toHaveLength(entry.expected.saveUnitsAbsentFromRegistry);
    expect(observedSaveOnlyUnits.every((row) =>
      row[3] === 'PLAYER' || row[3] === 'ENEMY'
        ? row[4] === entry.expected.saveTurn && row[5] === null && row[6] === null && row[7] === false
        : false,
    )).toBe(true);
    const missingHistoricalInterval = afterLoad.gameplay.coverageIntervals.find((coverage) => coverage.turn === 1);
    expect(missingHistoricalInterval).toMatchObject({
      player: 'missing',
      enemy: 'missing',
      transition: 'missing',
    });

    if (entry.expected.savePhase === 'PLAYER_TURN') {
      useGameStore.getState().debugAddResources();
      const continuedRun = await readRun(imported.id);
      expect(continuedRun.gameplaySegments.flatMap((segment) => segment.events)
        .some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(true);
      const continuedExport = await buildTraceExport(imported.id, 'full');
      expect(continuedExport).not.toBeNull();
      const continued = JSON.parse(await continuedExport!.blob.text()) as {
        gameplay: { ledgerSummary: { legacyGameStats: Record<string, unknown> } };
      };
      expect(continued.gameplay.ledgerSummary.legacyGameStats).toMatchObject({
        allObservedEventDeltas: {
          unitsKilled: 0,
          unitsLost: 0,
          damageDealt: 0,
          damageReceived: 0,
        },
        allObservedEventDeltasCoverage: 'partial',
        allObservedEventDeltasCampaignTotal: false,
      });
    } else {
      expect(loadedState.phase).toBe('GAME_OVER');
      expect(afterLoad.gameplay.events.some((event) => event.kind === 'GAMEPLAY_LEDGER')).toBe(false);
      expect(afterLoad.gameplay.boundaries.some((boundary) =>
        boundary.gamePhase === 'GAME_OVER' && boundary.runCompleted === true,
      )).toBe(true);
      const summaryEnemyCount = Number(trace.summaries.rows[trace.summaries.rows.length - 1][1]);
      const saveEnemyCount = Object.values(save.state.units).filter((unit) => unit.faction === 'ENEMY').length;
      expect(summaryEnemyCount).toBe(32);
      expect(saveEnemyCount).toBe(33);
    }
  }, 30000);
});
