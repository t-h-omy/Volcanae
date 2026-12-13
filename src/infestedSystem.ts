import type { Draft } from 'immer';
import type { GameState, Position, Unit } from './types';
import { Faction, TileStatus, UnitTag, UnitType } from './types';
import { CORRUPTED_QORK, MAGE, XP } from './gameConfig';
import type { GameEvent } from './gameEvents';
import { applyUnitDamage, getUnitDamageOutcome } from './unitDamage';
import { canGrantXp, grantXp } from './levelSystem';
import { recordKhyronKill } from './khyronSystem';
import { applyTileStatus, isStatusAllowedOnTerrain } from './tileStatusSystem';
import { tryLeaveGravestone } from './combatSystem';
import { recordGameplayResourceTransaction } from './gameplayResourceCapture';

type InfestedDeathSnapshot = Pick<Unit, 'id' | 'faction' | 'type' | 'position' | 'tags' | 'stats' | 'infestedByMageId' | 'infestedDeathEffectResolved'>;
interface DeathResolutionContext {
  resolvedInfestedIds: Set<string>;
  resolvedQorkIds: Set<string>;
}

function snapshotUnit(unit: Unit | Draft<Unit>): InfestedDeathSnapshot {
  return {
    id: unit.id,
    faction: unit.faction,
    type: unit.type,
    position: { ...unit.position },
    tags: [...unit.tags],
    stats: { ...unit.stats },
    infestedByMageId: unit.infestedByMageId,
    infestedDeathEffectResolved: unit.infestedDeathEffectResolved,
  };
}

function creditBurstKill(
  state: Draft<GameState>,
  victim: InfestedDeathSnapshot,
  sourceMageId: string | null,
  countPlayerLoss = true,
  events?: GameEvent[],
): void {
  if (victim.faction === Faction.PLAYER) {
    if (countPlayerLoss) state.gameStats.unitsLost += 1;
  } else if (sourceMageId && state.units[sourceMageId]?.faction === Faction.PLAYER) {
    state.gameStats.unitsKilled += 1;
  }

  if (victim.type === UnitType.CAVE_MONSTER) {
    state.activeCaveEncounters = state.activeCaveEncounters.filter(
      (encounter) => encounter.monsterId !== victim.id,
    );
  }

  const mage = sourceMageId ? state.units[sourceMageId] : null;
  if (mage) recordKhyronKill(state, mage.id, victim.faction, victim.tags, victim.stats.attackRange);
  if (mage && canGrantXp(mage.type, mage.xp, mage.tags)) {
    grantXp(state, mage.id, XP.KILL_UNIT, true);
  }
  if (
    mage?.faction === Faction.PLAYER
    && victim.faction === Faction.ENEMY
    && victim.type === UnitType.EMBER_DEMON
  ) {
    state.arcaneCrystals += MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD;
    recordGameplayResourceTransaction({
      resource: 'CRYSTALS',
      amount: MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD,
      source: 'EMBER_DEMON_KILL',
      entityId: victim.id,
      entityKind: 'unit',
    }, undefined, events);
  }
}

function queueBrandmarkTransform(
  state: Draft<GameState>,
  unit: Draft<Unit>,
  position: Position,
): void {
  unit.stats.currentHp = 0;
  unit.infestedDeathEffectResolved = true;
  if (!state.pendingBrandmarkTransforms.some((pending) => pending.unitId === unit.id)) {
    state.pendingBrandmarkTransforms.push({ unitId: unit.id, position: { ...position } });
  }
}

