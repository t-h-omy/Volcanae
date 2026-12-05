import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UI } from '../../config/ui';
import { startLoadingGate, notifyTerrainFrame, waitForTerrainFrame, waitForTerrainReady, waitForAnimationFrames } from '../loadingGate';
import { useGraphicsOptionsStore } from '../graphicsOptionsStore';
import { useTerrainRenderStore } from '../terrain/terrainRenderStore';
import { GraphicsQuality } from '../types';
import APP_SOURCE from '../App.tsx?raw';
import OVERLAY_SOURCE from '../components/LoadingOverlay.tsx?raw';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('loading gate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    useGraphicsOptionsStore.setState({ quality: GraphicsQuality.HIGH });
    useTerrainRenderStore.setState({ webglStatus: 'ready' });
  });
  afterEach(() => {
    notifyTerrainFrame();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for all work before marking ready', async () => {
    const fonts = deferred();
    const variants = deferred();
    const ready = vi.fn();
    const cancel = startLoadingGate(async (signal) => {
      await waitForAnimationFrames(signal);
      await Promise.all([fonts.promise, variants.promise, waitForTerrainReady(signal)]);
    }, ready, vi.fn());
    await vi.advanceTimersByTimeAsync(32);
    fonts.resolve();
    await Promise.resolve();
    notifyTerrainFrame();
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    variants.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    cancel();
  });

  it('bounds loading even when an asset never settles', async () => {
    const ready = vi.fn();
    startLoadingGate(() => new Promise(() => {}), ready, vi.fn());
    await vi.advanceTimersByTimeAsync(UI.LOADING_TIMEOUT_MS - 1);
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ready).toHaveBeenCalledOnce();
  });

  it('PNG mode needs no terrain frame and a switch to PNG releases a shader wait', async () => {
    const signal = new AbortController().signal;
    const waiting = waitForTerrainReady(signal);
    useGraphicsOptionsStore.setState({ quality: GraphicsQuality.BASIC });
    await waiting;
    await waitForTerrainReady(signal);
  });

  it('waits for the next frame, not a previously drawn frame', async () => {
    notifyTerrainFrame();
    const ready = vi.fn();
    void waitForTerrainFrame().then(ready);
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    notifyTerrainFrame();
    await Promise.resolve();
    expect(ready).toHaveBeenCalledOnce();
  });

  it('a fast restore never shows the overlay', async () => {
    const visible = vi.fn();
    const ready = vi.fn();
    startLoadingGate(() => Promise.resolve(), ready, visible, UI.LOADING_RESUME_DELAY_MS);
    await vi.advanceTimersByTimeAsync(UI.LOADING_RESUME_DELAY_MS);
    expect(ready).toHaveBeenCalledOnce();
    expect(visible).not.toHaveBeenCalled();
  });

  it('a slow restore shows the overlay and removes it once ready', async () => {
    const work = deferred();
    const visible = vi.fn();
    const ready = vi.fn();
    startLoadingGate(() => work.promise, ready, visible, UI.LOADING_RESUME_DELAY_MS);
    await vi.advanceTimersByTimeAsync(UI.LOADING_RESUME_DELAY_MS);
    expect(visible).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    work.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
  });

  it('cancels timers and pending terrain listeners without marking ready', async () => {
    const ready = vi.fn();
    const cancel = startLoadingGate(waitForTerrainReady, ready, vi.fn());
    cancel();
    notifyTerrainFrame();
    await vi.advanceTimersByTimeAsync(UI.LOADING_TIMEOUT_MS);
    expect(ready).not.toHaveBeenCalled();
  });

  it('gates turn announcements and registers a forced-choice input cover', () => {
    expect(APP_SOURCE).toContain('if (gameReady && phase === GamePhase.PLAYER_TURN');
    expect(APP_SOURCE).toContain('[phase, turn, gameReady]');
    expect(OVERLAY_SOURCE).toContain('useBackDismiss(null, BACK_PRIORITY.LOADING_OVERLAY');
    expect(OVERLAY_SOURCE).toContain("t('app.loading')");
  });
});
