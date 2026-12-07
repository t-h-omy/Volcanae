import { describe, expect, it } from 'vitest';
import { MAP } from '../../config/map';
import { TERRAIN_RENDER } from '../../config/terrain';
import { TileStatus, TileType, type Tile } from '../types';
import {
  encodeTerrainMap,
  padPlayfieldTexels,
  TERRAIN_STATUS_INDEX,
  TERRAIN_TEXTURE_WIDTH,
  TERRAIN_WALL_BIT,
  terrainTexelIndex,
  writeFogValue,
} from '../terrain/terrainMapEncoding';

function makeGrid(): Tile[][] {
  return Array.from({ length: MAP.GRID_HEIGHT }, (_, y) =>
    Array.from({ length: MAP.GRID_WIDTH }, (_, x) => ({
      position: { x, y },
      isRevealed: true,
      buildingId: null,
      unitId: null,
      isLava: false,
      isLavaPreview: false,
      isRuin: false,
      isStrongholdRuin: false,
      terrainType: TileType.PLAINS,
    })),
  );
}

function channel(data: Uint8Array, x: number, y: number, index: number): number {
  return data[terrainTexelIndex(x, y) * 4 + index];
}

function wallChannel(data: Uint8Array, x: number, y: number, channelIndex: number): number {
  return data[(y * TERRAIN_TEXTURE_WIDTH + x) * 4 + channelIndex];
}

