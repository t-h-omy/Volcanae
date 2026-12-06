import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyStatusToPixels, generateStatusVariant, getStatusVariantKey, pickStatusSprite,
  whenStatusVariantsSettled,
} from '../statusSpriteVariants';

function rgbaPixels(colors: number[][]): Uint8ClampedArray {
  return new Uint8ClampedArray(colors.flat());
}

describe('applyStatusToPixels', () => {
  it('returns equal pixels for zero strength without mutating input', () => {
    const source = rgbaPixels([[80, 120, 160, 255]]);
    const before = new Uint8ClampedArray(source);
    const result = applyStatusToPixels(source, 1, 1, 1, 0);

    expect(result).not.toBe(source);
    expect(result).toEqual(before);
    expect(source).toEqual(before);
  });

  describe('whenStatusVariantsSettled', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('resolves immediately with no pending variants', async () => {
      await expect(whenStatusVariantsSettled()).resolves.toBeUndefined();
    });

    it('waits for variants started while an earlier batch settles', async () => {
      const images: { onerror?: () => void; src: string }[] = [];
      vi.stubGlobal('Image', class {
        src = '';
        constructor() { images.push(this); }
      });
      const first = generateStatusVariant('/settling-first.png', 1, 1);
      const settled = vi.fn();
      const waiting = whenStatusVariantsSettled().then(settled);
      void first.then(() => generateStatusVariant('/settling-second.png', 2, 1));
      images[0].onerror?.();
      await first;
      await Promise.resolve();
      expect(images).toHaveLength(2);
      expect(settled).not.toHaveBeenCalled();
      images[1].onerror?.();
      await waiting;
      expect(settled).toHaveBeenCalledOnce();
    });

    it('settles failed image construction without blocking', async () => {
      vi.stubGlobal('Image', class {
        constructor() { throw new Error('image unavailable'); }
      });
      const variant = generateStatusVariant('/settling-failed.png', 1, 1);
      await whenStatusVariantsSettled();
      await expect(variant).resolves.toBe('/settling-failed.png');
    });

    it('waits for the generated data URL to decode before settling', async () => {
      let finishDecode!: () => void;
      const decoding = new Promise<void>((resolve) => { finishDecode = resolve; });
      const images: { src: string; onload?: () => Promise<void>; decode: () => Promise<void> }[] = [];
      vi.stubGlobal('Image', class {
        src = '';
        decode = vi.fn(() => decoding);
        constructor() { images.push(this); }
      });
      vi.stubGlobal('document', {
        createElement: () => ({
          width: 1,
          height: 1,
          getContext: () => ({
            drawImage: vi.fn(),
            getImageData: () => ({ data: rgbaPixels([[80, 120, 160, 255]]) }),
            putImageData: vi.fn(),
          }),
          toDataURL: () => 'data:image/png;base64,decoded-variant',
        }),
      });
      const variant = generateStatusVariant('/settling-decoded.png', 1, 1);
      Object.assign(images[0], { naturalWidth: 1, naturalHeight: 1 });
      void images[0].onload?.();
      const settled = vi.fn();
      const waiting = whenStatusVariantsSettled().then(settled);
      await Promise.resolve();
      expect(images[1].src).toBe('data:image/png;base64,decoded-variant');
      expect(images[1].decode).toHaveBeenCalledOnce();
      expect(settled).not.toHaveBeenCalled();
      finishDecode();
      await waiting;
      await expect(variant).resolves.toBe('data:image/png;base64,decoded-variant');
    });
  });

  it('keeps fully transparent pixels unchanged', () => {
    const source = rgbaPixels([[255, 0, 0, 0]]);
    expect(applyStatusToPixels(source, 1, 1, 1, 1)).toEqual(source);
  });

  it('adds a lighter, bluer snow cap above exposed frozen pixels', () => {
    const source = rgbaPixels([
      [0, 0, 0, 0],
      [120, 100, 80, 255],
      [120, 100, 80, 255],
    ]);
    const result = applyStatusToPixels(source, 1, 3, 1, 1);

    expect(result[4]).toBeGreaterThan(source[4]);
    expect(result[6]).toBeGreaterThan(source[6]);
  });

  it('drains saturation from corrupted green pixels', () => {
    const source = rgbaPixels([[0, 255, 0, 255]]);
    const result = applyStatusToPixels(source, 1, 1, 3, 1);
    const saturation = (pixels: Uint8ClampedArray) => Math.max(pixels[0], pixels[1], pixels[2]) - Math.min(pixels[0], pixels[1], pixels[2]);

    expect(saturation(result)).toBeLessThan(saturation(source));
  });

  it('changes an opaque edge pixel for burning and crystalline treatments', () => {
    const source = rgbaPixels([
      [100, 120, 140, 255],
      [100, 120, 140, 255],
      [0, 0, 0, 0],
    ]);

    expect(applyStatusToPixels(source, 3, 1, 2, 1).slice(0, 3)).not.toEqual(source.slice(0, 3));
    expect(applyStatusToPixels(source, 3, 1, 4, 1).slice(0, 3)).not.toEqual(source.slice(0, 3));
  });

  it('keys variants by sprite, status and strength', () => {
    expect(getStatusVariantKey('/sprite.png', 1, 0.4)).not.toBe(getStatusVariantKey('/sprite.png', 2, 0.4));
    expect(getStatusVariantKey('/sprite.png', 1, 0.4)).not.toBe(getStatusVariantKey('/sprite.png', 1, 0.5));
  });

  it('prefers a cached variant over the pending variant and source path', () => {
    expect(pickStatusSprite('/sprite.png', 'variant-key', 'data:image/png;base64,cached', {
      key: 'variant-key',
      path: 'data:image/png;base64,pending',
    })).toBe('data:image/png;base64,cached');
  });
});
