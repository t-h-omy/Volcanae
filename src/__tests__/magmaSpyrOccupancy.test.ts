import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { BuildingType, Faction, TileType, UnitTag } from '../types';
import type { GameState, Unit } from '../types';
import { generateInitialGameState } from '../mapGenerator';
import { corruptTerrain } from '../corruptionSystem';
import { useGameStore } from '../gameStore';
import { migrateState, SAVE_VERSION } from '../saveSystem';

function makeConstructorState(): { state: GameState; constructor: Unit } {
  const state = generateInitialGameState();
  const constructor = Object.values(state.units)[0];
  for (const row of state.grid) {
    for (const tile of row) tile.unitId = null;
  }
  constructor.faction = Faction.ENEMY;
  constructor.tags = [...constructor.tags, UnitTag.CORRUPT];
  constructor.hasConstructedThisTurn = false;
  constructor.hasMovedThisTurn = false;

  const target = state.grid[10][4];
  target.terrainType = TileType.MOUNTAIN;
  target.buildingId = null;
  target.unitId = constructor.id;
  constructor.position = { ...target.position };
  return { state, constructor };
}

describe('Magma Spyr constructor occupancy', () => {
  it('keeps its constructor on the original tile even when the first free neighbor is a canyon', () => {
    const { state, constructor } = makeConstructorState();
    state.grid[10][3].terrainType = TileType.CANYON;
    const events: Parameters<typeof corruptTerrain>[3] = [];

    const resolved = produce(state, (draft) => {
      corruptTerrain(draft, constructor.id, constructor.position, events);
    });

    const spyr = Object.values(resolved.buildings).find(
      (building) => building.type === BuildingType.MAGMASPYR,
    );
    expect(spyr?.position).toEqual(constructor.position);
    expect(resolved.units[constructor.id]?.position).toEqual(constructor.position);
    expect(resolved.grid[10][4].buildingId).toBe(spyr?.id);
    expect(resolved.grid[10][4].unitId).toBe(constructor.id);
    expect(resolved.grid[10][3].unitId).toBeNull();
    expect(resolved.units).toHaveProperty(constructor.id);
    expect(resolved.units[constructor.id]?.hasConstructedThisTurn).toBe(true);
    expect(events?.[0]).toMatchObject({ type: 'TILE_CORRUPTED', constructorUnitId: constructor.id });
  });

  it('does not remove the constructor when every adjacent tile is occupied', () => {
    const { state, constructor } = makeConstructorState();
    const neighbors = [
      [-1, 0], [1, 0], [0, -1], [0, 1],
      [-1, -1], [-1, 1], [1, -1], [1, 1],
    ];
    for (const [index, [dx, dy]] of neighbors.entries()) {
      const unit = {
        ...constructor,
        id: `occupant-${index}`,
        position: {         x: 4 + dx, y: 10 + dy },
        tags: [...constructor.tags],
        stats: { ...constructor.stats },
      };
      state.units[unit.id] = unit;
      state.grid[unit.position.y][unit.position.x].unitId = unit.id;
    }
    const events: Parameters<typeof corruptTerrain>[3] = [];

    const resolved = produce(state, (draft) => {
      corruptTerrain(draft, constructor.id, constructor.position, events);
    });

    expect(resolved.units[constructor.id]?.position).toEqual(constructor.position);
    expect(resolved.grid[10][4].unitId).toBe(constructor.id);
  });

  it('replays and repairs a saved co-located constructor without relocating it', () => {
    const { state, constructor } = makeConstructorState();
    const events: Parameters<typeof corruptTerrain>[3] = [];
    const resolved = produce(state, (draft) => {
      corruptTerrain(draft, constructor.id, constructor.position, events);
    });
    const event = events?.[0];
    expect(event?.type).toBe('TILE_CORRUPTED');
    if (!event || event.type !== 'TILE_CORRUPTED') throw new Error('Expected corruption event');

    const original = useGameStore.getState();
    try {
      useGameStore.setState(state);
      useGameStore.getState().applyEvent(event, { silent: true });
      expect(useGameStore.getState().grid[10][4]).toMatchObject({
        buildingId: event.building.id,
        unitId: constructor.id,
      });
      const migrated = migrateState({ version: SAVE_VERSION, state: structuredClone(resolved) });
      expect(migrated).not.toBeNull();
      expect(migrated!.grid[10][4]).toMatchObject({
        buildingId: event.building.id,
        unitId: constructor.id,
      });
      expect(migrated!.units[constructor.id]?.position).toEqual(constructor.position);
    } finally {
      useGameStore.setState(original);
    }
  });
});
