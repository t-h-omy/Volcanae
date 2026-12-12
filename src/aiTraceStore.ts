import { create } from 'zustand';
import { AI_TRACE, MAP, SAVE } from './gameConfig';
import { getSlotMeta, idbAvailable, openSaveDb } from './saveSystem';
import {
  createEmptyTraceMeta,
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

function estimateChunkBytes(chunk: AiTraceChunk): number {
  try {
    return JSON.stringify(chunk).length;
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
    gameplayEventCount: meta.gameplayEventCount ?? 0,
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
    gameplayEventCount: meta.gameplayEventCount ?? 0,
  };
}

function rebuildMeta(slotId: string, priorMeta: AiTraceMeta | null, chunks: AiTraceChunk[]): AiTraceMeta | null {
  if (chunks.length === 0) return null;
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
}): Promise<void> {
  const commitId = args.commitId ?? crypto.randomUUID();
  return serializedGameplayWrite(args.slotId, async () => {
    if (!idbAvailable()) return;
    try {
      const db = await openSaveDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
        const store = tx.objectStore(SAVE.STORE_TRACE);
        const metaKey = getTraceMetaKey(args.slotId);
        const segmentKey = `${args.slotId}:gameplay:${String(args.turn).padStart(6, '0')}`;
        const metaReq = store.get(metaKey);
        const segmentReq = store.get(segmentKey);
        let nextMeta: AiTraceMeta | null = null;
        metaReq.onsuccess = () => {
          const meta = normalizeMeta(
            args.slotId,
            (metaReq.result as AiTraceMeta | undefined) ?? createEmptyTraceMeta(args.slotId),
          );
          nextMeta = cloneMeta(meta);
        };
        segmentReq.onsuccess = () => {
          if (!nextMeta) return;
          const segment = (segmentReq.result as GameplayTraceSegment | undefined) ?? {
            key: segmentKey,
            slotId: args.slotId,
            runId: nextMeta.runId,
            turn: args.turn,
            schemaVersion: 1,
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
          const sequence = nextMeta.gameplayLastEventSequence + 1;
          const safePayload = JSON.parse(JSON.stringify(args.payload)) as Record<string, unknown>;
          const event: GameplayTraceEvent = {
            id: `${segment.runId}:${args.turn}:${sequence}`,
            commitId,
            sequence,
            phase: args.phase,
            kind: args.kind,
            payload: safePayload,
          };
          const priorBytes = JSON.stringify(segment).length;
          segment.events.push(event);
          segment.commitIds.push(commitId);
          if (args.boundary) {
            const boundary = cloneBoundary(args.boundary);
            if (!segment.boundaries.some((entry) => entry.stateToken === boundary.stateToken)) {
              segment.boundaries.push(boundary);
            }
          }
          segment.coverage[args.phase.toLowerCase() as 'player' | 'enemy' | 'transition'] =
            args.coverage ?? 'partial';
          segment.gameVersion = __APP_VERSION__;
          segment.schemaVersion = 1;
          nextMeta.gameplayLastEventSequence = sequence;
          nextMeta.gameplayEventCount += 1;
          nextMeta.gameplayByteEstimate += JSON.stringify(segment).length - priorBytes;
          store.put(segment);
          store.put(nextMeta);
        };
        metaReq.onerror = () => reject(metaReq.error);
        segmentReq.onerror = () => reject(segmentReq.error);
        tx.oncomplete = () => {
          if (nextMeta) {
            metaCache.set(args.slotId, cloneMeta(nextMeta));
            setStatus('OK');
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

export async function appendChunk(slotId: string, chunk: AiTraceChunk): Promise<void> {
  if (!idbAvailable()) return;
  try {
    const cachedMeta = metaCache.get(slotId);
    const existingMeta = cachedMeta ?? await loadMetaRecord(slotId);
    if (existingMeta?.capped || existingMeta?.rowCount === AI_TRACE.MAX_ROWS) {
      metaCache.set(slotId, cloneMeta(existingMeta));
      setStatus('CAPPED');
      return;
    }
    if ((existingMeta?.rowCount ?? 0) + chunk.rows.length > AI_TRACE.MAX_ROWS) {
      const cappedMeta = existingMeta ? { ...cloneMeta(existingMeta), capped: true } : null;
      if (cappedMeta) {
        metaCache.set(slotId, cappedMeta);
      }
      setStatus('CAPPED');
      return;
    }

    const slotMeta = await getSlotMeta(slotId);
    const db = await openSaveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SAVE.STORE_TRACE, 'readwrite');
      const store = tx.objectStore(SAVE.STORE_TRACE);
      const getReq = store.get(getTraceMetaKey(slotId));
      getReq.onsuccess = () => {
        const base = normalizeMeta(
          slotId,
          (existingMeta ?? (getReq.result as AiTraceMeta | undefined) ?? createEmptyTraceMeta(slotId)),
        );
        base.difficulty = base.difficulty || slotMeta?.difficulty || '';
        base.gridWidth = base.gridWidth || MAP.GRID_WIDTH;
        base.gridHeight = base.gridHeight || MAP.GRID_HEIGHT;
        base.schemaVersion = AI_TRACE.SCHEMA_VERSION;
        base.gameVersion = __APP_VERSION__;
        base.slotName = base.slotName || slotMeta?.name || '';
        const nextMeta = applyChunkToMeta(base, chunk);
        store.put(chunk);
        store.put(nextMeta);
          tx.oncomplete = () => {
            metaCache.set(slotId, cloneMeta(nextMeta));
            setStatus(nextMeta.capped ? 'CAPPED' : 'OK');
            resolve();
          };
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
      };
      getReq.onerror = () => reject(getReq.error);
    });
  } catch {
    setStatus('STOPPED_QUOTA');
  }
}

export async function readRun(slotId: string): Promise<{
  meta: AiTraceMeta | null;
  chunks: AiTraceChunk[];
  gameplaySegments: GameplayTraceSegment[];
}> {
  if (!idbAvailable()) return { meta: null, chunks: [], gameplaySegments: [] };
  try {
    const db = await openSaveDb();
    return await new Promise<{ meta: AiTraceMeta | null; chunks: AiTraceChunk[] }>((resolve, reject) => {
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
          meta.gameplayByteEstimate = gameplaySegments.reduce((sum, segment) => sum + JSON.stringify(segment).length, 0);
        }
        if (meta) {
          metaCache.set(slotId, cloneMeta(meta));
          setStatus(meta.capped ? 'CAPPED' : 'OK');
        } else {
          metaCache.delete(slotId);
          setStatus('OK');
        }
        resolve({ meta, chunks, gameplaySegments });
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return { meta: null, chunks: [], gameplaySegments: [] };
  }
}

export async function readMeta(slotId: string): Promise<AiTraceMeta | null> {
  const { meta } = await readRun(slotId);
  if (meta) {
    metaCache.set(slotId, cloneMeta(meta));
    setStatus(meta.capped ? 'CAPPED' : 'OK');
  } else {
    metaCache.delete(slotId);
    setStatus('OK');
  }
  return meta;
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

export async function deleteTurnsAfter(slotId: string, turn: number): Promise<void> {
  if (!idbAvailable()) return;
  try {
    const { meta, chunks } = await readRun(slotId);
    if (!meta && chunks.length === 0) return;
    const keptChunks = chunks.filter((chunk) => chunk.turn <= turn);
    const rebuiltMeta = rebuildMeta(slotId, meta, keptChunks);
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
          const turnText = key.slice(slotId.length + 1);
          if (parseInt(turnText, 10) > turn) {
            store.delete(cursor.primaryKey);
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
      setStatus(rebuiltMeta.capped ? 'CAPPED' : 'OK');
    } else {
      metaCache.delete(slotId);
      setStatus('OK');
    }
  } catch {
    // ignore
  }
}
