import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANIMATION } from '../../config/animation';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { createSoulWispPaths } from '../soulWispVfx';
import { playUnitRise } from '../unitPresentation';

describe('soul wisp and rise', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('creates deterministic smooth paths and one strand per offset', () => {
    const from = { x: 10, y: 20 };
    const to = { x: 80, y: 100 };
    const paths = createSoulWispPaths(from, to, 48);
    expect(paths).toEqual(createSoulWispPaths(from, to, 48));
    expect(paths.mainPath).toContain('C ');
    expect(paths.strandPaths).toHaveLength(ANIMATION.SOUL_WISP_STRAND_OFFSETS.length);
  });

  it('plays and clears rise without overwriting a subsequent animation', () => {
    vi.useFakeTimers();
    playUnitRise('rising', { x: 1, y: 2 }, true);
    expect(useCombatAnimationStore.getState().unitAnimations.get('rising')?.type).toBe('RISE');
    vi.advanceTimersByTime(ANIMATION.UNIT_RISE_MS);
    expect(useCombatAnimationStore.getState().unitAnimations.has('rising')).toBe(false);
    playUnitRise('rising', { x: 1, y: 2 }, true);
    useCombatAnimationStore.getState().setUnitAnimation('rising', { type: 'HIT' });
    vi.advanceTimersByTime(ANIMATION.UNIT_RISE_MS);
    expect(useCombatAnimationStore.getState().unitAnimations.get('rising')?.type).toBe('HIT');
    useCombatAnimationStore.getState().setUnitAnimation('rising', null);
  });
});
