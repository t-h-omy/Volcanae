import type { Position } from './types';
import type { LeashAnchorSelection } from './spellSystem';

export interface LeashPathSegment {
  from: Position;
  to: Position;
  kind: 'direct' | 'amplification' | 'creature' | 'warning';
  warn: boolean;
}

export function getLeashPathSegments(
  magePosition: Position,
  creaturePosition: Position,
  anchor: LeashAnchorSelection | null,
): LeashPathSegment[] {
  if (!anchor) {
    return [{ from: magePosition, to: creaturePosition, kind: 'warning', warn: true }];
  }
  if (anchor.route === 'direct' || !anchor.amplifiedUnit) {
    return [{ from: magePosition, to: creaturePosition, kind: 'direct', warn: false }];
  }
  return [
    {
      from: magePosition,
      to: anchor.amplifiedUnit.position,
      kind: 'amplification',
      warn: false,
    },
    {
      from: anchor.amplifiedUnit.position,
      to: creaturePosition,
      kind: 'creature',
      warn: false,
    },
  ];
}
