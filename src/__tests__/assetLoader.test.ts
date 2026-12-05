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
  });

  it('supports browsers without decode and synchronous image failures', async () => {
    const { preloadAssets } = await import('../assetLoader');
    const loading = preloadAssets();
    for (const image of FakeImage.images) {
      Object.defineProperty(image, 'decode', { value: undefined });
      image.onload?.();
    }
    await loading;
    vi.stubGlobal('Image', class {
      constructor() { throw new Error('image unavailable'); }
    });
    await expect(preloadAssets()).resolves.toBeUndefined();
  });
});