function resolveDeath(
  state: Draft<GameState>,
  deceased: InfestedDeathSnapshot,
  events: GameEvent[] | undefined,
  context: DeathResolutionContext,
): void {
  if (
    !deceased.tags.includes(UnitTag.INFESTED)
    || deceased.infestedDeathEffectResolved
    || context.resolvedInfestedIds.has(deceased.id)
  ) return;
  context.resolvedInfestedIds.add(deceased.id);
  deceased.infestedDeathEffectResolved = true;

  const sourceMageId = deceased.infestedByMageId ?? null;
  const deathsFromBurst: InfestedDeathSnapshot[] = [];

  for (let y = deceased.position.y - 1; y <= deceased.position.y + 1; y++) {
    for (let x = deceased.position.x - 1; x <= deceased.position.x + 1; x++) {
      if (x === deceased.position.x && y === deceased.position.y) continue;
      const tile = state.grid[y]?.[x];
      const target = tile?.unitId ? state.units[tile.unitId] : null;
      // Already-dead targets may be awaiting their own queued death resolution.
      if (!tile || !target || target.stats.currentHp <= 0) continue;

      const damage = MAGE.INFESTED_DEATH_BURST_DAMAGE;
      const outcome = getUnitDamageOutcome(target, damage);
      if (events && damage > 0) {
        events.push({
          type: 'TILE_DAMAGE',
          unitId: target.id,
          position: { x, y },
          amount: Math.min(damage, target.stats.currentHp),
          damageAmount: damage,
          damageSource: 'INFESTED',
        });
      }
      if (damage > 0) applyUnitDamage(target, damage);
      if (outcome.died) {
        const snapshot = snapshotUnit(target);
        target.infestedDeathEffectResolved = true;
        if (target.tags.includes(UnitTag.BRANDMARKED)) {
          queueBrandmarkTransform(state, target, { x, y });
          creditBurstKill(state, snapshot, sourceMageId, false, events);
        } else {
          tile.unitId = null;
          delete state.units[target.id];
          tryLeaveGravestone(state, target, { x, y });
          creditBurstKill(state, snapshot, sourceMageId, true, events);
        }
        deathsFromBurst.push(snapshot);
      }
    }
  }

  for (let y = deceased.position.y - 1; y <= deceased.position.y + 1; y++) {
    for (let x = deceased.position.x - 1; x <= deceased.position.x + 1; x++) {
      if (x === deceased.position.x && y === deceased.position.y) continue;
      const tile = state.grid[y]?.[x];
      const target = tile?.unitId ? state.units[tile.unitId] : null;
      if (!target || target.stats.currentHp <= 0) continue;
      if (!target.tags.includes(UnitTag.INFESTED)) {
        target.tags.push(UnitTag.INFESTED);
        target.infestedByMageId = sourceMageId;
        target.infestedDeathEffectResolved = false;
      }
    }
  }

  for (const burstDeath of deathsFromBurst) {
    if (events) {
      events.push({
        type: 'UNIT_DEATH',
        unitId: burstDeath.id,
        position: { ...burstDeath.position },
        faction: burstDeath.faction,
      });
      if (burstDeath.type === UnitType.CAVE_MONSTER) {
        events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: burstDeath.id });
      }
    }
    resolveUnitDeathEffects(state, burstDeath, events, context);
  }
}

function resolveQorkDeathBurst(
  state: Draft<GameState>,
  deceased: InfestedDeathSnapshot,
  events: GameEvent[] | undefined,
  context: DeathResolutionContext,
): void {
  if (context.resolvedQorkIds.has(deceased.id)) return;
  context.resolvedQorkIds.add(deceased.id);
  const tile = state.grid[deceased.position.y]?.[deceased.position.x];
  const corruptionEvents: GameEvent[] = [];
  if (tile && isStatusAllowedOnTerrain(tile.terrainType, TileStatus.CORRUPTED)) {
    applyTileStatus(state, deceased.position, TileStatus.CORRUPTED, corruptionEvents);
  } else if (tile) {
    corruptionEvents.push({
      type: 'CORRUPTION_FIZZLE',
      position: { ...deceased.position },
    });
  }

  const damagedUnitIds: string[] = [];
  const damagedEvents: GameEvent[] = [];
  const burstDeaths: InfestedDeathSnapshot[] = [];
  for (let y = deceased.position.y - 1; y <= deceased.position.y + 1; y++) {
    for (let x = deceased.position.x - 1; x <= deceased.position.x + 1; x++) {
      const targetTile = state.grid[y]?.[x];
      const target = targetTile?.unitId ? state.units[targetTile.unitId] : null;
      if (!target || target.id === deceased.id || target.stats.currentHp <= 0 || target.tunnelState === 'UNDERGROUND') continue;

      const outcome = getUnitDamageOutcome(target, CORRUPTED_QORK.DEATH_EXPLOSION_DAMAGE);
      const amount = Math.min(CORRUPTED_QORK.DEATH_EXPLOSION_DAMAGE, target.stats.currentHp);
      applyUnitDamage(target, CORRUPTED_QORK.DEATH_EXPLOSION_DAMAGE);
      damagedUnitIds.push(target.id);
      damagedEvents.push({
        type: 'TILE_DAMAGE',
        unitId: target.id,
        position: { x, y },
        amount,
        damageAmount: CORRUPTED_QORK.DEATH_EXPLOSION_DAMAGE,
        damageSource: 'QORK_EXPLOSION',
      });
      if (!outcome.died) continue;

      const snapshot = snapshotUnit(target);
      target.infestedDeathEffectResolved = true;
      if (target.tags.includes(UnitTag.BRANDMARKED)) {
        queueBrandmarkTransform(state, target, { x, y });
      } else {
        if (targetTile) targetTile.unitId = null;
        delete state.units[target.id];
        tryLeaveGravestone(state, target, { x, y });
        if (target.faction === Faction.PLAYER) {
          state.gameStats.unitsLost += 1;
        } else if (deceased.faction === Faction.PLAYER) {
          state.gameStats.unitsKilled += 1;
        }
      }
      if (target.type === UnitType.CAVE_MONSTER) {
        state.activeCaveEncounters = state.activeCaveEncounters.filter(
          (encounter) => encounter.monsterId !== target.id,
        );
      }
      burstDeaths.push(snapshot);
    }
  }

  events?.push({
    type: 'QORK_DEATH_BURST',
    unitId: deceased.id,
    position: { ...deceased.position },
    faction: deceased.faction,
    damagedUnitIds,
  });
  if (events) events.push(...corruptionEvents, ...damagedEvents);
  for (const burstDeath of burstDeaths) {
    if (events) {
      events.push({
        type: 'UNIT_DEATH',
        unitId: burstDeath.id,
        position: { ...burstDeath.position },
        faction: burstDeath.faction,
      });
      if (burstDeath.type === UnitType.CAVE_MONSTER) {
        events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: burstDeath.id });
      }
    }
  }
  for (const burstDeath of burstDeaths) {
    resolveUnitDeathEffects(state, burstDeath, events, context);
  }
}

