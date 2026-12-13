import { Children, createElement, isValidElement, type PointerEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INPUT } from '../../config/input';
import { RENDER } from '../../config/render';
import { TERRAIN_RENDER } from '../../config/terrain';
import { useAnimationStore } from '../animationStore';
import { clampCameraOffset } from '../cameraBounds';
import GridRenderer from '../components/GridRenderer';
import { useGameStore } from '../gameStore';
import { MAP } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { Faction, TileType, type Tile } from '../types';
import { useZoomStore } from '../zoomStore';

const observed = vi.hoisted(() => ({
  cameraMoves: [] as { x: number; y: number }[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      const result = actual.useState(initial);
      const value = result[0];
      if (typeof value !== 'object' || value === null || !('x' in value) || !('y' in value)) return result;
      return [value, (next: { x: number; y: number }) => { observed.cameraMoves.push(next); }];
    },
  };
});
vi.mock('../gameStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gameStore')>();
  return {
    ...actual,
    useGameStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useGameStore.getState>) => unknown) =>
        selector(actual.useGameStore.getState()),
      actual.useGameStore,
    ),
  };
});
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
vi.mock('../zoomStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../zoomStore')>();
  return {
    ...actual,
    useZoomStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useZoomStore.getState>) => unknown) =>
        selector(actual.useZoomStore.getState()),
      actual.useZoomStore,
    ),
  };
});
vi.mock('../terrain/terrainRenderStore', () => ({ useTerrainRenderMode: () => 'png' }));

type GestureEvent = PointerEvent<HTMLDivElement>;
interface GestureProps {
  ref: RefObject<unknown>;
  children: ReactNode;
  onPointerDown: (event: GestureEvent) => void;
  onPointerMove: (event: GestureEvent) => void;
  onPointerUp: (event: GestureEvent) => void;
  onTouchStart: () => void;
  onTouchEnd: () => void;
  onContextMenu: (event: { preventDefault: () => void }) => void;
}

const dimensions = {
  viewportW: 320,
  viewportH: 240,
  mapW: (MAP.GRID_WIDTH + 2 * TERRAIN_RENDER.BORDER_COLS) * RENDER.TILE_SIZE_DESKTOP,
  mapH: MAP.GRID_HEIGHT * RENDER.TILE_SIZE_DESKTOP,
};
const pointerTarget: Partial<HTMLDivElement> = { setPointerCapture: vi.fn() };
let gestures: GestureProps;
let clickTile: () => void;
let unitId: string;
let frame: FrameRequestCallback | undefined;

function pointer(dx = 0, dy = 0, pointerType: GestureEvent['pointerType'] = 'touch', pointerId = 1): GestureEvent {
  const event: Partial<GestureEvent> = {
    clientX: 100 + dx,
    clientY: 100 + dy,
    pointerType,
    pointerId,
    isPrimary: pointerId === 1,
    button: pointerType === 'mouse' ? 2 : 0,
    target: pointerTarget as HTMLDivElement,
    currentTarget: pointerTarget as HTMLDivElement,
  };
  return event as GestureEvent;
}

