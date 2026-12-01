import { ANIMATION } from '../config/animation';

type Point = { x: number; y: number };

function smoothPath(points: Point[]): string {
  const segments = [`M ${points[0].x} ${points[0].y}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    segments.push(`C ${p1.x + (p2.x - p0.x) / 6} ${p1.y + (p2.y - p0.y) / 6} ${p2.x - (p3.x - p1.x) / 6} ${p2.y - (p3.y - p1.y) / 6} ${p2.x} ${p2.y}`);
  }
  return segments.join(' ');
}

export function createSoulWispPaths(from: Point, to: Point, tileSize: number): { mainPath: string; strandPaths: string[] } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (!length) return { mainPath: '', strandPaths: ANIMATION.SOUL_WISP_STRAND_OFFSETS.map(() => '') };
  const makePath = (strand: number) => smoothPath(ANIMATION.SOUL_WISP_SWAY_PATTERN.map((sway, index, offsets) => {
    const progress = index / (offsets.length - 1);
    const offset = (sway + strand) * tileSize;
    return { x: from.x + dx * progress - dy / length * offset, y: from.y + dy * progress + dx / length * offset };
  }));
  return { mainPath: makePath(0), strandPaths: ANIMATION.SOUL_WISP_STRAND_OFFSETS.map(makePath) };
}
