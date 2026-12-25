import { TileType, type Tile } from './types';
import type { TextRef } from './i18n/i18n';

type InspectedTile = Pick<
  Tile,
  'buildingId' | 'isLava' | 'isRevealed' | 'isRuin' | 'isStrongholdRuin' | 'terrainType'
>;

export function getTileActionHint(tile: InspectedTile): TextRef | null {
  if (!tile.isRevealed || tile.isLava || tile.buildingId !== null) return null;
  if (tile.isStrongholdRuin) return { key: 'hud.tilePanel.strongholdRuinActionHint' };
  if (tile.isRuin) return { key: 'hud.tilePanel.ruinActionHint' };
  if (tile.terrainType === TileType.FOREST) return { key: 'hud.tilePanel.forestActionHint' };
  if (tile.terrainType === TileType.MOUNTAIN) return { key: 'hud.tilePanel.mountainActionHint' };
  return null;
}
