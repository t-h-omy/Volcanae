import { describe, expect, it } from 'vitest';
import { CHANGELOG_UI } from '../../config/ui';
import entries from '../changelog/playerChangelog.json';
import {
  compareVersions,
  groupChangelogByDay,
  isNewerThan,
  loadPlayerChangelog,
  PLAYER_CHANGELOG_CATEGORIES,
} from '../changelog/playerChangelog';
import type { PlayerChangelogEntry } from '../changelog/playerChangelog';

describe('player changelog data', () => {
  it('has valid entries in descending version and date order', () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const [index, entry] of entries.entries()) {
      expect(Object.keys(entry).sort()).toEqual(['category', 'date', 'text', 'title', 'version']);
      for (const value of Object.values(entry)) expect(typeof value).toBe('string');
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${entry.date}T00:00:00Z`).toISOString().startsWith(entry.date)).toBe(true);
      expect(PLAYER_CHANGELOG_CATEGORIES).toContain(entry.category);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.title.length).toBeLessThanOrEqual(CHANGELOG_UI.TITLE_MAX_CHARS);
      expect(entry.text.trim().length).toBeGreaterThan(0);
      expect(entry.text.length).toBeLessThanOrEqual(CHANGELOG_UI.TEXT_MAX_CHARS);
      expect(entry.text.endsWith('.')).toBe(true);
      expect(entry.text).not.toContain('. ');
      expect(entry.title).not.toMatch(/[—;]/);
      expect(entry.text).not.toMatch(/[—;]/);
      if (index > 0) {
        expect(compareVersions(entries[index - 1].version, entry.version)).toBeGreaterThan(0);
        expect(entries[index - 1].date >= entry.date).toBe(true);
      }
    }
    expect(compareVersions(entries[0].version, __APP_VERSION__)).toBeLessThanOrEqual(0);
  });
});

describe('player changelog helpers', () => {
  it('compares numeric version components', () => {
    expect(compareVersions('0.136.10', '0.136.9')).toBeGreaterThan(0);
    expect(compareVersions('0.137.0', '0.136.99')).toBeGreaterThan(0);
    expect(compareVersions('0.136.9', '0.136.9')).toBe(0);
  });

  it('checks whether a version is newer than a known seen version', () => {
    expect(isNewerThan('1.0.1', '1.0.0')).toBe(true);
    expect(isNewerThan('1.0.0', '1.0.0')).toBe(false);
    expect(isNewerThan('1.0.0', '1.0.1')).toBe(false);
    expect(isNewerThan('1.0.1', null)).toBe(false);
  });

  it('groups unsorted entries by newest day and version without losing entries', () => {
    const fixture: PlayerChangelogEntry[] = [
      { version: '1.0.1', date: '2025-01-02', category: 'new', title: 'A', text: 'A.' },
      { version: '1.0.0', date: '2025-01-01', category: 'fixed', title: 'B', text: 'B.' },
      { version: '1.0.2', date: '2025-01-02', category: 'changed', title: 'C', text: 'C.' },
    ];
    const groups = groupChangelogByDay(fixture);
    expect(groups.map(group => group.date)).toEqual(['2025-01-02', '2025-01-01']);
    expect(groups.map(group => group.entries.map(entry => entry.version))).toEqual([
      ['1.0.2', '1.0.1'],
      ['1.0.0'],
    ]);
    expect(groups.flatMap(group => group.entries)).toHaveLength(fixture.length);
  });

  it('loads the complete player changelog', async () => {
    expect(await loadPlayerChangelog()).toHaveLength(entries.length);
  });
});
