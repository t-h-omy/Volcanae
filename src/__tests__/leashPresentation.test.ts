import { describe, expect, it } from 'vitest';
import GRID_RENDERER_TSX from '../components/GridRenderer.tsx?raw';
import { getLeashPathSegments } from '../leashPresentation';
import { UnitType } from '../types';
import type { Position, Unit } from '../types';

function carrier(position: Position): Unit {
  return {
    id: 'carrier',
    type: UnitType.GUARD,
    position,
  } as Unit;
}

describe('leash route presentation', () => {
  const magePosition = { x: 1, y: 1 };
  const creaturePosition = { x: 6, y: 3 };

  it('draws a direct segment for a direct anchor', () => {
    expect(getLeashPathSegments(magePosition, creaturePosition, {
      mage: carrier(magePosition),
      route: 'direct',
    })).toEqual([{
      from: magePosition,
      to: creaturePosition,
      kind: 'direct',
      warn: false,
    }]);
  });

  it('draws Mage to carrier to creature for an Amplification anchor', () => {
    const carrierPosition = { x: 4, y: 2 };
    expect(getLeashPathSegments(magePosition, creaturePosition, {
      mage: carrier(magePosition),
      amplifiedUnit: carrier(carrierPosition),
      route: 'amplified',
    })).toEqual([
      {
        from: magePosition,
        to: carrierPosition,
        kind: 'amplification',
        warn: false,
      },
      {
        from: carrierPosition,
        to: creaturePosition,
        kind: 'creature',
        warn: false,
      },
    ]);
  });

  it('retains the warning line when no valid anchor exists', () => {
    expect(getLeashPathSegments(magePosition, creaturePosition, null)).toEqual([{
      from: magePosition,
      to: creaturePosition,
      kind: 'warning',
      warn: true,
    }]);
  });

  it('uses the same route selection for Mage and leashed-creature selection and deduplicates carrier links', () => {
    const start = GRID_RENDERER_TSX.indexOf('function LeashLineLayer(');
    const end = GRID_RENDERER_TSX.indexOf('// CRYSTAL TOWER CONNECTION LAYER', start);
    const layer = GRID_RENDERER_TSX.slice(start, end);

    expect(layer).toContain('if (isMageUnit(selectedUnit))');
    expect(layer).toContain('selectedUnit.tags.includes(UnitTag.LEASHED)');
    expect(layer).toContain('getLeashAnchorSelection(state, leashedUnit)');
    expect(layer).toContain('getLeashPathSegments(mage.position, leashedUnit.position, anchor)');
    expect(layer).toContain('shownAmplificationSegments.has(segmentKey)');
    expect(layer).toContain('warn: !isTileWithinEdgeCircleRange(');
  });

  it('preserves existing warning and path-color treatments', () => {
    const start = GRID_RENDERER_TSX.indexOf('function LeashPathGroup(');
    const end = GRID_RENDERER_TSX.indexOf('/**', start);
    const pathGroup = GRID_RENDERER_TSX.slice(start, end);
    expect(pathGroup).toContain('pair.warn || pair.burst');
    expect(pathGroup).toContain('MAGIC_PATH_COLORS[pair.tone]');
    expect(pathGroup).toContain('leash-line-warn-wiggle');
    expect(pathGroup).toContain('leash-line-burst');
  });
});
