import { create } from 'zustand';
import { AI_TRACE, MAP, SAVE } from './gameConfig';
import { getSlotCheckpoint, getSlotMeta, idbAvailable, openSaveDb } from './saveSystem';
import {
  createEmptyTraceMeta,
  GAMEPLAY_TRACE_SCHEMA_VERSION,
  getTraceMetaKey,
  type AiTraceChunk,
  type AiTraceMeta,
  type AiTraceIndexSeed,
  type AiTraceUnitIdentity,
  type AiUnitRow,
  type GameplayBoundarySnapshot,
  type GameplayCoverage,
  type GameplayTraceEvent,
  type GameplayTracePhase,
  type GameplayTraceSegment,
} from './aiTrace';

export type AiTraceStatus = 'OK' | 'STOPPED_QUOTA' | 'CAPPED';

interface AiTraceStatusState {
  status: AiTraceStatus;
}

export const useAiTraceStatusStore = create<AiTraceStatusState>()(() => ({
  status: 'OK',
}));

const metaCache = new Map<string, AiTraceMeta>();
const gameplayWriteQueues = new Map<string, Promise<void>>();

function setStatus(status: AiTraceStatus): void {
  useAiTraceStatusStore.setState({ status });
}

function setStatusFromMeta(meta: AiTraceMeta, successfulWrite = false): void {
  if (!successfulWrite && getTraceStatus() === 'STOPPED_QUOTA') return;
  setStatus(meta.capped || meta.gameplayCapped ? 'CAPPED' : 'OK');
}

function estimateChunkBytes(chunk: AiTraceChunk): number {
  try {
    return new TextEncoder().encode(JSON.stringify(chunk)).byteLength;
  } catch {
    return 0;
  }
}

function estimateSerializedBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

function cloneMeta(meta: AiTraceMeta): AiTraceMeta {
  return {
    ...meta,
    unitIds: { ...meta.unitIds },
    buildingIds: { ...meta.buildingIds },
    buildingTypes: { ...meta.buildingTypes },
    knownUnitRows: Object.fromEntries(
      Object.entries(meta.knownUnitRows ?? {}).map(([index, row]) => [index, [...row] as AiUnitRow]),
    ),
    unitRegistry: Object.fromEntries(
      Object.entries(meta.unitRegistry ?? {}).map(([id, identity]) => [
        id,
        { ...identity, spawnPosition: identity.spawnPosition ? [...identity.spawnPosition] : null },
      ]),
    ),
    gameplayLastEventSequence: meta.gameplayLastEventSequence ?? 0,
    gameplayByteEstimate: meta.gameplayByteEstimate ?? 0,
    gameplayEventByteEstimate: meta.gameplayEventByteEstimate ?? 0,
    gameplayCapBytes: meta.gameplayCapBytes ?? AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES,
    gameplayCapped: meta.gameplayCapped ?? false,
    gameplayEventCount: meta.gameplayEventCount ?? 0,
    firstGameplayTurn: meta.firstGameplayTurn ?? -1,
    lastGameplayTurn: meta.lastGameplayTurn ?? -1,
    gameplayRewindHistory: (meta.gameplayRewindHistory ?? []).map((entry) => ({ ...entry })),
  };
}

function mergeUnitRows(previous: AiUnitRow | undefined, incoming: AiUnitRow): AiUnitRow {
  if (!previous) return [...incoming] as AiUnitRow;
  const merged = [...previous] as AiUnitRow;
  if (!merged[2] && incoming[2]) merged[2] = incoming[2];
  if (merged[3] < 0 && incoming[3] >= 0) merged[3] = incoming[3];
  if (merged[4] === null && incoming[4] !== null) merged[4] = incoming[4];
  if (merged[5] < 0 && incoming[5] >= 0) merged[5] = incoming[5];
  if (merged[6] < 0 && incoming[6] >= 0) merged[6] = incoming[6];
  if (merged[7] < 0 && incoming[7] >= 0) {
    merged[7] = incoming[7];
    merged[8] = incoming[8];
  } else if (merged[7] >= 0 && !merged[8] && incoming[8]) {
    merged[8] = incoming[8];
  }
  merged[9] = Math.max(merged[9], incoming[9]);
  return merged;
}

