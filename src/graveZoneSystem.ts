import { isDraft, type Draft } from 'immer';
import { MAGE, MAP } from './gameConfig';
import { BuildingType, Faction, GraveZone, UnitTag, UnitType } from './types';
import type { Building, GameState, GraveZoneCell, Position, Unit } from './types';
export type { GraveZoneCell } from './types';
import type { GameEvent } from './gameEvents';
import { isTileWithinEdgeCircleRange } from './rangeUtils';
import { applyUnitDamage } from './unitDamage';
import { recordGameplayResourceTransaction } from './gameplayResourceCapture';
import { cannotReceiveHealing } from './unitTraits';
import { handleBrandmarkedUnitDeath, tryLeaveGravestone } from './combatSystem';
import { resolveInfestedDeath } from './infestedSystem';

const zoneMapCache = new WeakMap<Record<string, Building>, ReadonlyMap<string, GraveZoneCell>>();

export function getGraveZoneMap(buildings: Record<string, Building>): ReadonlyMap<string, GraveZoneCell> {
  const draft = isDraft(buildings);
  if (!draft) {
    const cached = zoneMapCache.get(buildings);
    if (cached) return cached;
  }
  const map = new Map<string, GraveZoneCell>();
  for (const grave of Object.values(buildings)) {
    if (grave.type !== BuildingType.GRAVESTONE || grave.faction !== Faction.PLAYER || !grave.graveZone) continue;
    const { x, y } = grave.position;
    const order = grave.graveZoneOrder ?? 0;
    for (let ty = Math.max(0, y - MAGE.GRAVE_ZONE_RADIUS); ty <= Math.min(MAP.GRID_HEIGHT - 1, y + MAGE.GRAVE_ZONE_RADIUS); ty++) {
      for (let tx = Math.max(0, x - MAGE.GRAVE_ZONE_RADIUS); tx <= Math.min(MAP.GRID_WIDTH - 1, x + MAGE.GRAVE_ZONE_RADIUS); tx++) {
        if (!isTileWithinEdgeCircleRange(x, y, tx, ty, MAGE.GRAVE_ZONE_RADIUS)) continue;
        const key = `${tx},${ty}`;
        const existing = map.get(key);
        if (!existing || order > existing.order) {
          map.set(key, { zone: grave.graveZone, sourceX: x, sourceY: y, order });
        }
      }
    }
  }
  if (!draft) zoneMapCache.set(buildings, map);
  return map;
}

export function getGraveZoneAt(state: GameState | Draft<GameState>, position: Position): GraveZone | null {
  return getGraveZoneMap(state.buildings).get(`${position.x},${position.y}`)?.zone ?? null;
}

export function applyGraveZone(state: Draft<GameState>, graveId: string, zone: GraveZone): boolean {
  const grave = state.buildings[graveId];
  if (!grave || grave.type !== BuildingType.GRAVESTONE || grave.faction !== Faction.PLAYER || grave.graveZone === zone) return false;
  state.graveZoneCounter = (state.graveZoneCounter ?? 0) + 1;
  grave.graveZone = zone;
  grave.graveZoneOrder = state.graveZoneCounter;
  return true;
}

export function processEmberRotTick(state: Draft<GameState>, events: GameEvent[]): void {
  const map = getGraveZoneMap(state.buildings);
  const ids = Object.values(state.units)
    .filter((unit) => unit.stats.currentHp > 0 && unit.tags.includes(UnitTag.LAVA)
      && map.get(`${unit.position.x},${unit.position.y}`)?.zone === GraveZone.EMBER_ROT)
    .map((unit) => unit.id).sort();
  const hits: Extract<GameEvent, { type: 'EMBER_ROT_TICK' }>['hits'] = [];
  const deaths: string[] = [];
  for (const id of ids) {
    const unit = state.units[id];
    const amount = Math.min(MAGE.EMBER_ROT_DAMAGE_PER_TURN, unit.stats.currentHp);
    const outcome = applyUnitDamage(unit, MAGE.EMBER_ROT_DAMAGE_PER_TURN);
    hits.push({ unitId: id, position: { ...unit.position }, amount, damageAmount: MAGE.EMBER_ROT_DAMAGE_PER_TURN });
    if (outcome.died) deaths.push(id);
  }
  if (hits.length) events.push({ type: 'EMBER_ROT_TICK', hits });
  for (const id of deaths) {
    const unit = state.units[id];
    if (!unit) continue;
    const position = { ...unit.position };
    const deceased = { ...unit, position, stats: { ...unit.stats }, tags: [...unit.tags] } as Unit;
    if (deceased.faction === Faction.ENEMY && deceased.type === UnitType.EMBER_DEMON) {
      state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
      recordGameplayResourceTransaction({
        resource: 'CRYSTALS',
        amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
        source: 'EMBER_DEMON_KILL',
        entityId: deceased.id,
        entityKind: 'unit',
      }, undefined, events);
    }
    if (unit.tags.includes(UnitTag.BRANDMARKED)) {
      resolveInfestedDeath(state, unit, events);
      handleBrandmarkedUnitDeath(state, unit);
      if (deceased.faction === Faction.ENEMY) state.gameStats.unitsKilled += 1;
      continue;
    }
    const tile = state.grid[position.y]?.[position.x];
    if (tile?.unitId === id) tile.unitId = null;
    delete state.units[id];
    events.push({ type: 'UNIT_DEATH', unitId: id, position, faction: deceased.faction });
    resolveInfestedDeath(state, deceased, events);
    tryLeaveGravestone(state, deceased, position);
    if (deceased.faction === Faction.PLAYER) state.gameStats.unitsLost += 1;
    else if (deceased.faction === Faction.ENEMY) state.gameStats.unitsKilled += 1;
  }
}

export function processGraveBlessingTick(state: Draft<GameState>, events: GameEvent[]): void {
  const map = getGraveZoneMap(state.buildings);
  const heals: Extract<GameEvent, { type: 'GRAVE_BLESSING_HEALING' }>['heals'] = [];
  for (const unit of Object.values(state.units).sort((a, b) => a.id.localeCompare(b.id))) {
    if (unit.faction !== Faction.PLAYER || unit.stats.currentHp <= 0 || cannotReceiveHealing(unit)
      || map.get(`${unit.position.x},${unit.position.y}`)?.zone !== GraveZone.GRAVE_BLESSING) continue;
    const amount = Math.min(MAGE.GRAVE_BLESSING_HEAL_PER_TURN, unit.stats.maxHp - unit.stats.currentHp);
    if (amount <= 0) continue;
    unit.stats.currentHp += amount;
    heals.push({ unitId: unit.id, position: { ...unit.position }, amount });
  }
  if (heals.length) events.push({ type: 'GRAVE_BLESSING_HEALING', heals });
}
