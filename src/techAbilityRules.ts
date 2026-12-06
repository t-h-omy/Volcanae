import { ABILITIES } from './gameConfig';
import { Faction, TechFlag, type GameState, type Unit } from './types';

export function isHoldGroundActive(state: GameState, unit: Unit): boolean {
  if (unit.faction !== Faction.PLAYER || !state.techFlags.includes(TechFlag.HOLD_GROUND)) return false;
  const buildingId = state.grid[unit.position.y]?.[unit.position.x]?.buildingId;
  return !!buildingId && state.buildings[buildingId]?.faction === Faction.PLAYER;
}

export function isToTheFrontActive(state: GameState, unit: Unit): boolean {
  if (unit.faction !== Faction.PLAYER || !state.techFlags.includes(TechFlag.TO_THE_FRONT)) return false;
  return Object.values(state.units).some((other) =>
    other.faction === Faction.PLAYER &&
    unit.position.y - other.position.y > ABILITIES.TO_THE_FRONT_MIN_DISTANCE
  );
}