function mergeUnitIdentity(
  previous: AiTraceUnitIdentity | undefined,
  incoming: AiTraceUnitIdentity,
): AiTraceUnitIdentity {
  if (!previous) {
    return { ...incoming, spawnPosition: incoming.spawnPosition ? [...incoming.spawnPosition] : null };
  }
  return {
    ...previous,
    type: previous.type ?? incoming.type,
    faction: previous.faction ?? incoming.faction,
    spawnTurn: previous.spawnTurn ?? incoming.spawnTurn,
    spawnBuildingId: previous.spawnBuildingId ?? incoming.spawnBuildingId,
    spawnBuildingKnown: previous.spawnBuildingKnown || incoming.spawnBuildingKnown,
    spawnPosition: previous.spawnPosition ?? (incoming.spawnPosition ? [...incoming.spawnPosition] : null),
    exitTurn: previous.exitTurn ?? incoming.exitTurn,
    exitCause: previous.exitCause ?? incoming.exitCause,
    exitKind: previous.exitKind ?? incoming.exitKind,
    exitType: previous.exitType ?? incoming.exitType,
    exitFaction: previous.exitFaction ?? incoming.exitFaction,
    maxLevel: Math.max(previous.maxLevel, incoming.maxLevel),
  };
}

function legacyIdentityFromRow(row: AiUnitRow): AiTraceUnitIdentity {
  return {
    uIdx: row[0],
    id: row[1],
    type: row[2] || null,
    faction: null,
    firstObservedTurn: row[3],
    spawnTurn: null,
    spawnBuildingId: row[4],
    spawnBuildingKnown: row[4] !== null,
    spawnPosition: null,
    exitTurn: row[7] >= 0 ? row[7] : null,
    exitCause: row[8] || null,
    exitKind: row[7] >= 0 ? (row[8] === 'DESPAWN' ? 'despawn' : 'death') : null,
    exitType: null,
    exitFaction: null,
    maxLevel: row[9],
  };
}

function applyChunkToMeta(base: AiTraceMeta, chunk: AiTraceChunk): AiTraceMeta {
  const next = cloneMeta(base);
  next.firstTurn = next.firstTurn === -1 ? chunk.turn : Math.min(next.firstTurn, chunk.turn);
  next.lastTurn = Math.max(next.lastTurn, chunk.turn);
  next.rowCount += chunk.rows.length;
  next.byteEstimate += estimateChunkBytes(chunk);

  for (const row of chunk.units) {
    next.unitIds[row[1]] = row[0];
    next.knownUnitRows[String(row[0])] = mergeUnitRows(next.knownUnitRows[String(row[0])], row);
    next.unitRegistry[row[1]] = mergeUnitIdentity(
      next.unitRegistry[row[1]],
      legacyIdentityFromRow(row),
    );
    if (row[0] >= next.nextUnitIndex) {
      next.nextUnitIndex = row[0] + 1;
    }
  }

  for (const identity of chunk.unitRegistry ?? []) {
    next.unitRegistry[identity.id] = mergeUnitIdentity(next.unitRegistry[identity.id], identity);
    next.unitIds[identity.id] = identity.uIdx;
    if (identity.uIdx >= next.nextUnitIndex) next.nextUnitIndex = identity.uIdx + 1;
  }

  for (const [index, id, type] of chunk.buildings) {
    next.buildingIds[id] = index;
    next.buildingTypes[id] = type;
    if (index >= next.nextBuildingIndex) {
      next.nextBuildingIndex = index + 1;
    }
  }

  next.capped = next.rowCount >= AI_TRACE.MAX_ROWS;
  return next;
}

function normalizeMeta(slotId: string, meta: AiTraceMeta): AiTraceMeta {
  return {
    ...cloneMeta(meta),
    key: getTraceMetaKey(slotId),
    slotId,
    sealed: meta.sealed ?? false,
    outcome: meta.outcome ?? null,
    endTurn: meta.endTurn ?? -1,
    sealedAt: meta.sealedAt ?? 0,
    slotName: meta.slotName ?? '',
    knownUnitRows: meta.knownUnitRows ?? {},
    unitRegistry: meta.unitRegistry ?? {},
    gameplayLastEventSequence: meta.gameplayLastEventSequence ?? 0,
    gameplayByteEstimate: meta.gameplayByteEstimate ?? 0,
    gameplayEventByteEstimate: meta.gameplayEventByteEstimate ?? 0,
    gameplayCapBytes: meta.gameplayCapBytes ?? AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES,
    gameplayCapped: meta.gameplayCapped ?? false,
    gameplayEventCount: meta.gameplayEventCount ?? 0,
    firstGameplayTurn: meta.firstGameplayTurn ?? -1,
    lastGameplayTurn: meta.lastGameplayTurn ?? -1,
    gameplayRewindHistory: (meta.gameplayRewindHistory ?? []).map((entry) => ({ ...entry })),
  };
}

