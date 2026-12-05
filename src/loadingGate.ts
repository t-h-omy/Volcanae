import { UI } from '../config/ui';
import { useGraphicsOptionsStore } from './graphicsOptionsStore';
import { resolveTerrainRenderMode, useTerrainRenderStore } from './terrain/terrainRenderStore';

const terrainWaiters = new Set<() => void>();

export function waitForTerrainFrame(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      terrainWaiters.delete(settle);
      signal?.removeEventListener('abort', settle);
      resolve();
    };
    if (signal?.aborted) return settle();
    terrainWaiters.add(settle);
    signal?.addEventListener('abort', settle, { once: true });
    document.dispatchEvent(new Event('terrain-frame-request'));
  });
}

export function notifyTerrainFrame(): void {
  for (const settle of [...terrainWaiters]) settle();
}

export function waitForTerrainReady(signal: AbortSignal): Promise<void> {
  const isPng = () => resolveTerrainRenderMode(
    useGraphicsOptionsStore.getState().quality,
    useTerrainRenderStore.getState().webglStatus,
  ) === 'png';
  if (isPng() || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const frameController = new AbortController();
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      unsubscribeGraphics();
      unsubscribeTerrain();
      signal.removeEventListener('abort', settle);
      frameController.abort();
      resolve();
    };
    const check = () => { if (isPng()) settle(); };
    const unsubscribeGraphics = useGraphicsOptionsStore.subscribe(check);
    const unsubscribeTerrain = useTerrainRenderStore.subscribe(check);
    signal.addEventListener('abort', settle, { once: true });
    void waitForTerrainFrame(frameController.signal).then(settle);
  });
}

export function waitForAnimationFrames(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let frame: number;
    const settle = () => {
      cancelAnimationFrame(frame);
      signal.removeEventListener('abort', settle);
      resolve();
    };
    if (signal.aborted) return resolve();
    signal.addEventListener('abort', settle, { once: true });
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(settle);
    });
  });
}

/** A bounded loading operation with an optional delayed input cover. */
export function startLoadingGate(
  work: (signal: AbortSignal) => Promise<void>,
  onReady: () => void,
  onVisible: () => void,
  delayMs = 0,
): () => void {
  const controller = new AbortController();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    clearTimeout(delay);
    controller.abort();
    onReady();
  };
  const delay = setTimeout(onVisible, delayMs);
  const timeout = setTimeout(finish, UI.LOADING_TIMEOUT_MS);
  void work(controller.signal).then(finish, finish);
  return () => {
    finished = true;
    clearTimeout(timeout);
    clearTimeout(delay);
    controller.abort();
  };
}
