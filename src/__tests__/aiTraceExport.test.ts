import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { buildTraceExport } from '../aiTraceExport';
import { appendChunk, recordGameplayCommit } from '../aiTraceStore';
import { getTraceCheckpoint } from '../aiTraceStore';
import { loadSlot, openSaveDb, saveSlot } from '../saveSystem';
import { ACTION_TABLE, AI_ROW_COLUMNS, getOutcomeBitMask, getStopCode, type AiRow, type AiTraceChunk } from '../aiTrace';
import { AI_SCORING, AI_TRACE, SAVE } from '../gameConfig';
import type { GameState } from '../types';
import { BuildingType, Faction, UnitType } from '../types';
import { computeRecruitmentBoundarySnapshot } from '../resourceSystem';
import integrationSample from './fixtures/aiTraceIntegration.sample.json';

const FLAG_COLUMN_INDEX = AI_ROW_COLUMNS.length;
const ACT = Object.fromEntries(ACTION_TABLE.map((name, index) => [name, index] as const));
type RowOverrides = Partial<Record<number, unknown>> & { ctx?: number[]; cand?: number[] };

function row(overrides: RowOverrides = {}): AiRow {
  const base: AiRow = [
    1, 2, 1, ACT.ATTACK_UNIT,
    10, 4, [ACT.ATTACK_UNIT],
    0, 0, 2, 3, 20,
    1, 2, 2, 3, 3,
    1, -1, 1, 'P',
    5, 0, 0, [1, 10, 5, 5, 0, -1, 0, -1],
    -1,
    null,
    null,
  ];
  if (overrides.ctx) base[24] = [...overrides.ctx];
  if (overrides.cand) base[6] = [...overrides.cand];
  const entries = Object.entries(overrides) as Array<[string, unknown]>;
  for (const [key, value] of entries) {
    if (key === 'ctx' || key === 'cand') continue;
    const index = Number(key);
    if (!Number.isNaN(index)) {
      (base as unknown as unknown[])[index] = value;
    }
  }
  return base;
}

function summaryForTurn(turn: number): AiTraceChunk['summary'] {
  return {
    t: turn,
    eu: 4,
    pu: 2,
    pHp: 120,
    pAtk: 40,
    pB: 1,
    eHp: 100,
    eAtk: 30,
    eB: 1,
    em: 0,
    lf: 59,
    front: [10, 5],
    sp: 0,
    budget: null,
    acts: {},
    stops: {},
    blocked: 0,
    static: 0,
    slot2: 0,
    kills: 0,
    losses: 0,
    lockouts: [],
    threats: [],
  };
}

function buildChunks(slotId: string, rows: AiRow[]): AiTraceChunk[] {
  const rowsByTurn = new Map<number, AiRow[]>();
  const unitFirstTurn = new Map<number, number>();
  for (const entry of rows) {
    const group = rowsByTurn.get(entry[0]) ?? [];
    group.push(entry);
    rowsByTurn.set(entry[0], group);
    if (!unitFirstTurn.has(entry[2])) unitFirstTurn.set(entry[2], entry[0]);
  }
  return [...rowsByTurn.entries()].sort((a, b) => a[0] - b[0]).map(([turn, turnRows]) => ({
    key: `${slotId}:${String(turn).padStart(6, '0')}`,
    slotId,
    turn,
    rows: turnRows,
    units: turnRows
      .filter((entry) => unitFirstTurn.get(entry[2]) === turn)
      .map((entry) => [entry[2], `u${entry[2]}`, entry[2] % 2 === 0 ? 'LAVA_ARCHER' : 'LAVA_GRUNT', turn, null, entry[7], entry[8], -1, '', 1]),
    buildings: turn === 1 ? [[0, 'b0', 'WATCHTOWER']] : [],
    summary: summaryForTurn(turn),
  }));
}

async function exportJson(slotId: string, rows: AiRow[], mode: 'full' | 'noTerms' | 'flaggedOnly' = 'full') {
  for (const chunk of buildChunks(slotId, rows)) {
   await appendChunk(slotId, chunk);
  }
  const result = await buildTraceExport(slotId, mode);
  expect(result).not.toBeNull();
  return JSON.parse(await result!.blob.text()) as {
    columns: string[];
    rows: unknown[][];
    config: { AI_SCORING: unknown };
    legend: { actions: string[]; flags: Array<{ name: string; definition: string }> };
    actionStats: { columns: string[]; rows: Array<[string, number, number, number | null, number | null, number | null, boolean, string | null]> };
    units: { columns: string[]; rows: unknown[][] };
    summaries: { columns: string[]; rows: unknown[][] };
    unitDefs: Array<{ type: string }>;
  };
}

async function exportGameplayValidation(slotId: string): Promise<Record<string, unknown>> {
  const result = await buildTraceExport(slotId, 'full');
  expect(result).not.toBeNull();
  return JSON.parse(await result!.blob.text()) as Record<string, unknown>;
}