function rebuildMeta(slotId: string, priorMeta: AiTraceMeta | null, chunks: AiTraceChunk[]): AiTraceMeta | null {
  if (chunks.length === 0 && !priorMeta) return null;
  const base = priorMeta ? cloneMeta(priorMeta) : createEmptyTraceMeta(slotId);
  base.slotId = slotId;
  base.key = getTraceMetaKey(slotId);
  base.rowCount = 0;
  base.byteEstimate = 0;
  base.firstTurn = -1;
  base.lastTurn = -1;
  base.capped = false;
  base.nextUnitIndex = 0;
  base.nextBuildingIndex = 0;
  base.unitIds = {};
  base.knownUnitRows = {};
  base.unitRegistry = {};
  base.buildingIds = {};
  base.buildingTypes = {};

  for (const chunk of chunks) {
    const merged = applyChunkToMeta(base, chunk);
    base.firstTurn = merged.firstTurn;
    base.lastTurn = merged.lastTurn;
    base.rowCount = merged.rowCount;
    base.byteEstimate = merged.byteEstimate;
    base.capped = merged.capped;
    base.nextUnitIndex = merged.nextUnitIndex;
    base.nextBuildingIndex = merged.nextBuildingIndex;
    base.unitIds = merged.unitIds;
    base.knownUnitRows = merged.knownUnitRows;
    base.unitRegistry = merged.unitRegistry;
    base.buildingIds = merged.buildingIds;
    base.buildingTypes = merged.buildingTypes;
  }

  return base;
}

