import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TILE_STATUS_SPRITE } from '../assetRegistry';

class FakeImage {
  static images: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = '';
  decode = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

  constructor() {
    FakeImage.images.push(this);
  }
}

describe('asset loading and decoding', () => {
  beforeEach(() => {
    vi.resetModules();
    FakeImage.images = [];
    vi.stubGlobal('Image', FakeImage);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('preloads every status terrain sprite and waits for decoding', async () => {
    const { preloadAssets } = await import('../assetLoader');
    let finishDecode!: () => void;
    const decoding = new Promise<void>((resolve) => { finishDecode = resolve; });
    const loading = preloadAssets();
    const paths = FakeImage.images.map((image) => image.src);
    for (const sprites of Object.values(TILE_STATUS_SPRITE)) {
      for (const path of Object.values(sprites)) {
        if (path) expect(paths).toContain(path);
      }
    }
    FakeImage.images[0].decode.mockReturnValue(decoding);
    for (const image of FakeImage.images) image.onload?.();
    const settled = vi.fn();
    void loading.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    finishDecode();
    await loading;
    expect(FakeImage.images.every((image) => image.decode.mock.calls.length === 1)).toBe(true);
  });

  it('settles image and decode failures and redecodes every retained image', async () => {
    const { preloadAssets, redecodeAssets } = await import('../assetLoader');
    const loading = preloadAssets();
    const failedImage = FakeImage.images[0];
    failedImage.onerror?.();
    const failedDecode = FakeImage.images[1];
    failedDecode.decode.mockRejectedValue(new Error('decode failed'));
    for (const image of FakeImage.images.slice(1)) image.onload?.();
    await loading;
    expect(failedImage.decode).not.toHaveBeenCalled();
    await redecodeAssets();
    expect(failedImage.decode).toHaveBeenCalledOnce();
    expect(failedDecode.decode).toHaveBeenCalledTimes(2);
    expect(FakeImage.images.slice(1).every((image) => image.decode.mock.calls.length === 2)).toBe(true);
    await expect(preloadAssets()).resolves.toBeUndefined();
  });

  it('reuses pending and settled preloads without accumulating images across sessions', async () => {
    const { preloadAssets, redecodeAssets } = await import('../assetLoader');
    const loading = preloadAssets();
    const imageCount = FakeImage.images.length;
    expect(imageCount).toBeGreaterThan(0);
    const repeatedPendingLoad = preloadAssets();
    expect(FakeImage.images).toHaveLength(imageCount);
    for (const image of FakeImage.images) image.onload?.();
    await Promise.all([loading, repeatedPendingLoad]);
    expect(FakeImage.images.every((image) => image.decode.mock.calls.length === 2)).toBe(true);
    await preloadAssets();
    expect(FakeImage.images.every((image) => image.decode.mock.calls.length === 3)).toBe(true);
    await preloadAssets();
    expect(FakeImage.images.every((image) => image.decode.mock.calls.length === 4)).toBe(true);
    expect(FakeImage.images).toHaveLength(imageCount);
    await redecodeAssets();
    expect(FakeImage.images.every((image) => image.decode.mock.calls.length === 5)).toBe(true);
  });

  it('supports browsers without decode', async () => {
    const { preloadAssets } = await import('../assetLoader');
    const loading = preloadAssets();
    for (const image of FakeImage.images) {
      Object.defineProperty(image, 'decode', { value: undefined });
      image.onload?.();
    }
    await loading;
  });

  it('waits for retained images to decode again on a later session', async () => {
    const { preloadAssets } = await import('../assetLoader');
    const loading = preloadAssets();
    for (const image of FakeImage.images) image.onload?.();
    await loading;
    const imageCount = FakeImage.images.length;
    let finishDecode!: () => void;
    const decoding = new Promise<void>((resolve) => { finishDecode = resolve; });
    FakeImage.images[0].decode.mockReturnValue(decoding);
    const settled = vi.fn();
    const repeatedLoad = preloadAssets().then(settled);
    await Promise.resolve();
    expect(FakeImage.images[0].decode).toHaveBeenCalledTimes(2);
    expect(FakeImage.images).toHaveLength(imageCount);
    expect(settled).not.toHaveBeenCalled();
    finishDecode();
    await repeatedLoad;
    expect(settled).toHaveBeenCalledOnce();
  });

  it('settles synchronous image failures and caches the failed preload', async () => {
    const { preloadAssets } = await import('../assetLoader');
    vi.stubGlobal('Image', class {
      constructor() { throw new Error('image unavailable'); }
    });
    const loading = preloadAssets();
    await expect(loading).resolves.toBeUndefined();
    await expect(preloadAssets()).resolves.toBeUndefined();
  });
});
