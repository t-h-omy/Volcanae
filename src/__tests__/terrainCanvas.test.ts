import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TERRAIN_RENDER } from '../../config/terrain';
import TerrainCanvas from '../components/TerrainCanvas';
import { useGraphicsOptionsStore } from '../graphicsOptionsStore';
import { useTerrainRenderStore } from '../terrain/terrainRenderStore';

const harness = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[],
  canvas: null as HTMLCanvasElement | null,
  frame: undefined as ((now: number) => void) | undefined,
  createRenderer: vi.fn(),
  notify: vi.fn(),
  removeFrame: vi.fn(),
  nullRefs: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useEffect: (effect: () => void | (() => void)) => { harness.effects.push(effect); },
    useRef: <T,>(value: T) => actual.useRef(
      value === null && harness.nullRefs++ === 0 ? harness.canvas : value,
    ),
  };
});
vi.mock('../terrain/terrainRenderer', () => ({ createTerrainRenderer: harness.createRenderer }));
vi.mock('../loadingGate', () => ({ notifyTerrainFrame: harness.notify }));
vi.mock('../cameraRig', () => ({
  addCameraFrameListener: (frame: (now: number) => void) => {
    harness.frame = frame;
    return harness.removeFrame;
  },
}));

class FakeCanvas extends EventTarget {
  width = 0;
  height = 0;
}

describe('TerrainCanvas readiness', () => {
  let terrainCanvas: FakeCanvas;
  let fogCanvas: FakeCanvas;
  let fakeDocument: EventTarget & { hidden: boolean };
  let fakeWindow: EventTarget;
  let cleanups: (() => void)[];
  let renders: ReturnType<typeof vi.fn>[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    terrainCanvas = new FakeCanvas();
    fogCanvas = new FakeCanvas();
    fakeDocument = Object.assign(new EventTarget(), { hidden: false });
    fakeWindow = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    useGraphicsOptionsStore.getState().setReduceMotion(true);
    useTerrainRenderStore.setState({ webglStatus: 'ready', contextPending: false });
    harness.effects = [];
    harness.nullRefs = 0;
    harness.canvas = terrainCanvas as unknown as HTMLCanvasElement;
    cleanups = [];
    renders = [];
    harness.createRenderer.mockImplementation(() => {
      const render = vi.fn();
      renders.push(render);
      return { render, setMap: vi.fn(), setZoneMap: vi.fn(), dispose: vi.fn() };
    });
  });

  afterEach(() => {
    cleanups.forEach((cleanup) => cleanup());
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useGraphicsOptionsStore.setState(useGraphicsOptionsStore.getInitialState(), true);
    useTerrainRenderStore.setState(useTerrainRenderStore.getInitialState(), true);
  });

  function mount() {
    const rect = { left: 0, top: 0, width: 320, height: 240 };
    const viewport = { clientWidth: rect.width, clientHeight: rect.height, getBoundingClientRect: () => rect };
    renderToStaticMarkup(createElement(TerrainCanvas, {
      viewportRef: { current: viewport as unknown as HTMLDivElement },
      containerRef: { current: viewport as unknown as HTMLDivElement },
      fogCanvasRef: { current: fogCanvas as unknown as HTMLCanvasElement },
    }));
    cleanups = harness.effects.flatMap((effect) => {
      const cleanup = effect();
      return cleanup ? [cleanup] : [];
    });
  }

  it('notifies only after both passes and redraws requested or restored visible pages while idle', () => {
    mount();
    harness.notify.mockImplementation(() => {
      expect(renders[0].mock.calls.length).toBe(renders[1].mock.calls.length);
      expect(renders[0]).toHaveBeenCalled();
    });
    harness.frame?.(0);
    expect(harness.notify).toHaveBeenCalledOnce();
    harness.frame?.(1);
    expect(harness.notify).toHaveBeenCalledOnce();
    for (const [target, event] of [
      [fakeDocument, 'terrain-frame-request'],
      [fakeWindow, 'pageshow'],
      [fakeDocument, 'visibilitychange'],
    ] as const) {
      target.dispatchEvent(new Event(event));
      harness.frame?.(2);
    }
    expect(harness.notify).toHaveBeenCalledTimes(4);
    cleanups.forEach((cleanup) => cleanup());
    cleanups = [];
    for (const event of ['terrain-frame-request', 'visibilitychange']) {
      fakeDocument.dispatchEvent(new Event(event));
    }
    fakeWindow.dispatchEvent(new Event('pageshow'));
    expect(harness.removeFrame).toHaveBeenCalledOnce();
  });

  it('waits for both lost contexts to restore before drawing and clearing pending', () => {
    mount();
    terrainCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    fogCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(useTerrainRenderStore.getState().contextPending).toBe(true);
    harness.frame?.(0);
    expect(harness.notify).not.toHaveBeenCalled();
    terrainCanvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(useTerrainRenderStore.getState().contextPending).toBe(true);
    harness.frame?.(1);
    expect(harness.notify).not.toHaveBeenCalled();
    fogCanvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(useTerrainRenderStore.getState().contextPending).toBe(false);
    harness.frame?.(2);
    expect(harness.notify).toHaveBeenCalledOnce();
  });

  it('clears pending when recovery times out or the component unmounts', () => {
    mount();
    terrainCanvas.dispatchEvent(new Event('webglcontextlost'));
    vi.advanceTimersByTime(TERRAIN_RENDER.CONTEXT_RESTORE_TIMEOUT_MS);
    expect(useTerrainRenderStore.getState()).toMatchObject({ webglStatus: 'lost', contextPending: false });
    useTerrainRenderStore.getState().setContextPending(true);
    cleanups.forEach((cleanup) => cleanup());
    cleanups = [];
    expect(useTerrainRenderStore.getState().contextPending).toBe(false);
  });

  it('clears pending if renderer initialization fails', () => {
    harness.createRenderer.mockReturnValueOnce(null);
    useTerrainRenderStore.getState().setContextPending(true);
    mount();
    expect(useTerrainRenderStore.getState()).toMatchObject({ webglStatus: 'unavailable', contextPending: false });
  });

  it('clears pending if a lost context cannot recreate its renderer', () => {
    mount();
    terrainCanvas.dispatchEvent(new Event('webglcontextlost'));
    harness.createRenderer.mockReturnValueOnce(null);
    terrainCanvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(useTerrainRenderStore.getState()).toMatchObject({ webglStatus: 'lost', contextPending: false });
  });
});