async function loadMetaRecord(slotId: string): Promise<AiTraceMeta | null> {
  if (!idbAvailable()) return null;
  try {
    const db = await openSaveDb();
    return await new Promise<AiTraceMeta | null>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readonly');
      const req = tx.objectStore(SAVE.STORE_TRACE).get(getTraceMetaKey(slotId));
      req.onsuccess = () => {
        const meta = (req.result as AiTraceMeta | undefined) ?? null;
        resolve(meta ? normalizeMeta(slotId, meta) : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export function getTraceStatus(): AiTraceStatus {
  return useAiTraceStatusStore.getState().status;
}

export function getTraceIndexSeed(slotId: string): (AiTraceIndexSeed & { buildingTypes: Record<string, string> }) | null {
  const meta = metaCache.get(slotId);
  if (!meta) return null;
  return {
    nextUnitIndex: meta.nextUnitIndex,
    nextBuildingIndex: meta.nextBuildingIndex,
    unitIds: { ...meta.unitIds },
    buildingIds: { ...meta.buildingIds },
    knownUnitRows: Object.fromEntries(
      Object.entries(meta.knownUnitRows ?? {}).map(([index, row]) => [index, [...row] as AiUnitRow]),
    ),
    unitRegistry: Object.fromEntries(
      Object.entries(meta.unitRegistry ?? {}).map(([id, identity]) => [
        id,
        { ...identity, spawnPosition: identity.spawnPosition ? [...identity.spawnPosition] : null },
      ]),
    ),
    buildingTypes: { ...meta.buildingTypes },
  };
}

function cloneBoundary(boundary: GameplayBoundarySnapshot): GameplayBoundarySnapshot {
  return JSON.parse(JSON.stringify(boundary)) as GameplayBoundarySnapshot;
}

function serializedGameplayWrite<T>(slotId: string, write: () => Promise<T>): Promise<T> {
  const previous = gameplayWriteQueues.get(slotId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(write);
  gameplayWriteQueues.set(slotId, next.then(() => undefined, () => undefined));
  return next;
}

export function recordGameplayCommit(args: {
  slotId: string;
  turn: number;
  phase: GameplayTracePhase;
  kind: string;
  payload: Record<string, unknown>;
  boundary?: GameplayBoundarySnapshot;
  commitId?: string;
  coverage?: GameplayCoverage;
  enabled?: boolean;
  coverageReason?: string;
  completePhases?: GameplayTracePhase[];
}): Promise<void> {
  const commitId = args.commitId ?? crypto.randomUUID();
  let safePayload: Record<string, unknown>;
  let safeBoundary: GameplayBoundarySnapshot | undefined;
  try {
    safePayload = JSON.parse(JSON.stringify(args.payload)) as Record<string, unknown>;
    safeBoundary = args.boundary ? cloneBoundary(args.boundary) : undefined;
  } catch {
    setStatus('STOPPED_QUOTA');
    return Promise.resolve();
  }
  const safeArgs = { ...args, payload: safePayload, boundary: safeBoundary, commitId };
  return serializedGameplayWrite(safeArgs.slotId, async () => {
    if (!idbAvailable()) {
      setStatus('STOPPED_QUOTA');
      return;
    }
    try {
      const savedCheckpoint = await getSlotCheckpoint(safeArgs.slotId);
      const db = await openSaveDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
        const store = tx.objectStore(SAVE.STORE_TRACE);
        const metaKey = getTraceMetaKey(safeArgs.slotId);
        const segmentKey = `${safeArgs.slotId}:gameplay:${String(safeArgs.turn).padStart(6, '0')}`;
        const metaReq = store.get(metaKey);
        const segmentReq = store.get(segmentKey);
        let nextMeta: AiTraceMeta | null = null;
        let priorSegment: GameplayTraceSegment | undefined;
        let metaReady = false;
        let segmentReady = false;
        let wrote = false;
        const commit = () => {
          if (!metaReady || !segmentReady || !nextMeta || wrote) return;
          wrote = true;
          const meta = nextMeta;
          if (savedCheckpoint?.runId && meta.firstTurn < 0 && meta.rowCount === 0 && meta.gameplayEventCount === 0) {
            meta.runId = savedCheckpoint.runId;
          }
          const segment = priorSegment ?? {
            key: segmentKey,
            slotId: safeArgs.slotId,
            runId: meta.runId,
            turn: safeArgs.turn,
            schemaVersion: GAMEPLAY_TRACE_SCHEMA_VERSION,
            gameVersion: __APP_VERSION__,
            events: [],
            boundaries: [],
            commitIds: [],
            coverage: {
              enabled: true,
              player: 'missing' as const,
              enemy: 'missing' as const,
              transition: 'missing' as const,
              reasons: [],
            },
          };
          if (segment.commitIds.includes(commitId)) return;
          const sequence = meta.gameplayLastEventSequence + 1;
          const event: GameplayTraceEvent = {
            id: `${segment.runId}:${safeArgs.turn}:${sequence}`,
            commitId,
            sequence,
            phase: safeArgs.phase,
            kind: safeArgs.kind,
            gameVersion: __APP_VERSION__,
            payload: safePayload,
          };
          const priorBytes = estimateSerializedBytes(segment);
          const eventBytes = estimateSerializedBytes(event);
          if (meta.gameplayCapped || meta.gameplayEventByteEstimate + eventBytes > AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES) {
            const phaseCoverage = safeArgs.phase.toLowerCase() as 'player' | 'enemy' | 'transition';
            const coverageChanged = segment.coverage[phaseCoverage] !== 'capped';
            segment.coverage[phaseCoverage] = 'capped';
            const capReason = `Detailed gameplay events reached the ${AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES}-byte per-run cap.`;
            if (!segment.coverage.reasons.includes(capReason)) segment.coverage.reasons.push(capReason);
            if (safeArgs.boundary) {
              const boundary = cloneBoundary({
                ...safeArgs.boundary,
                lastCommittedEventSequence: meta.gameplayLastEventSequence,
              });
              if (!segment.boundaries.some((entry) => entry.stateToken === boundary.stateToken)) {
                segment.boundaries.push(boundary);
              }
            }
            if (coverageChanged || safeArgs.boundary) {
              segment.gameVersion ||= __APP_VERSION__;
              store.put(segment);
              meta.gameplayByteEstimate += estimateSerializedBytes(segment) - priorBytes;
              meta.gameplayCapped = true;
              meta.gameplayCapBytes = AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES;
              store.put(meta);
            }
            return;
          }
          segment.events.push(event);
          segment.commitIds.push(commitId);
          if (safeArgs.boundary) {
            const boundary = cloneBoundary({
              ...safeArgs.boundary,
              lastCommittedEventSequence: sequence,
            });
            if (!segment.boundaries.some((entry) => entry.stateToken === boundary.stateToken)) {
              segment.boundaries.push(boundary);
            }
          }
          segment.coverage[safeArgs.phase.toLowerCase() as 'player' | 'enemy' | 'transition'] =
            safeArgs.coverage ?? 'partial';
          if (safeArgs.enabled !== undefined) segment.coverage.enabled = safeArgs.enabled;
          if (safeArgs.coverageReason && !segment.coverage.reasons.includes(safeArgs.coverageReason)) {
            segment.coverage.reasons.push(safeArgs.coverageReason);
          }
          if (segment.coverage.enabled) {
            for (const phase of safeArgs.completePhases ?? []) {
              const phaseKey = phase.toLowerCase() as 'player' | 'enemy' | 'transition';
              segment.coverage[phaseKey] = segment.coverage.reasons.length === 0 ? 'complete' : 'partial';
            }
          }
          segment.gameVersion ||= __APP_VERSION__;
          segment.schemaVersion = GAMEPLAY_TRACE_SCHEMA_VERSION;
          meta.gameplayLastEventSequence = sequence;
          meta.gameplayEventCount += 1;
          meta.gameplayEventByteEstimate += eventBytes;
          meta.gameplayByteEstimate += estimateSerializedBytes(segment) - priorBytes;
          meta.firstGameplayTurn = meta.firstGameplayTurn < 0
            ? safeArgs.turn
            : Math.min(meta.firstGameplayTurn, safeArgs.turn);
          meta.lastGameplayTurn = Math.max(meta.lastGameplayTurn, safeArgs.turn);
          store.put(segment);
          store.put(meta);
        };
        metaReq.onsuccess = () => {
          const meta = normalizeMeta(
            safeArgs.slotId,
            (metaReq.result as AiTraceMeta | undefined) ?? createEmptyTraceMeta(safeArgs.slotId),
          );
          nextMeta = cloneMeta(meta);
          metaReady = true;
          commit();
        };
        segmentReq.onsuccess = () => {
          priorSegment = segmentReq.result as GameplayTraceSegment | undefined;
          segmentReady = true;
          commit();
        };
        metaReq.onerror = () => reject(metaReq.error);
        segmentReq.onerror = () => reject(segmentReq.error);
        tx.oncomplete = () => {
          if (nextMeta) {
            metaCache.set(safeArgs.slotId, cloneMeta(nextMeta));
            setStatusFromMeta(nextMeta, true);
          }
          resolve();
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      setStatus('STOPPED_QUOTA');
    }
  });
}

async function appendChunkNow(slotId: string, chunk: AiTraceChunk): Promise<void> {
  if (!idbAvailable()) {
    setStatus('STOPPED_QUOTA');
    return;
  }
  try {
    const cachedMeta = metaCache.get(slotId);
    const existingMeta = cachedMeta ?? await loadMetaRecord(slotId);
    const slotMeta = await getSlotMeta(slotId);
    const savedCheckpoint = await getSlotCheckpoint(slotId);
    const db = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const getReq = store.get(getTraceMetaKey(slotId));
      const previousChunkReq = store.get(chunk.key);
      let rawMeta: AiTraceMeta | undefined;
      let previousChunk: AiTraceChunk | undefined;
      let metaReady = false;
      let chunkReady = false;
      let completed = false;
      let savedMeta: AiTraceMeta | null = null;
      tx.oncomplete = () => {
        if (savedMeta) {
          metaCache.set(slotId, cloneMeta(savedMeta));
          setStatusFromMeta(savedMeta, true);
        }
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      const commit = () => {
        if (!metaReady || !chunkReady || completed) return;
        completed = true;
        const base = normalizeMeta(
          slotId,
          (existingMeta ?? rawMeta) ?? createEmptyTraceMeta(slotId),
        );
        if (savedCheckpoint?.runId && base.firstTurn < 0 && base.rowCount === 0 && base.gameplayEventCount === 0) {
          base.runId = savedCheckpoint.runId;
        }
        if (base.firstTurn < 0 && base.rowCount === 0 && !rawMeta?.gameVersion) {
          base.gameVersion = chunk.gameVersion ?? __APP_VERSION__;
          base.recordingGameVersion = chunk.gameVersion ?? __APP_VERSION__;
        }
        if (previousChunk) {
          base.rowCount = Math.max(0, base.rowCount - previousChunk.rows.length);
          base.byteEstimate = Math.max(0, base.byteEstimate - estimateChunkBytes(previousChunk));
          base.capped = base.rowCount >= AI_TRACE.MAX_ROWS;
        }
        if (base.rowCount + chunk.rows.length > AI_TRACE.MAX_ROWS) {
          base.capped = true;
          store.put(base);
          savedMeta = base;
          return;
        }
        base.difficulty = base.difficulty || slotMeta?.difficulty || '';
        base.gridWidth = base.gridWidth || MAP.GRID_WIDTH;
        base.gridHeight = base.gridHeight || MAP.GRID_HEIGHT;
        base.schemaVersion = AI_TRACE.SCHEMA_VERSION;
        const recordedChunk = {
          ...chunk,
          gameVersion: chunk.gameVersion ?? base.gameVersion,
        };
        base.slotName = base.slotName || slotMeta?.name || '';
        const nextMeta = applyChunkToMeta(base, recordedChunk);
        store.put(recordedChunk);
        store.put(nextMeta);
        savedMeta = nextMeta;
      };
      getReq.onsuccess = () => {
        rawMeta = getReq.result as AiTraceMeta | undefined;
        metaReady = true;
        commit();
      };
      previousChunkReq.onsuccess = () => {
        previousChunk = previousChunkReq.result as AiTraceChunk | undefined;
        chunkReady = true;
        commit();
      };
      getReq.onerror = () => reject(getReq.error);
      previousChunkReq.onerror = () => reject(previousChunkReq.error);
    });
  } catch {
    setStatus('STOPPED_QUOTA');
  }
}

export function appendChunk(slotId: string, chunk: AiTraceChunk): Promise<void> {
  return serializedGameplayWrite(slotId, () => appendChunkNow(slotId, chunk));
}

export async function flushTraceWrites(slotId: string): Promise<void> {
  await gameplayWriteQueues.get(slotId);
}

export async function readRun(slotId: string): Promise<{
  meta: AiTraceMeta | null;
  chunks: AiTraceChunk[];
  gameplaySegments: GameplayTraceSegment[];
}> {
  await flushTraceWrites(slotId);
  if (!idbAvailable()) {
    setStatus('STOPPED_QUOTA');
    return { meta: null, chunks: [], gameplaySegments: [] };
  }
  try {
    const db = await openSaveDb();
    return await new Promise<{
      meta: AiTraceMeta | null;
      chunks: AiTraceChunk[];
      gameplaySegments: GameplayTraceSegment[];
    }>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readonly');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const range = IDBKeyRange.bound(`${slotId}:`, `${slotId}:\uffff`);
      const chunks: AiTraceChunk[] = [];
      const gameplaySegments: GameplayTraceSegment[] = [];
      let meta: AiTraceMeta | null = null;
      const req = store.openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (cursor.key === getTraceMetaKey(slotId)) {
          meta = normalizeMeta(slotId, (cursor.value as AiTraceMeta) ?? createEmptyTraceMeta(slotId));
        } else if (String(cursor.key).startsWith(`${slotId}:gameplay:`)) {
          gameplaySegments.push(cursor.value as GameplayTraceSegment);
        } else {
          chunks.push(cursor.value as AiTraceChunk);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => {
        chunks.sort((a, b) => a.turn - b.turn);
        gameplaySegments.sort((a, b) => a.turn - b.turn);
        const rebuilt = rebuildMeta(slotId, meta, chunks);
        if (rebuilt) meta = rebuilt;
        if (meta) {
          meta.gameplayLastEventSequence = gameplaySegments.reduce(
            (max, segment) => segment.events.reduce((innerMax, event) => Math.max(innerMax, event.sequence), max),
            0,
          );
          meta.gameplayEventCount = gameplaySegments.reduce((sum, segment) => sum + segment.events.length, 0);
          meta.gameplayByteEstimate = gameplaySegments.reduce((sum, segment) => sum + estimateSerializedBytes(segment), 0);
          meta.gameplayEventByteEstimate = gameplaySegments.reduce(
            (sum, segment) => segment.events.reduce((innerSum, event) => innerSum + estimateSerializedBytes(event), sum),
            0,
          );
          meta.gameplayCapped = gameplaySegments.some((segment) =>
            Object.values(segment.coverage).some((coverage) => coverage === 'capped'),
          );
          meta.gameplayCapBytes = AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES;
          meta.firstGameplayTurn = gameplaySegments.length > 0 ? gameplaySegments[0].turn : -1;
          meta.lastGameplayTurn = gameplaySegments.length > 0 ? gameplaySegments[gameplaySegments.length - 1].turn : -1;
        }
        if (meta) {
          metaCache.set(slotId, cloneMeta(meta));
          setStatusFromMeta(meta);
        } else {
          metaCache.delete(slotId);
          if (getTraceStatus() !== 'STOPPED_QUOTA') setStatus('OK');
        }
        resolve({ meta, chunks, gameplaySegments });
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    setStatus('STOPPED_QUOTA');
    return { meta: null, chunks: [], gameplaySegments: [] };
  }
}

export async function readMeta(slotId: string): Promise<AiTraceMeta | null> {
  const { meta } = await readRun(slotId);
  if (meta) {
    metaCache.set(slotId, cloneMeta(meta));
    setStatusFromMeta(meta);
  } else {
    metaCache.delete(slotId);
    if (getTraceStatus() !== 'STOPPED_QUOTA') setStatus('OK');
  }
  return meta;
}

export async function getTraceCheckpoint(slotId: string): Promise<{
  runId: string;
  checkpointId: string;
  turn: number;
  phase: string;
  lastCommittedEventSequence: number | null;
  complete: boolean;
  terminalCause: string | null;
  runCompleted: boolean;
  runOutcome: 'VICTORY' | 'DEFEAT' | null;
  includesPlayerPhase: boolean;
  pendingTransition: boolean;
  verified: boolean;
} | null> {
  const { meta, gameplaySegments } = await readRun(slotId);
  if (!meta || gameplaySegments.length === 0) return null;
  const latest = gameplaySegments[gameplaySegments.length - 1];
  const boundary = latest.boundaries[latest.boundaries.length - 1];
  if (!boundary) return null;
  return {
    runId: meta.runId,
    checkpointId: boundary.stateToken,
    turn: boundary.turn,
    phase: boundary.gamePhase,
    lastCommittedEventSequence: boundary.lastCommittedEventSequence ?? null,
    complete: !boundary.pendingTransition,
    terminalCause: boundary.terminalCause,
    runCompleted: boundary.runCompleted ??
      (boundary.gamePhase === 'GAME_OVER' || boundary.gamePhase === 'VICTORY'),
    runOutcome: boundary.runOutcome ??
      (boundary.gamePhase === 'VICTORY'
        ? 'VICTORY'
        : boundary.gamePhase === 'GAME_OVER'
          ? 'DEFEAT'
          : null),
    includesPlayerPhase: boundary.includesPlayerPhase,
    pendingTransition: boundary.pendingTransition,
    verified: true,
  };
}

/** Marks a run's trace as sealed so deleteSlot leaves it alone. */
export async function sealRun(slotId: string, outcome: 'VICTORY' | 'DEFEAT', endTurn: number): Promise<void> {
  if (!idbAvailable()) return;
  const existingMeta = await readMeta(slotId);
  if (!existingMeta) return;
  try {
    const slotMeta = await getSlotMeta(slotId);
    const db = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const getReq = store.get(getTraceMetaKey(slotId));
      getReq.onsuccess = () => {
        const rawMeta = (getReq.result as AiTraceMeta | undefined) ?? existingMeta;
        const meta = normalizeMeta(slotId, rawMeta);
        if (!meta.sealed) {
          meta.sealed = true;
          meta.outcome = outcome;
          meta.endTurn = endTurn;
          meta.sealedAt = Date.now();
          meta.slotName = slotMeta?.name ?? meta.slotName;
        } else {
          meta.outcome = meta.outcome ?? outcome;
          meta.endTurn = meta.endTurn >= 0 ? meta.endTurn : endTurn;
          meta.slotName = meta.slotName || slotMeta?.name || '';
        }
        store.put(meta);
        metaCache.set(slotId, cloneMeta(meta));
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    await pruneSealedRuns();
  } catch {
    // ignore
  }
}

/** All sealed runs, newest first. */
export async function listSealedRuns(): Promise<AiTraceMeta[]> {
  if (!idbAvailable()) return [];
  try {
    const db = await openSaveDb();
    return await new Promise<AiTraceMeta[]>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readonly');
      const req = tx.objectStore(SAVE.STORE_TRACE).openCursor();
      const metas: AiTraceMeta[] = [];
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const key = String(cursor.primaryKey);
        if (key.endsWith(':meta')) {
          const slotId = key.slice(0, -':meta'.length);
          const meta = normalizeMeta(slotId, cursor.value as AiTraceMeta);
          if (meta.sealed) metas.push(meta);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => {
        metas.sort((a, b) => b.sealedAt - a.sealedAt || b.lastTurn - a.lastTurn);
        resolve(metas);
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return [];
  }
}

/** Drops the oldest sealed runs beyond AI_TRACE.MAX_ARCHIVED_RUNS. */
export async function pruneSealedRuns(): Promise<void> {
  const metas = await listSealedRuns();
  const extras = metas
    .slice(AI_TRACE.MAX_ARCHIVED_RUNS)
    .sort((a, b) => a.sealedAt - b.sealedAt || a.lastTurn - b.lastTurn);
  for (const meta of extras) {
    await deleteRun(meta.slotId);
  }
}

export async function deleteRun(slotId: string): Promise<void> {
  if (!idbAvailable()) return;
  try {
    const db = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const range = IDBKeyRange.bound(`${slotId}:`, `${slotId}:\uffff`);
      const req = store.openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    metaCache.delete(slotId);
    setStatus('OK');
  } catch {
    // ignore
  }
}

export async function deleteTurnsAfter(
  slotId: string,
  turn: number,
  checkpoint?: { checkpointId?: string | null; lastCommittedEventSequence: number | null },
): Promise<void> {
  if (!idbAvailable()) return;
  try {
    const { meta, chunks, gameplaySegments } = await readRun(slotId);
    if (!meta && chunks.length === 0 && gameplaySegments.length === 0) return;
    const keptChunks = chunks.filter((chunk) => chunk.turn <= turn);
    const rebuiltMeta = rebuildMeta(slotId, meta, keptChunks);
    const keptGameplay = gameplaySegments
      .filter((segment) => segment.turn <= turn)
      .map((segment) => {
        if (segment.turn !== turn || checkpoint?.lastCommittedEventSequence == null) return segment;
        const events = segment.events.filter((event) => event.sequence <= checkpoint.lastCommittedEventSequence!);
        const checkpointBoundaryIndex = checkpoint.checkpointId
          ? segment.boundaries.findIndex((boundary) => boundary.stateToken === checkpoint.checkpointId)
          : -1;
        const boundaries = segment.boundaries.filter((boundary, index) =>
          boundary.lastCommittedEventSequence < checkpoint.lastCommittedEventSequence! ||
          (
            boundary.lastCommittedEventSequence === checkpoint.lastCommittedEventSequence &&
            (checkpointBoundaryIndex < 0 || index <= checkpointBoundaryIndex)
          ),
        );
        const removedEvents = segment.events.filter((event) => event.sequence > checkpoint.lastCommittedEventSequence!);
        const coverage = { ...segment.coverage };
        for (const phase of ['PLAYER', 'ENEMY', 'TRANSITION'] as const) {
          if (!removedEvents.some((event) => event.phase === phase)) continue;
          const key = phase.toLowerCase() as 'player' | 'enemy' | 'transition';
          coverage[key] = events.some((event) => event.phase === phase) ? 'partial' : 'missing';
        }
        const retainedIds = new Set(events.map((event) => event.commitId));
        return {
          ...segment,
          events,
          commitIds: segment.commitIds.filter((id) => retainedIds.has(id)),
          boundaries,
          coverage,
        };
      })
      .filter((segment) => segment.events.length > 0 || segment.boundaries.length > 0);
    const removedAiChunks = chunks.length - keptChunks.length;
    const keptEventCount = keptGameplay.reduce((sum, segment) => sum + segment.events.length, 0);
    const keptBoundaryCount = keptGameplay.reduce((sum, segment) => sum + segment.boundaries.length, 0);
    const originalEventCount = gameplaySegments.reduce((sum, segment) => sum + segment.events.length, 0);
    const originalBoundaryCount = gameplaySegments.reduce((sum, segment) => sum + segment.boundaries.length, 0);
    const removedGameplayEvents = originalEventCount - keptEventCount;
    const removedBoundaries = originalBoundaryCount - keptBoundaryCount;
    const hadTerminalBoundary = gameplaySegments.some((segment) =>
      segment.boundaries.some((boundary) =>
        boundary.gamePhase === 'GAME_OVER' || boundary.gamePhase === 'VICTORY',
      ),
    );
    const keptTerminalBoundary = keptGameplay.some((segment) =>
      segment.boundaries.some((boundary) =>
        boundary.gamePhase === 'GAME_OVER' || boundary.gamePhase === 'VICTORY',
      ),
    );
    if (rebuiltMeta) {
      if (removedAiChunks > 0 || removedGameplayEvents > 0 || removedBoundaries > 0) {
        rebuiltMeta.gameplayRewindHistory = [
          ...(rebuiltMeta.gameplayRewindHistory ?? []),
          { turn, removedAiChunks, removedGameplayEvents, removedBoundaries },
        ].slice(-50);
      }
      rebuiltMeta.gameplayLastEventSequence = keptGameplay.reduce(
        (max, segment) => segment.events.reduce((innerMax, event) => Math.max(innerMax, event.sequence), max),
        0,
      );
      rebuiltMeta.gameplayEventCount = keptGameplay.reduce((sum, segment) => sum + segment.events.length, 0);
      rebuiltMeta.gameplayByteEstimate = keptGameplay.reduce((sum, segment) => sum + estimateSerializedBytes(segment), 0);
      rebuiltMeta.gameplayEventByteEstimate = keptGameplay.reduce(
        (sum, segment) => segment.events.reduce((innerSum, event) => innerSum + estimateSerializedBytes(event), sum),
        0,
      );
      rebuiltMeta.gameplayCapped = keptGameplay.some((segment) =>
        Object.values(segment.coverage).some((coverage) => coverage === 'capped'),
      );
      rebuiltMeta.gameplayCapBytes = AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES;
      rebuiltMeta.firstGameplayTurn = keptGameplay[0]?.turn ?? -1;
      rebuiltMeta.lastGameplayTurn = keptGameplay[keptGameplay.length - 1]?.turn ?? -1;
      if (rebuiltMeta.sealed && (rebuiltMeta.endTurn > turn || (hadTerminalBoundary && !keptTerminalBoundary))) {
        rebuiltMeta.sealed = false;
        rebuiltMeta.outcome = null;
        rebuiltMeta.endTurn = -1;
        rebuiltMeta.sealedAt = 0;
      }
    }
    const db = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const range = IDBKeyRange.bound(`${slotId}:`, `${slotId}:\uffff`);
      const req = store.openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          if (rebuiltMeta) {
            store.put(rebuiltMeta);
          }
          return;
        }
        const key = String(cursor.primaryKey);
        if (key === getTraceMetaKey(slotId)) {
          store.delete(cursor.primaryKey);
        } else {
          const gameplayPrefix = `${slotId}:gameplay:`;
          if (key.startsWith(gameplayPrefix)) {
            const segment = keptGameplay.find((entry) => entry.key === key);
            if (!segment) store.delete(cursor.primaryKey);
            else store.put(segment);
          } else {
            const turnText = key.slice(slotId.length + 1);
            if (parseInt(turnText, 10) > turn) store.delete(cursor.primaryKey);
          }
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    if (rebuiltMeta) {
      metaCache.set(slotId, cloneMeta(rebuiltMeta));
      setStatusFromMeta(rebuiltMeta);
    } else {
      metaCache.delete(slotId);
      setStatus('OK');
    }
  } catch {
    // ignore
  }
}