async function mutateStoredGameplaySegment(
  slotId: string,
  turn: number,
  mutate: (segment: { events: Array<Record<string, unknown>> }) => void,
): Promise<void> {
  const db = await openSaveDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
    const store = tx.objectStore(SAVE.STORE_TRACE);
    const request = store.get(`${slotId}:gameplay:${String(turn).padStart(6, '0')}`);
    request.onsuccess = () => {
      const segment = request.result as { events: Array<Record<string, unknown>> } | undefined;
      if (!segment) {
        reject(new Error('Gameplay segment not found'));
        return;
      }
      mutate(segment);
      store.put(segment);
    };
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function flagsFor(json: Awaited<ReturnType<typeof exportJson>>, turn: number, uIdx: number, slot?: number): string[] {
  const found = json.rows.find((entry) => entry[0] === turn && entry[2] === uIdx && (slot === undefined || entry[1] === slot));
  expect(found).toBeTruthy();
  return found![FLAG_COLUMN_INDEX] as string[];
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('dimensioned gameplay validation', () => {
  const completePhases = ['PLAYER', 'ENEMY', 'TRANSITION'] as const;

  it('distinguishes malformed identities, dangling targets, and explicitly unknown sources', async () => {
    const slotId = 'slot_validation_identity_attribution';
    const boundary = (
      stateToken: string,
      snapshotRole: 'recording-baseline' | 'checkpoint',
    ) => ({
      turn: 1,
      phase: 'PLAYER' as const,
      gamePhase: 'PLAYER_TURN',
      stateToken,
      lastCommittedEventSequence: 0,
      state: { units: [], buildings: [], resources: { iron: 0, wood: 0 }, arcaneCrystals: 0 },
      snapshotRole,
      checkpointKind: snapshotRole === 'recording-baseline' ? 'TURN_OPENING' as const : 'SAVE' as const,
      terminalCause: null,
      includesPlayerPhase: true,
      pendingTransition: false,
    });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'TURN_BOUNDARY',
      commitId: 'identity-opening',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {},
      boundary: boundary('identity-opening', 'recording-baseline'),
    });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'GAMEPLAY_LEDGER',
      commitId: 'identity-attribution-commit',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {
        damage: [
          {
            source: null,
            sourceUnknown: true,
            target: { id: 'ghost-target', type: '  ', faction: 'PLAYER' },
            mechanism: 'direct',
            hpLost: 1,
            actualHpDeltaKnown: true,
          },
          {
            source: null,
            sourceUnknown: false,
            target: { id: 'missing-target', type: 'SPEARMAN', faction: 'PLAYER' },
            mechanism: 'direct',
            hpLost: 1,
            actualHpDeltaKnown: true,
          },
          {
            source: null,
            sourceUnknown: true,
            target: { id: 'same-event-target', type: 'EMBER_DEMON', faction: 'PLAYER' },
            mechanism: 'direct',
            hpLost: 1,
            actualHpDeltaKnown: true,
          },
        ],
        acquisitions: [{
          id: 'same-event-target',
          type: 'EMBER_DEMON',
          faction: 'PLAYER',
          acquisitionKind: 'SPELL_SUMMON',
        }],
        resourceTransactions: [{
          id: 'unknown-resource-origin',
          resource: 'IRON',
          amount: 0,
          source: 'UNRECOGNIZED_ORIGIN',
        }],
      },
    });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'TURN_BOUNDARY',
      commitId: 'identity-closing',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {},
      boundary: boundary('identity-closing', 'checkpoint'),
    });

    const exported = await exportGameplayValidation(slotId);
    const validation = exported.validation as {
      overallStatus: string;
      dimensions: {
        identity: { status: string; campaign: { defects: Array<Record<string, unknown>>; references: Array<Record<string, unknown>> } };
        attribution: { status: string; campaign: { issues: Array<Record<string, unknown>> } };
        lifecycle: { status: string; campaign: { duplicateLifecycleRecords: Array<Record<string, unknown>> } };
      };
    };
    expect(validation.overallStatus).toBe('mismatch');
    expect(validation.dimensions.identity.status).toBe('mismatch');
    expect(validation.dimensions.identity.campaign.defects).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'damage.target', field: 'type', reason: 'missing-or-blank' }),
    ]));
    expect(validation.dimensions.identity.campaign.references).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityId: 'missing-target', status: 'mismatch' }),
      expect.objectContaining({
        entityId: 'same-event-target',
        status: 'unverified',
        reason: 'target-has-lifecycle-record-in-same-event',
      }),
    ]));
    expect(validation.dimensions.attribution.status).toBe('mismatch');
    expect(validation.dimensions.attribution.campaign.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'unverified', reason: 'source-explicitly-unknown' }),
      expect.objectContaining({ status: 'mismatch', reason: 'source-omitted-without-unknown-marker' }),
      expect.objectContaining({ status: 'unverified', reason: 'unsupported-resource-source-label' }),
    ]));
  });

  it('reports duplicate event, commit, action, transaction, and identical outcome identifiers', async () => {
    const slotId = 'slot_validation_duplicates';
    const duplicateDamage = {
      source: { id: 'attacker', type: 'SPEARMAN', faction: 'PLAYER' },
      target: { id: 'target', type: 'LAVA_GRUNT', faction: 'ENEMY' },
      mechanism: 'direct',
      hpLost: 1,
      actualHpDeltaKnown: true,
    };
    for (const [index, commitId] of ['first-commit', 'second-commit'].entries()) {
      await recordGameplayCommit({
        slotId,
        turn: 1,
        phase: 'PLAYER',
        kind: 'GAMEPLAY_LEDGER',
        commitId,
        coverage: 'complete',
        completePhases: [...completePhases],
        payload: {
          action: { actionId: 'same-action', actionKind: 'ATTACK_UNIT' },
          damage: index === 0 ? [duplicateDamage, duplicateDamage] : [],
          exits: [{
            id: 'victim',
            type: 'LAVA_GRUNT',
            faction: 'ENEMY',
            exitKind: 'death',
            cause: 'combat',
          }],
          resourceTransactions: [{
            id: 'same-transaction',
            resource: 'IRON',
            amount: 0,
            source: 'DEBUG',
          }],
        },
      });
    }
    await mutateStoredGameplaySegment(slotId, 1, (segment) => {
      segment.events[1].id = segment.events[0].id;
      segment.events[1].commitId = segment.events[0].commitId;
    });

    const exported = await exportGameplayValidation(slotId);
    const validation = exported.validation as {
      dimensions: {
        identity: {
          status: string;
          duplicateIdentifiers: Record<string, string[]>;
          duplicateOutcomes: Array<Record<string, unknown>>;
        };
        lifecycle: { status: string; campaign: { duplicateLifecycleRecords: Array<Record<string, unknown>> } };
      };
    };
    expect(validation.dimensions.lifecycle.status).toBe('mismatch');
    expect(validation.dimensions.lifecycle.campaign.duplicateLifecycleRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({
        entityId: 'victim',
        collection: 'exits',
        reason: 'entity-exited-more-than-once-across-events',
      }),
    ]));
    expect(validation.dimensions.identity.status).toBe('mismatch');
    expect(validation.dimensions.identity.duplicateIdentifiers).toMatchObject({
      eventIds: [expect.any(String)],
      commitIds: [expect.any(String)],
      actionIds: ['same-action'],
      resourceTransactionIds: ['same-transaction'],
    });
    expect(validation.dimensions.identity.duplicateOutcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        collection: 'damage',
        status: 'unverified',
        reason: 'identical-damage-row-without-outcome-id-may-represent-multiple-hits',
      }),
    ]));
  });

  it('surfaces transaction-to-state reconciliation failures and unavailable legacy coverage', async () => {
    const slotId = 'slot_validation_reconciliation';
    const write = (args: {
      commitId: string;
      boundary?: Record<string, unknown>;
      payload?: Record<string, unknown>;
    }) => recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: args.boundary ? 'TURN_BOUNDARY' : 'GAMEPLAY_LEDGER',
      commitId: args.commitId,
      boundary: args.boundary as never,
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: args.payload ?? {},
    });
    const boundary = (
      stateToken: string,
      iron: number,
      snapshotRole: 'recording-baseline' | 'checkpoint',
    ) => ({
      turn: 1,
      phase: 'PLAYER',
      gamePhase: 'PLAYER_TURN',
      stateToken,
      lastCommittedEventSequence: 0,
      state: {
        units: [],
        buildings: [],
        resources: { iron, wood: 0 },
        arcaneCrystals: 0,
        gameStats: { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0, unitsRecruited: 0 },
      },
      snapshotRole,
      checkpointKind: snapshotRole === 'recording-baseline' ? 'TURN_OPENING' : 'SAVE',
      terminalCause: null,
      includesPlayerPhase: true,
      pendingTransition: false,
    });
    await write({
      commitId: 'opening',
      boundary: boundary('opening', 10, 'recording-baseline'),
    });
    await write({
      commitId: 'resource-commit',
      payload: {
        resourceTransactions: [{ id: 'iron-income', resource: 'IRON', amount: 1, source: 'DEBUG' }],
        resourceStockDelta: { IRON: 2, WOOD: 0, CRYSTALS: 0 },
      },
    });
    await write({
      commitId: 'closing',
      boundary: boundary('closing', 12, 'checkpoint'),
    });

    const exported = await exportGameplayValidation(slotId);
    const validation = exported.validation as {
      dimensions: {
        reconciliation: {
          status: string;
          campaign: {
            boundaryResiduals: Array<Record<string, unknown>>;
            ledgerBalances: Record<string, { reconciliationStatus: string }>;
          };
        };
      };
    };
    expect(validation.dimensions.reconciliation.status).toBe('mismatch');
    expect(validation.dimensions.reconciliation.campaign.boundaryResiduals).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource: 'IRON', residual: -1, status: 'discrepancy' }),
    ]));
    const balanceOnlySlotId = 'slot_validation_balance_without_roster';
    const balanceBoundary = (stateToken: string, iron: number, snapshotRole: 'recording-baseline' | 'checkpoint') => ({
      turn: 1,
      phase: 'PLAYER' as const,
      gamePhase: 'PLAYER_TURN',
      stateToken,
      lastCommittedEventSequence: snapshotRole === 'recording-baseline' ? 0 : 1,
      state: {
        resources: { iron, wood: 0 },
        arcaneCrystals: 0,
        gameStats: { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0, unitsRecruited: 0 },
      },
      snapshotRole,
      checkpointKind: snapshotRole === 'recording-baseline' ? 'TURN_OPENING' as const : 'SAVE' as const,
      terminalCause: null,
      includesPlayerPhase: true,
      pendingTransition: false,
    });
    await recordGameplayCommit({
      slotId: balanceOnlySlotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'TURN_BOUNDARY',
      commitId: 'balance-opening',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {},
      boundary: balanceBoundary('balance-opening', 10, 'recording-baseline'),
    });
    await recordGameplayCommit({
      slotId: balanceOnlySlotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'GAMEPLAY_LEDGER',
      commitId: 'balance-transaction',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {
        resourceTransactions: [{ id: 'balance-income', resource: 'IRON', amount: 1, source: 'DEBUG' }],
        resourceStockDelta: { IRON: 1, WOOD: 0, CRYSTALS: 0 },
      },
    });
    await recordGameplayCommit({
      slotId: balanceOnlySlotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'TURN_BOUNDARY',
      commitId: 'balance-checkpoint',
      coverage: 'complete',
      completePhases: [...completePhases],
      payload: {},
      boundary: balanceBoundary('balance-checkpoint', 12, 'checkpoint'),
    });
    const checkpointDb = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = checkpointDb.transaction(SAVE.STORE_DATA, 'readwrite');
      tx.objectStore(SAVE.STORE_DATA).put({
        id: balanceOnlySlotId,
        checkpoint: { checkpointId: 'balance-checkpoint', verified: true },
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    checkpointDb.close();
    const balanceOnlyExport = await exportGameplayValidation(balanceOnlySlotId);
    const balanceOnlyValidation = balanceOnlyExport.validation as {
      dimensions: {
        reconciliation: {
          status: string;
          campaign: {
            boundaryResiduals: Array<Record<string, unknown>>;
            ledgerBalances: Record<string, { reconciliationStatus: string }>;
          };
        };
      };
    };
    expect(balanceOnlyValidation.dimensions.reconciliation.campaign.boundaryResiduals).toEqual([]);
    expect(balanceOnlyValidation.dimensions.reconciliation.campaign.ledgerBalances.IRON.reconciliationStatus)
      .toBe('discrepancy');
    expect(balanceOnlyValidation.dimensions.reconciliation.status).toBe('mismatch');

    const legacySlotId = 'slot_validation_legacy_gap';
    await appendChunk(legacySlotId, buildChunks(legacySlotId, [row()])[0]);
    const legacyExport = await exportGameplayValidation(legacySlotId);
    const legacyValidation = legacyExport.validation as {
      overallStatus: string;
      dimensions: {
        coverage: { status: string };
        identity: { status: string };
      };
    };
    expect(legacyValidation.overallStatus).not.toBe('matched');
    expect(legacyValidation.dimensions.coverage.status).toBe('unavailable');
    expect(legacyValidation.dimensions.identity.status).toBe('unavailable');
  });

  it('marks telemetry capacity exhaustion as partial coverage, not an empty matched campaign', async () => {
    const originalCap = AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES;
    const slotId = 'slot_validation_capped';
    (AI_TRACE as { MAX_GAMEPLAY_EVENT_BYTES: number }).MAX_GAMEPLAY_EVENT_BYTES = 1;
    try {
      await recordGameplayCommit({
        slotId,
        turn: 1,
        phase: 'PLAYER',
        kind: 'GAMEPLAY_LEDGER',
        commitId: 'capped-commit',
        payload: { details: 'capacity exceeded' },
      });
    } finally {
      (AI_TRACE as { MAX_GAMEPLAY_EVENT_BYTES: number }).MAX_GAMEPLAY_EVENT_BYTES = originalCap;
    }

    const exported = await exportGameplayValidation(slotId);
    const validation = exported.validation as {
      overallStatus: string;
      coverage: { recordingTruncated: boolean };
      dimensions: { coverage: { status: string } };
    };
    expect(validation.overallStatus).not.toBe('matched');
    expect(validation.coverage.recordingTruncated).toBe(true);
    expect(validation.dimensions.coverage.status).toBe('partial');
  });
});

