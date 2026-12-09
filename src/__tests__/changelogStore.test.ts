import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = (() => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    clear: () => { values.clear(); },
  };
})();
const key = 'volcanae_changelog';
const entries = [
  { version: '1.2.0', date: '2025-01-02', category: 'new', title: 'A', text: 'A.' },
  { version: '1.1.0', date: '2025-01-01', category: 'fixed', title: 'B', text: 'B.' },
];

async function loadStore(loader = vi.fn().mockResolvedValue(entries)) {
  vi.resetModules();
  vi.doMock('../changelog/playerChangelog', async () => ({
    ...await vi.importActual<typeof import('../changelog/playerChangelog')>('../changelog/playerChangelog'),
    loadPlayerChangelog: loader,
  }));
  return { ...await import('../changelogStore'), loader };
}

describe('changelog store', () => {
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', storage);
  });
  afterEach(() => {
    vi.doUnmock('../changelog/playerChangelog');
    vi.unstubAllGlobals();
  });

  it('marks the newest entry seen on first load', async () => {
    const { useChangelogStore, selectHasUnseen } = await loadStore();
    await useChangelogStore.getState().ensureLoaded();
    expect(useChangelogStore.getState().lastSeenVersion).toBe('1.2.0');
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ lastSeenVersion: '1.2.0' });
    expect(selectHasUnseen(useChangelogStore.getState())).toBe(false);
  });

  it('shows unseen entries until marked seen and persists that state', async () => {
    storage.setItem(key, JSON.stringify({ lastSeenVersion: '1.1.0' }));
    const { useChangelogStore, selectHasUnseen } = await loadStore();
    await useChangelogStore.getState().ensureLoaded();
    expect(selectHasUnseen(useChangelogStore.getState())).toBe(true);
    useChangelogStore.getState().markAllSeen();
    expect(selectHasUnseen(useChangelogStore.getState())).toBe(false);
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ lastSeenVersion: '1.2.0' });
    const restored = await loadStore();
    await restored.useChangelogStore.getState().ensureLoaded();
    expect(restored.selectHasUnseen(restored.useChangelogStore.getState())).toBe(false);
  });

  it('does not lower a newer stored version', async () => {
    storage.setItem(key, JSON.stringify({ lastSeenVersion: '2.0.0' }));
    const { useChangelogStore, selectHasUnseen } = await loadStore();
    await useChangelogStore.getState().ensureLoaded();
    expect(selectHasUnseen(useChangelogStore.getState())).toBe(false);
    useChangelogStore.getState().markAllSeen();
    expect(useChangelogStore.getState().lastSeenVersion).toBe('2.0.0');
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ lastSeenVersion: '2.0.0' });
  });

  it('handles a failed load without rejecting and allows retry', async () => {
    const loader = vi.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValue(entries);
    const { useChangelogStore } = await loadStore(loader);
    await expect(useChangelogStore.getState().ensureLoaded()).resolves.toBeUndefined();
    expect(useChangelogStore.getState().loadStatus).toBe('error');
    await useChangelogStore.getState().ensureLoaded();
    expect(useChangelogStore.getState().loadStatus).toBe('ready');
  });

  it('loads once for concurrent and subsequent requests', async () => {
    const { useChangelogStore, loader } = await loadStore();
    await Promise.all([useChangelogStore.getState().ensureLoaded(), useChangelogStore.getState().ensureLoaded()]);
    await useChangelogStore.getState().ensureLoaded();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it.each(['{', '{"lastSeenVersion":"invalid"}', '{"lastSeenVersion":12}', 'null'])('ignores malformed storage: %s', async value => {
    storage.setItem(key, value);
    const { useChangelogStore } = await loadStore();
    expect(useChangelogStore.getState().lastSeenVersion).toBeNull();
  });

  it('handles unavailable storage and empty entries', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('unavailable'); },
      setItem: () => { throw new Error('unavailable'); },
    });
    const { useChangelogStore } = await loadStore(vi.fn().mockResolvedValue([]));
    await useChangelogStore.getState().ensureLoaded();
    useChangelogStore.getState().markAllSeen();
    expect(useChangelogStore.getState()).toMatchObject({ lastSeenVersion: null, loadStatus: 'ready' });
  });
});
