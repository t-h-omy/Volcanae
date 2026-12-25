import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ANIMATION } from '../../config/animation';
import { RENDER } from '../../config/render';
import { useAnimationStore } from '../animationStore';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { useFloaterStore } from '../floaterStore';
import * as graphicsOptions from '../graphicsOptionsStore';
import { useGameStore } from '../gameStore';
import { useTerrainTransitionStore } from '../terrain/terrainTransitionStore';
import { buildCaveSpecialistExclusionSet, useAnimationEngine } from '../useAnimationEngine';
import { getFactionUnitSpritePath } from '../assetRegistry';
import { BuildingType, Faction, UnitTag, UnitType } from '../types';
import type { Building, GameState, Position, Unit } from '../types';
import type { GameEvent } from '../gameEvents';

const effects = vi.hoisted(() => ({ cleanup: undefined as (() => void) | undefined }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => (() => void)) => { effects.cleanup = effect(); },
}));

describe('buildCaveSpecialistExclusionSet', () => {
  it('excludes owned specialists and specialists currently offered in market slots', () => {
    const market = {
      id: 'm1',
      type: BuildingType.MARKET,
      marketSpecialistSlots: ['spec_03', null, 'spec_07'],
    } as Building;
    const nonMarket = {
      id: 'b2',
      type: BuildingType.MINE,
      marketSpecialistSlots: ['spec_09'],
    } as unknown as Building;

    const excluded = buildCaveSpecialistExclusionSet({
      globalSpecialistStorage: ['spec_01'],
      buildings: { [market.id]: market, [nonMarket.id]: nonMarket },
    } as Pick<GameState, 'globalSpecialistStorage' | 'buildings'>);

    expect(excluded.has('spec_01')).toBe(true);
    expect(excluded.has('spec_03')).toBe(true);
    expect(excluded.has('spec_07')).toBe(true);
    expect(excluded.has('spec_09')).toBe(false);
  });

  const firstPosition = { x: 1, y: 1 };
  const secondPosition = { x: 2, y: 1 };
  const arrival = ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS;

  function stun(position: Position = firstPosition): GameEvent {
    return { type: 'STUN_APPLIED', unitId: 'target', position };
  }

  function buildingAttack(): GameEvent {
    return {
      type: 'BUILDING_ATTACK', buildingId: 'tower', defenderId: 'target',
      buildingPosition: firstPosition, defenderPosition: secondPosition,
      buildingHpLost: 0, defenderHpLost: 0,
    };
  }

  function Harness() {
    useAnimationEngine();
    return null;
  }

  function replay(events: GameEvent[], followCamera = true) {
    renderToStaticMarkup(createElement(Harness));
    useAnimationStore.getState().enqueue(events, useGameStore.getState(), { followCamera });
  }

  describe('animation engine camera policy and holds', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      useAnimationStore.setState(useAnimationStore.getInitialState(), true);
      useCombatAnimationStore.setState(useCombatAnimationStore.getInitialState(), true);
      useFloaterStore.setState({ floaters: [] });
      useGameStore.setState({
        ...useGameStore.getInitialState(),
        grid: Array.from({ length: 4 }, () =>
          Array.from({ length: 4 }, () => ({ isRevealed: true, isLava: false }))),
      } as unknown as GameState);
      vi.spyOn(useGameStore.getState(), 'applyEvent').mockImplementation(() => {});
      vi.spyOn(useGameStore.getState(), 'setGameState').mockImplementation(() => {});
      vi.spyOn(useGameStore.getState(), 'finalizeBrandmarkTransforms').mockImplementation(() => {});
      vi.spyOn(useGameStore.getState(), 'autosaveGame').mockImplementation(() => {});
    });

    afterEach(() => {
      effects.cleanup?.();
      effects.cleanup = undefined;
      vi.restoreAllMocks();
      vi.clearAllTimers();
      vi.useRealTimers();
      useAnimationStore.setState(useAnimationStore.getInitialState(), true);
      useCombatAnimationStore.setState(useCombatAnimationStore.getInitialState(), true);
    });

    it('starts adjacent simultaneous deaths together and completes their shared DYING beat once', async () => {
      const first = {
        id: 'first-death',
        type: UnitType.SPEARMAN,
        faction: Faction.PLAYER,
        position: firstPosition,
        tags: [],
        stats: { currentHp: 0, maxHp: 10 },
      } as unknown as Unit;
      const second = {
        id: 'second-death',
        type: UnitType.SPEARMAN,
        faction: Faction.ENEMY,
        position: secondPosition,
        tags: [],
        stats: { currentHp: 0, maxHp: 10 },
      } as unknown as Unit;
      const grid = useGameStore.getState().grid.map((row) =>
        row.map((tile) => ({ ...tile })),
      );
      grid[firstPosition.y][firstPosition.x].unitId = first.id;
      grid[secondPosition.y][secondPosition.x].unitId = second.id;
      useGameStore.setState({ units: { [first.id]: first, [second.id]: second }, grid });

      const setAnimation = vi.spyOn(useCombatAnimationStore.getState(), 'setUnitAnimation');
      const times = new Map<string, number>();
      setAnimation.mockImplementation((unitId, animation) => {
        if (animation?.type === 'DYING') times.set(unitId, Date.now());
      });
      replay([
        { type: 'UNIT_DEATH', unitId: first.id, position: firstPosition, faction: first.faction },
        { type: 'UNIT_DEATH', unitId: second.id, position: secondPosition, faction: second.faction },
      ]);

      await vi.advanceTimersByTimeAsync(arrival);
      expect(setAnimation).toHaveBeenCalledWith(first.id, { type: 'DYING' });
      expect(setAnimation).toHaveBeenCalledWith(second.id, { type: 'DYING' });
      expect(times.get(first.id)).toBe(times.get(second.id));

      await vi.advanceTimersByTimeAsync(
        ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS - 1,
      );
      expect(setAnimation).not.toHaveBeenCalledWith(first.id, null);
      expect(setAnimation).not.toHaveBeenCalledWith(second.id, null);
      await vi.advanceTimersByTimeAsync(1);
      expect(setAnimation).toHaveBeenCalledWith(first.id, null);
      expect(setAnimation).toHaveBeenCalledWith(second.id, null);
    });

    const lava: GameEvent = {
      type: 'LAVA_ADVANCE', newLavaRow: 2, destroyedUnitIds: [], destroyedBuildingIds: [],
    };
    const resonance: GameEvent = {
      type: 'RESONANCE_TRIGGERED',
      sources: [{ sourceId: 'source', position: firstPosition }],
      reachedNodes: [], resonanceDuration: 0,
    };
    const overviewDuration = ANIMATION.RESONANCE_CAMERA_MOVE_DURATION_MS;
    const resonanceDuration = overviewDuration
      + Math.max(overviewDuration, ANIMATION.RESONANCE_ORIGIN_CHARGE_MS)
      + ANIMATION.RESONANCE_NODE_IMPACT_MS;

    function levelUp(level: number, position: Position = firstPosition): GameEvent {
      return {
        type: 'UNIT_LEVEL_UP', unitId: 'enemy', position, level, xp: level,
        stats: { currentHp: level * 10, maxHp: level * 10 } as Extract<GameEvent, { type: 'UNIT_LEVEL_UP' }>['stats'],
        hpRestored: 10,
      };
    }

    function enemy(position = secondPosition) {
      useGameStore.setState({
        units: { enemy: { id: 'enemy', faction: Faction.ENEMY, position, level: 1, stats: { currentHp: 5 } } },
      } as unknown as Partial<GameState>);
    }

    function leashedDemon(id: string, position: Position): Unit {
      return {
        id,
        type: UnitType.EMBER_DEMON,
        faction: Faction.PLAYER,
        position,
        stats: { currentHp: 5, maxHp: 5 },
        tags: [UnitTag.LAVA, UnitTag.SUMMONED, UnitTag.LEASHED],
        controllerMageId: 'mage',
      } as Unit;
    }

    function leashDefect(id: string, position: Position, magePosition = secondPosition): GameEvent {
      return {
        type: 'LEASH_DEFECT',
        demonId: id,
        mageId: 'mage',
        demonPos: position,
        magePos: magePosition,
      };
    }

      function brandmarkedUnit(id: string, position: Position): Unit {
        return {
          id,
          type: UnitType.SPEARMAN,
          faction: Faction.PLAYER,
          position,
          stats: { currentHp: 1, maxHp: 5 },
          tags: [UnitTag.BRANDMARKED],
        } as Unit;
      }

      it('updates live ownership and sprite variant at the visible defection beat before the next defect pans', async () => {
        const firstDemon = leashedDemon('first_demon', firstPosition);
        const secondDemon = leashedDemon('second_demon', secondPosition);
        useGameStore.setState({
          units: { [firstDemon.id]: firstDemon, [secondDemon.id]: secondDemon },
        } as unknown as Partial<GameState>);
        useAnimationStore.setState({ cameraTarget: firstPosition });
        vi.mocked(useGameStore.getState().applyEvent).mockRestore();
        const apply = vi.spyOn(useGameStore.getState(), 'applyEvent');
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        const firstEvent = leashDefect(firstDemon.id, firstPosition);
        const secondEvent = leashDefect(secondDemon.id, secondPosition);

        expect(getFactionUnitSpritePath(firstDemon.type, firstDemon.faction))
          .toBe(getFactionUnitSpritePath(UnitType.EMBER_DEMON, Faction.PLAYER));
        replay([firstEvent, secondEvent]);
        await vi.advanceTimersByTimeAsync(arrival);

        const defected = useGameStore.getState().units[firstDemon.id]!;
        expect(apply).toHaveBeenCalledWith(firstEvent);
        expect(defected.faction).toBe(Faction.ENEMY);
        expect(defected.controllerMageId).toBeNull();
        expect(defected.tags).toEqual([UnitTag.LAVA]);
        expect(getFactionUnitSpritePath(defected.type, defected.faction))
          .toBe(getFactionUnitSpritePath(UnitType.EMBER_DEMON, Faction.ENEMY));
        expect(useGameStore.getState().units[secondDemon.id]?.faction).toBe(Faction.PLAYER);

        await vi.advanceTimersByTimeAsync(
          ANIMATION.LEASH_BURST_VFX_DURATION_MS + ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS - 1,
        );
        expect(camera).not.toHaveBeenCalledWith(secondPosition);
        expect(useGameStore.getState().units[secondDemon.id]?.faction).toBe(Faction.PLAYER);
        await vi.advanceTimersByTimeAsync(1);
        expect(camera).toHaveBeenLastCalledWith(secondPosition);
        expect(useGameStore.getState().units[secondDemon.id]?.faction).toBe(Faction.PLAYER);
        await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS + ANIMATION.PRE_ACTION_IDLE_MS);
        expect(useGameStore.getState().units[secondDemon.id]?.faction).toBe(Faction.ENEMY);
        await vi.runAllTimersAsync();
      });

      it('applies hidden defections without camera choreography or VFX', async () => {
        const demon = leashedDemon('hidden_demon', firstPosition);
        const hiddenGrid = useGameStore.getState().grid.map((row) =>
          row.map((tile) => ({ ...tile, isRevealed: false })),
        );
        useGameStore.setState({
          units: { [demon.id]: demon },
          grid: hiddenGrid,
        } as unknown as Partial<GameState>);
        vi.mocked(useGameStore.getState().applyEvent).mockRestore();
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        const burst = vi.spyOn(useCombatAnimationStore.getState(), 'addLeashBurstPair');

        replay([leashDefect(demon.id, firstPosition)]);
        await vi.runAllTimersAsync();

        expect(useGameStore.getState().units[demon.id]?.faction).toBe(Faction.ENEMY);
        expect(camera).not.toHaveBeenCalled();
        expect(burst).not.toHaveBeenCalled();
      });

      it('holds a Brandmark death through transformation and reveals the demon at its actual spawn tile', async () => {
        const branded = brandmarkedUnit('brandmarked', firstPosition);
        const grid = useGameStore.getState().grid.map((row) =>
          row.map((tile) => ({ ...tile })),
        );
        grid[firstPosition.y][firstPosition.x].unitId = branded.id;
        useGameStore.setState({ units: { [branded.id]: branded }, grid } as unknown as Partial<GameState>);
        useAnimationStore.setState({ cameraTarget: { x: 0, y: 0 } });
        vi.mocked(useGameStore.getState().applyEvent).mockRestore();
        const apply = vi.spyOn(useGameStore.getState(), 'applyEvent');
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        const spawnVfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
        const death: GameEvent = {
          type: 'UNIT_DEATH',
          unitId: branded.id,
          position: firstPosition,
          faction: Faction.PLAYER,
          brandmarkSpawnPosition: secondPosition,
        };
        replay([
          death,
          { type: 'STUN_APPLIED', unitId: 'target', position: { x: 3, y: 1 } },
        ]);

        await vi.advanceTimersByTimeAsync(arrival);
        await vi.advanceTimersByTimeAsync(
          ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS,
        );
        expect(apply).not.toHaveBeenCalled();
        expect(useCombatAnimationStore.getState().unitAnimations.get(branded.id)?.type)
          .toBe('TRANSFORM_TO_DEMON');
        await vi.advanceTimersByTimeAsync(ANIMATION.BRANDMARK_TRANSFORM_MS - 1);
        expect(apply).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        expect(apply).toHaveBeenCalledWith(death, { silent: false });
        expect(useGameStore.getState().units[branded.id]).toBeUndefined();
        const demonId = useGameStore.getState().grid[secondPosition.y][secondPosition.x].unitId;
        expect(demonId).toBeTruthy();
        expect(useGameStore.getState().units[demonId!]?.type).toBe(UnitType.EMBER_DEMON);
        expect(useGameStore.getState().units[demonId!]?.faction).toBe(Faction.ENEMY);
        expect(camera).toHaveBeenLastCalledWith(secondPosition);
        await vi.advanceTimersByTimeAsync(ANIMATION.CAMERA_MOVE_DURATION_MS);
        expect(spawnVfx).toHaveBeenCalledWith(expect.objectContaining({
          x: secondPosition.x,
          y: secondPosition.y,
          variant: 'SPELL_IMPACT_SPAWN_ENEMY',
        }));
        await vi.advanceTimersByTimeAsync(
          ANIMATION.SPAWN_VFX_MS + ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS - 1,
        );
        expect(apply).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(camera).toHaveBeenLastCalledWith({ x: 3, y: 1 });
        await vi.advanceTimersByTimeAsync(arrival);
        expect(apply).toHaveBeenCalledTimes(2);
        await vi.runAllTimersAsync();
      });

      it('keeps hidden Brandmark deaths immediate without camera or VFX', async () => {
        const branded = brandmarkedUnit('brandmarked_hidden', firstPosition);
        const hiddenGrid = useGameStore.getState().grid.map((row) =>
          row.map((tile) => ({ ...tile, isRevealed: false })),
        );
        hiddenGrid[firstPosition.y][firstPosition.x].unitId = branded.id;
        useGameStore.setState({
          units: { [branded.id]: branded },
          grid: hiddenGrid,
        } as unknown as Partial<GameState>);
        vi.mocked(useGameStore.getState().applyEvent).mockRestore();
        const apply = vi.spyOn(useGameStore.getState(), 'applyEvent');
        const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
        const spawnVfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
        const death: GameEvent = {
          type: 'UNIT_DEATH',
          unitId: branded.id,
          position: firstPosition,
          faction: Faction.PLAYER,
          brandmarkSpawnPosition: secondPosition,
        };

        replay([death]);
        await vi.runAllTimersAsync();
        expect(apply).toHaveBeenCalledWith(death, { silent: true });
        expect(camera).not.toHaveBeenCalled();
        expect(spawnVfx).not.toHaveBeenCalled();
    });

    it('avoids Brandmark transform and spawn VFX animation under reduced motion', async () => {
        const reducedBranded = brandmarkedUnit('brandmarked_reduced', firstPosition);
        const revealedGrid = useGameStore.getState().grid.map((row) =>
          row.map((tile) => ({ ...tile, isRevealed: true })),
        );
        revealedGrid[firstPosition.y][firstPosition.x].unitId = reducedBranded.id;
        useGameStore.setState({
          units: { [reducedBranded.id]: reducedBranded },
          grid: revealedGrid,
        } as unknown as Partial<GameState>);
        vi.mocked(useGameStore.getState().applyEvent).mockRestore();
        vi.spyOn(graphicsOptions, 'isReducedMotion').mockReturnValue(true);
        useAnimationStore.setState({ cameraTarget: firstPosition });
        const spawnVfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
        const death: GameEvent = {
          type: 'UNIT_DEATH',
          unitId: reducedBranded.id,
          position: firstPosition,
          faction: Faction.PLAYER,
          brandmarkSpawnPosition: secondPosition,
        };
        replay([death]);
        await vi.advanceTimersByTimeAsync(arrival
          + ANIMATION.DIE_FLASH_DURATION_MS + ANIMATION.DIE_FADE_DURATION_MS
          + ANIMATION.TRANSFORMATION_READABLE_PAUSE_MS);
        expect(useGameStore.getState().units[reducedBranded.id]).toBeUndefined();
        expect(spawnVfx).not.toHaveBeenCalled();
        await vi.runAllTimersAsync();
      });

    it('waits for the live unit camera position and completes each level beat before the next action', async () => {
      enemy();
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const vfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
      const apply = useGameStore.getState().applyEvent;
      replay([levelUp(2), levelUp(3), stun(firstPosition)]);
      await vi.advanceTimersByTimeAsync(arrival - 1);
      expect(camera).toHaveBeenLastCalledWith(secondPosition);
      expect(vfx).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(vfx).toHaveBeenCalledWith(expect.objectContaining({
        variant: 'ENEMY_LEVEL_UP', x: secondPosition.x, y: secondPosition.y,
      }));
      expect(useFloaterStore.getState().floaters[0].label).toContain('2');
      await vi.advanceTimersByTimeAsync(ANIMATION.ENEMY_LEVEL_UP_DURATION_MS - 1);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(camera).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1 + arrival);
      expect(apply).toHaveBeenCalledTimes(2);
      expect(useFloaterStore.getState().floaters).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(ANIMATION.ENEMY_LEVEL_UP_DURATION_MS - 1);
      expect(camera).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(camera).toHaveBeenLastCalledWith(firstPosition);
      await vi.runAllTimersAsync();
    });

    it('applies hidden level events without camera, flash, particles or labels', async () => {
      enemy();
      const grid = useGameStore.getState().grid.map(row => row.map(tile => ({ ...tile, isRevealed: false })));
      useGameStore.setState({ grid });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const vfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
      replay([levelUp(2)]);
      await vi.runAllTimersAsync();
      expect(useGameStore.getState().applyEvent).toHaveBeenCalledWith(levelUp(2), { silent: true });
      expect(camera).not.toHaveBeenCalled();
      expect(vfx).not.toHaveBeenCalled();
      expect(useFloaterStore.getState().floaters).toHaveLength(0);
    });

    it('cleans the level effect immediately on queue interruption or unmount', async () => {
      enemy();
      replay([levelUp(2)]);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(useCombatAnimationStore.getState().tileVfx).toHaveLength(1);
      expect(useFloaterStore.getState().floaters).toHaveLength(1);
      useAnimationStore.getState().clear();
      expect(useCombatAnimationStore.getState().tileVfx).toHaveLength(0);
      expect(useCombatAnimationStore.getState().unitAnimations.has('enemy')).toBe(false);
      expect(useFloaterStore.getState().floaters).toHaveLength(0);
      useAnimationStore.getState().enqueue([stun(firstPosition)], useGameStore.getState());
      await vi.advanceTimersByTimeAsync(arrival);
      expect(useGameStore.getState().applyEvent).toHaveBeenCalledWith(stun(firstPosition));
      await vi.runAllTimersAsync();
    });

    it('cleans active level effects when the engine unmounts', async () => {
      enemy();
      replay([levelUp(2)]);
      await vi.advanceTimersByTimeAsync(arrival);
      effects.cleanup?.();
      effects.cleanup = undefined;
      expect(useCombatAnimationStore.getState().tileVfx).toHaveLength(0);
      expect(useCombatAnimationStore.getState().unitAnimations.has('enemy')).toBe(false);
      expect(useFloaterStore.getState().floaters).toHaveLength(0);
      await vi.runAllTimersAsync();
    });

    it('avoids the animated unit flash in reduced motion', async () => {
      enemy();
      vi.spyOn(graphicsOptions, 'isReducedMotion').mockReturnValue(true);
      replay([levelUp(2)]);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(useCombatAnimationStore.getState().unitAnimations.has('enemy')).toBe(false);
      expect(useFloaterStore.getState().floaters).toHaveLength(1);
      await vi.runAllTimersAsync();
    });

    it.each([true, false])('applies the same authoritative level snapshot when revealed is %s', async (revealed) => {
      enemy();
      vi.mocked(useGameStore.getState().applyEvent).mockRestore();
      if (!revealed) {
        const grid = useGameStore.getState().grid.map(row => row.map(tile => ({ ...tile, isRevealed: false })));
        useGameStore.setState({ grid });
      }
      const event = levelUp(2);
      replay([event]);
      await vi.advanceTimersByTimeAsync(revealed ? arrival : 0);
      expect(useGameStore.getState().units.enemy.level).toBe(2);
      expect(useGameStore.getState().units.enemy.stats).toEqual(
        event.type === 'UNIT_LEVEL_UP' ? event.stats : null,
      );
      await vi.runAllTimersAsync();
    });

    it('does not move the camera when queue policy disables following', async () => {
      enemy();
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([levelUp(2)], false);
      await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS);
      expect(useCombatAnimationStore.getState().tileVfx).toHaveLength(1);
      expect(camera).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
    });

    function stubLavaFlow() {
      const terrain = useTerrainTransitionStore.getState();
      const start = vi.spyOn(terrain, 'startLavaFlow').mockImplementation(() => {});
      vi.spyOn(terrain, 'setLavaPhase').mockImplementation(() => {});
      vi.spyOn(terrain, 'endLavaFlow').mockImplementation(() => {});
      return start;
    }

    it('starts lava on resonance timing and waits for the return before the next pan', async () => {
      const initial = { x: 0, y: 0 };
      useAnimationStore.setState({ cameraTarget: initial });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const start = stubLavaFlow();
      replay([lava, stun(secondPosition)]);
      await vi.advanceTimersByTimeAsync(overviewDuration - 1);
      expect(start).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(start).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(ANIMATION.LAVA_FLOW_MS);
      expect(useAnimationStore.getState().resonanceOverview).toBe(false);
      expect(camera).toHaveBeenLastCalledWith(initial, overviewDuration);
      await vi.advanceTimersByTimeAsync(overviewDuration - 1);
      expect(camera).toHaveBeenLastCalledWith(initial, overviewDuration);
      await vi.advanceTimersByTimeAsync(1);
      expect(camera).toHaveBeenLastCalledWith(secondPosition);
      await vi.runAllTimersAsync();
    });

    it('keeps the lava return target through a following visible resonance', async () => {
      const initial = { x: 0, y: 0 };
      useAnimationStore.setState({ cameraTarget: initial });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const overview = vi.spyOn(useAnimationStore.getState(), 'setResonanceOverview');
      stubLavaFlow();
      replay([lava, resonance]);
      await vi.advanceTimersByTimeAsync(overviewDuration + ANIMATION.LAVA_FLOW_MS);
      expect(useAnimationStore.getState().resonanceOverview).toBe(true);
      expect(overview.mock.calls).not.toContainEqual([false]);
      await vi.advanceTimersByTimeAsync(resonanceDuration);
      expect(overview.mock.calls).toEqual([[true], [true], [false]]);
      expect(camera).toHaveBeenLastCalledWith(initial, overviewDuration);
      await vi.runAllTimersAsync();
    });

    it('returns after a resonance and waits before the next event pans', async () => {
      const initial = { x: 0, y: 0 };
      useAnimationStore.setState({ cameraTarget: initial });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([resonance, stun(secondPosition)]);
      await vi.advanceTimersByTimeAsync(resonanceDuration);
      expect(useAnimationStore.getState().resonanceOverview).toBe(false);
      expect(camera).toHaveBeenLastCalledWith(initial, overviewDuration);
      await vi.advanceTimersByTimeAsync(overviewDuration - 1);
      expect(camera).toHaveBeenLastCalledWith(initial, overviewDuration);
      await vi.advanceTimersByTimeAsync(1);
      expect(camera).toHaveBeenLastCalledWith(secondPosition);
      await vi.runAllTimersAsync();
    });

    it('presents a player building attack without moving the camera or waiting for camera travel', async () => {
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const projectiles = vi.spyOn(useCombatAnimationStore.getState(), 'addProjectile');
      const initialTarget = useAnimationStore.getState().cameraTarget;
      replay([buildingAttack()], false);
      await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS - 1);
      expect(projectiles).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(projectiles).toHaveBeenCalledOnce();
      await vi.runAllTimersAsync();
      expect(camera).not.toHaveBeenCalled();
      expect(useAnimationStore.getState().cameraTarget).toEqual(initialTarget);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('shortens projectile travel under reduced motion without shifting the impact beat', async () => {
      vi.spyOn(graphicsOptions, 'isReducedMotion').mockReturnValue(true);
      const addProjectile = vi.spyOn(useCombatAnimationStore.getState(), 'addProjectile');
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      replay([buildingAttack()], false);

      await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS);
      expect(addProjectile).toHaveBeenCalledWith(expect.objectContaining({
        durationMs: ANIMATION.RANGED_PROJECTILE_REDUCED_MS,
      }));
      await vi.advanceTimersByTimeAsync(ANIMATION.RANGED_PROJECTILE_REDUCED_MS - 1);
      expect(apply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apply).toHaveBeenCalled();
      await vi.runAllTimersAsync();
    });

    it('uses the Crystal Drake orb and applies attack damage on projectile arrival', async () => {
      const attacker = {
        id: 'crystal-drake',
        type: UnitType.CRYSTAL_DRAKE,
        faction: Faction.PLAYER,
        position: firstPosition,
        tags: [UnitTag.RANGED],
        stats: { currentHp: 10, maxHp: 10 },
      } as unknown as Unit;
      const defender = {
        id: 'target',
        type: UnitType.GUARD,
        faction: Faction.ENEMY,
        position: secondPosition,
        tags: [],
        stats: { currentHp: 10, maxHp: 10 },
      } as unknown as Unit;
      useGameStore.setState({ units: { [attacker.id]: attacker, [defender.id]: defender } });
      const attack: GameEvent = {
        type: 'PLAYER_ATTACK',
        attackerId: attacker.id,
        defenderId: defender.id,
        attackerPosition: firstPosition,
        defenderPosition: secondPosition,
        attackerHpLost: 0,
        defenderHpLost: 1,
        advancedToPosition: null,
      };
      const addProjectile = vi.spyOn(useCombatAnimationStore.getState(), 'addProjectile');
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      replay([attack], false);

      await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS);
      expect(addProjectile).toHaveBeenCalledWith(expect.objectContaining({ variant: 'CRYSTAL_ORB' }));
      await vi.advanceTimersByTimeAsync(ANIMATION.RANGED_PROJECTILE_MIN_MS - 1);
      expect(apply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(apply).toHaveBeenCalledWith(attack, { silent: false });
      await vi.runAllTimersAsync();
    });

    it.each([UnitType.LAVA_ARCHER, UnitType.KINDLER])(
      'uses a fire-spit line for %s instead of a generic projectile',
      async (unitType) => {
        const attacker = {
          id: 'fire-attacker',
          type: unitType,
          faction: Faction.ENEMY,
          position: firstPosition,
          tags: unitType === UnitType.KINDLER
            ? [UnitTag.BURN, UnitTag.RANGED]
            : [UnitTag.RANGED, UnitTag.LAVA],
          stats: { currentHp: 10, maxHp: 10 },
        } as unknown as Unit;
        useGameStore.setState({ units: { [attacker.id]: attacker } });
        const attack: GameEvent = {
          type: 'ENEMY_ATTACK',
          attackerId: attacker.id,
          defenderId: 'target',
          attackerPosition: firstPosition,
          defenderPosition: secondPosition,
          attackerHpLost: 0,
          defenderHpLost: 1,
          advancedToPosition: null,
        };
        const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
        const addProjectile = vi.spyOn(useCombatAnimationStore.getState(), 'addProjectile');
        replay([attack], false);

        await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS);
        expect(addLine).toHaveBeenCalledWith(expect.objectContaining({ variant: 'FIRE_SPIT' }));
        expect(addProjectile).not.toHaveBeenCalled();
        await vi.runAllTimersAsync();
      },
    );

    it('extends the Lancer fire thrust through its Pierce target on the attack impact beat', async () => {
      const attacker = {
        id: 'lancer',
        type: UnitType.LANCER,
        faction: Faction.ENEMY,
        position: firstPosition,
        tags: [UnitTag.PIERCE],
        stats: { currentHp: 10, maxHp: 10 },
      } as unknown as Unit;
      useGameStore.setState({ units: { [attacker.id]: attacker } });
      const attack: GameEvent = {
        type: 'ENEMY_ATTACK',
        attackerId: attacker.id,
        defenderId: 'target',
        attackerPosition: firstPosition,
        defenderPosition: secondPosition,
        attackerHpLost: 0,
        defenderHpLost: 1,
        advancedToPosition: null,
      };
      const secondary = pierceDamage(firstPosition, secondPosition, { x: 3, y: 1 });
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      replay([attack, secondary], false);

      await vi.advanceTimersByTimeAsync(ANIMATION.PRE_ACTION_IDLE_MS + ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      expect(addLine).toHaveBeenCalledWith(expect.objectContaining({
        variant: 'LANCER_THRUST',
        fromPx: expect.objectContaining({ x: firstPosition.x * RENDER.TILE_SIZE_DESKTOP + RENDER.TILE_SIZE_DESKTOP / 2 }),
        toPx: expect.objectContaining({ x: 3 * RENDER.TILE_SIZE_DESKTOP + RENDER.TILE_SIZE_DESKTOP / 2 }),
      }));
      expect(useGameStore.getState().applyEvent).toHaveBeenCalledWith(secondary, { silent: false });
      await vi.runAllTimersAsync();
    });

    it('moves to an enemy attack and holds the combat result before ending the queue', async () => {
      const event: GameEvent = {
        type: 'ENEMY_ATTACK', attackerId: 'enemy', defenderId: 'target',
        attackerPosition: firstPosition, defenderPosition: secondPosition,
        attackerHpLost: 0, defenderHpLost: 0, advancedToPosition: null,
      };
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([event]);
      await vi.advanceTimersByTimeAsync(0);
      expect(camera).toHaveBeenCalledWith(secondPosition);
      const presentation = ANIMATION.MELEE_LUNGE_DURATION_MS / 2
        + Math.max(ANIMATION.HIT_SHAKE_DURATION_MS, ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      await vi.advanceTimersByTimeAsync(arrival + presentation);
      expect(useGameStore.getState().applyEvent).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(Math.max(
        ANIMATION.CAMERA_COMBAT_HOLD_MS, ANIMATION.POST_ACTION_IDLE_MS,
      ) - 1);
      expect(useAnimationStore.getState().isAnimating).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    function pierceDamage(
      attackerPosition: Position,
      primaryDefenderPosition: Position,
      position: Position = { x: 3, y: 1 },
      amount = 2,
      unitId: string | null = 'rear',
    ): GameEvent {
      return {
        type: 'PIERCE_DAMAGE', unitId, buildingId: null, position, amount,
        isEnemy: true, attackerPosition, primaryDefenderPosition,
      };
    }

    it('groups unit-primary pierce only with the attack that originated it', async () => {
      const attack: GameEvent = {
        type: 'PLAYER_ATTACK', attackerId: 'attacker', defenderId: 'target',
        attackerPosition: firstPosition, defenderPosition: secondPosition,
        attackerHpLost: 0, defenderHpLost: 0, advancedToPosition: null,
      };
      const matching = pierceDamage(firstPosition, secondPosition);
      const unrelated = pierceDamage(secondPosition, firstPosition, { x: 0, y: 1 });
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      replay([attack, matching, unrelated]);

      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      expect(apply.mock.calls.map(([event]) => event)).toEqual([
        attack, matching,
      ]);
      expect(addLine).toHaveBeenCalledOnce();
      expect(addLine).toHaveBeenCalledWith(expect.objectContaining({ variant: 'PIERCE_LINE' }));

      await vi.runAllTimersAsync();
      expect(apply.mock.calls.map(([event]) => event)).toContain(unrelated);
      expect(addLine).toHaveBeenCalledTimes(2);
      expect(addLine.mock.calls.map(([vfx]) => vfx.variant)).toEqual(['PIERCE_LINE', 'PIERCE_LINE']);
    });

    it('uses the Lancer thrust for a standalone Lancer Pierce event', async () => {
      const attacker = {
        id: 'lancer',
        type: UnitType.LANCER,
        faction: Faction.PLAYER,
        position: firstPosition,
        tags: [UnitTag.PIERCE],
        stats: { currentHp: 10, maxHp: 10 },
      } as unknown as Unit;
      useGameStore.setState({ units: { [attacker.id]: attacker } });
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      replay([pierceDamage(firstPosition, secondPosition)]);

      await vi.runAllTimersAsync();

      expect(addLine).toHaveBeenCalledWith(expect.objectContaining({ variant: 'LANCER_THRUST' }));
    });

    it('does not group pierce from a later attack at identical coordinates', async () => {
      const attack = (attackerId: string): GameEvent => ({
        type: 'PLAYER_ATTACK', attackerId, defenderId: 'target',
        attackerPosition: firstPosition, defenderPosition: secondPosition,
        attackerHpLost: 0, defenderHpLost: 0, advancedToPosition: null,
      });
      const firstAttack = attack('first-attacker');
      const secondAttack = attack('second-attacker');
      const firstPierce = pierceDamage(firstPosition, secondPosition);
      const secondPierce = pierceDamage(firstPosition, secondPosition);
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      replay([firstAttack, firstPierce, secondAttack, secondPierce]);

      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      expect(apply.mock.calls.map(([event]) => event)).toEqual([firstAttack, firstPierce]);
      expect(addLine).toHaveBeenCalledOnce();
      await vi.runAllTimersAsync();
      expect(apply.mock.calls.map(([event]) => event)).toEqual([
        firstAttack, firstPierce, secondAttack, secondPierce,
      ]);
      expect(addLine).toHaveBeenCalledTimes(2);
    });

    it('plays building-primary pierce in the primary attack impact beat', async () => {
      const attack: GameEvent = {
        type: 'UNIT_ATTACK_BUILDING', attackerId: 'attacker', buildingId: 'target-building',
        attackerPosition: firstPosition, buildingPosition: secondPosition,
        attackerHpLost: 1, buildingHpLost: 0, advancedToPosition: { x: 1, y: 2 },
      };
      const matching: GameEvent = {
        type: 'PIERCE_DAMAGE', unitId: null, buildingId: 'rear-building',
        position: { x: 3, y: 1 }, amount: 2, isEnemy: true,
        attackerPosition: firstPosition, primaryDefenderPosition: secondPosition,
      };
      const unrelated = pierceDamage(secondPosition, firstPosition, { x: 0, y: 1 });
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      const setAnimation = vi.spyOn(useCombatAnimationStore.getState(), 'setUnitAnimation');
      const appliedAdvances: (Position | null)[] = [];
      apply.mockImplementation((event) => {
        if (event.type === 'UNIT_ATTACK_BUILDING') {
          appliedAdvances.push(event.advancedToPosition ?? null);
        }
      });
      useGameStore.setState({
        units: {
          attacker: {
            id: 'attacker', faction: Faction.PLAYER, position: firstPosition, tags: [],
            stats: { currentHp: 2 },
          },
        },
      } as unknown as Partial<GameState>);
      replay([attack, matching, unrelated]);

      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      expect(apply.mock.calls.map(([event]) => event)).toEqual([
        attack, matching,
      ]);
      expect(addLine).toHaveBeenCalledOnce();
      expect(setAnimation).toHaveBeenCalledWith('attacker', { type: 'HIT' });
      expect(appliedAdvances).toEqual([null]);
      await vi.runAllTimersAsync();
      expect(apply.mock.calls.map(([event]) => event)).toContain(unrelated);
      expect(appliedAdvances).toEqual([null, { x: 1, y: 2 }]);
    });

    it('shows the pierce line for zero damage without shaking its unit target', async () => {
      const attack: GameEvent = {
        type: 'PLAYER_ATTACK', attackerId: 'attacker', defenderId: 'target',
        attackerPosition: firstPosition, defenderPosition: secondPosition,
        attackerHpLost: 0, defenderHpLost: 0, advancedToPosition: null,
      };
      const matching = pierceDamage(firstPosition, secondPosition, { x: 3, y: 1 }, 0);
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      const setAnimation = vi.spyOn(useCombatAnimationStore.getState(), 'setUnitAnimation');
      replay([attack, matching]);

      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.MELEE_LUNGE_DURATION_MS / 2);
      expect(addLine).toHaveBeenCalledWith(expect.objectContaining({ variant: 'PIERCE_LINE' }));
      expect(setAnimation).not.toHaveBeenCalledWith('rear', { type: 'HIT' });
      await vi.runAllTimersAsync();
    });

    it('applies hidden pierce impacts silently without hit animation or VFX', async () => {
      const attack: GameEvent = {
        type: 'PLAYER_ATTACK', attackerId: 'attacker', defenderId: 'target',
        attackerPosition: firstPosition, defenderPosition: secondPosition,
        attackerHpLost: 0, defenderHpLost: 0, advancedToPosition: null,
      };
      const matching = pierceDamage(firstPosition, secondPosition, { x: 3, y: 1 }, 0);
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      const addLine = vi.spyOn(useCombatAnimationStore.getState(), 'addLineVfx');
      const setAnimation = vi.spyOn(useCombatAnimationStore.getState(), 'setUnitAnimation');
      useGameStore.setState({
        grid: useGameStore.getState().grid.map(row => row.map(tile => ({ ...tile, isRevealed: false }))),
      });
      replay([attack, matching]);

      await vi.runAllTimersAsync();
      expect(apply.mock.calls).toEqual([
        [attack, { silent: true }],
        [matching, { silent: true }],
      ]);
      expect(setAnimation).not.toHaveBeenCalledWith('rear', { type: 'HIT' });
      expect(addLine).not.toHaveBeenCalled();
    });

    it('waits out a result hold before moving to different coordinates', async () => {
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([stun(), stun(secondPosition)]);
      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.CAMERA_RESULT_HOLD_MS - 1);
      expect(camera).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(camera).toHaveBeenLastCalledWith(secondPosition);
      await vi.runAllTimersAsync();
    });

    it('targets the live unit position for heal camera and tile effects', async () => {
      useGameStore.setState({ units: { target: { position: secondPosition } } } as unknown as Partial<GameState>);
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const vfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
      replay([{ type: 'UNIT_HEAL', unitId: 'target', position: firstPosition, amount: 1 }]);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(camera).toHaveBeenCalledWith(secondPosition);
      expect(vfx).toHaveBeenCalledWith(expect.objectContaining({
        variant: 'HEAL', x: secondPosition.x, y: secondPosition.y,
      }));
      await vi.runAllTimersAsync();
    });

    it('silently ignores heal replay for Brandmarked units', async () => {
      useGameStore.setState({
        units: {
          target: {
            position: secondPosition,
            stats: { currentHp: 1 },
            tags: [UnitTag.BRANDMARKED],
          },
        },
      } as unknown as Partial<GameState>);
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const vfx = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
      const apply = vi.mocked(useGameStore.getState().applyEvent);
      const event: GameEvent = { type: 'UNIT_HEAL', unitId: 'target', position: firstPosition, amount: 1 };
      replay([event]);
      await vi.runAllTimersAsync();
      expect(apply).toHaveBeenCalledWith(event, { silent: true });
      expect(camera).not.toHaveBeenCalled();
      expect(vfx).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'HEAL' }));
    });

    it('does not wait for a hold when the next event has the same coordinates', async () => {
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([stun(), stun({ ...firstPosition })]);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(camera).toHaveBeenCalledTimes(2);
      expect(useGameStore.getState().applyEvent).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(useGameStore.getState().applyEvent).toHaveBeenCalledTimes(2);
      await vi.runAllTimersAsync();
    });

    it('keeps the final queue locked until the result hold expires', async () => {
      const finish = useGameStore.getState().finalizeBrandmarkTransforms;
      replay([stun()]);
      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.CAMERA_RESULT_HOLD_MS - 1);
      expect(useAnimationStore.getState().isAnimating).toBe(true);
      expect(finish).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(finish).toHaveBeenCalledOnce();
      expect(useAnimationStore.getState().isAnimating).toBe(false);
      expect(useAnimationStore.getState().processingRevision).toBeNull();
    });

    it.each<{ event: GameEvent; duration: number }>([
      {
        event: { type: 'EMBER_ROT_TICK', hits: [{ unitId: 'target', position: firstPosition, amount: 1, damageAmount: 1 }] },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'GRAVE_BLESSING_HEALING', heals: [{ unitId: 'target', position: firstPosition, amount: 1 }] },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'CHAMBER_HEALING', chambers: [{ buildingId: 'chamber', position: firstPosition }], heals: [] },
        duration: ANIMATION.CHAMBER_HEALING_VFX_DURATION_MS,
      },
      {
        event: { type: 'TILE_DAMAGE', unitId: 'target', position: firstPosition, amount: 1 },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'UNIT_HEAL', unitId: 'target', position: firstPosition, amount: 1 },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'BUILDING_CAPTURE', buildingId: 'tower', buildingType: BuildingType.WATCHTOWER, position: firstPosition, newFaction: Faction.PLAYER },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'TILE_CORRUPTED', position: firstPosition, building: {} as Building },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'TRAP_TRIGGERED', buildingId: 'trap', position: firstPosition },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
      {
        event: { type: 'CORRUPTION_APPLIED', position: firstPosition },
        duration: ANIMATION.CORRUPTION_APPLIED_VFX_MS,
      },
      {
        event: { type: 'CORRUPTION_FIZZLE', position: firstPosition },
        duration: ANIMATION.CORRUPTION_FIZZLE_VFX_MS,
      },
      {
        event: { type: 'UNIT_DEATH', unitId: 'absent', position: firstPosition, faction: Faction.ENEMY },
        duration: ANIMATION.CAMERA_RESULT_HOLD_MS,
      },
    ])('holds $event.type results until their configured deadline', async ({ event, duration }) => {
      replay([event]);
      await vi.advanceTimersByTimeAsync(arrival + Math.max(duration, ANIMATION.POST_ACTION_IDLE_MS) - 1);
      expect(useAnimationStore.getState().isAnimating).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('lets consecutive lightning volleys share a result hold after the last volley', async () => {
      const volley = (position: Position): GameEvent => ({
        type: 'CRYSTAL_LIGHTNING_ENEMY_VOLLEY', mageId: 'mage', magePosition: position,
        chamberId: 'chamber', chamberPosition: position, hits: [],
      });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([volley(firstPosition), volley(secondPosition)]);
      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.CRYSTAL_LIGHTNING_POST_MS);
      expect(camera).toHaveBeenLastCalledWith(secondPosition);
      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.CAMERA_RESULT_HOLD_MS - 1);
      expect(useAnimationStore.getState().isAnimating).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('starts the portal result hold with the exit effect', async () => {
      const effects = vi.spyOn(useCombatAnimationStore.getState(), 'addTileVfx');
      replay([{
        type: 'PORTAL_USED', unitId: 'target', fromPos: firstPosition, toPos: secondPosition,
      }]);
      const exitStart = arrival + ANIMATION.PORTAL_VFX_MS + arrival;
      await vi.advanceTimersByTimeAsync(exitStart);
      expect(effects).toHaveBeenLastCalledWith(expect.objectContaining({
        variant: 'SPELL_IMPACT_PORTAL_EXIT',
      }));
      await vi.advanceTimersByTimeAsync(Math.max(
        ANIMATION.CAMERA_RESULT_HOLD_MS, ANIMATION.POST_ACTION_IDLE_MS,
      ) - 1);
      expect(useAnimationStore.getState().isAnimating).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('does not resume combat mutations after unmounting during a projectile', async () => {
      replay([buildingAttack()]);
      await vi.advanceTimersByTimeAsync(arrival);
      expect(useCombatAnimationStore.getState().projectiles).toHaveLength(1);
      effects.cleanup?.();
      effects.cleanup = undefined;
      const combat = useCombatAnimationStore.getState();
      await vi.runAllTimersAsync();
      expect(useGameStore.getState().applyEvent).not.toHaveBeenCalled();
      expect(useGameStore.getState().finalizeBrandmarkTransforms).not.toHaveBeenCalled();
      expect(useCombatAnimationStore.getState()).toBe(combat);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('does not hold or move for hidden results', async () => {
      useGameStore.setState({ grid: [] });
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      replay([stun()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(camera).not.toHaveBeenCalled();
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('does not hold ordinary enemy movement', async () => {
      replay([{ type: 'ENEMY_MOVE', unitId: 'enemy', from: firstPosition, to: secondPosition }]);
      await vi.advanceTimersByTimeAsync(arrival + ANIMATION.POST_ACTION_IDLE_MS);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it('does not activate the resonance camera overview for an opted-out queue', async () => {
      const camera = vi.spyOn(useAnimationStore.getState(), 'setCameraTarget');
      const overview = vi.spyOn(useAnimationStore.getState(), 'setResonanceOverview');
      replay([{
        type: 'RESONANCE_TRIGGERED', sources: [{ sourceId: 'source', position: firstPosition }],
        reachedNodes: [], resonanceDuration: 0,
      }], false);
      await vi.runAllTimersAsync();
      expect(camera).not.toHaveBeenCalled();
      expect(overview).not.toHaveBeenCalledWith(true);
      expect(useAnimationStore.getState().isAnimating).toBe(false);
    });

    it.each(['camera', 'hold'] as const)(
      'unmounts during a %s wait without later touching a new queue', async (phase) => {
        const finish = useGameStore.getState().finalizeBrandmarkTransforms;
        replay([stun(), stun(secondPosition)]);
        await vi.advanceTimersByTimeAsync(phase === 'hold' ? arrival : 0);
        effects.cleanup?.();
        effects.cleanup = undefined;
        expect(useAnimationStore.getState().isAnimating).toBe(false);
        expect(useAnimationStore.getState().processingRevision).toBeNull();
        useAnimationStore.getState().clear();
        useAnimationStore.getState().enqueue([stun(secondPosition)], useGameStore.getState());
        useAnimationStore.getState().beginProcessingCurrentQueue();
        useAnimationStore.getState().setIsAnimating(true);
        const current = useAnimationStore.getState();
        const game = useGameStore.getState();
        const combat = useCombatAnimationStore.getState();
        await vi.runAllTimersAsync();
        expect(useAnimationStore.getState()).toBe(current);
        expect(useGameStore.getState()).toBe(game);
        expect(useCombatAnimationStore.getState()).toBe(combat);
        expect(finish).not.toHaveBeenCalled();
      },
    );
  });
});
