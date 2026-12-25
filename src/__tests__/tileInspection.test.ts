import { describe, expect, it } from 'vitest';
import { TileType, type Tile } from '../types';
import { getTileActionHint } from '../tileInspection';

function makeTile(overrides: Partial<Tile> = {}): Tile {
  return {
    position: { x: 0, y: 0 },
    terrainType: TileType.PLAINS,
    isRevealed: true,
    isLava: false,
    isLavaPreview: false,
    isRuin: false,
    isStrongholdRuin: false,
    buildingId: null,
    unitId: null,
    status: null,
    ...overrides,
  } as Tile;
}

describe('getTileActionHint', () => {
  it('prioritizes Stronghold ruins, ordinary ruins, then resource terrain', () => {
    expect(getTileActionHint(makeTile({
      isStrongholdRuin: true,
      isRuin: true,
      terrainType: TileType.FOREST,
    }))?.key).toBe('hud.tilePanel.strongholdRuinActionHint');
    expect(getTileActionHint(makeTile({ isRuin: true, terrainType: TileType.MOUNTAIN }))?.key)
      .toBe('hud.tilePanel.ruinActionHint');
    expect(getTileActionHint(makeTile({ terrainType: TileType.FOREST }))?.key)
      .toBe('hud.tilePanel.forestActionHint');
    expect(getTileActionHint(makeTile({ terrainType: TileType.MOUNTAIN }))?.key)
      .toBe('hud.tilePanel.mountainActionHint');
  });

  it('does not suggest construction on fog, lava, occupied buildings, or ordinary terrain', () => {
    expect(getTileActionHint(makeTile({ isRevealed: false, terrainType: TileType.FOREST }))).toBeNull();
    expect(getTileActionHint(makeTile({ isLava: true, isStrongholdRuin: true }))).toBeNull();
    expect(getTileActionHint(makeTile({ buildingId: 'existing', terrainType: TileType.FOREST }))).toBeNull();
    expect(getTileActionHint(makeTile())).toBeNull();
  });
});
