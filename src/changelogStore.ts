/**
 * Player changelog state for the main menu: loaded entries and the last seen version.
 * Only the last seen version is persisted.
 */
import { create } from 'zustand';
import { compareVersions, loadPlayerChangelog, type PlayerChangelogEntry } from './changelog/playerChangelog';

const STORAGE_KEY = 'volcanae_changelog';

export type ChangelogLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface ChangelogState {
  entries: PlayerChangelogEntry[] | null;
  loadStatus: ChangelogLoadStatus;
  lastSeenVersion: string | null;
  ensureLoaded: () => Promise<void>;
  markAllSeen: () => void;
}

function readLastSeen(): string | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (stored && typeof stored === 'object' && 'lastSeenVersion' in stored
      && typeof stored.lastSeenVersion === 'string' && /^\d+\.\d+\.\d+$/.test(stored.lastSeenVersion)) {
      return stored.lastSeenVersion;
    }
  } catch {
    return null;
  }
  return null;
}

function persistLastSeen(lastSeenVersion: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ lastSeenVersion }));
  } catch {
    // Storage may be unavailable.
  }
}

export const useChangelogStore = create<ChangelogState>()((set, get) => ({
  entries: null,
  loadStatus: 'idle',
  lastSeenVersion: readLastSeen(),
  ensureLoaded: async () => {
    if (get().loadStatus === 'loading' || get().loadStatus === 'ready') return;
    set({ loadStatus: 'loading' });
    try {
      const entries = await loadPlayerChangelog();
      const newest = entries[0]?.version;
      if (newest && get().lastSeenVersion === null) {
        persistLastSeen(newest);
        set({ entries, loadStatus: 'ready', lastSeenVersion: newest });
      } else {
        set({ entries, loadStatus: 'ready' });
      }
    } catch {
      set({ loadStatus: 'error' });
    }
  },
  markAllSeen: () => {
    const { entries, lastSeenVersion } = get();
    const newest = entries?.[0]?.version;
    if (newest && (lastSeenVersion === null || compareVersions(newest, lastSeenVersion) > 0)) {
      persistLastSeen(newest);
      set({ lastSeenVersion: newest });
    }
  },
}));

export function selectHasUnseen(state: ChangelogState): boolean {
  const newest = state.entries?.[0]?.version;
  return Boolean(newest && state.lastSeenVersion !== null && compareVersions(newest, state.lastSeenVersion) > 0);
}