describe('encodeTerrainMap', () => {
  it('encodes terrain levels and lava', () => {
    const grid = makeGrid();
    grid[0][0].terrainType = TileType.CANYON;
    grid[0][1].terrainType = TileType.WATER;
    grid[0][2].terrainType = TileType.FOREST;
    grid[0][3].isLava = true;
    const data = encodeTerrainMap(grid, 0, 0);

    expect([0, 1, 2, 3].map((x) => channel(data, x, 0, 0))).toEqual([1, 0, 2, 3]);
  });

  it('encodes status indices and clears status for lava', () => {
    const grid = makeGrid();
    const statuses = [TileStatus.FROZEN, TileStatus.BURNING, TileStatus.CORRUPTED, TileStatus.CRYSTALLINE];
    statuses.forEach((status, x) => { grid[0][x].status = status; });
    grid[1][0].isLava = true;
    grid[1][0].status = TileStatus.FROZEN;
    const data = encodeTerrainMap(grid, 0, 0);

    statuses.forEach((status, x) => {
      expect(channel(data, x, 0, 1)).toBe(TERRAIN_STATUS_INDEX[status]);
    });
    expect(channel(data, 0, 1, 1)).toBe(0);
  });

  it('encodes fog and preview heat levels derived from render config', () => {
    const grid = makeGrid();
    grid[0][0].isRevealed = false;
    for (let y = 10; y <= 12; y++) grid[y][0].isLavaPreview = true;
    grid[14][0].isLava = true;
    grid[14][0].isLavaPreview = true;
    grid[15][0].isLavaPreview = false;
    const data = encodeTerrainMap(grid, 13, 3);
    const middle = Math.round(TERRAIN_RENDER.HEAT_LEVEL_MAX * (1 + TERRAIN_RENDER.PREVIEW_HEAT_MIN) / 2);
    const minimum = Math.round(TERRAIN_RENDER.HEAT_LEVEL_MAX * TERRAIN_RENDER.PREVIEW_HEAT_MIN);

    expect(channel(data, 0, 0, 2)).toBe(255);
    expect([12, 11, 10].map((y) => channel(data, 0, y, 1) >> 4)).toEqual([
      TERRAIN_RENDER.HEAT_LEVEL_MAX,
      middle,
      minimum,
    ]);
    expect(channel(data, 0, 14, 1) >> 4).toBe(0);
    expect(channel(data, 0, 15, 1) >> 4).toBe(0);
  });

  it('reuses an output buffer of the required size', () => {
    const grid = makeGrid();
    const out = new Uint8Array(expectedLength());

    expect(encodeTerrainMap(grid, 0, 0, out)).toBe(out);
    expect(encodeTerrainMap(grid, 0, 0, new Uint8Array(1))).toHaveLength(expectedLength());
  });

  it('allocates the full texture width and marks only wall texels', () => {
    const data = encodeTerrainMap(makeGrid(), 0, 0);

    expect(data).toHaveLength(TERRAIN_TEXTURE_WIDTH * MAP.GRID_HEIGHT * 4);
    for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
      for (let x = 0; x < TERRAIN_TEXTURE_WIDTH; x++) {
        const isWall = x < TERRAIN_RENDER.BORDER_COLS
          || x >= TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH;
        const value = data[(y * TERRAIN_TEXTURE_WIDTH + x) * 4];
        expect((value & TERRAIN_WALL_BIT) !== 0).toBe(isWall);
      }
    }
  });

  it('mirrors each edge ground level and keeps wall status and flow preview channels clear', () => {
    const grid = makeGrid();
    grid[0][0].status = TileStatus.FROZEN;
    grid[0][0].isLavaPreview = true;
    grid[1][0].terrainType = TileType.WATER;
    grid[2][0].terrainType = TileType.CANYON;
    grid[5][0].isLava = true;
    grid[0][MAP.GRID_WIDTH - 1].terrainType = TileType.CANYON;
    grid[1][MAP.GRID_WIDTH - 1].terrainType = TileType.WATER;
    grid[2][MAP.GRID_WIDTH - 1].isLava = true;
    const flowRow = 4;
    grid[flowRow - 1][0].status = TileStatus.BURNING;
    const data = encodeTerrainMap(grid, 0, 1, undefined, { lavaFlowRow: flowRow });

    const leftLevels = [2, 0, 1, 2, 2];
    const rightLevels = [1, 0, 3];
    leftLevels.forEach((level, y) => {
      expect(wallChannel(data, 0, y, 0)).toBe(level + TERRAIN_WALL_BIT);
      expect(wallChannel(data, 0, y, 1)).toBe(0);
    });
    expect(wallChannel(data, 0, 5, 0)).toBe(3 + TERRAIN_WALL_BIT);
    rightLevels.forEach((level, y) => {
      const wallX = TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH;
      expect(wallChannel(data, wallX, y, 0)).toBe(level + TERRAIN_WALL_BIT);
    });
    expect(channel(data, 0, flowRow - 1, 0)).toBe(18);
    expect(channel(data, 0, flowRow - 1, 1) >> 4).toBeGreaterThan(0);
    expect(wallChannel(data, 0, flowRow - 1, 0)).toBe(2 + TERRAIN_WALL_BIT);
    expect(wallChannel(data, 0, flowRow - 1, 1)).toBe(0);
  });

  it('uses supplied fog values only for revealed tiles', () => {
    const grid = makeGrid();
    grid[0][1].isRevealed = false;
    const fog = new Map([[0, 128], [1, 64]]);
    const data = encodeTerrainMap(grid, 0, 0, undefined, { fog });

    expect(channel(data, 0, 0, 2)).toBe(128);
    expect(channel(data, 1, 0, 2)).toBe(255);
    expect(channel(data, 2, 0, 2)).toBe(0);
  });

  it('encodes unrevealed lava and the incoming flow row as fog-free', () => {
    const grid = makeGrid();
    const flowRow = 4;
    grid[0][0].isRevealed = false;
    grid[0][0].isLava = true;
    grid[flowRow][0].isRevealed = false;
    grid[flowRow + 1][0].isRevealed = false;
    const fog = new Map([
      [0, 128],
      [flowRow * MAP.GRID_WIDTH, 64],
    ]);

    const data = encodeTerrainMap(grid, 0, 0, undefined, { fog, lavaFlowRow: flowRow });

    expect(channel(data, 0, 0, 2)).toBe(128);
    expect(channel(data, 0, flowRow, 2)).toBe(64);
    expect(channel(data, 0, flowRow + 1, 2)).toBe(255);
  });

  it('copies edge reveal and lift fog values onto the wall', () => {
    const grid = makeGrid();
    grid[0][0].isRevealed = false;
    grid[1][0].isRevealed = true;
    grid[2][MAP.GRID_WIDTH - 1].isRevealed = false;
    const fog = new Map([
      [MAP.GRID_WIDTH, 124],
      [2 * MAP.GRID_WIDTH + MAP.GRID_WIDTH - 1, 72],
    ]);
    const data = encodeTerrainMap(grid, 0, 0, undefined, { fog });
    const rightWallX = TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH;

    expect(channel(data, 0, 0, 2)).toBe(255);
    expect(wallChannel(data, 0, 0, 2)).toBe(255);
    expect(channel(data, 0, 1, 2)).toBe(124);
    for (let wallX = 0; wallX < TERRAIN_RENDER.BORDER_COLS; wallX++) {
      expect(wallChannel(data, wallX, 1, 2)).toBe(124);
    }
    expect(channel(data, 0, 3, 2)).toBe(0);
    expect(wallChannel(data, 0, 3, 2)).toBe(0);
    expect(channel(data, MAP.GRID_WIDTH - 1, 2, 2)).toBe(255);
    expect(wallChannel(data, rightWallX, 2, 2)).toBe(255);
  });

  it('uses the left and right edge tiles independently', () => {
    const grid = makeGrid();
    grid[0][0].terrainType = TileType.WATER;
    grid[0][MAP.GRID_WIDTH - 1].isLava = true;
    const data = encodeTerrainMap(grid, 0, 0);

    expect(wallChannel(data, 0, 0, 0)).toBe(TERRAIN_WALL_BIT);
    expect(wallChannel(data, TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH, 0, 0))
      .toBe(3 + TERRAIN_WALL_BIT);
  });

  it('writes fog updates to edge tiles and every wall texel, but not inner walls', () => {
    const data = encodeTerrainMap(makeGrid(), 0, 0);
    const indexAt = (x: number, y: number) => y * MAP.GRID_WIDTH + x;
    const rightWallX = TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH;
    writeFogValue(data, indexAt(0, 1), 93);
    writeFogValue(data, indexAt(1, 1), 64);
    writeFogValue(data, indexAt(MAP.GRID_WIDTH - 1, 1), 37);

    expect(channel(data, 0, 1, 2)).toBe(93);
    for (let wallX = 0; wallX < TERRAIN_RENDER.BORDER_COLS; wallX++) {
      expect(wallChannel(data, wallX, 1, 2)).toBe(93);
    }
    expect(channel(data, 1, 1, 2)).toBe(64);
    expect(wallChannel(data, 0, 1, 2)).toBe(93);
    expect(channel(data, MAP.GRID_WIDTH - 1, 1, 2)).toBe(37);
    for (let wallX = rightWallX; wallX < rightWallX + TERRAIN_RENDER.BORDER_COLS; wallX++) {
      expect(wallChannel(data, wallX, 1, 2)).toBe(37);
    }
  });

  it('pads playfield data between zero-filled wall columns and reuses a matching buffer', () => {
    const playfield = new Uint8Array(MAP.GRID_WIDTH * MAP.GRID_HEIGHT * 4);
    playfield.forEach((_, index) => { playfield[index] = index % 251; });
    const out = new Uint8Array(expectedLength());
    const padded = padPlayfieldTexels(playfield, out);

    expect(padded).toBe(out);
    expect(Array.from(padded.slice(0, TERRAIN_RENDER.BORDER_COLS * 4))).toEqual(
      new Array(TERRAIN_RENDER.BORDER_COLS * 4).fill(0),
    );
    for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
      const sourceStart = y * MAP.GRID_WIDTH * 4;
      const targetStart = (y * TERRAIN_TEXTURE_WIDTH + TERRAIN_RENDER.BORDER_COLS) * 4;
      expect(Array.from(padded.slice(targetStart, targetStart + MAP.GRID_WIDTH * 4)))
        .toEqual(Array.from(playfield.slice(sourceStart, sourceStart + MAP.GRID_WIDTH * 4)));
      const rightStart = (y * TERRAIN_TEXTURE_WIDTH + TERRAIN_RENDER.BORDER_COLS + MAP.GRID_WIDTH) * 4;
      expect(Array.from(padded.slice(rightStart, rightStart + TERRAIN_RENDER.BORDER_COLS * 4)))
        .toEqual(new Array(TERRAIN_RENDER.BORDER_COLS * 4).fill(0));
    }
    expect(padPlayfieldTexels(playfield, new Uint8Array(1))).toHaveLength(expectedLength());
  });

  it('encodes the incoming lava flow row at the farthest preview heat level', () => {
    const grid = makeGrid();
    const flowRow = 20;
    grid[flowRow - 3][1].isLava = true;
    const data = encodeTerrainMap(grid, 15, 3, undefined, { lavaFlowRow: flowRow });
    const flowPreviewRow = flowRow - 3;
    const expectedHeat = Math.round(TERRAIN_RENDER.HEAT_LEVEL_MAX * TERRAIN_RENDER.PREVIEW_HEAT_MIN);

    expect(channel(data, 0, flowPreviewRow, 0)).toBe(18);
    expect(channel(data, 0, flowPreviewRow, 1) >> 4).toBe(expectedHeat);
    expect(channel(data, 1, flowPreviewRow, 0)).toBe(3);
    expect(channel(data, 1, flowPreviewRow, 1) >> 4).toBe(0);
    expect(channel(data, 0, flowPreviewRow - 1, 0)).toBe(2);
    expect(channel(data, 0, flowPreviewRow - 1, 1) >> 4).toBe(0);
  });
});

function expectedLength(): number {
  return TERRAIN_TEXTURE_WIDTH * MAP.GRID_HEIGHT * 4;
}