function resolveUnitDeathEffects(
  state: Draft<GameState>,
  deceased: InfestedDeathSnapshot,
  events: GameEvent[] | undefined,
  context: DeathResolutionContext,
): void {
  if (deceased.type === UnitType.CORRUPTED_QORK && !deceased.infestedDeathEffectResolved) {
    resolveQorkDeathBurst(state, deceased, events, context);
  }
  resolveDeath(state, deceased, events, context);
}

/** Resolves a true Infested death after the caller has removed it and emitted UNIT_DEATH. */
export function resolveInfestedDeath(
  state: Draft<GameState>,
  deceased: Unit | Draft<Unit>,
  events?: GameEvent[],
): void {
  const snapshot = snapshotUnit(deceased);
  deceased.infestedDeathEffectResolved = true;
  resolveUnitDeathEffects(state, snapshot, events, {
    resolvedInfestedIds: new Set(),
    resolvedQorkIds: new Set(),
  });
}

/** Clears infection only when this unit itself receives kill credit. */
export function clearInfestedOnCreditedKill(
  state: Draft<GameState>,
  killerId: string,
): void {
  const killer = state.units[killerId];
  if (!killer?.tags.includes(UnitTag.INFESTED)) return;
  killer.tags = killer.tags.filter((tag) => tag !== UnitTag.INFESTED);
  killer.infestedByMageId = null;
  killer.infestedDeathEffectResolved = false;
}

export function processInfestedFactionTurn(
  state: Draft<GameState>,
  faction: Faction,
  events: GameEvent[],
): void {
  const unitIds = Object.values(state.units)
    .filter((unit) => unit.faction === faction && unit.tags.includes(UnitTag.INFESTED))
    .map((unit) => unit.id)
    .sort();

  for (const unitId of unitIds) {
    const unit = state.units[unitId];
    if (!unit) continue;
    const position: Position = { ...unit.position };
    const damage = Math.min(MAGE.INFESTED_HP_LOSS_PER_TURN, unit.stats.currentHp);
    const outcome = applyUnitDamage(unit, MAGE.INFESTED_HP_LOSS_PER_TURN);
    events.push({
      type: 'TILE_DAMAGE',
      unitId,
      position,
      amount: damage,
      damageAmount: MAGE.INFESTED_HP_LOSS_PER_TURN,
      damageSource: 'INFESTED',
    });
    if (!outcome.died) continue;

    const deceased = snapshotUnit(unit);
    unit.infestedDeathEffectResolved = true;
    if (unit.tags.includes(UnitTag.BRANDMARKED)) {
      queueBrandmarkTransform(state, unit, position);
      creditBurstKill(state, deceased, deceased.infestedByMageId ?? null, false, events);
      events.push({
        type: 'UNIT_DEATH',
        unitId,
        position,
        faction: deceased.faction,
      });
      if (deceased.type === UnitType.CAVE_MONSTER) {
        events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: unitId });
      }
      resolveUnitDeathEffects(state, deceased, events, {
        resolvedInfestedIds: new Set(),
        resolvedQorkIds: new Set(),
      });
      continue;
    }
    const tile = state.grid[position.y]?.[position.x];
    if (tile?.unitId === unitId) tile.unitId = null;
    delete state.units[unitId];
    tryLeaveGravestone(state, deceased, position);
    creditBurstKill(state, deceased, deceased.infestedByMageId ?? null, true, events);
    events.push({
      type: 'UNIT_DEATH',
      unitId,
      position,
      faction: deceased.faction,
    });
    if (deceased.type === UnitType.CAVE_MONSTER) {
      events.push({ type: 'CAVE_MONSTER_KILLED', monsterId: unitId });
    }
    resolveUnitDeathEffects(state, deceased, events, {
      resolvedInfestedIds: new Set(),
      resolvedQorkIds: new Set(),
    });
  }
}