describe('aiTrace export', () => {
  it('uses AI_ROW_COLUMNS plus flagNames and preserves row width', async () => {
    const json = await exportJson('slot_columns', [row()]);
    expect(json.columns).toEqual([...AI_ROW_COLUMNS, 'flagNames']);
    for (const exported of json.rows) {
      expect(exported).toHaveLength(json.columns.length);
    }
  });

  it('computes actionStats counts and null winRate correctly', async () => {
    const rows = [
      row({ 1: 1, 3: ACT.ATTACK_UNIT, 6: [ACT.ATTACK_UNIT, ACT.EXPLODE] }),
      row({ 0: 2, 1: 1, 2: 2, 3: ACT.ATTACK_UNIT, 6: [ACT.ATTACK_UNIT] }),
      row({ 0: 3, 1: 1, 2: 3, 3: ACT.HOLD_POSITION, 4: 0, 5: null, 6: [ACT.EXPLODE] }),
    ];
    const json = await exportJson('slot_stats', rows);
    const attack = json.actionStats.rows.find((entry) => entry[0] === 'ATTACK_UNIT');
    const portalCast = json.actionStats.rows.find((entry) => entry[0] === 'PORTAL_CAST');
    expect(attack).toEqual(['ATTACK_UNIT', 2, 2, 1, 10, 6, false, null]);
    expect(portalCast?.[3]).toBeNull();
  });

  it('marks neverWins when an action appears as a candidate 20 times and never wins', async () => {
    const rows = Array.from({ length: 20 }, (_, index) => row({ 0: index + 1, 1: 1, 2: 100 + index, 3: ACT.ATTACK_UNIT, 6: [ACT.ATTACK_UNIT, ACT.PORTAL_CAST] }));
    const json = await exportJson('slot_never_wins', rows);
    const portalCast = json.actionStats.rows.find((entry) => entry[0] === 'PORTAL_CAST');
    expect(portalCast?.[1]).toBe(20);
    expect(portalCast?.[2]).toBe(0);
    expect(portalCast?.[6]).toBe(true);
  });

  it('derives row flags on matching rows and omits them on neighbouring controls', async () => {
    const slid = getOutcomeBitMask(['SLID']);
    const died = getOutcomeBitMask(['DIED']);
    const rows = [
      row({ 1: 1, 2: 10, 3: ACT.MOVE_TO_UNIT, 17: 0, 18: getStopCode('RANGE') }),
      row({ 0: 2, 2: 11 }),
      row({ 0: 3, 1: 1, 2: 12, 3: ACT.MOVE_TO_UNIT, 17: 0, 18: getStopCode('NO_PATH') }),
      row({ 0: 4, 2: 13 }),
      row({ 0: 5, 1: 1, 2: 14, 3: ACT.MOVE_TO_UNIT, 17: 0, 18: getStopCode('BLOCKED_UNIT'), 19: 3 }),
      row({ 0: 6, 2: 15 }),
      row({ 0: 7, 1: 1, 2: 16, 3: ACT.MOVE_TO_UNIT, 17: 0, 18: getStopCode('RANGE'), 6: [ACT.MOVE_TO_UNIT, ACT.EXPLODE] }),
      row({ 0: 8, 2: 17 }),
      row({ 0: 9, 1: 1, 2: 18, 3: ACT.MOVE_TO_UNIT, 23: slid }),
      row({ 0: 10, 2: 19 }),
      row({ 0: 11, 1: 1, 2: 20, 3: ACT.MOVE_TO_UNIT, 14: 3, 15: 3, 23: 0 }),
      row({ 0: 12, 2: 21, 12: 0, 14: -1, 15: -1 }),
      row({ 0: 13, 1: 1, 2: 22, 3: ACT.MOVE_TO_UNIT, 17: 3, 19: 10, 14: 3, 15: 0 }),
      row({ 0: 14, 2: 23 }),
      row({ 0: 15, 1: 1, 2: 24, 4: 10, 5: 8.5 }),
      row({ 0: 16, 2: 25, 5: 3 }),
      row({ 0: 17, 1: 1, 2: 26, 3: ACT.HOLD_POSITION, 17: 0, 21: 0, 24: [1, 10, 4, 5, 0, 0, 1, -1] }),
      row({ 0: 18, 2: 27, 24: [1, 10, 5, 5, 0, -1, 0, -1] }),
      row({ 0: 19, 1: 1, 2: 28, 3: ACT.MOVE_TO_UNIT, 24: [1, 10, 5, 5, 0, -1, 0, AI_TRACE.THREAT_RADIUS] }),
      row({ 0: 20, 2: 29, 24: [1, 10, 5, 5, 0, -1, 0, -1] }),
      row({ 0: 21, 1: 1, 2: 30, 7: 9, 8: 9 }),
      row({ 0: 22, 1: 1, 2: 30, 7: 9, 8: 9 }),
      row({ 0: 23, 1: 1, 2: 30, 7: 9, 8: 9 }),
      row({ 0: 24, 1: 1, 2: 31, 7: 9, 8: 9 }),
      row({ 0: 21, 1: 1, 2: 40, 9: 2, 10: 2 }),
      row({ 0: 22, 1: 1, 2: 40, 9: 3, 10: 3 }),
      row({ 0: 23, 1: 1, 2: 40, 9: 2, 10: 2 }),
      row({ 0: 21, 1: 1, 2: 41, 9: 2, 10: 2 }),
      row({ 0: 25, 1: 1, 2: 41, 9: 2, 10: 2 }),
      row({ 0: 26, 1: 1, 2: 50, 3: ACT.ATTACK_UNIT, 21: 2, 22: 5, 23: died }),
      row({ 0: 27, 1: 1, 2: 60 }),
      row({ 0: 27, 1: 1, 2: 61 }),
      row({ 0: 27, 1: 2, 2: 61 }),
    ];
    const json = await exportJson('slot_flags', rows);
    expect(flagsFor(json, 1, 10, 1)).toContain('BLOCKED_MOVE');
    expect(flagsFor(json, 2, 11)).not.toContain('BLOCKED_MOVE');
    expect(flagsFor(json, 3, 12, 1)).toContain('NO_PATH');
    expect(flagsFor(json, 4, 13)).not.toContain('NO_PATH');
    expect(flagsFor(json, 5, 14, 1)).toContain('CONGESTED');
    expect(flagsFor(json, 6, 15)).not.toContain('CONGESTED');
    expect(flagsFor(json, 7, 16, 1)).toContain('EXPLODE_AVAILABLE_UNUSED');
    expect(flagsFor(json, 8, 17)).not.toContain('EXPLODE_AVAILABLE_UNUSED');
    expect(flagsFor(json, 9, 18, 1)).toContain('SLID');
    expect(flagsFor(json, 10, 19)).not.toContain('SLID');
    expect(flagsFor(json, 11, 20, 1)).toContain('BRIDGE_AVAILABLE_UNUSED');
    expect(flagsFor(json, 12, 21)).not.toContain('BRIDGE_AVAILABLE_UNUSED');
    expect(flagsFor(json, 13, 22, 1)).toContain('TERRAIN_DETOUR');
    expect(flagsFor(json, 14, 23)).not.toContain('TERRAIN_DETOUR');
    expect(flagsFor(json, 15, 24, 1)).toContain('CLOSE_CALL');
    expect(flagsFor(json, 16, 25)).not.toContain('CLOSE_CALL');
    expect(flagsFor(json, 17, 26, 1)).toContain('IDLE_ON_OWN_BUILDING');
    expect(flagsFor(json, 18, 27)).not.toContain('IDLE_ON_OWN_BUILDING');
    expect(flagsFor(json, 19, 28, 1)).toContain('THREAT_IGNORED');
    expect(flagsFor(json, 20, 29)).not.toContain('THREAT_IGNORED');
    expect(flagsFor(json, 23, 30, 1)).toContain('STUCK');
    expect(flagsFor(json, 24, 31, 1)).not.toContain('STUCK');
    expect(flagsFor(json, 23, 40, 1)).toContain('OSCILLATION');
    expect(flagsFor(json, 25, 41, 1)).not.toContain('OSCILLATION');
    expect(flagsFor(json, 26, 50, 1)).toContain('SUICIDE_ATTACK');
    expect(flagsFor(json, 27, 60, 1)).toContain('SLOT2_UNUSED');
    expect(flagsFor(json, 27, 61, 1)).not.toContain('SLOT2_UNUSED');
  });

  it('requires consecutive turns for STUCK and ignores gaps', async () => {
    const rows = [
      row({ 0: 1, 1: 1, 2: 70, 7: 4, 8: 4 }),
      row({ 0: 2, 1: 1, 2: 70, 7: 4, 8: 4 }),
      row({ 0: 4, 1: 1, 2: 70, 7: 4, 8: 4 }),
      row({ 0: 5, 1: 1, 2: 70, 7: 4, 8: 4 }),
      row({ 0: 6, 1: 1, 2: 70, 7: 4, 8: 4 }),
    ];
    const json = await exportJson('slot_stuck', rows);
    expect(flagsFor(json, 4, 70, 1)).not.toContain('STUCK');
    expect(flagsFor(json, 6, 70, 1)).toContain('STUCK');
  });

  it('detects OSCILLATION only within the configured window', async () => {
    const rows = [
      row({ 0: 1, 1: 1, 2: 80, 9: 1, 10: 1 }),
      row({ 0: 2, 1: 1, 2: 80, 9: 2, 10: 2 }),
      row({ 0: 4, 1: 1, 2: 80, 9: 1, 10: 1 }),
      row({ 0: 1, 1: 1, 2: 81, 9: 1, 10: 1 }),
      row({ 0: 5, 1: 1, 2: 81, 9: 1, 10: 1 }),
    ];
    const json = await exportJson('slot_osc', rows);
    expect(flagsFor(json, 4, 80, 1)).toContain('OSCILLATION');
    expect(flagsFor(json, 5, 81, 1)).not.toContain('OSCILLATION');
  });

  it('flaggedOnly keeps only flagged rows while preserving summaries, units, and actionStats', async () => {
    const rows = [
      row({ 0: 1, 1: 1, 2: 90, 3: ACT.MOVE_TO_UNIT, 17: 0, 18: getStopCode('NO_PATH') }),
      row({ 0: 1, 1: 2, 2: 90 }),
    ];
    const full = await exportJson('slot_flagged_full', rows, 'full');
    const flagged = await exportJson('slot_flagged_only', rows, 'flaggedOnly');
    expect(flagsFor(full, 1, 90, 2)).toEqual([]);
    expect(flagged.rows.length).toBeLessThan(full.rows.length);
    expect(flagged.rows.length).toBeGreaterThan(0);
    expect(flagged.summaries.rows.length).toBeGreaterThan(0);
    expect(flagged.units.rows.length).toBeGreaterThan(0);
    expect(flagged.actionStats.rows.length).toBe(full.actionStats.rows.length);
  });

  it('noTerms removes exactly the three term columns from columns and rows', async () => {
    const full = await exportJson('slot_full_terms', [row()], 'full');
    const noTerms = await exportJson('slot_no_terms', [row()], 'noTerms');
    expect(noTerms.columns).toEqual(full.columns.filter((column) => !['domTerm', 'terms', 'terms2'].includes(column)));
    expect(noTerms.rows[0]).toHaveLength(noTerms.columns.length);
    expect(full.rows[0]).toHaveLength(full.columns.length);
    expect(full.rows[0].length - noTerms.rows[0].length).toBe(3);
  });

  it('embeds AI_SCORING verbatim in config', async () => {
    const json = await exportJson('slot_config', [row()]);
    expect(json.config.AI_SCORING).toEqual(JSON.parse(JSON.stringify(AI_SCORING)));
  });

  it('collects unitDefs for exactly the unit types present in the run', async () => {
    const rows = [row({ 2: 1 }), row({ 0: 2, 2: 2 })];
    const json = await exportJson('slot_unit_defs', rows);
    expect(json.unitDefs.map((entry) => entry.type).sort()).toEqual(['LAVA_ARCHER', 'LAVA_GRUNT']);
  });

  it('folds a sparse legacy death row without erasing earlier unit identity', async () => {
    const slotId = 'slot_legacy_sparse_death';
    const openingChunk = buildChunks(slotId, [row({ 0: 1, 2: 42 })])[0];
    await appendChunk(slotId, openingChunk);
    const deathChunk = buildChunks(slotId, [row({ 0: 2, 2: 42 })])[0];
    deathChunk.units = [[42, 'u42', '', 2, null, -1, -1, 2, 'KILLED', 0]];
    deathChunk.rows = [];
    deathChunk.summary = summaryForTurn(2);
    await appendChunk(slotId, deathChunk);
    const result = await buildTraceExport(slotId, 'full');
    const json = JSON.parse(await result!.blob.text()) as {
      units: { rows: unknown[][] };
      unitRegistry: { columns: string[]; rows: unknown[][] };
    };

    expect(json.units.rows[0]).toEqual([42, 'u42', 'LAVA_ARCHER', 1, null, 0, 0, 2, 'KILLED', 1]);
    expect(json.unitRegistry.rows[0][2]).toBe('LAVA_ARCHER');
    expect(json.unitRegistry.rows[0][5]).toBeNull();
  });

  it('keeps unknown legacy identity fields unknown during export', async () => {
    const slotId = 'slot_legacy_unknown';
    const unknownChunk = buildChunks(slotId, [row({ 0: 5, 2: 55 })])[0];
    unknownChunk.units = [[55, 'u55', '', 5, null, -1, -1, -1, '', 0]];
    await appendChunk(slotId, unknownChunk);
    const result = await buildTraceExport(slotId, 'full');
    const json = JSON.parse(await result!.blob.text()) as {
      units: { rows: unknown[][] };
      unitRegistry: { rows: unknown[][] };
    };

    expect(json.units.rows[0]).toEqual([55, 'u55', '', 5, null, -1, -1, -1, '', 0]);
    expect(json.unitRegistry.rows[0][2]).toBeNull();
    expect(json.unitRegistry.rows[0][5]).toBeNull();
    expect(json.unitRegistry.rows[0][8]).toBeNull();
  });

  it('exports gameplay payload in every mode, including runs with no AI rows', async () => {
    const slotId = 'slot_gameplay_only_export';
    await recordGameplayCommit({
      slotId,
      turn: 34,
      phase: 'TRANSITION',
      kind: 'TERMINAL',
      payload: { cause: 'ENEMY' },
      commitId: 'terminal',
      boundary: {
        turn: 34,
        phase: 'TRANSITION',
        gamePhase: 'GAME_OVER',
        stateToken: 'checkpoint-terminal',
        lastCommittedEventSequence: 0,
        state: { units: [], buildings: [] },
        terminalCause: 'ENEMY',
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });

    for (const mode of ['full', 'noTerms', 'flaggedOnly'] as const) {
      const result = await buildTraceExport(slotId, mode);
      expect(result).not.toBeNull();
      const json = JSON.parse(await result!.blob.text()) as {
        rows: unknown[][];
        gameplay: {
          events: Array<{ phase: string; kind: string; payload: Record<string, unknown>; saveBoundaryStatus: string }>;
          boundaries: Array<{
            terminalCause: string | null;
            recruitmentSnapshotStatus: string;
            recruitmentSnapshot: unknown;
          }>;
        };
        meta: { aiSummaryTurns: [number, number]; gameplayTurns: [number, number] };
        validation: {
          status: string;
          coverage: { checkpointMatched: boolean; incompleteTurns: Array<{ turn: number }> };
          resources: { reconciliation: Record<string, { balanceDiscrepancy: number | null }> };
        };
      };
      expect(json.rows).toHaveLength(0);
      expect(json.gameplay.events).toMatchObject([
        { phase: 'TRANSITION', kind: 'TERMINAL', payload: { cause: 'ENEMY' }, saveBoundaryStatus: 'unverified' },
      ]);
      expect(json.gameplay.boundaries[0].terminalCause).toBe('ENEMY');
      expect(json.gameplay.boundaries[0].recruitmentSnapshotStatus).toBe('unavailable');
      expect(json.gameplay.boundaries[0].recruitmentSnapshot).toBeNull();
      expect(json.meta.aiSummaryTurns).toEqual([-1, -1]);
      expect(json.meta.gameplayTurns).toEqual([34, 34]);
      expect(json.validation.status).toBe('partial-or-unavailable');
      expect(json.validation.coverage.checkpointMatched).toBe(false);
      expect(json.validation.coverage.incompleteTurns.map((entry) => entry.turn)).toEqual([34]);
      expect(Object.values(json.validation.resources.reconciliation).every((entry) => entry.balanceDiscrepancy === null)).toBe(true);
    }
  });

  it('returns null for an empty trace', async () => {
    await expect(buildTraceExport('missing_slot', 'full')).resolves.toBeNull();
  });

  it('serializes cleanly in all modes when terms are null throughout', async () => {
    const rows = [row({ 0: 1 }), row({ 0: 2, 2: 2, 3: ACT.MOVE_TO_UNIT, 18: getStopCode('NO_PATH'), 17: 0 })];
    for (const mode of ['full', 'noTerms', 'flaggedOnly'] as const) {
      const json = await exportJson(`slot_modes_${mode}`, rows, mode);
      expect(json.rows.length).toBeGreaterThanOrEqual(mode === 'flaggedOnly' ? 1 : 2);
    }
  });

  it('exports paid recruitment separately while linking the existing resource transactions', async () => {
    const slotId = 'slot_recruitment_export';
    const acquisition = {
      id: 'recruited-unit',
      type: 'SPEARMAN',
      faction: 'PLAYER',
      acquisitionKind: 'PAID_RECRUITMENT',
      turn: 1,
      phase: 'PLAYER',
      sourceBuilding: {
        applicable: true,
        known: true,
        id: 'barracks',
        type: 'BARRACKS',
      },
      actualCost: { iron: 2, wood: 3, crystals: 0 },
      resourceTransactionIds: ['recruitment:iron', 'recruitment:wood'],
    };
    const transactions = [
      {
        id: 'recruitment:iron',
        resource: 'IRON',
        amount: -2,
        source: 'RECRUITMENT',
        phase: 'PLAYER',
        actionId: 'recruitment-action',
        entityId: 'barracks',
        entityKind: 'building',
      },
      {
        id: 'recruitment:wood',
        resource: 'WOOD',
        amount: -3,
        source: 'RECRUITMENT',
        phase: 'PLAYER',
        actionId: 'recruitment-action',
        entityId: 'barracks',
        entityKind: 'building',
      },
    ];
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'GAMEPLAY_LEDGER',
      payload: { acquisitions: [acquisition], resourceTransactions: transactions },
      commitId: 'recruitment-commit',
    });
    const result = await buildTraceExport(slotId, 'full');
    expect(result).not.toBeNull();
    const json = JSON.parse(await result!.blob.text()) as {
      gameplay: {
        ledgerSummary: {
          recruitmentLedger: {
            paidRecruitments: Array<Record<string, unknown>>;
            reconciliation: { status: string };
          };
          resourceLedger: { transactions: Array<Record<string, unknown>> };
        };
      };
    };
    const recruitmentLedger = json.gameplay.ledgerSummary.recruitmentLedger;
    expect(recruitmentLedger.paidRecruitments).toHaveLength(1);
    expect(recruitmentLedger.paidRecruitments[0]).toMatchObject({
      id: acquisition.id,
      acquisitionKind: 'PAID_RECRUITMENT',
      actualCost: acquisition.actualCost,
      resourceTransactionIds: acquisition.resourceTransactionIds,
    });
    expect(json.gameplay.ledgerSummary.resourceLedger.transactions).toHaveLength(2);
    expect(recruitmentLedger.reconciliation.status).toBe('baseline-or-checkpoint-unavailable');
  });

  it('keeps every player building in gameplay boundaries and only AI-referenced buildings in its dictionary', async () => {
    const slotId = 'slot_all_player_buildings';
    const aiChunk = buildChunks(slotId, [row({ 0: 1, 1: 1, 2: 0, 12: 2, 13: 0 })])[0];
    aiChunk.buildings = [[0, 'ai-targeted-player-building', 'WATCHTOWER']];
    await appendChunk(slotId, aiChunk);
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'TURN_BOUNDARY',
      payload: { boundary: 'TURN_OPENING' },
      commitId: 'all-building-boundary',
      boundary: {
        turn: 1,
        phase: 'PLAYER',
        gamePhase: 'PLAYER_TURN',
        stateToken: 'all-building-boundary',
        lastCommittedEventSequence: 0,
        state: {
          units: [],
          buildings: [
            { id: 'untouched-player-building', type: 'BARRACKS', faction: 'PLAYER' },
            { id: 'ai-targeted-player-building', type: 'WATCHTOWER', faction: 'PLAYER' },
          ],
          recruitmentSnapshot: { snapshotStatus: 'observed' },
        },
        snapshotRole: 'phase-boundary',
        checkpointKind: 'TURN_OPENING',
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    const result = await buildTraceExport(slotId, 'full');
    expect(result).not.toBeNull();
    const json = JSON.parse(await result!.blob.text()) as {
      buildings: { rows: unknown[][] };
      gameplay: {
        boundaries: Array<{
          state: { buildings: Array<{ id: string }> };
          recruitmentSnapshotStatus: string;
        }>;
      };
    };

    expect(json.gameplay.boundaries[0].state.buildings.map((building) => building.id)).toEqual([
      'untouched-player-building',
      'ai-targeted-player-building',
    ]);
    expect(json.gameplay.boundaries[0].recruitmentSnapshotStatus).toBe('observed');
    expect(json.buildings.rows).toEqual([[0, 'ai-targeted-player-building', 'WATCHTOWER']]);
  });

  it('reports an observed discrepancy between paid recruitment events and the legacy stat delta', async () => {
    const slotId = 'slot_recruitment_reconciliation';
    const stats = {
      unitsKilled: 0,
      unitsLost: 0,
      damageDealt: 0,
      damageReceived: 0,
      unitsRecruited: 5,
    };
    const baselineState = { gameStats: stats };
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'RECORDING_STATUS',
      payload: { recordingBaseline: true },
      commitId: 'recruitment-baseline',
      boundary: {
        turn: 1,
        phase: 'PLAYER',
        gamePhase: 'PLAYER_TURN',
        stateToken: 'recruitment-baseline',
        lastCommittedEventSequence: 0,
        state: baselineState,
        snapshotRole: 'recording-baseline',
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'GAMEPLAY_LEDGER',
      payload: {
        acquisitions: [{
          id: 'recruited-unit',
          type: 'SPEARMAN',
          faction: 'PLAYER',
          acquisitionKind: 'PAID_RECRUITMENT',
        }],
      },
      commitId: 'canonical-recruitment',
    });
    await recordGameplayCommit({
      slotId,
      turn: 1,
      phase: 'PLAYER',
      kind: 'SAVE_BOUNDARY',
      payload: { savedState: true },
      commitId: 'recruitment-checkpoint',
      boundary: {
        turn: 1,
        phase: 'PLAYER',
        gamePhase: 'PLAYER_TURN',
        stateToken: 'recruitment-checkpoint',
        lastCommittedEventSequence: 0,
        state: { gameStats: { ...stats }, resources: { iron: 0, wood: 0 }, arcaneCrystals: 0 },
        snapshotRole: 'checkpoint',
        terminalCause: null,
        includesPlayerPhase: true,
        pendingTransition: false,
      },
    });
    const checkpoint = await getTraceCheckpoint(slotId);
    expect(checkpoint?.verified).toBe(true);
    await saveSlot({
      id: slotId,
      name: slotId,
      state: {
        turn: 1,
        phase: 'PLAYER_TURN',
        difficulty: 'STANDARD',
        gameStats: stats,
        resources: { iron: 0, wood: 0 },
        arcaneCrystals: 0,
      } as unknown as GameState,
      checkpoint,
    });

    const result = await buildTraceExport(slotId, 'full');
    expect(result).not.toBeNull();
    const json = JSON.parse(await result!.blob.text()) as {
      gameplay: {
        ledgerSummary: {
          recruitmentLedger: {
            reconciliation: {
              status: string;
              canonicalPaidRecruitmentCount: number | null;
              legacyUnitsRecruitedDelta: number | null;
              discrepancy: number | null;
            };
          };
        };
      };
    };
    expect(json.gameplay.ledgerSummary.recruitmentLedger.reconciliation).toMatchObject({
      status: 'discrepancy',
      canonicalPaidRecruitmentCount: 1,
      legacyUnitsRecruitedDelta: 0,
      discrepancy: 1,
    });
  });

  it('exports a reconciled deterministic multi-turn gameplay fixture', async () => {
      const slotId = 'slot_trace_integration_fixture';
      const zeroStats = {
        unitsKilled: 0,
        unitsLost: 0,
        damageDealt: 0,
        damageReceived: 0,
        unitsRecruited: 0,
      };
      const initialUnits = [
        { id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER', hp: 20 },
        { id: 'enemy-1', type: 'LAVA_GRUNT', faction: 'ENEMY', hp: 8 },
        { id: 'enemy-2', type: 'LAVA_ARCHER', faction: 'ENEMY', hp: 20 },
        { id: 'mage-1', type: 'CRYSTAL_MAGE', faction: 'PLAYER', hp: 12 },
      ];
      const recruitmentSnapshotFor = (
        units: Array<Record<string, unknown>>,
        buildings: Array<Record<string, unknown>>,
      ) => computeRecruitmentBoundarySnapshot({
        units: Object.fromEntries(units.map((unit) => [unit.id, {
          ...unit,
          type: unit.type as UnitType,
          faction: unit.faction as Faction,
          tags: [],
          position: { x: 1, y: 1 },
          level: 1,
          recruitedOnTurn: 1,
        }])),
        buildings: Object.fromEntries(buildings.map((building) => [building.id, {
          ...building,
          type: building.type as BuildingType,
          faction: building.faction as Faction,
          position: { x: 1, y: 1 },
          hp: 100,
          maxHp: 100,
          isDisabledForTurns: 0,
          populationCount: building.type === 'FARM' ? 8 : 0,
          strongholdNobles: 0,
        }])),
        specialists: {},
        globalSpecialistStorage: [],
      } as unknown as GameState);
      const initialState = {
        turn: 1,
        phase: 'PLAYER_TURN',
        grid: [],
        units: {},
        buildings: {},
        gameStats: zeroStats,
        resources: { iron: 20, wood: 20 },
        arcaneCrystals: 0,
      } as unknown as GameState;
      await saveSlot({ id: slotId, name: 'Integration fixture', state: initialState });

      const snapshot = (
        stateToken: string,
        turn: number,
        gamePhase: string,
        units: Array<Record<string, unknown>>,
        buildings: Array<Record<string, unknown>>,
        resources: { iron: number; wood: number },
        arcaneCrystals: number,
        gameStats: Record<string, number>,
        checkpointKind: 'TURN_OPENING' | 'TURN_CLOSING' | 'SAVE' | 'TERMINAL',
        isRecordingBaseline = false,
      ) => ({
        turn,
        phase: gamePhase === 'GAME_OVER' ? 'TRANSITION' as const : 'PLAYER' as const,
        gamePhase,
        stateToken,
        lastCommittedEventSequence: 0,
        state: {
          units,
          buildings,
          resources,
          arcaneCrystals,
          gameStats,
          recruitmentSnapshot: recruitmentSnapshotFor(units, buildings),
        },
        snapshotRole: isRecordingBaseline
          ? 'recording-baseline' as const
          : checkpointKind === 'SAVE' || checkpointKind === 'TERMINAL'
            ? 'checkpoint' as const
            : 'phase-boundary' as const,
        checkpointKind,
        terminalCause: gamePhase === 'GAME_OVER' ? 'ENEMY' : null,
        runCompleted: gamePhase === 'GAME_OVER',
        runOutcome: gamePhase === 'GAME_OVER' ? 'DEFEAT' as const : null,
        includesPlayerPhase: true,
        pendingTransition: false,
      });
      const write = async (args: {
        turn: number;
        phase: 'PLAYER' | 'ENEMY' | 'TRANSITION';
        kind: string;
        commitId: string;
        payload?: Record<string, unknown>;
        boundary?: ReturnType<typeof snapshot>;
      }) => recordGameplayCommit({
        slotId,
        ...args,
        payload: args.payload ?? {},
        coverage: 'complete',
        completePhases: ['PLAYER', 'ENEMY', 'TRANSITION'],
      });
      const initialBuildings = [
        { id: 'barracks-1', type: 'BARRACKS', faction: 'PLAYER' },
        { id: 'farm-1', type: 'FARM', faction: 'PLAYER' },
        { id: 'crystal-tower-1', type: 'CRYSTAL_TOWER', faction: 'PLAYER' },
        { id: 'crystal-chamber-1', type: 'CRYSTAL_CHAMBER', faction: 'PLAYER' },
      ];
      await write({
        turn: 1,
        phase: 'PLAYER',
        kind: 'TURN_BOUNDARY',
        commitId: 'fixture-turn-1-opening',
        boundary: snapshot('fixture-turn-1-opening', 1, 'PLAYER_TURN', initialUnits, initialBuildings, { iron: 20, wood: 20 }, 0, zeroStats, 'TURN_OPENING', true),
      });
      await write({
        turn: 1,
        phase: 'PLAYER',
        kind: 'GAMEPLAY_LEDGER',
        commitId: 'fixture-recruitment-and-crystal-income',
        payload: {
          acquisitions: [
            {
              id: 'player-recruit',
              type: 'GUARD',
              faction: 'PLAYER',
              acquisitionKind: 'PAID_RECRUITMENT',
              turn: 1,
              phase: 'PLAYER',
              sourceBuilding: { applicable: true, known: true, id: 'barracks-1', type: 'BARRACKS' },
              actualCost: { iron: 2, wood: 1, crystals: 0 },
              resourceTransactionIds: ['fixture-recruit-iron', 'fixture-recruit-wood'],
            },
          ],
          resourceTransactions: [
            { id: 'fixture-recruit-iron', resource: 'IRON', amount: -2, source: 'RECRUITMENT', entityId: 'barracks-1', entityKind: 'building' },
            { id: 'fixture-recruit-wood', resource: 'WOOD', amount: -1, source: 'RECRUITMENT', entityId: 'barracks-1', entityKind: 'building' },
            { id: 'fixture-crystal-source-a', resource: 'CRYSTALS', amount: 2, source: 'CRYSTAL_TOWER_KILL', entityId: 'crystal-tower-1', entityKind: 'building' },
            { id: 'fixture-crystal-source-b', resource: 'CRYSTALS', amount: 3, source: 'EMBER_DEMON_KILL', entityId: 'ember-demon-1', entityKind: 'unit' },
            { id: 'fixture-upkeep-shortage', resource: 'WOOD', amount: -3, source: 'UNIT_UPKEEP', entityId: 'player-1', entityKind: 'unit', upkeepDue: 5, upkeepPaid: 3, upkeepUnpaid: 2 },
          ],
          resourceStockDelta: { IRON: -2, WOOD: -4, CRYSTALS: 5 },
        },
      });
      await write({
        turn: 1,
        phase: 'PLAYER',
        kind: 'GAMEPLAY_LEDGER',
        commitId: 'fixture-attack-counter-and-summon-exit',
        payload: {
          action: {
            actionId: 'fixture-attack',
            actionKind: 'ATTACK_UNIT',
            playerInitiated: true,
            actor: { id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER' },
            turn: 1,
            phase: 'PLAYER',
          },
          damage: [
            { source: { id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER' }, target: { id: 'enemy-1', type: 'LAVA_GRUNT', faction: 'ENEMY' }, mechanism: 'direct', hpLost: 8, actualHpDeltaKnown: true },
            { source: { id: 'enemy-1', type: 'LAVA_GRUNT', faction: 'ENEMY' }, target: { id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER' }, mechanism: 'counter', hpLost: 2, actualHpDeltaKnown: true },
          ],
          acquisitions: [{
            id: 'summon-1',
            type: 'EMBER_DEMON',
            faction: 'PLAYER',
            acquisitionKind: 'SPELL_SUMMON',
            sourceActionId: 'fixture-summon-action',
          }],
          exits: [
            {
              id: 'enemy-1',
              type: 'LAVA_GRUNT',
              faction: 'ENEMY',
              exitKind: 'death',
              cause: 'combat',
              credited: true,
              creditedSource: { id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER', entityKind: 'unit' },
            },
            { id: 'summon-1', type: 'EMBER_DEMON', faction: 'PLAYER', exitKind: 'death', cause: 'life-bound', credited: false },
          ],
          resourceStockDelta: { IRON: 0, WOOD: 0, CRYSTALS: 0 },
          legacyGameStatsDelta: { unitsKilled: 1, unitsLost: 0, damageDealt: 8, damageReceived: 2 },
        },
      });
      const afterTurnOneUnits = [
        { ...initialUnits[0], hp: 18 },
        { id: 'player-recruit', type: 'GUARD', faction: 'PLAYER', hp: 30 },
        initialUnits[2],
        initialUnits[3],
      ];
      const afterTurnOneStats = { unitsKilled: 1, unitsLost: 0, damageDealt: 8, damageReceived: 2, unitsRecruited: 1 };
      await write({
        turn: 1,
        phase: 'TRANSITION',
        kind: 'TURN_BOUNDARY',
        commitId: 'fixture-turn-1-closing',
        boundary: snapshot('fixture-turn-1-closing', 1, 'ENEMY_TURN', afterTurnOneUnits, initialBuildings, { iron: 18, wood: 16 }, 5, afterTurnOneStats, 'TURN_CLOSING'),
      });
      await write({
        turn: 2,
        phase: 'PLAYER',
        kind: 'TURN_BOUNDARY',
        commitId: 'fixture-turn-2-opening',
        boundary: snapshot('fixture-turn-2-opening', 2, 'PLAYER_TURN', afterTurnOneUnits, initialBuildings, { iron: 18, wood: 16 }, 5, afterTurnOneStats, 'TURN_OPENING'),
      });

      const saveBoundary = snapshot('fixture-mid-turn-save', 2, 'PLAYER_TURN', afterTurnOneUnits, initialBuildings, { iron: 18, wood: 16 }, 5, afterTurnOneStats, 'SAVE');
      await write({
        turn: 2,
        phase: 'TRANSITION',
        kind: 'SAVE_BOUNDARY',
        commitId: 'fixture-mid-turn-save',
        boundary: saveBoundary,
      });
      const midTurnCheckpoint = await getTraceCheckpoint(slotId);
      await saveSlot({
        id: slotId,
        name: 'Integration fixture',
        state: {
          ...initialState,
          turn: 2,
          gameStats: afterTurnOneStats,
          resources: { iron: 18, wood: 16 },
          arcaneCrystals: 5,
        } as GameState,
        checkpoint: midTurnCheckpoint ?? undefined,
      });
      expect(await loadSlot(slotId)).toMatchObject({ turn: 2, resources: { iron: 18, wood: 16 } });

      await write({
        turn: 2,
        phase: 'PLAYER',
        kind: 'GAMEPLAY_LEDGER',
        commitId: 'fixture-spell',
        payload: {
          action: {
            actionId: 'fixture-spell-action',
            actionKind: 'CAST_SPELL',
            spellId: 'CRYSTAL_LIGHTNING',
            playerInitiated: true,
            actor: { id: 'mage-1', type: 'CRYSTAL_MAGE', faction: 'PLAYER' },
            turn: 2,
            phase: 'PLAYER',
          },
          damage: [{ source: { id: 'mage-1', type: 'CRYSTAL_MAGE', faction: 'PLAYER' }, target: { id: 'enemy-2', type: 'LAVA_ARCHER', faction: 'ENEMY' }, mechanism: 'spell', hpLost: 4, actualHpDeltaKnown: true }],
          resourceTransactions: [{ id: 'fixture-spell-cost', resource: 'CRYSTALS', amount: -1, source: 'SPELL_CAST', entityId: 'mage-1', entityKind: 'unit' }],
          resourceStockDelta: { IRON: 0, WOOD: 0, CRYSTALS: -1 },
          legacyGameStatsDelta: { unitsKilled: 0, unitsLost: 0, damageDealt: 4, damageReceived: 0 },
        },
      });
      await write({
        turn: 2,
        phase: 'ENEMY',
        kind: 'GAMEPLAY_LEDGER',
        commitId: 'fixture-environmental-loss-and-faction-change',
        payload: {
          exits: [{ id: 'player-1', type: 'SPEARMAN', faction: 'PLAYER', exitKind: 'death', cause: 'lava', credited: false }],
          factionChanges: [{
            id: 'enemy-2',
            type: 'LAVA_ARCHER',
            fromFaction: 'ENEMY',
            toFaction: 'PLAYER',
            acquisitionKind: 'CONVERSION',
            cause: 'conversion',
            actionId: 'fixture-conversion-action',
          }],
          resourceStockDelta: { IRON: 0, WOOD: 0, CRYSTALS: 0 },
          legacyGameStatsDelta: { unitsKilled: 0, unitsLost: 1, damageDealt: 0, damageReceived: 0 },
        },
      });
      const terminalUnits = [
        { id: 'player-recruit', type: 'GUARD', faction: 'PLAYER', hp: 30 },
        { id: 'enemy-2', type: 'LAVA_ARCHER', faction: 'PLAYER', hp: 16 },
        initialUnits[3],
      ];
      const terminalStats = { unitsKilled: 1, unitsLost: 1, damageDealt: 12, damageReceived: 2, unitsRecruited: 1 };
      const terminalBuildings = initialBuildings.filter((building) => building.id !== 'barracks-1');
      await write({
        turn: 2,
        phase: 'TRANSITION',
        kind: 'TERMINAL',
        commitId: 'fixture-terminal',
        payload: { outcome: 'DEFEAT' },
        boundary: snapshot('fixture-terminal', 2, 'GAME_OVER', terminalUnits, terminalBuildings, { iron: 18, wood: 16 }, 4, terminalStats, 'TERMINAL'),
      });
      const terminalCheckpoint = await getTraceCheckpoint(slotId);
      await saveSlot({
        id: slotId,
        name: 'Integration fixture',
        state: {
          ...initialState,
          turn: 2,
          phase: 'GAME_OVER',
          gameStats: terminalStats,
          resources: { iron: 18, wood: 16 },
          arcaneCrystals: 4,
        } as GameState,
        checkpoint: terminalCheckpoint ?? undefined,
      });

      const result = await buildTraceExport(slotId, 'full');
      expect(result).not.toBeNull();
      const exported = JSON.parse(await result!.blob.text()) as {
        meta: {
          exportSchemaVersion: number;
          gameplayTurns: number[];
          mode: string;
          checkpoint: { runOutcome: string | null };
          gameplayEventCount: number;
        };
        gameplay: {
          events: Array<{ kind: string }>;
          ledgerSummary: {
            recruitmentLedger: { paidRecruitments: Array<Record<string, unknown>> };
            resourceLedger: { transactions: Array<Record<string, unknown>> };
          };
          boundaries: Array<{
            checkpointKind: string;
            state: {
              buildings: Array<{ id: string }>;
              units: Array<{ id: string; type: string; faction: string }>;
              recruitmentSnapshot?: unknown;
            };
          }>;
        };
        validation: {
          status: string;
          overallStatus: string;
          dimensions: {
            coverage: {
              status: string;
              campaign: { phaseIntervalsStatus: string };
              requiredEventFamilies: { status: string };
            };
            attribution: { status: string };
            aggregation: { status: string; campaign: Record<string, { status: string }> };
          };
          coverage: { checkpointMatched: boolean; terminalTurn: number | null; rewinds: unknown[] };
          roster: { status: string; terminalRosterCount: number | null; comparisons: Array<{ status: string }> };
          lifecycleIdentity: { unresolvedNewDeaths: unknown[] };
          actions: { committedAttackCount: number; committedSpellCount: number; duplicateActionIds: string[] };
          damage: { actualHpLoss: number; unknownHpLossRows: number };
          deaths: { classifiedDeathCount: number; exitsByCause: Record<string, number> };
          resources: {
            boundaryResiduals: Array<{ status: string }>;
            commitDiscrepancies: unknown[];
            independentlyVerifiableUpkeepTransactions: Array<Record<string, unknown>>;
          };
          recruitment: {
            paidRecruitmentCount: number;
            actualCostTotal: { iron: number; wood: number; crystals: number };
            acquisitionCountsByKind: Record<string, number>;
            legacyStatReconciliation: {
              status: string;
              canonicalPaidRecruitmentCount: number | null;
              legacyUnitsRecruitedDelta: number | null;
            };
          };
          legacyCounters: {
            gameStatsEventAndBoundaryDeltas: {
              eventDeltas: Record<string, number> | null;
              boundaryDelta: Record<string, number> | null;
            };
          };
          exportSizeBytes: number;
          recordingStorage: {
            gameplayEventCount: number;
            gameplayEventBytes: number;
            gameplaySegmentAndBoundaryBytes: number;
            averageEventBytes: number | null;
            runtimeOverheadMeasured: boolean;
          };
        };
      };
      expect(exported.meta.exportSchemaVersion).toBe(3);
      expect(exported.validation.coverage).toMatchObject({ checkpointMatched: true, terminalTurn: 2, rewinds: [] });
      expect(exported.validation).toMatchObject({
        status: 'partial-or-unavailable',
        overallStatus: 'partial',
        dimensions: {
          coverage: {
            status: 'unverified',
            campaign: { phaseIntervalsStatus: 'matched' },
            requiredEventFamilies: { status: 'unverified' },
          },
          attribution: { status: 'matched' },
          aggregation: {
            status: 'partial',
            campaign: {
              unitsRecruited: { status: 'matched' },
              unitsKilled: { status: 'unverified' },
              unitsLost: { status: 'unverified' },
              damageDealt: { status: 'unverified' },
              damageReceived: { status: 'unverified' },
            },
          },
        },
      });
      expect(exported.validation.roster).toMatchObject({ status: 'matched', terminalRosterCount: 3 });
      expect(exported.validation.roster.comparisons.every((comparison) => comparison.status === 'matched')).toBe(true);
      expect(exported.validation.lifecycleIdentity.unresolvedNewDeaths).toEqual([]);
      expect(exported.validation.actions).toMatchObject({ committedAttackCount: 1, committedSpellCount: 1, duplicateActionIds: [] });
      expect(exported.validation.damage).toMatchObject({ actualHpLoss: 14, unknownHpLossRows: 0 });
      expect(exported.validation.deaths).toMatchObject({
        classifiedDeathCount: 3,
        exitsByCause: { combat: 1, 'life-bound': 1, lava: 1 },
      });
      expect(exported.validation.resources.boundaryResiduals.every((residual) => residual.status === 'balanced')).toBe(true);
      expect(exported.validation.resources.commitDiscrepancies).toEqual([]);
      expect(exported.validation.resources.independentlyVerifiableUpkeepTransactions).toContainEqual(
        expect.objectContaining({ source: 'UNIT_UPKEEP', amount: -3, upkeepDue: 5, upkeepPaid: 3, upkeepUnpaid: 2 }),
      );
      expect(exported.validation.recruitment).toMatchObject({
        paidRecruitmentCount: 1,
        actualCostTotal: { iron: 2, wood: 1, crystals: 0 },
        acquisitionCountsByKind: { PAID_RECRUITMENT: 1, SPELL_SUMMON: 1 },
        legacyStatReconciliation: {
          status: 'matched',
          canonicalPaidRecruitmentCount: 1,
          legacyUnitsRecruitedDelta: 1,
        },
      });
      expect(exported.validation.legacyCounters.gameStatsEventAndBoundaryDeltas).toMatchObject({
        eventDeltas: { unitsKilled: 1, unitsLost: 1, damageDealt: 12, damageReceived: 2 },
        boundaryDelta: { unitsKilled: 1, unitsLost: 1, damageDealt: 12, damageReceived: 2 },
      });
      expect(exported.gameplay.ledgerSummary.recruitmentLedger.paidRecruitments).toHaveLength(1);
      expect(exported.gameplay.ledgerSummary.resourceLedger.transactions).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'CRYSTAL_TOWER_KILL', amount: 2 }),
        expect.objectContaining({ source: 'EMBER_DEMON_KILL', amount: 3 }),
      ]));
      expect(exported.gameplay.events.filter((event) => event.kind === 'GAMEPLAY_LEDGER')).toHaveLength(4);
      expect(exported.gameplay.boundaries.find((boundary) => boundary.checkpointKind === 'TERMINAL')?.state.buildings)
        .not.toContainEqual(expect.objectContaining({ id: 'barracks-1' }));
      expect(exported.gameplay.boundaries.find((boundary) => boundary.checkpointKind === 'TERMINAL')?.state.units)
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'player-recruit', type: 'GUARD', faction: 'PLAYER' }),
          expect.objectContaining({ id: 'enemy-2', type: 'LAVA_ARCHER', faction: 'PLAYER' }),
        ]));
      expect(exported.gameplay.boundaries.find((boundary) => boundary.checkpointKind === 'TERMINAL')?.state.recruitmentSnapshot)
        .toEqual(recruitmentSnapshotFor(terminalUnits, terminalBuildings));
      expect(exported.validation.exportSizeBytes).toBeGreaterThan(0);
      const serializedExport = await result!.blob.text();
      expect(new TextEncoder().encode(serializedExport).byteLength).toBe(exported.validation.exportSizeBytes);
      expect({
        gameplaySchemaVersion: 3,
        mode: exported.meta.mode,
        turns: exported.meta.gameplayTurns,
        terminalOutcome: exported.meta.checkpoint.runOutcome,
        sizeBytes: exported.validation.exportSizeBytes,
        gameplayEventCount: exported.meta.gameplayEventCount,
        gameplayEventBytes: exported.validation.recordingStorage.gameplayEventBytes,
        gameplaySegmentAndBoundaryBytes: exported.validation.recordingStorage.gameplaySegmentAndBoundaryBytes,
        averageEventBytes: exported.validation.recordingStorage.averageEventBytes,
        recordingRuntimeMeasuredByExport: exported.validation.recordingStorage.runtimeOverheadMeasured,
      }).toEqual(integrationSample.export);
      expect(integrationSample.validation.historicalFixtures).toMatchObject({
        originalSchema1TraceTested: true,
        originalVersion29SaveTested: true,
        providedEvidenceCountsVerified: true,
      });
      const alternateExports = await Promise.all(
        (['noTerms', 'flaggedOnly'] as const).map((mode) => buildTraceExport(slotId, mode)),
      );
      const alternateJson = await Promise.all(alternateExports.map(async (alternate) =>
        JSON.parse(await alternate!.blob.text()) as {
          gameplay: { events: unknown[] };
          validation: { actions: unknown; partialExport: { aiRowsFiltered: boolean; gameplayLedgerRetained: boolean } };
        },
      ));
      expect(alternateJson.map((entry) => entry.gameplay.events)).toEqual([exported.gameplay.events, exported.gameplay.events]);
      expect(alternateJson.map((entry) => entry.validation.actions)).toEqual([exported.validation.actions, exported.validation.actions]);
      expect(alternateJson.map((entry) => entry.validation.partialExport)).toEqual([
        { mode: 'noTerms', aiRowsFiltered: false, gameplayLedgerRetained: true },
        { mode: 'flaggedOnly', aiRowsFiltered: true, gameplayLedgerRetained: true },
      ]);
  });
});
