import type { GameState } from './types';

export function clearStaleTileUnitRefs(state: GameState): void {
  for (const row of state.grid) {
    for (const tile of row) {
      if (tile.unitId === null) continue;
      const position = state.units[tile.unitId]?.position;
      if (!position || position.x !== tile.position.x || position.y !== tile.position.y) {
        tile.unitId = null;
      }
    }
  }
}
