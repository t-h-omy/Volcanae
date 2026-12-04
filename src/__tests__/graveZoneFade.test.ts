import { describe, expect, it } from 'vitest';
import { ANIMATION } from '../../config/animation';
import { MAP } from '../../config/map';
import { GraveZone, TileType } from '../types';
import type { GraveZoneCell, Tile } from '../types';
import {
  advanceGraveZoneFade,
  createGraveZoneFadeState,
} from '../terrain/graveZoneFade';
import GRID_RENDERER_CSS from '../components/GridRenderer.css?raw';
import GRID_RENDERER_TSX from '../components/GridRenderer.tsx?raw';

function grid(revealed = true): Tile[][] {
  return Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => ({
      position: { x, y },
      isRevealed: revealed,
      terrainType: TileType.PLAINS,
    }) as Tile),
  );
}

function zoneMap(zone: GraveZoneCell['zone'], sourceX: number, sourceY: number) {
  const result = new Map<string, GraveZoneCell>();
  for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
    for (let x = 0; x < MAP.GRID_WIDTH; x++) {
      result.set(`${x},${y}`, { zone, sourceX, sourceY, order: 1 });
    }
  }
  return result;
}

const emptyZones = new Map<string, GraveZoneCell>();
const sourceX = 0;
const sourceY = 0;
const tileIndex = (x: number, y: number) => y * MAP.GRID_WIDTH + x;
const r = (data: Uint8Array, x: number, y: number) => data[tileIndex(x, y) * 4];
const g = (data: Uint8Array, x: number, y: number) => data[tileIndex(x, y) * 4 + 1];

