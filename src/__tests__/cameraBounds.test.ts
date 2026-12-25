import { describe, expect, it } from 'vitest';
import { RENDER } from '../../config/render';
import { MAP } from '../../config/map';
import { TERRAIN_RENDER } from '../../config/terrain';
import { clampCameraOffset, shouldRecenterCamera } from '../cameraBounds';
import { useAnimationStore } from '../animationStore';

const NO_OVERSCROLL = { LEFT_PX: 0, RIGHT_PX: 0, TOP_PX: 0, BOTTOM_PX: 0 };
const OVERSCROLL = { LEFT_PX: 10, RIGHT_PX: 20, TOP_PX: 30, BOTTOM_PX: 40 };
const dims = { zoom: 2, viewportW: 100, viewportH: 200, mapW: 100, mapH: 150 };

describe('clampCameraOffset', () => {
  it('clamps at the outer edges of the full wall-and-playfield width', () => {
    const mapW = (MAP.GRID_WIDTH + 2 * TERRAIN_RENDER.BORDER_COLS) * RENDER.TILE_SIZE_DESKTOP;
    const mapDims = { zoom: 1, viewportW: mapW - 1, viewportH: 200, mapW, mapH: 150 };
    const bounds = RENDER.CAMERA_OVERSCROLL;

    expect(clampCameraOffset({ x: 1, y: 0 }, mapDims, bounds).x).toBe(bounds.LEFT_PX);
    expect(clampCameraOffset({ x: -mapW, y: 0 }, mapDims, bounds).x)
      .toBe(mapDims.viewportW - mapW - bounds.RIGHT_PX);
  });

  it('clamps offsets above the start bound to the start overscroll', () => {
    expect(clampCameraOffset({ x: 500, y: 500 }, dims, OVERSCROLL)).toEqual({
      x: OVERSCROLL.LEFT_PX,
      y: OVERSCROLL.TOP_PX,
    });
  });

  it('clamps offsets below the end bound to the end overscroll', () => {
    expect(clampCameraOffset({ x: -1000, y: -1000 }, dims, OVERSCROLL)).toEqual({
      x: dims.viewportW - dims.mapW * dims.zoom - OVERSCROLL.RIGHT_PX,
      y: dims.viewportH - dims.mapH * dims.zoom - OVERSCROLL.BOTTOM_PX,
    });
  });

  it('keeps offsets inside the bounds unchanged', () => {
    expect(clampCameraOffset({ x: -50, y: -60 }, dims, OVERSCROLL)).toEqual({ x: -50, y: -60 });
  });

  it('centers an axis where the scaled map is smaller than the viewport', () => {
    const small = { zoom: 0.5, viewportW: 400, viewportH: 300, mapW: 200, mapH: 1000 };
    expect(clampCameraOffset({ x: -999, y: 999 }, small, NO_OVERSCROLL)).toEqual({
      x: (small.viewportW - small.mapW * small.zoom) / 2,
      y: 0,
    });
  });

  it.each([
    { viewportW: 0 },
    { viewportH: 0 },
    { mapW: 0 },
    { mapH: 0 },
  ])('returns the offset unchanged for zero sizes (%o)', (zero) => {
    const offset = { x: 1234, y: -5678 };
    expect(clampCameraOffset(offset, { ...dims, ...zero }, RENDER.CAMERA_OVERSCROLL)).toBe(offset);
  });
});

describe('shouldRecenterCamera', () => {
  const target = { x: 3, y: 4 };
  const previous = { target, tileSize: 48 };

  it('returns false when only the overview zoom changed after the queue ended', () => {
    expect(shouldRecenterCamera(previous, { target, tileSize: 48 }, false)).toBe(false);
  });

  it('returns true without a previous target', () => {
    expect(shouldRecenterCamera(null, previous, false)).toBe(true);
  });

  it('returns true for a new target object with the same coordinates', () => {
    expect(shouldRecenterCamera(previous, { target: { ...target }, tileSize: 48 }, false)).toBe(true);
  });

  it('returns true for a new tile size', () => {
    expect(shouldRecenterCamera(previous, { target, tileSize: 64 }, false)).toBe(true);
  });

  it('returns true for a new explicit focus request at the same target', () => {
    expect(shouldRecenterCamera(
      { target, tileSize: 48, requestRevision: 3 },
      { target, tileSize: 48, requestRevision: 4 },
      false,
    )).toBe(true);
  });

  it('returns true while an animation is running', () => {
    expect(shouldRecenterCamera(previous, { target, tileSize: 48 }, true)).toBe(true);
  });

  it('increments the focus revision for repeated same-position requests', () => {
    const store = useAnimationStore.getState();
    const position = { x: 1, y: 1 };
    const initialRevision = store.cameraTargetRevision;
    store.setCameraTarget(position);
    const firstRevision = useAnimationStore.getState().cameraTargetRevision;
    store.setCameraTarget(position);
    const secondRevision = useAnimationStore.getState().cameraTargetRevision;

    expect(firstRevision).toBe(initialRevision + 1);
    expect(secondRevision).toBe(firstRevision + 1);
  });
});
