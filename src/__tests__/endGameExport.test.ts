import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildEndGameArchive, exportEndGameArchive } from '../endGameExport';

const mocks = vi.hoisted(() => ({
  commit: vi.fn(),
  save: vi.fn(),
  meta: vi.fn(),
  trace: vi.fn(),
}));

vi.mock('../gameStore', () => ({ commitEndGameExportCheckpoint: mocks.commit }));
vi.mock('../saveSystem', () => ({ exportSlot: mocks.save, getSlotMeta: mocks.meta }));
vi.mock('../aiTraceExport', () => ({ buildTraceExport: mocks.trace }));

function installDownloadMocks() {
  const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
  vi.stubGlobal('document', {
    body: { appendChild: vi.fn() },
    createElement: vi.fn(() => anchor),
  });
  vi.stubGlobal('window', { setTimeout: vi.fn() });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:end-game');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return anchor;
}

beforeEach(() => {
  mocks.commit.mockReset().mockResolvedValue({
    turn: 8,
    phase: 'VICTORY',
    outcome: 'VICTORY',
    checkpointId: 'boundary-8',
    lastCommittedEventSequence: 17,
    checkpointMatched: true,
  });
  mocks.save.mockReset().mockResolvedValue(new Blob([
    JSON.stringify({
      state: { turn: 8, phase: 'VICTORY' },
      checkpoint: {
        checkpointId: 'boundary-8',
        turn: 8,
        phase: 'VICTORY',
        runOutcome: 'VICTORY',
        lastCommittedEventSequence: 17,
      },
    }),
  ]));
  mocks.meta.mockReset().mockResolvedValue({ name: 'Campaign 8' });
  mocks.trace.mockReset().mockResolvedValue({
    blob: new Blob([JSON.stringify({
      meta: {
        checkpoint: {
          checkpointId: 'boundary-8',
          turn: 8,
          phase: 'VICTORY',
          runOutcome: 'VICTORY',
          lastCommittedEventSequence: 17,
        },
      },
      rows: [[]],
    })]),
    filename: 'trace.json',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('end-game data export', () => {
  it.each([
    ['VICTORY', 'Campaign_8-t8-victory.zip'],
    ['DEFEAT', 'Campaign_8-t8-defeat.zip'],
  ] as const)('builds a named archive for %s with the existing save and trace JSON formats', async (outcome, filename) => {
    const archive = await buildEndGameArchive({
      save: new Blob(['{"version":29}']),
      telemetry: new Blob(['{"rows":[]}']),
      campaignName: 'Campaign 8',
      turn: 8,
      outcome,
      telemetryStatus: 'included',
    });
    expect(archive.filename).toBe(filename);
    const bytes = new Uint8Array(await archive.blob.arrayBuffer());
    const entries = unzipSync(bytes);
    expect(Object.keys(entries).sort()).toEqual([
      `Campaign_8-t8-${outcome.toLowerCase()}-save.json`,
      `Campaign_8-t8-${outcome.toLowerCase()}-telemetry.json`,
    ].sort());
    expect(strFromU8(entries[`Campaign_8-t8-${outcome.toLowerCase()}-save.json`])).toBe('{"version":29}');
    expect(strFromU8(entries[`Campaign_8-t8-${outcome.toLowerCase()}-telemetry.json`])).toBe('{"rows":[]}');
    expect(archive.blob.type).toBe('application/zip');
  });

  it('exports only the save when recording is disabled without deleting telemetry', async () => {
    const anchor = installDownloadMocks();
    await expect(exportEndGameArchive('campaign-slot', false)).resolves.toBe('disabled');
    expect(mocks.commit).toHaveBeenCalledWith('campaign-slot');
    expect(mocks.trace).not.toHaveBeenCalled();
    expect(anchor.click).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const entries = unzipSync(bytes);
    expect(Object.keys(entries)).toEqual(['Campaign_8-t8-victory-save.json']);
    expect(strFromU8(entries['Campaign_8-t8-victory-save.json'])).toContain('"checkpointId":"boundary-8"');
  });

  it('includes existing telemetry only when the final checkpoint matches', async () => {
    const anchor = installDownloadMocks();
    await expect(exportEndGameArchive('campaign-slot', true)).resolves.toBe('included');
    expect(mocks.commit).toHaveBeenCalledWith('campaign-slot');
    expect(mocks.trace).toHaveBeenCalledWith('campaign-slot', 'full');
    expect(anchor.click).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual([
      'Campaign_8-t8-victory-save.json',
      'Campaign_8-t8-victory-telemetry.json',
    ]);

    vi.clearAllMocks();
    installDownloadMocks();
    mocks.commit.mockResolvedValueOnce({
      turn: 8,
      phase: 'VICTORY',
      outcome: 'VICTORY',
      checkpointId: 'boundary-8',
      lastCommittedEventSequence: 17,
      checkpointMatched: false,
    });
    await expect(exportEndGameArchive('campaign-slot', true)).resolves.toBe('unavailable');
    expect(mocks.trace).not.toHaveBeenCalled();
  });

  it('still downloads the save when no telemetry exists', async () => {
    const anchor = installDownloadMocks();
    mocks.trace.mockResolvedValueOnce(null);
    await expect(exportEndGameArchive('campaign-slot', true)).resolves.toBe('unavailable');
    expect(anchor.click).toHaveBeenCalledOnce();
  });

  it('does not include a trace made only of save boundaries', async () => {
    const anchor = installDownloadMocks();
    mocks.trace.mockResolvedValueOnce({
      blob: new Blob([JSON.stringify({
        meta: {
          checkpoint: {
            checkpointId: 'boundary-8',
            turn: 8,
            phase: 'VICTORY',
            runOutcome: 'VICTORY',
            lastCommittedEventSequence: 17,
          },
        },
        rows: [],
        gameplay: {
          events: [{ kind: 'SAVE_BOUNDARY', turn: 8 }],
          coverageIntervals: [{ turn: 8, enabled: true }],
        },
      })]),
      filename: 'trace.json',
    });
    await expect(exportEndGameArchive('campaign-slot', true)).resolves.toBe('unavailable');
    expect(anchor.click).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(['Campaign_8-t8-victory-save.json']);
  });

  it('does not present a failed save export as a successful download', async () => {
    const anchor = installDownloadMocks();
    mocks.save.mockResolvedValueOnce(null);
    await expect(exportEndGameArchive('campaign-slot', true)).rejects.toThrow();
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it('prevents overlapping exports for the same campaign', async () => {
    installDownloadMocks();
    let finishCommit: ((value: {
      turn: number;
      phase: string;
      outcome: string;
      checkpointId: string;
      lastCommittedEventSequence: number;
      checkpointMatched: boolean;
    }) => void) | undefined;
    mocks.commit.mockReturnValueOnce(new Promise((resolve) => {
      finishCommit = resolve;
    }));
    const first = exportEndGameArchive('campaign-slot', true);
    await vi.waitFor(() => expect(mocks.commit).toHaveBeenCalledOnce());
    await expect(exportEndGameArchive('campaign-slot', true)).rejects.toThrow('already in progress');
    finishCommit?.({
      turn: 8,
      phase: 'VICTORY',
      outcome: 'VICTORY',
      checkpointId: 'boundary-8',
      lastCommittedEventSequence: 17,
      checkpointMatched: true,
    });
    await expect(first).resolves.toBe('included');
  });
});
