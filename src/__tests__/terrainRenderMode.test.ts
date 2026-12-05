import { afterEach, describe, expect, it } from 'vitest';
import { resolveTerrainRenderMode, useTerrainRenderStore } from '../terrain/terrainRenderStore';
import { GraphicsQuality } from '../types';

describe('resolveTerrainRenderMode', () => {
  it.each([
    [GraphicsQuality.HIGH, 'ready', 'shader'],
    [GraphicsQuality.SAVER, 'ready', 'shader'],
    [GraphicsQuality.BASIC, 'ready', 'png'],
    [GraphicsQuality.HIGH, 'unavailable', 'png'],
    [GraphicsQuality.SAVER, 'unavailable', 'png'],
    [GraphicsQuality.BASIC, 'unavailable', 'png'],
    [GraphicsQuality.HIGH, 'lost', 'png'],
    [GraphicsQuality.SAVER, 'lost', 'png'],
    [GraphicsQuality.BASIC, 'lost', 'png'],
  ] as const)('resolves %s quality with %s WebGL to %s', (quality, status, expected) => {
    expect(resolveTerrainRenderMode(quality, status)).toBe(expected);
  });

  describe('terrain context readiness', () => {
    afterEach(() => useTerrainRenderStore.setState(useTerrainRenderStore.getInitialState(), true));

    it('tracks a recoverable loss without switching to PNG', () => {
      useTerrainRenderStore.setState({ webglStatus: 'ready' });
      useTerrainRenderStore.getState().setContextPending(true);
      expect(useTerrainRenderStore.getState().contextPending).toBe(true);
      expect(resolveTerrainRenderMode(GraphicsQuality.HIGH, useTerrainRenderStore.getState().webglStatus)).toBe('shader');
      useTerrainRenderStore.getState().setContextPending(false);
      expect(useTerrainRenderStore.getState().contextPending).toBe(false);
    });

    it.each(['markWebglLost', 'markWebglUnavailable'] as const)('%s clears recovery pending state', (action) => {
      useTerrainRenderStore.getState().setContextPending(true);
      useTerrainRenderStore.getState()[action]();
      expect(useTerrainRenderStore.getState().contextPending).toBe(false);
    });
  });
});
