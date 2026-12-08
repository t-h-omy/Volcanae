/**
 * Tests for BB-04: Trap trigger presentation runs after the move animation.
 *
 * Covers:
 *  - checkGraveTrapTrigger with events array (enemy path):
 *      one grouped event with stunned and immune units.
 *  - checkScoutTrapTrigger with events array (enemy path):
 *      TILE_DAMAGE (damageSource: 'TRAP') + STUN_APPLIED + TRAP_TRIGGERED;
 *      FLYING units produce nothing; ALERT units emit STUN_BLOCKED.
 *  - Player path regression: calling without events keeps current behavior
 *      (state changes identical, no events emitted).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BuildingType, DestroyBehavior, Faction, TileStatus, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Tile, Unit } from '../types';
import type { GameEvent } from '../gameEvents';
import { ABILITIES, MAGE, MAP, UNIT_DEFINITIONS } from '../gameConfig';
import { checkGraveTrapTrigger, checkScoutTrapTrigger, triggerOccupiedGraveTraps, moveUnit } from '../movementSystem';
import { createInitialSpecialists } from '../specialistSystem';
import { useGameStore } from '../gameStore';
import { useAnimationStore } from '../animationStore';
import { useFloaterStore } from '../floaterStore';
import { useAnimationEngine } from '../useAnimationEngine';
import { runEnemyTurn, wasUnitTrapped } from '../enemySystem';
import * as tunnelSystem from '../tunnelSystem';
import * as portalSystem from '../portalSystem';
import { ANIMATION } from '../../config/animation';
import { getShockwaveFinalScale, useShockwaveStore } from '../shockwaveStore';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { t } from '../i18n/i18n';
import { MagicPath } from '../types';
import { RENDER } from '../../config/render';

const effects = vi.hoisted(() => ({ cleanup: undefined as (() => void) | undefined }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => (() => void)) => { effects.cleanup = effect(); },
}));

// ============================================================================
// Helpers
// ============================================================================

function AnimationEngineHarness() {
  useAnimationEngine();
  return null;
}

let _id = 0;
function nextId(prefix = 'x'): string {
  return `${prefix}${++_id}`;
}

function makeTile(x: number, y: number, overrides: Partial<Tile> = {}): Tile {
  return {
    position: { x, y },
    isRevealed: true,
    buildingId: null,
    unitId: null,
    isLava: false,
    isLavaPreview: false,
    isRuin: false,
    isStrongholdRuin: false,
    terrainType: TileType.PLAINS,
    status: undefined as unknown as Tile['status'],
    hasCaveMonster: false,
    ...overrides,
  } as unknown as Tile;
}

function makeGrid(
  w = MAP.GRID_WIDTH,
  h = MAP.GRID_HEIGHT,
  tileOverrides: Record<string, Partial<Tile>> = {},
): Tile[][] {
  return Array.from({ length: h }, (_, y) =>
    Array.from({ length: w }, (_, x) => {
      const key = `${x},${y}`;
      return makeTile(x, y, tileOverrides[key] ?? {});
    }),
  );
}

function makeEnemyUnit(overrides: Partial<Unit> = {}): Unit {
  const def = UNIT_DEFINITIONS[UnitType.LAVA_GRUNT];
  return {
    id: nextId('e'),
    type: UnitType.LAVA_GRUNT,
    faction: Faction.ENEMY,
    position: { x: 5, y: 5 },
    stats: {
      maxHp: def.maxHp,
      currentHp: def.maxHp,
      attack: def.attack,
      defense: def.defense,
      moveRange: def.moveRange,
      discoverRadius: def.discoverRadius,
      triggerRange: def.triggerRange ?? 0,
      movementActions: def.movementActions ?? 1,
      attackRange: def.attackRange,
    },
    tags: [],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
    ...overrides,
  } as Unit;
}

function makeGraveTrap(x: number, y: number, stunTurns = 1): Building {
  return {
    id: nextId('grave'),
    type: BuildingType.GRAVE_TRAP,
    faction: Faction.PLAYER,
    position: { x, y },
    hp: 1,
    maxHp: 1,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: 1,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    trapStunTurns: stunTurns,
  } as Building;
}

function makeScoutTrap(x: number, y: number): Building {
  return {
    id: nextId('scout'),
    type: BuildingType.SCOUT_TRAP,
    faction: Faction.PLAYER,
    position: { x, y },
    hp: 1,
    maxHp: 1,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: 1,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
    trapStunTurns: ABILITIES.SCOUT_TRAP_STUN_TURNS,
    trapDamage: ABILITIES.SCOUT_TRAP_DAMAGE,
  } as Building;
}

function makeState(opts: {
  units?: Unit[];
  buildings?: Building[];
} = {}): GameState {
  const units: Record<string, Unit> = {};
  for (const u of opts.units ?? []) units[u.id] = u;
  const buildings: Record<string, Building> = {};
  for (const b of opts.buildings ?? []) buildings[b.id] = b;
  const grid = makeGrid();
  for (const u of Object.values(units)) {
    const t = grid[u.position.y]?.[u.position.x];
    if (t) t.unitId = u.id;
  }
  for (const b of Object.values(buildings)) {
    const t = grid[b.position.y]?.[b.position.x];
    if (t) t.buildingId = b.id;
  }
  return {
    units,
    buildings,
    grid,
    turn: 1,
    resources: { iron: 10, wood: 10 },
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [],
    gameStats: {
      unitsLost: 0,
      buildingsDestroyed: 0,
      unitsKilled: 0,
      buildingsCaptured: 0,
      buildingsConverted: 0,
    },
  } as unknown as GameState;
}

// ============================================================================
// checkGraveTrapTrigger — enemy path (events array provided)
// ============================================================================

describe('checkGraveTrapTrigger (enemy path, events array)', () => {
  it('keeps a trap armed under a player after that unit leaves', () => {
    const player = makeEnemyUnit({ faction: Faction.PLAYER });
    const trap = makeGraveTrap(5, 5);
    const state = { ...useGameStore.getInitialState(), ...makeState({ units: [player], buildings: [trap] }), portals: {} };
    const next = produce(state, (draft) => {
      triggerOccupiedGraveTraps(draft, []);
      moveUnit(draft, player.id, { x: 5, y: 6 });
      triggerOccupiedGraveTraps(draft, []);
    });
    expect(next.units[player.id].position).toEqual({ x: 5, y: 6 });
    expect(next.buildings[trap.id]).toBeDefined();
  });

  it.each([false, true])('triggers an occupied trap before enemies act (ALERT: %s)', (alert) => {
    const enemy = makeEnemyUnit({ position: { x: 4, y: 28 }, tags: alert ? [UnitTag.ALERT] : [] });
    const adjacent = makeEnemyUnit({ position: { x: 5, y: 28 } });
    const trap = makeGraveTrap(4, 28, MAGE.GRAVE_TRAP_STUN_TURNS);
    const stronghold = { ...makeGraveTrap(4, 70), type: BuildingType.STRONGHOLD, hp: 500, maxHp: 500 };
    const state = {
      ...useGameStore.getInitialState(),
      ...makeState({ units: [enemy, adjacent], buildings: [trap, stronghold] }),
      turn: 3, techFlags: [], portals: {}, activeCaveEncounters: [], pendingBrandmarkTransforms: [],
    };
    const { finalState, events } = runEnemyTurn(state);
    expect(finalState.buildings[trap.id]).toBeUndefined();
    const grouped = events.find((event) => event.type === 'GRAVE_TRAP_TRIGGERED');
    expect(grouped?.stunned.some((entry) => entry.unitId === enemy.id)).toBe(!alert);
    expect(grouped?.immune.some((entry) => entry.unitId === enemy.id)).toBe(alert);
    expect(grouped?.stunned).toContainEqual(expect.objectContaining({
      unitId: adjacent.id, pinnedUntilTurn: state.turn + MAGE.GRAVE_TRAP_STUN_TURNS - 1,
    }));
    const trigger = events.findIndex((event) => event.type === 'GRAVE_TRAP_TRIGGERED' && event.buildingId === trap.id);
    expect(trigger).toBeGreaterThanOrEqual(0);
    expect(events.slice(0, trigger).every((event) => event.type !== 'ENEMY_MOVE')).toBe(true);
    expect(finalState.units[adjacent.id].position).toEqual(adjacent.position);
    if (!alert) expect(finalState.units[enemy.id].position).toEqual(enemy.position);
  });

  it.each([UnitTag.TUNNEL, UnitTag.EMBER_PORTAL])('prevents a stunned unit from using %s', (tag) => {
    const enemy = makeEnemyUnit({ position: { x: 4, y: 28 }, tags: [tag] });
    const trap = makeGraveTrap(4, 28, MAGE.GRAVE_TRAP_STUN_TURNS);
    const stronghold = { ...makeGraveTrap(4, 70), type: BuildingType.STRONGHOLD, hp: 500, maxHp: 500 };
    const state = {
      ...useGameStore.getInitialState(),
      ...makeState({ units: [enemy], buildings: [trap, stronghold] }),
      turn: 3, techFlags: [], portals: {}, activeCaveEncounters: [], pendingBrandmarkTransforms: [],
    };
    const tunnel = vi.spyOn(tunnelSystem, 'tryBeginTunnel');
    const portal = vi.spyOn(portalSystem, 'tryPlanPortalCast');
    runEnemyTurn(state);
    expect(tunnel).not.toHaveBeenCalled();
    expect(portal).not.toHaveBeenCalled();
    tunnel.mockRestore();
    portal.mockRestore();
  });

  it('emits a single grouped event for the trigger unit', () => {
    const enemy = makeEnemyUnit({ position: { x: 5, y: 5 } });
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [enemy], buildings: [trap] });
    const events: GameEvent[] = [];

    const next = produce(state, (draft) => {
      checkGraveTrapTrigger(draft, enemy.id, events);
    });

    // State: unit is stunned, trap is gone
    expect(next.units[enemy.id]!.pinnedUntilTurn).toBe(1); // turn + stunTurns - 1 = 1 + 1 - 1
    expect(next.buildings[trap.id]).toBeUndefined();
    expect(next.grid[5][5].buildingId).toBeNull();

    expect(events).toEqual([{
      type: 'GRAVE_TRAP_TRIGGERED',
      buildingId: trap.id,
      position: { x: 5, y: 5 },
      triggerUnitId: enemy.id,
      stunned: [{ unitId: enemy.id, position: { x: 5, y: 5 }, pinnedUntilTurn: next.units[enemy.id].pinnedUntilTurn }],
      immune: [],
    }]);
  });

  it('groups the trigger and each non-ALERT neighbour', () => {
    const trigger = makeEnemyUnit({ id: 'trigger', position: { x: 5, y: 5 } });
    const aoe1 = makeEnemyUnit({ id: 'aoe1', position: { x: 5, y: 4 } });   // directly above
    const aoe2 = makeEnemyUnit({ id: 'aoe2', position: { x: 6, y: 5 } });   // directly right
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [trigger, aoe1, aoe2], buildings: [trap] });
    const events: GameEvent[] = [];

    produce(state, (draft) => {
      checkGraveTrapTrigger(draft, trigger.id, events);
    });

    expect(events).toHaveLength(1);
    const event = events[0] as Extract<GameEvent, { type: 'GRAVE_TRAP_TRIGGERED' }>;
    expect(event.type).toBe('GRAVE_TRAP_TRIGGERED');
    expect(event.stunned.map((e) => e.unitId)).toEqual(expect.arrayContaining([trigger.id, aoe1.id, aoe2.id]));
    expect(event.stunned).toHaveLength(3);
    expect(event.immune).toEqual([]);
  });

  it('records an ALERT-tagged trigger as immune', () => {
    const alertUnit = makeEnemyUnit({ tags: [UnitTag.ALERT] });
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [alertUnit], buildings: [trap] });
    const events: GameEvent[] = [];

    produce(state, (draft) => {
      checkGraveTrapTrigger(draft, alertUnit.id, events);
    });

    expect(events).toEqual([expect.objectContaining({
      type: 'GRAVE_TRAP_TRIGGERED', stunned: [], immune: [{ unitId: alertUnit.id, position: alertUnit.position }],
    })]);
  });

  it('Crystalline suppresses ALERT immunity to a Grave Trap', () => {
    const alertUnit = makeEnemyUnit({ tags: [UnitTag.ALERT] });
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [alertUnit], buildings: [trap] });
    state.grid[5][5].status = TileStatus.CRYSTALLINE;
    const events: GameEvent[] = [];

    const next = produce(state, (draft) => {
      checkGraveTrapTrigger(draft, alertUnit.id, events);
    });

    expect(next.units[alertUnit.id]!.pinnedUntilTurn).toBeGreaterThan(0);
    expect(events).toEqual([expect.objectContaining({
      type: 'GRAVE_TRAP_TRIGGERED', stunned: [expect.objectContaining({ unitId: alertUnit.id })], immune: [],
    })]);
  });

  it('records ALERT-tagged neighbours as immune', () => {
    const trigger = makeEnemyUnit({ id: 'tr', position: { x: 5, y: 5 } });
    const alertNeighbour = makeEnemyUnit({ id: 'alert', position: { x: 5, y: 4 }, tags: [UnitTag.ALERT] });
    const normalNeighbour = makeEnemyUnit({ id: 'normal', position: { x: 6, y: 5 } });
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [trigger, alertNeighbour, normalNeighbour], buildings: [trap] });
    const events: GameEvent[] = [];

    produce(state, (draft) => {
      checkGraveTrapTrigger(draft, trigger.id, events);
    });

    expect(events).toHaveLength(1);
    const event = events[0] as Extract<GameEvent, { type: 'GRAVE_TRAP_TRIGGERED' }>;
    const stunIds = event.stunned.map((e) => e.unitId);
    expect(stunIds).toContain(trigger.id);
    expect(stunIds).toContain(normalNeighbour.id);
    expect(stunIds).not.toContain(alertNeighbour.id);
    expect(event.immune).toEqual([{ unitId: alertNeighbour.id, position: alertNeighbour.position }]);
  });
});

// ============================================================================
// checkGraveTrapTrigger — player path regression (no events array)
// ============================================================================

describe('checkGraveTrapTrigger (player path, no events)', () => {
  it('mutates state identically when called without events', () => {
    const enemy = makeEnemyUnit({ position: { x: 5, y: 5 } });
    const trap = makeGraveTrap(5, 5);
    const state = makeState({ units: [enemy], buildings: [trap] });

    const next = produce(state, (draft) => {
      checkGraveTrapTrigger(draft, enemy.id); // no events array
    });

    expect(next.units[enemy.id]!.pinnedUntilTurn).toBe(1);
    expect(next.buildings[trap.id]).toBeUndefined();
    expect(next.grid[5][5].buildingId).toBeNull();
  });
});

    describe('grouped trap replay and trace', () => {
      const position = { x: 5, y: 5 };
      const adjacent = { x: 6, y: 5 };
      const immunePos = { x: 5, y: 4 };
      function fixture() {
        const trap = makeGraveTrap(position.x, position.y);
        const trigger = makeEnemyUnit({ id: 'trigger', position });
        const neighbor = makeEnemyUnit({ id: 'neighbor', position: adjacent });
        const immune = makeEnemyUnit({ id: 'immune', position: immunePos, tags: [UnitTag.ALERT] });
        const live = { ...useGameStore.getInitialState(), ...makeState({ units: [trigger, neighbor, immune], buildings: [trap] }) };
        const events: GameEvent[] = [];
        const resolved = produce(live, (draft) => checkGraveTrapTrigger(draft, trigger.id, events));
        const event = events[0] as Extract<GameEvent, { type: 'GRAVE_TRAP_TRIGGERED' }>;
        return { live, resolved, event, trap, trigger, neighbor, immune };
      }

      beforeEach(() => {
        useAnimationStore.getState().clear();
        useFloaterStore.setState({ floaters: [] });
        useCombatAnimationStore.setState({ tileVfx: [] });
        useShockwaveStore.setState({ shockwaves: [] });
      });

      afterEach(() => {
        effects.cleanup?.();
        effects.cleanup = undefined;
        vi.restoreAllMocks();
        vi.clearAllTimers();
        vi.useRealTimers();
        useAnimationStore.getState().clear();
      });

      it('applies all stuns and trap removal while respecting visibility and silence', () => {
        const { live, event, trap, trigger, neighbor, immune } = fixture();
        const partlyHidden = produce(live, (draft) => { draft.grid[immunePos.y][immunePos.x].isRevealed = false; });
        useGameStore.setState(partlyHidden);
        useGameStore.getState().applyEvent(event);
        const next = useGameStore.getState();
        expect(next.buildings[trap.id]).toBeUndefined();
        expect(next.grid[position.y][position.x].buildingId).toBeNull();
        expect(next.units[trigger.id].pinnedUntilTurn).toBe(event.stunned[0].pinnedUntilTurn);
        expect(next.units[neighbor.id].pinnedUntilTurn).toBe(event.stunned[1].pinnedUntilTurn);
        expect(next.units[immune.id].pinnedUntilTurn).toBe(0);
        expect(useFloaterStore.getState().floaters.map((f) => f.label)).toEqual([`💫 ${t('floater.stunned')}`, `💫 ${t('floater.stunned')}`]);
        useFloaterStore.setState({ floaters: [] });
        useGameStore.setState(partlyHidden);
        useGameStore.getState().applyEvent(event, { silent: true });
        expect(useGameStore.getState().buildings[trap.id]).toBeUndefined();
        expect(useFloaterStore.getState().floaters).toHaveLength(0);
      });

      it.each(['PUNCTURE', 'PIN_DOWN', 'SCOUT_TRAP'] as const)('shows immunity feedback for %s only on revealed tiles', (source) => {
        const { live, immune } = fixture();
        useGameStore.setState(live);
        const event: GameEvent = { type: 'STUN_BLOCKED', unitId: immune.id, position: immunePos, source, reason: 'ALERT' };
        useGameStore.getState().applyEvent(event);
        expect(useFloaterStore.getState().floaters).toMatchObject([{ label: `🛡️ ${t('floater.immune')}`, ...immunePos }]);
        useFloaterStore.setState({ floaters: [] });
        useGameStore.getState().applyEvent(event, { silent: true });
        useGameStore.setState(produce(useGameStore.getState(), (draft) => { draft.grid[immunePos.y][immunePos.x].isRevealed = false; }));
        useGameStore.getState().applyEvent(event);
        expect(useFloaterStore.getState().floaters).toHaveLength(0);
      });

      it('detects trap damage, scout stuns and grouped grave stuns for the matching unit', () => {
        const { event, trigger, immune } = fixture();
        const damage: GameEvent = { type: 'TILE_DAMAGE', unitId: trigger.id, position, amount: 1, damageSource: 'TRAP' };
        const otherDamage: GameEvent = { ...damage, damageSource: 'TAG' };
        const stun: GameEvent = { type: 'STUN_APPLIED', unitId: trigger.id, position };
        for (const e of [damage, stun, event]) {
          expect(wasUnitTrapped([e], trigger.id)).toBe(true);
          expect(wasUnitTrapped([e], immune.id)).toBe(false);
        }
        expect(wasUnitTrapped([otherDamage], trigger.id)).toBe(false);
      });

      it('calculates shockwave scale from animation constants', () => {
        const size = RENDER.TILE_SIZE_DESKTOP;
        expect(getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, size))
          .toBe(Math.round(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES * size / ANIMATION.SHOCKWAVE_RING_SPREAD_PX));
      });

      it('pans once and applies the whole wave at its arrival', async () => {
        vi.useFakeTimers();
        const { live, resolved, event, trap } = fixture();
        useGameStore.setState(live);
        const replay = vi.spyOn(useGameStore.getState(), 'applyEvent');
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        const vfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
        renderToStaticMarkup(createElement(AnimationEngineHarness));
        useAnimationStore.getState().enqueue([event], resolved);
        useAnimationStore.setState({ resolvedState: null });
        await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
        expect(camera).toHaveBeenCalledTimes(1);
        expect(camera).toHaveBeenCalledWith(position);
        expect(vfx).toHaveBeenCalledWith(expect.objectContaining({ variant: 'SPELL_IMPACT', tone: MagicPath.NECRO, ...position }));
        expect(useShockwaveStore.getState().shockwaves).toMatchObject([{
          variant: 'necro', durationMs: ANIMATION.GRAVE_TRAP_SHOCKWAVE_MS,
          finalScale: getShockwaveFinalScale(ANIMATION.AREA_SHOCKWAVE_RADIUS_TILES, RENDER.TILE_SIZE_DESKTOP),
        }]);
        expect(replay).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(ANIMATION.GRAVE_TRAP_STUN_DELAY_MS - 1);
        expect(replay).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(replay).toHaveBeenCalledTimes(1);
        expect(replay).toHaveBeenCalledWith(event);
        expect(useGameStore.getState().buildings[trap.id]).toBeUndefined();
        const emitted = vfx.mock.calls.map(([entry]) => entry.variant);
        expect(emitted.filter((type) => type === 'SPELL_IMPACT_STUN')).toHaveLength(2);
        expect(emitted.filter((type) => type === 'STUN_BLOCKED_SHIELD')).toHaveLength(1);
        expect(emitted).toContain('GRAVESTONE_CONSUMED');
        expect(useFloaterStore.getState().floaters).toHaveLength(3);
        await vi.runAllTimersAsync();
      });

      it('applies an entirely hidden trap silently without waiting or emitting effects', async () => {
        vi.useFakeTimers();
        const { live, resolved, event, trap } = fixture();
        const hidden = produce(live, (draft) => {
          for (const row of draft.grid) for (const tile of row) tile.isRevealed = false;
        });
        useGameStore.setState(hidden);
        const replay = vi.spyOn(useGameStore.getState(), 'applyEvent');
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        camera.mockClear();
        renderToStaticMarkup(createElement(AnimationEngineHarness));
        useAnimationStore.getState().enqueue([event], resolved);
        useAnimationStore.setState({ resolvedState: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(replay).toHaveBeenCalledWith(event, { silent: true });
        expect(camera).not.toHaveBeenCalled();
        expect(useGameStore.getState().buildings[trap.id]).toBeUndefined();
        expect(useCombatAnimationStore.getState().tileVfx).toHaveLength(0);
        expect(useShockwaveStore.getState().shockwaves).toHaveLength(0);
        expect(useFloaterStore.getState().floaters).toHaveLength(0);
      });
    });

// ============================================================================
// checkScoutTrapTrigger — enemy path (events array provided)
// ============================================================================

describe('checkScoutTrapTrigger (enemy path, events array)', () => {
  it('emits TILE_DAMAGE(TRAP), STUN_APPLIED, TRAP_TRIGGERED in order', () => {
    const enemy = makeEnemyUnit({ position: { x: 5, y: 5 } });
    const trap = makeScoutTrap(5, 5);
    const state = makeState({ units: [enemy], buildings: [trap] });
    const events: GameEvent[] = [];

    const next = produce(state, (draft) => {
      checkScoutTrapTrigger(draft, enemy.id, events);
    });

    // State: unit damaged and stunned, trap gone
    expect(next.units[enemy.id]!.stats.currentHp).toBe(
      UNIT_DEFINITIONS[UnitType.LAVA_GRUNT].maxHp - ABILITIES.SCOUT_TRAP_DAMAGE,
    );
    expect(next.units[enemy.id]!.pinnedUntilTurn).toBe(
      state.turn + ABILITIES.SCOUT_TRAP_STUN_TURNS - 1,
    );
    expect(next.buildings[trap.id]).toBeUndefined();

    // Event sequence: TILE_DAMAGE → STUN_APPLIED → TRAP_TRIGGERED
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      type: 'TILE_DAMAGE',
      unitId: enemy.id,
      amount: ABILITIES.SCOUT_TRAP_DAMAGE,
      damageSource: 'TRAP',
    });
    expect(events[1]).toMatchObject({ type: 'STUN_APPLIED', unitId: enemy.id });
    expect(events[2]).toMatchObject({
      type: 'TRAP_TRIGGERED',
      buildingId: trap.id,
      position: { x: 5, y: 5 },
    });
  });

  it('emits damage, immunity, and trap consumption in order for ALERT', () => {
    const alertEnemy = makeEnemyUnit({ tags: [UnitTag.ALERT] });
    const trap = makeScoutTrap(5, 5);
    const state = makeState({ units: [alertEnemy], buildings: [trap] });
    const events: GameEvent[] = [];

    produce(state, (draft) => {
      checkScoutTrapTrigger(draft, alertEnemy.id, events);
    });

    expect(events.map((e) => e.type)).toEqual(['TILE_DAMAGE', 'STUN_BLOCKED', 'TRAP_TRIGGERED']);
    expect(events[1]).toMatchObject({ unitId: alertEnemy.id, position: alertEnemy.position, source: 'SCOUT_TRAP', reason: 'ALERT' });
  });

  it('emits nothing for FLYING units', () => {
    const flier = makeEnemyUnit({ tags: [UnitTag.FLYING] });
    const trap = makeScoutTrap(5, 5);
    const state = makeState({ units: [flier], buildings: [trap] });
    const events: GameEvent[] = [];

    produce(state, (draft) => {
      checkScoutTrapTrigger(draft, flier.id, events);
    });

    expect(events).toHaveLength(0);
  });

  it('emits damage, death, and trap consumption in order for a lethal trigger', () => {
    const baseStats = UNIT_DEFINITIONS[UnitType.LAVA_GRUNT];
    const enemy = makeEnemyUnit({ stats: { ...baseStats, currentHp: 1 } } as Partial<Unit>);
    const trap = makeScoutTrap(5, 5);
    const state = makeState({ units: [enemy], buildings: [trap] });
    const events: GameEvent[] = [];

    const next = produce(state, (draft) => {
      checkScoutTrapTrigger(draft, enemy.id, events);
    });

    expect(next.units[enemy.id]).toBeUndefined();
    expect(events).toHaveLength(3);
    expect(events[0].type).toBe('TILE_DAMAGE');
    expect(events[1]).toMatchObject({ type: 'UNIT_DEATH', unitId: enemy.id });
    expect(events[2]).toMatchObject({ type: 'TRAP_TRIGGERED', buildingId: trap.id });
    expect(next.buildings[trap.id]).toBeUndefined();
  });
});

// ============================================================================
// checkScoutTrapTrigger — player path regression (no events array)
// ============================================================================

describe('checkScoutTrapTrigger (player path, no events)', () => {
  it('mutates state identically when called without events', () => {
    const enemy = makeEnemyUnit({ position: { x: 5, y: 5 } });
    const trap = makeScoutTrap(5, 5);
    const state = makeState({ units: [enemy], buildings: [trap] });

    const next = produce(state, (draft) => {
      checkScoutTrapTrigger(draft, enemy.id); // no events array
    });

    expect(next.units[enemy.id]!.stats.currentHp).toBe(
      UNIT_DEFINITIONS[UnitType.LAVA_GRUNT].maxHp - ABILITIES.SCOUT_TRAP_DAMAGE,
    );
    expect(next.units[enemy.id]!.pinnedUntilTurn).toBe(
      state.turn + ABILITIES.SCOUT_TRAP_STUN_TURNS - 1,
    );
    expect(next.buildings[trap.id]).toBeUndefined();
    expect(next.grid[5][5].buildingId).toBeNull();
  });
});

describe('Scout Trap animation replay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAnimationStore.getState().clear();
    useFloaterStore.setState({ floaters: [] });
  });

  afterEach(() => {
    effects.cleanup?.();
    effects.cleanup = undefined;
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
    useAnimationStore.getState().clear();
  });

  function enqueueTrapTrigger(lethal: boolean, tags: UnitTag[] = []) {
    const enemy = makeEnemyUnit({
      id: 'trigger',
      position: { x: 5, y: 4 },
      tags,
      stats: {
        ...makeEnemyUnit().stats,
        currentHp: lethal ? ABILITIES.SCOUT_TRAP_DAMAGE : ABILITIES.SCOUT_TRAP_DAMAGE * 3,
        maxHp: ABILITIES.SCOUT_TRAP_DAMAGE * 3,
      },
    });
    const observer = makeEnemyUnit({ id: 'next-enemy', position: { x: 8, y: 4 } });
    const trap = makeScoutTrap(5, 5);
    const live = {
      ...useGameStore.getInitialState(),
      ...makeState({ units: [enemy, observer], buildings: [trap] }),
      pendingBrandmarkTransforms: [],
    };
    const events: GameEvent[] = [
      { type: 'ENEMY_MOVE', unitId: enemy.id, from: { x: 5, y: 4 }, to: { x: 5, y: 5 } },
    ];
    const resolved = produce(live, (draft) => {
      draft.grid[4][5].unitId = null;
      draft.grid[5][5].unitId = enemy.id;
      draft.units[enemy.id].position = { x: 5, y: 5 };
      checkScoutTrapTrigger(draft, enemy.id, events);
      draft.grid[4][8].unitId = null;
      draft.grid[5][8].unitId = observer.id;
      draft.units[observer.id].position = { x: 8, y: 5 };
    });
    events.push({ type: 'ENEMY_MOVE', unitId: observer.id, from: { x: 8, y: 4 }, to: { x: 8, y: 5 } });
    useGameStore.setState(live);
    const replay = vi.spyOn(useGameStore.getState(), 'applyEvent');
    const floaters = vi.spyOn(useFloaterStore.getState(), 'addFloater');
    renderToStaticMarkup(createElement(AnimationEngineHarness));
    useAnimationStore.getState().enqueue(events, resolved);
    return { enemy, observer, trap, replay, floaters };
  }

  it('updates HP, stun, removal, and floaters at arrival before the next enemy moves', async () => {
    const { enemy, observer, trap, replay, floaters } = enqueueTrapTrigger(false);
    expect(useGameStore.getState().units[enemy.id].stats.currentHp).toBe(enemy.stats.currentHp);
    await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
    const state = useGameStore.getState();
    expect(state.units[enemy.id].position).toEqual({ x: 5, y: 5 });
    expect(state.units[enemy.id].stats.currentHp).toBe(enemy.stats.currentHp - ABILITIES.SCOUT_TRAP_DAMAGE);
    expect(state.units[enemy.id].pinnedUntilTurn).toBe(state.turn + ABILITIES.SCOUT_TRAP_STUN_TURNS - 1);
    expect(state.buildings[trap.id]).toBeUndefined();
    expect(state.grid[5][5].buildingId).toBeNull();
    expect(state.units[observer.id].position).toEqual(observer.position);
    expect(floaters).toHaveBeenCalledWith(expect.objectContaining({
      value: ABILITIES.SCOUT_TRAP_DAMAGE, x: 5, y: 5, isEnemy: true, floaterType: 'damage',
    }));
    await vi.runAllTimersAsync();
    expect(useGameStore.getState().units[enemy.id].stats.currentHp).toBe(enemy.stats.currentHp - ABILITIES.SCOUT_TRAP_DAMAGE);
    expect(replay.mock.calls.filter(([event]) => event.type === 'TILE_DAMAGE')).toHaveLength(1);
    expect(useAnimationStore.getState().isAnimating).toBe(false);
  });

  it('plays lethal damage and death at arrival and consumes the trap before another action', async () => {
    const { enemy, observer, trap, replay } = enqueueTrapTrigger(true);
    await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
    expect(useGameStore.getState().units[enemy.id].stats.currentHp).toBe(0);
    expect(useGameStore.getState().units[observer.id].position).toEqual(observer.position);
    await vi.advanceTimersByTimeAsync(ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS);
    expect(useGameStore.getState().units[enemy.id]).toBeUndefined();
    expect(useGameStore.getState().grid[5][5].unitId).toBeNull();
    expect(useGameStore.getState().buildings[trap.id]).toBeUndefined();
    expect(useGameStore.getState().units[observer.id].position).toEqual(observer.position);
    await vi.runAllTimersAsync();
    expect(useGameStore.getState().units[enemy.id]).toBeUndefined();
    expect(replay.mock.calls.map(([event]) => event.type)).toEqual([
      'ENEMY_MOVE', 'TILE_DAMAGE', 'UNIT_DEATH', 'TRAP_TRIGGERED', 'ENEMY_MOVE',
    ]);
  });

  it('retains ALERT immunity while replaying damage and consumption at arrival', async () => {
    const { enemy, trap } = enqueueTrapTrigger(false, [UnitTag.ALERT]);
    await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
    expect(useGameStore.getState().units[enemy.id].stats.currentHp).toBe(enemy.stats.currentHp - ABILITIES.SCOUT_TRAP_DAMAGE);
    expect(useGameStore.getState().units[enemy.id].pinnedUntilTurn).toBe(0);
    expect(useGameStore.getState().buildings[trap.id]).toBeUndefined();
    await vi.runAllTimersAsync();
  });
});

describe('Scout Trap enemy simulation', () => {
  it('emits arrival, damage, death, and consumption without any subsequent action by the victim', () => {
    const enemy = makeEnemyUnit({
      id: 'doomed',
      position: { x: 4, y: 28 },
      stats: { ...makeEnemyUnit().stats, currentHp: 1, moveRange: 1, movementActions: 2 },
    });
    const trap = makeScoutTrap(4, 29);
    const stronghold = { ...makeGraveTrap(4, 70), type: BuildingType.STRONGHOLD, hp: 500, maxHp: 500 };
    const state = {
      ...useGameStore.getInitialState(),
      ...makeState({ units: [enemy], buildings: [trap, stronghold] }),
      turn: 3,
      techFlags: [],
      portals: {},
      activeCaveEncounters: [],
      pendingBrandmarkTransforms: [],
    };
    state.grid[29][3].terrainType = TileType.CANYON;
    state.grid[29][5].terrainType = TileType.CANYON;
    const { finalState: resolved, events } = runEnemyTurn(state);
    expect(resolved.units[enemy.id]).toBeUndefined();
    const arrival = events.findIndex((event) => event.type === 'ENEMY_MOVE' && event.unitId === enemy.id);
    expect(arrival).toBeGreaterThanOrEqual(0);
    expect(events.slice(arrival, arrival + 4).map((event) => event.type)).toEqual([
      'ENEMY_MOVE', 'TILE_DAMAGE', 'UNIT_DEATH', 'TRAP_TRIGGERED',
    ]);
    expect(events.slice(arrival + 4).some((event) =>
      ('unitId' in event && event.unitId === enemy.id) ||
      ('attackerId' in event && event.attackerId === enemy.id),
    )).toBe(false);
  });
});