describe('grave zone fades', () => {
  it('uses flat fallback fills and the configured zone opacity for connected tiles', () => {
    const zoneRule = GRID_RENDERER_CSS.match(/\.tile-zone \{([^}]*)\}/)?.[1] ?? '';
    const blessingRule = GRID_RENDERER_CSS.match(/\.tile-zone--grave-blessing \{([^}]*)\}/)?.[1] ?? '';

    expect(zoneRule).toContain('background: var(--grave-zone-color)');
    expect(zoneRule).toContain('--grave-zone-opacity: 0.45');
    expect(zoneRule).not.toContain('radial-gradient');
    expect(blessingRule).toContain('--grave-zone-opacity: 0.3');
    expect(GRID_RENDERER_CSS).toContain('to { opacity: var(--grave-zone-opacity); }');
    expect(GRID_RENDERER_CSS).toContain('from { opacity: var(--grave-zone-opacity); }');
    expect(GRID_RENDERER_CSS).toContain('.tile-lava-preview { z-index: 2; }');
    expect(GRID_RENDERER_CSS).toContain('.tile-fog-lift');
    expect(GRID_RENDERER_TSX).toContain('!terrainShader && tile.isRevealed && !tile.isLava && <GraveZoneOverlay');
  });

  it('stagger fades in from the source by edge-circle distance', () => {
    const current = advanceGraveZoneFade(
      createGraveZoneFadeState(), emptyZones, grid(), 0, false,
    );
    const zones = zoneMap(GraveZone.EMBER_ROT, sourceX, sourceY);
    const entering = advanceGraveZoneFade(current.state, zones, grid(), 10, false);
    const delay = 2 * ANIMATION.GRAVE_ZONE_ENTER_STAGGER_MS;

    expect(r(entering.data, 2, 0)).toBe(0);
    const halfway = advanceGraveZoneFade(
      entering.state,
      zones,
      grid(),
      10 + delay + ANIMATION.GRAVE_ZONE_ENTER_MS / 2,
      false,
    );
    expect(r(halfway.data, 2, 0)).toBeGreaterThan(0);
    expect(r(halfway.data, 2, 0)).toBeLessThan(255);
  });

  it('fades a removed zone out from its current intensity', () => {
    const initial = advanceGraveZoneFade(
      createGraveZoneFadeState(),
      zoneMap(GraveZone.EMBER_ROT, sourceX, sourceY),
      grid(),
      0,
      false,
    );
    const start = advanceGraveZoneFade(initial.state, emptyZones, grid(), 100, false);
    const halfway = advanceGraveZoneFade(
      start.state,
      emptyZones,
      grid(),
      100 + ANIMATION.GRAVE_ZONE_LEAVE_MS / 2,
      false,
    );

    expect(r(start.data, 2, 2)).toBe(255);
    expect(r(halfway.data, 2, 2)).toBeGreaterThan(0);
    expect(r(halfway.data, 2, 2)).toBeLessThan(255);
    expect(advanceGraveZoneFade(
      halfway.state,
      emptyZones,
      grid(),
      100 + ANIMATION.GRAVE_ZONE_LEAVE_MS,
      false,
    ).data[tileIndex(2, 2) * 4]).toBe(0);
  });

  it('cross-fades when a zone changes type', () => {
    const ember = zoneMap(GraveZone.EMBER_ROT, sourceX, sourceY);
    const blessing = zoneMap(GraveZone.GRAVE_BLESSING, sourceX, sourceY);
    const initial = advanceGraveZoneFade(createGraveZoneFadeState(), ember, grid(), 0, false);
    const switched = advanceGraveZoneFade(initial.state, blessing, grid(), 100, true);
    const halfway = advanceGraveZoneFade(
      switched.state,
      blessing,
      grid(),
      100 + ANIMATION.GRAVE_ZONE_LEAVE_MS / 2,
      true,
    );

    expect(r(switched.data, 0, 0)).toBe(255);
    expect(g(switched.data, 0, 0)).toBe(0);
    expect(r(halfway.data, 0, 0)).toBeGreaterThan(0);
    expect(r(halfway.data, 0, 0)).toBeLessThan(255);
    expect(g(halfway.data, 0, 0)).toBeGreaterThan(0);
    expect(g(halfway.data, 0, 0)).toBeLessThan(255);
  });

  it('does not encode zones on unrevealed tiles', () => {
    const tiles = grid();
    tiles[2][2].isRevealed = false;
    const frame = advanceGraveZoneFade(
      createGraveZoneFadeState(),
      zoneMap(GraveZone.EMBER_ROT, sourceX, sourceY),
      tiles,
      0,
      false,
    );

    expect(r(frame.data, 2, 2)).toBe(0);
    expect(g(frame.data, 2, 2)).toBe(0);
    expect(frame.data[tileIndex(2, 2) * 4 + 3]).toBe(255);
  });

  it('removes stagger but retains the fade with reduced motion', () => {
    const empty = advanceGraveZoneFade(
      createGraveZoneFadeState(), emptyZones, grid(), 0, true,
    );
    const zones = zoneMap(GraveZone.GRAVE_BLESSING, sourceX, sourceY);
    const entering = advanceGraveZoneFade(empty.state, zones, grid(), 10, true);
    const halfway = advanceGraveZoneFade(
      entering.state,
      zones,
      grid(),
      10 + ANIMATION.GRAVE_ZONE_ENTER_MS / 2,
      true,
    );

    expect(entering.data[tileIndex(2, 0) * 4 + 1]).toBe(0);
    expect(g(halfway.data, 2, 0)).toBeGreaterThan(0);
    expect(g(halfway.data, 2, 0)).toBeLessThan(255);
  });

  it('shows zones already present on the first frame at full intensity', () => {
    const frame = advanceGraveZoneFade(
      createGraveZoneFadeState(),
      zoneMap(GraveZone.GRAVE_BLESSING, sourceX, sourceY),
      grid(),
      0,
      false,
    );

    expect(g(frame.data, 2, 2)).toBe(255);
    expect(r(frame.data, 2, 2)).toBe(0);
    expect(frame.data[tileIndex(2, 2) * 4 + 2]).toBe(0);
    expect(frame.data[tileIndex(2, 2) * 4 + 3]).toBe(255);
    expect(frame.fading).toBe(false);
  });
});