function renderGestures() {
  function Harness() {
    const element = GridRenderer() as ReactElement<GestureProps>;
    gestures = element.props;
    gestures.ref.current = { clientWidth: dimensions.viewportW, clientHeight: dimensions.viewportH };

    function visit(children: ReactNode) {
      Children.forEach(children, (child) => {
        if (!isValidElement<{
          className?: string;
          children?: ReactNode;
          ref?: RefObject<unknown>;
          tile?: Tile;
          onClick?: () => void;
        }>(child)) return;
        if (child.props.className === 'grid-container' && child.props.ref) {
          child.props.ref.current = { offsetWidth: dimensions.mapW, offsetHeight: dimensions.mapH };
        }
        if (child.props.tile?.unitId === unitId && child.props.onClick) clickTile = child.props.onClick;
        visit(child.props.children);
      });
    }

    visit(gestures.children);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
}

function startTouch() {
  gestures.onPointerDown(pointer());
  gestures.onTouchStart();
}

function releaseTouch(dx = 0, dy = 0) {
  gestures.onPointerUp(pointer(dx, dy));
  gestures.onTouchEnd();
  clickTile();
}

beforeEach(() => {
  observed.cameraMoves = [];
  frame = undefined;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  useAnimationStore.setState(useAnimationStore.getInitialState(), true);
  useZoomStore.setState(useZoomStore.getInitialState(), true);
  const initial = generateInitialGameState();
  const unit = Object.values(initial.units).find((candidate) => candidate.faction === Faction.PLAYER)!;
  unitId = unit.id;
  initial.grid[unit.position.y][unit.position.x] = {
    ...initial.grid[unit.position.y][unit.position.x],
    unitId,
    buildingId: null,
    isRevealed: true,
    terrainType: TileType.PLAINS,
  };
  useGameStore.setState({
    ...useGameStore.getInitialState(),
    ...initial,
    selectedUnitId: null,
    selectedBuildingId: null,
    selectedTilePos: null,
  }, true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useAnimationStore.setState(useAnimationStore.getInitialState(), true);
  useZoomStore.setState(useZoomStore.getInitialState(), true);
});

describe.each([RENDER.ZOOM_MIN, RENDER.ZOOM_MAX])('touch map gestures at zoom %s', (zoom) => {
  beforeEach(() => {
    useZoomStore.getState().setZoom(zoom);
    renderGestures();
  });

  it.each([
    [0, 0],
    [3, 3],
    [6, 6],
    [INPUT.TOUCH_DRAG_THRESHOLD_PX, 0],
    [-INPUT.TOUCH_DRAG_THRESHOLD_PX, 0],
    [0, INPUT.TOUCH_DRAG_THRESHOLD_PX],
  ])('keeps movement (%s, %s) stationary and selects the tapped unit', (dx, dy) => {
    startTouch();
    vi.advanceTimersByTime(100);
    gestures.onPointerMove(pointer(dx, dy));
    expect(observed.cameraMoves).toEqual([]);
    releaseTouch(dx, dy);
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [8, 8],
    [INPUT.TOUCH_DRAG_THRESHOLD_PX + 1, 0],
    [-INPUT.TOUCH_DRAG_THRESHOLD_PX - 1, 0],
  ])('pans for movement (%s, %s) and suppresses the release click', (dx, dy) => {
    startTouch();
    vi.advanceTimersByTime(100);
    gestures.onPointerMove(pointer(dx, dy));
    expect(observed.cameraMoves).toEqual([
      clampCameraOffset({ x: dx, y: dy }, { ...dimensions, zoom }, RENDER.CAMERA_OVERSCROLL),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    releaseTouch(dx, dy);
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    expect(requestAnimationFrame).toHaveBeenCalled();
  });

  it('measures accumulated displacement from pointer-down rather than the last move', () => {
    startTouch();
    for (const dx of [3, 6, 9]) gestures.onPointerMove(pointer(dx));
    expect(observed.cameraMoves).toEqual([]);
    const dx = INPUT.TOUCH_DRAG_THRESHOLD_PX + 1;
    gestures.onPointerMove(pointer(dx));
    expect(observed.cameraMoves).toHaveLength(1);
    releaseTouch(dx);
    expect(useGameStore.getState().selectedUnitId).toBeNull();
  });

  it('keeps a drag recognized when returning to its origin, then permits the next tap', () => {
    startTouch();
    gestures.onPointerMove(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    gestures.onPointerMove(pointer());
    expect(observed.cameraMoves).toHaveLength(2);
    expect(observed.cameraMoves[1]).toEqual(clampCameraOffset({ x: 0, y: 0 }, { ...dimensions, zoom }, RENDER.CAMERA_OVERSCROLL));
    releaseTouch();
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    startTouch();
    expect(cancelAnimationFrame).toHaveBeenCalled();
    releaseTouch();
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
  });

  it('retains long-press deselection below the threshold and cancels it when dragging', () => {
    useGameStore.setState({ selectedUnitId: unitId });
    startTouch();
    gestures.onPointerMove(pointer(3, 3));
    vi.advanceTimersByTime(499);
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    vi.advanceTimersByTime(1);
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    gestures.onTouchEnd();
    gestures.onPointerUp(pointer(3, 3));

    useGameStore.setState({ selectedUnitId: unitId });
    startTouch();
    gestures.onPointerMove(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    vi.advanceTimersByTime(500);
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    gestures.onPointerUp(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    gestures.onTouchEnd();
  });

  it('continues swipe inertia after release with camera clamping', () => {
    startTouch();
    vi.advanceTimersByTime(50);
    const dy = -INPUT.TOUCH_DRAG_THRESHOLD_PX - 1;
    gestures.onPointerMove(pointer(0, dy));
    releaseTouch(0, dy);
    observed.cameraMoves = [];
    expect(frame).toBeDefined();
    frame!(performance.now() + 16);
    expect(observed.cameraMoves).toHaveLength(1);
    expect(observed.cameraMoves[0].y).toBeLessThan(0);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    expect(useGameStore.getState().selectedUnitId).toBeNull();
  });

  it('handles pinch zoom before touch pan recognition', () => {
    gestures.onPointerDown(pointer());
    gestures.onPointerDown(pointer(100, 0, 'touch', 2));
    const distance = zoom === RENDER.ZOOM_MIN ? 200 : 50;
    gestures.onPointerMove(pointer(distance, 0, 'touch', 2));
    const nextZoom = Math.min(RENDER.ZOOM_MAX, Math.max(RENDER.ZOOM_MIN, zoom * distance / 100));
    expect(useZoomStore.getState().zoom).toBe(nextZoom);
    expect(observed.cameraMoves).toHaveLength(1);
    gestures.onPointerUp(pointer(distance, 0, 'touch', 2));
    gestures.onPointerUp(pointer());
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });
});

describe('other map gestures', () => {
  it('preserves the right-mouse Manhattan threshold and post-drag suppression', () => {
    renderGestures();
    gestures.onPointerDown(pointer(0, 0, 'mouse'));
    gestures.onPointerMove(pointer(2, 2, 'mouse'));
    expect(observed.cameraMoves).toEqual([]);
    gestures.onPointerMove(pointer(3, 2, 'mouse'));
    expect(observed.cameraMoves).toHaveLength(1);
    gestures.onPointerMove(pointer(0, 0, 'mouse'));
    gestures.onPointerUp(pointer(0, 0, 'mouse'));
    clickTile();
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    expect(requestAnimationFrame).not.toHaveBeenCalled();

    useGameStore.setState({ selectedUnitId: unitId });
    gestures.onContextMenu({ preventDefault: vi.fn() });
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    gestures.onPointerDown(pointer(0, 0, 'mouse'));
    gestures.onPointerUp(pointer(0, 0, 'mouse'));
    gestures.onContextMenu({ preventDefault: vi.fn() });
    expect(useGameStore.getState().selectedUnitId).toBeNull();
  });

  it('ignores panning and tile clicks while animations are locked', () => {
    useAnimationStore.setState({ isAnimating: true });
    renderGestures();
    startTouch();
    gestures.onPointerMove(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    releaseTouch();
    expect(observed.cameraMoves).toEqual([]);
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });
});
