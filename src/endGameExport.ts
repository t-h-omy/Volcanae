import { zipSync } from 'fflate';
import { buildTraceExport } from './aiTraceExport';
import { commitEndGameExportCheckpoint } from './gameStore';
import { exportSlot, getSlotMeta } from './saveSystem';
import { UI } from '../config/ui';

export type EndGameTelemetryStatus = 'included' | 'disabled' | 'unavailable';

export interface EndGameArchive {
  blob: Blob;
  filename: string;
  telemetryStatus: EndGameTelemetryStatus;
}

const activeExports = new Set<string>();

function safeCampaignName(name: string): string {
  return name.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'campaign';
}

function boundaryPrefix(name: string, turn: number, outcome: string): string {
  return `${safeCampaignName(name)}-t${turn}-${outcome.toLowerCase()}`;
}

export async function buildEndGameArchive(args: {
  save: Blob;
  telemetry: Blob | null;
  campaignName: string;
  turn: number;
  outcome: 'DEFEAT' | 'VICTORY';
  telemetryStatus: EndGameTelemetryStatus;
}): Promise<EndGameArchive> {
  const prefix = boundaryPrefix(args.campaignName, args.turn, args.outcome);
  const zipEntries: Record<string, Uint8Array> = {
    [`${prefix}-save.json`]: new Uint8Array(await args.save.arrayBuffer()),
  };
  if (args.telemetry) {
    zipEntries[`${prefix}-telemetry.json`] = new Uint8Array(await args.telemetry.arrayBuffer());
  }
  const zipped = zipSync(zipEntries);
  return {
    blob: new Blob([zipped], { type: 'application/zip' }),
    filename: `${prefix}.zip`,
    telemetryStatus: args.telemetryStatus,
  };
}

function downloadArchive(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), UI.EXPORT_URL_REVOKE_DELAY_MS);
  }
}

export async function exportEndGameArchive(
  slotId: string,
  recordingEnabled: boolean,
): Promise<EndGameTelemetryStatus> {
  if (activeExports.has(slotId)) throw new Error('An export is already in progress.');
  activeExports.add(slotId);
  try {
    const boundary = await commitEndGameExportCheckpoint(slotId);
    const [save, meta] = await Promise.all([exportSlot(slotId), getSlotMeta(slotId)]);
    if (!save) throw new Error('The final save could not be exported.');
    const savedPayload = JSON.parse(await save.text()) as {
      state?: { turn?: number; phase?: string };
      checkpoint?: {
        checkpointId?: string;
        turn?: number;
        phase?: string;
        runOutcome?: string;
        lastCommittedEventSequence?: number | null;
      } | null;
    };
    if (savedPayload.state?.turn !== boundary.turn || savedPayload.state.phase !== boundary.phase) {
      throw new Error('The exported save does not match the final game state.');
    }

    let telemetry: Blob | null = null;
    let telemetryStatus: EndGameTelemetryStatus = recordingEnabled ? 'unavailable' : 'disabled';
    if (recordingEnabled && boundary.checkpointMatched) {
      try {
        const trace = await buildTraceExport(slotId, 'full');
        if (trace) {
          const tracePayload = JSON.parse(await trace.blob.text()) as {
            meta?: {
              checkpoint?: {
                checkpointId?: string;
                turn?: number;
                phase?: string;
                runOutcome?: string;
                lastCommittedEventSequence?: number | null;
              };
            };
            rows?: unknown[];
            gameplay?: {
              events?: Array<{ kind?: string; turn?: number }>;
              coverageIntervals?: Array<{ turn?: number; enabled?: boolean | null }>;
            };
          };
          const traceCheckpoint = tracePayload.meta?.checkpoint;
          const hasRecordedTelemetry = (tracePayload.rows?.length ?? 0) > 0 ||
            tracePayload.gameplay?.events?.some((event) =>
              event.kind !== 'SAVE_BOUNDARY' &&
              tracePayload.gameplay?.coverageIntervals?.some((interval) =>
                interval.turn === event.turn && interval.enabled === true,
              ),
            ) === true;
          if (traceCheckpoint?.checkpointId === boundary.checkpointId &&
            traceCheckpoint.turn === boundary.turn &&
            traceCheckpoint.phase === boundary.phase &&
            traceCheckpoint.runOutcome === boundary.outcome &&
            traceCheckpoint.lastCommittedEventSequence === boundary.lastCommittedEventSequence &&
            savedPayload.checkpoint?.checkpointId === boundary.checkpointId &&
            savedPayload.checkpoint.turn === boundary.turn &&
            savedPayload.checkpoint.phase === boundary.phase &&
            savedPayload.checkpoint.runOutcome === boundary.outcome &&
            savedPayload.checkpoint.lastCommittedEventSequence === boundary.lastCommittedEventSequence &&
            hasRecordedTelemetry) {
            telemetry = trace.blob;
          }
        }
      } catch {
        telemetry = null;
      }
      if (telemetry) telemetryStatus = 'included';
    }

    const archive = await buildEndGameArchive({
      save,
      telemetry,
      campaignName: meta?.name ?? 'campaign',
      turn: boundary.turn,
      outcome: boundary.outcome,
      telemetryStatus,
    });
    downloadArchive(archive.blob, archive.filename);
    return telemetryStatus;
  } finally {
    activeExports.delete(slotId);
  }
}
