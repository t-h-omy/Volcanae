import type { Position } from './types';

export interface CameraOffset {
  x: number;
  y: number;
}

export interface CameraBoundsInput {
  zoom: number;
  viewportW: number;
  viewportH: number;
  mapW: number;
  mapH: number;
}

export interface CameraOverscroll {
  LEFT_PX: number;
  RIGHT_PX: number;
  TOP_PX: number;
  BOTTOM_PX: number;
}

export interface CameraRecenterKey {
  target: Position;
  tileSize: number;
  requestRevision?: number;
}

function clampAxis(
  value: number,
  viewport: number,
  map: number,
  zoom: number,
  overscrollStart: number,
  overscrollEnd: number,
): number {
  const scaled = map * zoom;
  const max = overscrollStart;
  const min = viewport - scaled - overscrollEnd;
  if (min > max) return (viewport - scaled) / 2;
  return Math.min(max, Math.max(min, value));
}

/** Keeps the scaled map inside the viewport, allowing the configured overscroll per edge. */
export function clampCameraOffset(
  offset: CameraOffset,
  { zoom, viewportW, viewportH, mapW, mapH }: CameraBoundsInput,
  overscroll: CameraOverscroll,
): CameraOffset {
  if (viewportW <= 0 || viewportH <= 0 || mapW <= 0 || mapH <= 0) return offset;
  return {
    x: clampAxis(offset.x, viewportW, mapW, zoom, overscroll.LEFT_PX, overscroll.RIGHT_PX),
    y: clampAxis(offset.y, viewportH, mapH, zoom, overscroll.TOP_PX, overscroll.BOTTOM_PX),
  };
}

/** False only when neither the target nor tile size changed and no animation is running. */
export function shouldRecenterCamera(
  previous: CameraRecenterKey | null | undefined,
  next: CameraRecenterKey,
  isAnimating: boolean,
): boolean {
  if (!previous || isAnimating) return true;
  if (previous.requestRevision !== next.requestRevision) return true;
  return previous.target !== next.target || previous.tileSize !== next.tileSize;
}
