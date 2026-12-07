import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RENDER } from '../../config/render';
import { TERRAIN_RENDER } from '../../config/terrain';
import { useAnimationStore } from '../animationStore';
import { attachCameraContainer, getCameraPose, setCameraTarget } from '../cameraRig';
import GridRenderer from '../components/GridRenderer';
import { MAP } from '../gameConfig';

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  states: [] as unknown[],
  deps: [] as (readonly unknown[])[],
  effects: [] as (() => void | (() => void))[],
  refIndex: 0,
  stateIndex: 0,
  effectIndex: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useEffect: () => {},
    useLayoutEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
      const index = hooks.effectIndex++;
      const previous = hooks.deps[index];
      if (!previous || deps.some((value, i) => value !== previous[i])) hooks.effects.push(effect);
      hooks.deps[index] = deps;
    },
    useRef: <T,>(value: T) => {
      const index = hooks.refIndex++;
      hooks.refs[index] ??= { current: value };
      return hooks.refs[index] as { current: T };
    },
    useState: <T,>(value: T | (() => T)) => {
      const index = hooks.stateIndex++;
      if (!(index in hooks.states)) hooks.states[index] = typeof value === 'function' ? (value as () => T)() : value;
      return [hooks.states[index], (next: T) => { hooks.states[index] = next; }];
    },
  };
});
vi.mock('../terrain/terrainRenderStore', () => ({ useTerrainRenderMode: () => 'png' }));
vi.mock('../animationStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../animationStore')>();
  return {
    ...actual,
    useAnimationStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useAnimationStore.getState>) => unknown) =>
        selector(actual.useAnimationStore.getState()),
      actual.useAnimationStore,
    ),
  };
});

describe('GridRenderer initial camera placement', () => {
  let container: { style: { transform?: string }; offsetWidth: number; offsetHeight: number };
  let cleanups: (() => void)[];

  function resetHooks() {
    hooks.refs = [];
    hooks.states = [];
    hooks.deps = [];
  }

  function render() {
    hooks.refIndex = 0;
    hooks.stateIndex = 0;
    hooks.effectIndex = 0;
    hooks.effects = [];
    renderToStaticMarkup(createElement(GridRenderer));
    hooks.refs[0].current = { clientWidth: 320, clientHeight: 240 };
    hooks.refs[1].current = container;
    const effects = [...hooks.effects];
    for (const effect of effects) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    return effects;
  }

  beforeEach(() => {
    resetHooks();
    cleanups = [];
    container = {
      style: {},
      offsetWidth: (MAP.GRID_WIDTH + 2 * TERRAIN_RENDER.BORDER_COLS) * RENDER.TILE_SIZE_DESKTOP,
      offsetHeight: MAP.GRID_HEIGHT * RENDER.TILE_SIZE_DESKTOP,
    };
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    useAnimationStore.setState(useAnimationStore.getInitialState(), true);
    attachCameraContainer(null);
    setCameraTarget({ x: 17, y: 29, zoom: 1 }, { animate: false, durationMs: 0 });
  });

  afterEach(() => {
    cleanups.forEach((cleanup) => cleanup());
    attachCameraContainer(null);
    vi.unstubAllGlobals();
    useAnimationStore.setState(useAnimationStore.getInitialState(), true);
  });

  it('snaps the initial target even when the rig retains a previous session pose', () => {
    render();
    const firstOffset = hooks.states[2];
    render();
    expect(getCameraPose()).toMatchObject(firstOffset as { x: number; y: number });
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    cleanups.forEach((cleanup) => cleanup());
    cleanups = [];
    resetHooks();
    setCameraTarget({ x: -91, y: -123, zoom: 1 }, { animate: false, durationMs: 0 });
    render();
    const secondOffset = hooks.states[2];
    render();
    expect(getCameraPose()).toMatchObject(secondOffset as { x: number; y: number });
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('keeps placement instant across effect replay, then animates later camera targets', () => {
    const effects = render();
    effects.forEach((effect) => effect());
    render();
    const initialPose = getCameraPose();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    const target = useAnimationStore.getState().cameraTarget;
    useAnimationStore.getState().setCameraTarget({ x: target.x, y: target.y - 1 });
    render();
    render();
    expect(getCameraPose()).toEqual(initialPose);
    expect(requestAnimationFrame).toHaveBeenCalled();
  });

  it('centers targets on both edge columns from the playfield origin inside the full-width clamp', () => {
    const tileSize = RENDER.TILE_SIZE_DESKTOP;
    const borderPx = TERRAIN_RENDER.BORDER_COLS * tileSize;
    const viewportWidth = 320;
    const maxLeft = viewportWidth - container.offsetWidth;

    for (const x of [0, MAP.GRID_WIDTH - 1]) {
      resetHooks();
      setCameraTarget({ x, y: 29, zoom: 1 }, { animate: false, durationMs: 0 });
      render();
      const actualOffset = (hooks.states[2] as { x: number }).x;
      const requestedOffset = viewportWidth / 2 - (borderPx + x * tileSize + tileSize / 2);

      expect(requestedOffset).toBeGreaterThan(maxLeft);
      expect(requestedOffset).toBeLessThan(0);
      expect(actualOffset).toBe(requestedOffset);
    }
  });
});
