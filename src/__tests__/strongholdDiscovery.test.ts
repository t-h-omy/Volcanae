import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { BUILDING_DEFINITIONS } from '../gameConfig';
import { updateDiscovery } from '../discoverySystem';
import { generateInitialGameState } from '../mapGenerator';
import { constructBuilding } from '../constructionSystem';
import { initiateCapture } from '../captureSystem';
import { migrateState, SAVE_VERSION } from '../saveSystem';
import { BuildingType, Faction, UnitTag, UnitType, type Building, type GameState } from '../types';

function makeDiscoveryState(): GameState {
  const state = generateInitialGameState();
  state.units = {};
  state.buildings = {};
  for (const row of state.grid) {
    for (const tile of row) {
      tile.buildingId = null;
      tile.unitId = null;
      tile.isRevealed = false;
      tile.isLava = false;
    }
  }
  return state;
}

function placeBuilder(state: GameState, x: number, y: number) {
  const builder = Object.values(state.units)
    .find((unit) => unit.faction === Faction.PLAYER && unit.tags.includes(UnitTag.BUILDANDCAPTURE))!;
  for (const row of state.grid) {
    for (const tile of row) {
      tile.buildingId = null;
      tile.unitId = null;
      tile.isStrongholdRuin = false;
      tile.isRuin = false;
      tile.isLava = false;
    }
  }
  state.buildings = {};
  state.units = { [builder.id]: builder };
  builder.position = { x, y };
  builder.hasMovedThisTurn = false;
  builder.hasConstructedThisTurn = false;
  builder.hasCapturedThisTurn = false;
  builder.hasAttackedThisTurn = false;
  builder.hasDestroyedThisTurn = false;
  builder.hasTradedThisTurn = false;
  builder.lastMovedTurn = 0;
  delete builder.recruitmentActionGrants;
  state.resources.iron = Number.MAX_SAFE_INTEGER;
  state.resources.wood = Number.MAX_SAFE_INTEGER;
  state.grid[y][x].unitId = builder.id;
  return builder;
}

function makeBuilding(
  id: string,
  type: BuildingType,
  faction: Faction,
  x: number,
  y: number,
  discoverRadius: number,
): Building {
  return {
    id,
    type,
    faction,
    position: { x, y },
    discoverRadius,
  } as Building;
}

describe('Stronghold discovery radius', () => {
  it('uses the configured radius for generated and rebuilt Strongholds', () => {
    const generated = generateInitialGameState();
    const generatedStronghold = Object.values(generated.buildings)
      .find((building) => building.type === BuildingType.STRONGHOLD)!;
    expect(generatedStronghold.discoverRadius)
      .toBe(BUILDING_DEFINITIONS[BuildingType.STRONGHOLD].discoverRadius);

    const state = generateInitialGameState();
    const builder = placeBuilder(state, 5, 5);
    const tile = state.grid[builder.position.y][builder.position.x];
    tile.isStrongholdRuin = true;
    const oldBuildingIds = new Set(Object.keys(state.buildings));

    const rebuilt = produce(state, (draft) => {
      constructBuilding(draft, builder.id, builder.position, BuildingType.STRONGHOLD);
    });
    const newStronghold = Object.values(rebuilt.buildings)
      .find((building) => !oldBuildingIds.has(building.id))!;
    expect(newStronghold.discoverRadius)
      .toBe(BUILDING_DEFINITIONS[BuildingType.STRONGHOLD].discoverRadius);
  });

  it('keeps the configured radius when an enemy Stronghold is captured', () => {
    const state = generateInitialGameState();
    const capturer = placeBuilder(state, 5, 5);
    const enemyStronghold = makeBuilding(
      'enemy-stronghold',
      BuildingType.STRONGHOLD,
      Faction.ENEMY,
      capturer.position.x,
      capturer.position.y,
      BUILDING_DEFINITIONS[BuildingType.STRONGHOLD].discoverRadius,
    );
    state.buildings[enemyStronghold.id] = enemyStronghold;
    state.grid[capturer.position.y][capturer.position.x].buildingId = enemyStronghold.id;

    const captured = produce(state, (draft) => {
      initiateCapture(draft, capturer.id, enemyStronghold.id, true);
    });

    expect(captured.buildings[enemyStronghold.id]?.faction).toBe(Faction.PLAYER);
    expect(captured.buildings[enemyStronghold.id]?.discoverRadius)
      .toBe(BUILDING_DEFINITIONS[BuildingType.STRONGHOLD].discoverRadius);
  });

  it('repairs legacy Strongholds, reveals their new outer ring, and preserves discovery and other radii', () => {
    const state = makeDiscoveryState();
    const radius = BUILDING_DEFINITIONS[BuildingType.STRONGHOLD].discoverRadius;
    const strongholdPos = { x: radius, y: radius + 1 };
    const stronghold = makeBuilding(
      'old-stronghold',
      BuildingType.STRONGHOLD,
      Faction.PLAYER,
      strongholdPos.x,
      strongholdPos.y,
      radius - 1,
    );
    const farmRadius = BUILDING_DEFINITIONS[BuildingType.FARM].discoverRadius;
    const farm = makeBuilding('farm', BuildingType.FARM, Faction.PLAYER, 0, 20, farmRadius);
    state.buildings = { [stronghold.id]: stronghold, [farm.id]: farm };
    state.grid[strongholdPos.y][strongholdPos.x].buildingId = stronghold.id;
    state.grid[farm.position.y][farm.position.x].buildingId = farm.id;

    const permanentlyDiscovered = state.grid[strongholdPos.y][strongholdPos.x + radius + 2];
    permanentlyDiscovered.isRevealed = true;

    const loaded = migrateState({ version: SAVE_VERSION, state })!;
    expect(loaded.buildings[stronghold.id].discoverRadius).toBe(radius);
    expect(loaded.buildings[farm.id].discoverRadius).toBe(farmRadius);

    const discovered = produce(loaded, (draft) => {
      updateDiscovery(draft);
    });
    expect(discovered.grid[strongholdPos.y][strongholdPos.x + radius].isRevealed).toBe(true);
    expect(discovered.grid[strongholdPos.y][strongholdPos.x + radius + 1].isRevealed).toBe(false);
    expect(discovered.grid[strongholdPos.y][strongholdPos.x + radius + 2].isRevealed).toBe(true);
  });
});
