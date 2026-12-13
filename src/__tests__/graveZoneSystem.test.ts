import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { ARCANE_RESEARCH_COST_BY_DEPTH, TECH_TREE } from '../../config/tech';
import { CRYSTAL_CHAMBER_CONFIG, MAGE, MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { applyGraveZone, getGraveZoneAt, getGraveZoneMap, processEmberRotTick, processGraveBlessingTick } from '../graveZoneSystem';
import { castSpell, explainInvalidSpellTarget, getValidSpellTargets } from '../spellSystem';
import { collectResources } from '../resourceSystem';
import { runEnemyTurn } from '../enemySystem';
import { useGameStore } from '../gameStore';
import { isTileWithinEdgeCircleRange } from '../rangeUtils';
import { BuildingType, DestroyBehavior, Faction, GraveZone, SpellId, TechFlag, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Position, Unit } from '../types';
import type { GameEvent } from '../gameEvents';

function unit(id: string, type: UnitType, position: Position, faction: Faction = Faction.PLAYER, tags: UnitTag[] = []): Unit {
  const def = UNIT_DEFINITIONS[type];
  return {
    id, type, faction, position,
    stats: { maxHp: def.maxHp, currentHp: def.maxHp, attack: def.attack, defense: def.defense,
      moveRange: def.moveRange, attackRange: def.attackRange, discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange ?? 0, movementActions: def.movementActions ?? 1 },
    tags: [...def.tags, ...tags], hasMovedThisTurn: false, hasAttackedThisTurn: false,
    hasCapturedThisTurn: false, hasTradedThisTurn: false, hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false, hasUsedPostAttackMoveThisTurn: false, bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0, xp: 0, level: 1, pinnedUntilTurn: 0, distractionDefPenalty: 0, lastMovedTurn: 0,
  };
}

function grave(id: string, position: Position, zone?: GraveZone, order = 0): Building {
  return {
    id, type: BuildingType.GRAVESTONE, faction: Faction.PLAYER, position,
    hp: 100, maxHp: 100, specialistSlot: null, isDisabledForTurns: 0, wasAttackedLastEnemyTurn: false,
    captureProgress: 0, isBeingCapturedBy: null, discoverRadius: 0, turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false, combatStats: null, hasAttackedThisTurn: false, tags: [],
    consumesUnitOnCapture: false, populationCount: 0, populationCap: 0, populationGrowthCounter: 0,
    strongholdNobles: 0, emberSpawnCounter: 0, recruitmentQueue: null, destroyBehavior: DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0, spawnCooldownRemaining: 0, lastRecruitmentTurn: 0,
    graveZone: zone, graveZoneOrder: order,
  };
}

function state(units: Unit[], graves: Building[]): GameState {
  const state = generateInitialGameState();
  state.units = Object.fromEntries(units.map((u) => [u.id, u]));
  state.buildings = Object.fromEntries(graves.map((b) => [b.id, b]));
  for (const row of state.grid) for (const tile of row) {
    tile.isRevealed = true;
    tile.unitId = null;
    tile.buildingId = null;
    tile.terrainType = TileType.PLAINS;
    tile.isLava = false;
    tile.isRuin = false;
    tile.isStrongholdRuin = false;
    tile.status = null;
  }
  for (const u of units) state.grid[u.position.y][u.position.x].unitId = u.id;
  for (const b of graves) state.grid[b.position.y][b.position.x].buildingId = b.id;
  state.arcaneCrystals = 100;
  state.unlockedSpells = [SpellId.EMBER_ROT, SpellId.GRAVE_BLESSING, SpellId.RAISE_SKELETON];
  state.graveZoneCounter = Math.max(0, ...graves.map((b) => b.graveZoneOrder ?? 0));
  state.lavaFrontRow = MAP.GRID_HEIGHT;
  state.spawnFreezeUntilTurn = 999;
  return state;
}

describe('grave zones', () => {
  it('uses the configured research costs and prerequisites', () => {
    expect(TECH_TREE.find((n) => n.id === 'GRAVE_BLESSING')).toMatchObject({
      requires: ['DEATHS_DOOR'], cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
      effects: [{ type: 'UNLOCK_SPELL', spellId: SpellId.GRAVE_BLESSING }],
    });
    expect(TECH_TREE.find((n) => n.id === 'EMBER_ROT')).toMatchObject({
      requires: ['GRAVE_TRAP'], cost: ARCANE_RESEARCH_COST_BY_DEPTH[3],
      effects: [{ type: 'UNLOCK_SPELL', spellId: SpellId.EMBER_ROT }],
    });
  });

  it('clips edge-circle zones, picks the newest zone and caches only non-drafts', () => {
    const a = grave('a', { x: 0, y: 0 }, GraveZone.EMBER_ROT, 1);
    const b = grave('b', { x: 1, y: 0 }, GraveZone.GRAVE_BLESSING, 2);
    const enemy = { ...grave('enemy', { x: 3, y: 0 }, GraveZone.EMBER_ROT, 3), faction: Faction.ENEMY };
    const s = state([], [a, b, enemy]);
    const map = getGraveZoneMap(s.buildings);
    expect(getGraveZoneMap(s.buildings)).toBe(map);
    expect(map.get('0,0')).toEqual({ zone: GraveZone.GRAVE_BLESSING, sourceX: 1, sourceY: 0, order: 2 });
    expect([...map.keys()].every((key) => {
      const [x, y] = key.split(',').map(Number);
      return x >= 0 && x < MAP.GRID_WIDTH && y >= 0 && y < MAP.GRID_HEIGHT
        && (isTileWithinEdgeCircleRange(0, 0, x, y, MAGE.GRAVE_ZONE_RADIUS)
          || isTileWithinEdgeCircleRange(1, 0, x, y, MAGE.GRAVE_ZONE_RADIUS));
    })).toBe(true);
    produce(s, (draft) => {
      const first = getGraveZoneMap(draft.buildings);
      expect(applyGraveZone(draft, 'a', GraveZone.GRAVE_BLESSING)).toBe(true);
      expect(getGraveZoneMap(draft.buildings)).not.toBe(first);
      expect(getGraveZoneMap(draft.buildings).get('0,0')?.sourceX).toBe(0);
    });
  });

  it('casts on revealed occupied player graves, rejects repeats, replaces and removes zones on raising', () => {
    const mage = unit('mage', UnitType.NECROMANCER, { x: 5, y: 5 });
    const occupant = unit('occupant', UnitType.SPEARMAN, { x: 6, y: 5 });
    const s = state([mage, occupant], [grave('grave', occupant.position)]);
    expect(getValidSpellTargets(s, mage.id, SpellId.EMBER_ROT)).toContainEqual(occupant.position);
    const rot = produce(s, (draft) => { expect(castSpell(draft, mage.id, SpellId.EMBER_ROT, occupant.position)).toBe(true); });
    expect(explainInvalidSpellTarget(rot, mage.id, SpellId.EMBER_ROT, occupant.position))
      .toEqual({ key: 'reason.spell.graveZoneAlready' });
    expect(getValidSpellTargets(rot, mage.id, SpellId.EMBER_ROT)).not.toContainEqual(occupant.position);
    const blessing = produce(rot, (draft) => { expect(castSpell(draft, mage.id, SpellId.GRAVE_BLESSING, occupant.position)).toBe(true); });
    expect(blessing.buildings.grave.graveZoneOrder).toBe((rot.graveZoneCounter ?? 0) + 1);
    const ready = produce(blessing, (draft) => {
      delete draft.units.occupant;
      draft.grid[occupant.position.y][occupant.position.x].unitId = null;
    });
    const raised = produce(ready, (draft) => { expect(castSpell(draft, mage.id, SpellId.RAISE_SKELETON, occupant.position)).toBe(true); });
    expect(getGraveZoneAt(raised, occupant.position)).toBeNull();
    const hidden = produce(s, (draft) => { draft.grid[5][6].isRevealed = false; });
    expect(getValidSpellTargets(hidden, mage.id, SpellId.EMBER_ROT)).not.toContainEqual(occupant.position);
    const enemy = produce(s, (draft) => { draft.buildings.grave.faction = Faction.ENEMY; });
    expect(getValidSpellTargets(enemy, mage.id, SpellId.EMBER_ROT)).not.toContainEqual(occupant.position);
    const distant = produce(s, (draft) => {
      draft.units.mage.position = { x: 0, y: 0 };
    });
    expect(getValidSpellTargets(distant, mage.id, SpellId.EMBER_ROT)).not.toContainEqual(occupant.position);
  });

  it('uses the winning overlapping zone only and emits no empty tick events', () => {
    const lava = unit('lava', UnitType.LAVA_GRUNT, { x: 5, y: 5 });
    lava.stats.currentHp -= MAGE.GRAVE_BLESSING_HEAL_PER_TURN;
    const branded = unit('branded', UnitType.LAVA_GRUNT, { x: 7, y: 5 }, Faction.PLAYER, [UnitTag.BRANDMARKED]);
    branded.stats.currentHp -= MAGE.GRAVE_BLESSING_HEAL_PER_TURN;
    const s = state([lava, branded], [grave('rot', lava.position, GraveZone.EMBER_ROT, 1),
      grave('blessing', { x: 6, y: 5 }, GraveZone.GRAVE_BLESSING, 2)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => {
      processEmberRotTick(draft, events);
      processGraveBlessingTick(draft, events);
    });
    expect(result.units.lava.stats.currentHp).toBe(lava.stats.maxHp);
    expect(result.units[branded.id].stats.currentHp).toBe(branded.stats.currentHp);
    expect(events.map((event) => event.type)).toEqual(['GRAVE_BLESSING_HEALING']);
    expect(events[0]).toMatchObject({ type: 'GRAVE_BLESSING_HEALING', heals: [{ unitId: lava.id }] });
  });

  it('damages lava units once across overlapping zones, regardless of faction, with protections and grouped events', () => {
    const player = unit('a', UnitType.LAVA_GRUNT, { x: 5, y: 5 });
    const enemy = unit('b', UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    const shielded = unit('c', UnitType.LAVA_GRUNT, { x: 5, y: 6 }, Faction.ENEMY, [UnitTag.STONE_SKIN]);
    shielded.stoneSkinHp = MAGE.EMBER_ROT_DAMAGE_PER_TURN;
    const immortal = unit('d', UnitType.LAVA_GRUNT, { x: 6, y: 6 }, Faction.ENEMY, [UnitTag.DEATHLESS]);
    immortal.stats.currentHp = 1;
    const arcane = unit('e', UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    arcane.arcaneShieldHp = MAGE.EMBER_ROT_DAMAGE_PER_TURN;
    const s = state([enemy, player, shielded, immortal, arcane], [grave('g1', { x: 5, y: 5 }, GraveZone.EMBER_ROT, 1), grave('g2', { x: 6, y: 5 }, GraveZone.EMBER_ROT, 2)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    expect(result.units.a.stats.currentHp).toBe(player.stats.currentHp - MAGE.EMBER_ROT_DAMAGE_PER_TURN);
    expect(result.units.b.stats.currentHp).toBe(enemy.stats.currentHp - MAGE.EMBER_ROT_DAMAGE_PER_TURN);
    expect(result.units.c.stats.currentHp).toBe(shielded.stats.currentHp);
    expect(result.units.d.stats.currentHp).toBe(MAGE.DEATHLESS_MINIMUM_HP);
    expect(result.units.e.stats.currentHp).toBe(arcane.stats.currentHp);
    expect(result.units.e.arcaneShieldHp).toBeUndefined();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'EMBER_ROT_TICK', hits: [{ unitId: 'a' }, { unitId: 'b' }, { unitId: 'c' }, { unitId: 'd' }, { unitId: 'e' }] });
  });

  it('counts enemy brandmarked and ordinary player deaths without recounting on transform', () => {
    const enemy = unit('a', UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY, [UnitTag.BRANDMARKED]);
    const player = unit('b', UnitType.LAVA_GRUNT, { x: 6, y: 5 });
    enemy.stats.currentHp = player.stats.currentHp = 1;
    const s = state([enemy, player], [grave('g', { x: 5, y: 5 }, GraveZone.EMBER_ROT, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    expect(result.gameStats.unitsKilled).toBe(s.gameStats.unitsKilled + 1);
    expect(result.gameStats.unitsLost).toBe(s.gameStats.unitsLost + 1);
    expect(result.units.b).toBeUndefined();
    const previous = useGameStore.getState();
    try {
      useGameStore.setState(result);
      useGameStore.getState().finalizeBrandmarkTransforms();
      expect(useGameStore.getState().gameStats.unitsLost).toBe(s.gameStats.unitsLost + 1);
    } finally {
      useGameStore.setState(previous, true);
    }
  });

  it('creates a grave for a marked lava victim after its death event', () => {
    const victim = unit('victim', UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY, [UnitTag.GRAVE_MARKED]);
    victim.stats.currentHp = 1;
    const s = state([victim], [grave('source', { x: 5, y: 5 }, GraveZone.EMBER_ROT, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    const graveId = result.grid[5][6].buildingId;
    expect(graveId && result.buildings[graveId]).toMatchObject({
      type: BuildingType.GRAVESTONE, faction: Faction.PLAYER,
    });
    expect(events.map((event) => event.type)).toEqual(['EMBER_ROT_TICK', 'UNIT_DEATH']);
  });

  it('awards crystals for hostile Ember Demons killed by player zones, not friendly ones', () => {
    const enemy = unit('enemy', UnitType.EMBER_DEMON, { x: 5, y: 5 }, Faction.ENEMY);
    const friendly = unit('friendly', UnitType.EMBER_DEMON, { x: 6, y: 5 });
    enemy.stats.currentHp = friendly.stats.currentHp = 1;
    const s = state([enemy, friendly], [grave('source', enemy.position, GraveZone.EMBER_ROT, 1)]);
    const result = produce(s, (draft) => processEmberRotTick(draft, []));
    expect(result.arcaneCrystals).toBe(s.arcaneCrystals + MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD);
    expect(result.gameStats.unitsKilled).toBe(s.gameStats.unitsKilled + 1);
    expect(result.gameStats.unitsLost).toBe(s.gameStats.unitsLost + 1);
  });

  it.each(['DIGGING_IN', 'UNDERGROUND', 'EMERGING'] as const)('damages %s lava units without removing the surface occupant', (tunnelState) => {
    const underground = unit('underground', UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    underground.tunnelState = tunnelState;
    underground.stats.currentHp = 1;
    const occupant = unit('occupant', UnitType.SPEARMAN, underground.position);
    const s = state([underground, occupant], [grave('source', underground.position, GraveZone.EMBER_ROT, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    expect(result.units.underground).toBeUndefined();
    expect(result.grid[5][5].unitId).toBe(occupant.id);
    expect(events[0]).toMatchObject({ type: 'EMBER_ROT_TICK', hits: [{ unitId: underground.id }] });
  });

  it('counts each rot death once when an infested victim dies alongside a demon', () => {
    const infested = unit('a', UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY, [UnitTag.INFESTED]);
    const demon = unit('b', UnitType.EMBER_DEMON, { x: 6, y: 5 }, Faction.ENEMY);
    const branded = unit('c', UnitType.LAVA_GRUNT, { x: 5, y: 6 }, Faction.PLAYER, [UnitTag.BRANDMARKED]);
    infested.stats.currentHp = demon.stats.currentHp = branded.stats.currentHp = 1;
    const s = state([infested, demon, branded], [grave('source', infested.position, GraveZone.EMBER_ROT, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    expect(result.gameStats.unitsKilled).toBe(s.gameStats.unitsKilled + 2);
    expect(result.arcaneCrystals).toBe(s.arcaneCrystals + MAGE.EMBER_DEMON_KILL_CRYSTAL_REWARD);
    expect(events.filter((event) => event.type === 'UNIT_DEATH').map((event) => event.unitId)).toEqual(['a', 'b']);
    expect(result.pendingBrandmarkTransforms).toEqual([{ unitId: 'c', position: branded.position }]);
    expect(events[0]).toMatchObject({ type: 'EMBER_ROT_TICK', hits: [{ unitId: 'a' }, { unitId: 'b' }, { unitId: 'c' }] });
  });

  it('emits grouped hits before sorted deaths and queues branded transforms', () => {
    const a = unit('a', UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY, [UnitTag.GRAVE_MARKED]);
    const b = unit('b', UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.PLAYER, [UnitTag.BRANDMARKED]);
    a.stats.currentHp = b.stats.currentHp = 1;
    const s = state([b, a], [grave('g', { x: 5, y: 5 }, GraveZone.EMBER_ROT, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => processEmberRotTick(draft, events));
    expect(events[0].type).toBe('EMBER_ROT_TICK');
    expect(events[1]).toMatchObject({ type: 'UNIT_DEATH', unitId: 'a' });
    expect(result.units.a).toBeUndefined();
    expect(result.gameStats.unitsKilled).toBe(s.gameStats.unitsKilled + 1);
    expect(result.pendingBrandmarkTransforms).toContainEqual({ unitId: 'b', position: b.position });
    expect(result.gameStats.unitsLost).toBe(s.gameStats.unitsLost);
    const previous = useGameStore.getState();
    try {
      useGameStore.setState(result);
      useGameStore.getState().finalizeBrandmarkTransforms();
      expect(useGameStore.getState().gameStats.unitsLost).toBe(s.gameStats.unitsLost + 1);
    } finally {
      useGameStore.setState(previous, true);
    }
  });

  it('heals only eligible living player units and integrates with resource collection', () => {
    const a = unit('a', UnitType.SPEARMAN, { x: 5, y: 5 });
    const summon = unit('b', UnitType.SPEARMAN, { x: 6, y: 5 }, Faction.PLAYER, [UnitTag.SUMMONED]);
    const mech = unit('c', UnitType.SPEARMAN, { x: 5, y: 6 }, Faction.PLAYER, [UnitTag.MECH]);
    const enemy = unit('d', UnitType.SPEARMAN, { x: 6, y: 6 }, Faction.ENEMY);
    for (const u of [a, summon, mech, enemy]) u.stats.currentHp -= MAGE.GRAVE_BLESSING_HEAL_PER_TURN;
    a.stats.currentHp = a.stats.maxHp - 1;
    const s = state([a, summon, mech, enemy], [grave('g', a.position, GraveZone.GRAVE_BLESSING, 1)]);
    const events: GameEvent[] = [];
    const result = produce(s, (draft) => collectResources(draft, events));
    expect(result.units.a.stats.currentHp).toBe(a.stats.maxHp);
    for (const u of [summon, mech, enemy]) expect(result.units[u.id].stats.currentHp).toBe(u.stats.currentHp);
    expect(events.filter((e) => e.type === 'GRAVE_BLESSING_HEALING')).toEqual([
      { type: 'GRAVE_BLESSING_HEALING', heals: [{ unitId: 'a', position: a.position, amount: 1 }] },
    ]);
    const silent = produce(s, (draft) => collectResources(draft));
    expect(silent.units.a.stats.currentHp).toBe(a.stats.currentHp);
    const directEvents: GameEvent[] = [];
    produce(result, (draft) => processGraveBlessingTick(draft, directEvents));
    expect(directEvents).toEqual([]);
  });

  it('applies blessing after chamber healing', () => {
    const target = unit('target', UnitType.SPEARMAN, { x: 5, y: 5 });
    target.stats.currentHp = Math.max(1, target.stats.maxHp
      - CRYSTAL_CHAMBER_CONFIG.CHAMBER_HEALING_AMOUNT - MAGE.GRAVE_BLESSING_HEAL_PER_TURN);
    const chamber: Building = { ...grave('chamber', { x: 6, y: 5 }), type: BuildingType.CRYSTAL_CHAMBER, resonanceTurnsRemaining: 1 };
    const s = state([target], [grave('g', target.position, GraveZone.GRAVE_BLESSING, 1), chamber]);
    s.techFlags = [TechFlag.CHAMBER_HEALING];
    const events: GameEvent[] = [];
    produce(s, (draft) => collectResources(draft, events));
    const types = events.map((e) => e.type);
    expect(types.indexOf('CHAMBER_HEALING')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('GRAVE_BLESSING_HEALING')).toBeGreaterThan(types.indexOf('CHAMBER_HEALING'));
  });

  it('emits the rot event during the enemy turn', () => {
    const player = unit('lava', UnitType.LAVA_GRUNT, { x: 5, y: 5 });
    const s = state([player], [grave('g', player.position, GraveZone.EMBER_ROT, 1)]);
    const { finalState, events } = runEnemyTurn(s);
    expect(events.filter((e) => e.type === 'EMBER_ROT_TICK')).toHaveLength(1);
    expect(finalState.units.lava.stats.currentHp).toBe(player.stats.currentHp - MAGE.EMBER_ROT_DAMAGE_PER_TURN);
  });
});
