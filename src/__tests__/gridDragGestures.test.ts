import { Children, createElement, isValidElement, type MouseEvent as ReactMouseEvent, type PointerEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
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
import { Faction, SpellId, TileType, type Tile } from '../types';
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
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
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
let tileClickHandlers = new Map<string, () => void>();
let tileSelectionFlags = new Map<string, boolean>();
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
    tileClickHandlers = new Map();
    tileSelectionFlags = new Map();

    function visit(children: ReactNode) {
      Children.forEach(children, (child) => {
        if (!isValidElement<{
          className?: string;
          children?: ReactNode;
          ref?: RefObject<unknown>;
          tile?: Tile;
          onClick?: () => void;
          isSelected?: boolean;
        }>(child)) return;
        if (child.props.className === 'grid-container' && child.props.ref) {
          child.props.ref.current = { offsetWidth: dimensions.mapW, offsetHeight: dimensions.mapH };
        }
        if (child.props.tile && child.props.onClick) {
          const key = `${child.props.tile.position.x},${child.props.tile.position.y}`;
          tileClickHandlers.set(key, child.props.onClick);
          tileSelectionFlags.set(key, child.props.isSelected ?? false);
          if (child.props.tile.unitId === unitId) clickTile = child.props.onClick;
        }
        visit(child.props.children);
      });
    }

    visit(gestures.children);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
}

function clickTileAt(x: number, y: number) {
  const onClick = tileClickHandlers.get(`${x},${y}`);
  if (!onClick) throw new Error(`No tile click handler at (${x},${y})`);
  onClick();
}

function isTileHighlighted(x: number, y: number): boolean {
  return tileSelectionFlags.get(`${x},${y}`) ?? false;
}

function clickViewport(targetClass?: string) {
  const target = {
    closest: (selector: string) => targetClass && selector.includes(targetClass) ? target : null,
  };
  gestures.onClick({ target } as unknown as ReactMouseEvent<HTMLDivElement>);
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
  tileClickHandlers = new Map();
  tileSelectionFlags = new Map();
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
    clickViewport();
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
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

  it('clears selections and pending spell targeting on an outside-map click', () => {
    useGameStore.setState({
      selectedUnitId: unitId,
      selectedTilePos: { x: 1, y: 1 },
      pendingSpellCast: { mageId: unitId, spellId: SpellId.PORTAL },
    });
    renderGestures();
    clickViewport();
    expect(useGameStore.getState().selectedUnitId).toBeNull();
    expect(useGameStore.getState().selectedTilePos).toBeNull();
    expect(useGameStore.getState().pendingSpellCast).toBeNull();
  });

  it('clears on deliberate desktop and touch taps on the decorative border', () => {
    renderGestures();
    useGameStore.setState({ selectedUnitId: unitId });
    const mouseDown = { ...pointer(0, 0, 'mouse'), button: 0 } as GestureEvent;
    gestures.onPointerDown(mouseDown);
    gestures.onPointerUp(mouseDown);
    clickViewport('wall-strip-row');
    expect(useGameStore.getState().selectedUnitId).toBeNull();

    useGameStore.setState({ selectedUnitId: unitId });
    startTouch();
    gestures.onPointerUp(pointer());
    gestures.onTouchEnd();
    clickViewport('wall-strip-row');
    expect(useGameStore.getState().selectedUnitId).toBeNull();
  });

  it('does not clear after a real tile click or while using viewport controls', () => {
    useGameStore.setState({ selectedUnitId: unitId });
    renderGestures();
    clickViewport('grid-tile');
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    clickViewport('zoom-controls');
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
    clickViewport('button');
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
  });

  it('does not deselect after a touch pan or pinch, or while animation locks input', () => {
    useGameStore.setState({ selectedUnitId: unitId });
    renderGestures();
    startTouch();
    gestures.onPointerMove(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    gestures.onPointerUp(pointer(INPUT.TOUCH_DRAG_THRESHOLD_PX + 1));
    clickViewport();
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);

    gestures.onPointerDown(pointer());
    gestures.onPointerDown(pointer(100, 0, 'touch', 2));
    gestures.onPointerUp(pointer(100, 0, 'touch', 2));
    gestures.onPointerUp(pointer());
    clickViewport();
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);

    useAnimationStore.setState({ isAnimating: true });
    renderGestures();
    clickViewport();
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
  });

  it.each([
    ['ordinary ruin', { isRuin: true }],
    ['Stronghold ruin', { isStrongholdRuin: true }],
  ])('allows inspection and highlights a revealed %s without a fake building', (_name, flags) => {
    const x = 1;
    const y = 10;
    const tile = useGameStore.getState().grid[y][x];
    tile.unitId = null;
    tile.buildingId = null;
    tile.isRevealed = true;
    tile.isLava = false;
    tile.isRuin = false;
    tile.isStrongholdRuin = false;
    Object.assign(tile, flags);

    renderGestures();
    clickTileAt(x, y);
    expect(useGameStore.getState().selectedTilePos).toEqual({ x, y });

    renderGestures();
    expect(isTileHighlighted(x, y)).toBe(true);
  });

  it('cycles a co-located unit and building through terrain before returning to the unit', () => {
    const state = useGameStore.getState();
    const unit = state.units[unitId];
    const building = Object.values(state.buildings)
      .find((candidate) => candidate.faction === Faction.PLAYER)!;
    const { x, y } = unit.position;
    state.grid[building.position.y][building.position.x].buildingId = null;
    building.position = { x, y };
    state.grid[y][x].buildingId = building.id;
    state.grid[y][x].isRevealed = true;

    renderGestures();
    clickTileAt(x, y);
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);

    renderGestures();
    clickTileAt(x, y);
    expect(useGameStore.getState().selectedBuildingId).toBe(building.id);

    renderGestures();
    clickTileAt(x, y);
    expect(useGameStore.getState().selectedTilePos).toEqual({ x, y });

    renderGestures();
    expect(isTileHighlighted(x, y)).toBe(true);
    clickTileAt(x, y);
    expect(useGameStore.getState().selectedUnitId).toBe(unitId);
  });
});
