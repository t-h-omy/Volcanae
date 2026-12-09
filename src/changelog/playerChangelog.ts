/**
 * Player changelog: entries written from the player's view, English only.
 * The data lives in playerChangelog.json, newest entry first.
 */

export const PLAYER_CHANGELOG_CATEGORIES = ['new', 'changed', 'fixed'] as const;
export type PlayerChangelogCategory = (typeof PLAYER_CHANGELOG_CATEGORIES)[number];

export interface PlayerChangelogEntry {
  version: string;
  date: string;
  category: PlayerChangelogCategory;
  title: string;
  text: string;
}

export interface PlayerChangelogDay {
  date: string;
  entries: PlayerChangelogEntry[];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** True when `version` is newer than `seenVersion`. Nothing is newer than an unknown seen version. */
export function isNewerThan(version: string, seenVersion: string | null): boolean {
  return seenVersion !== null && compareVersions(version, seenVersion) > 0;
}

/** Groups entries by calendar day, days newest first, entries newest first within a day. */
export function groupChangelogByDay(entries: readonly PlayerChangelogEntry[]): PlayerChangelogDay[] {
  const byDate = new Map<string, PlayerChangelogEntry[]>();
  for (const entry of entries) {
    const list = byDate.get(entry.date);
    if (list) list.push(entry);
    else byDate.set(entry.date, [entry]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, list]) => ({
      date,
      entries: [...list].sort((a, b) => compareVersions(b.version, a.version)),
    }));
}

/** Loads the data as its own chunk. Keep this the only runtime import of the JSON. */
export async function loadPlayerChangelog(): Promise<PlayerChangelogEntry[]> {
  const module = await import('./playerChangelog.json');
  return module.default as PlayerChangelogEntry[];
}
