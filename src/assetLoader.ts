/**
 * Asset Preloader — collects all non-empty sprite paths from the asset
 * registry and preloads them via `new Image()`. Resolves when every image
 * has either loaded or errored. Never rejects.
 *
 * Call once on app mount (e.g. in `App.tsx`). When all registry paths are
 * empty strings the returned promise resolves instantly.
 */

import {
  UNIT_SPRITE,
  PLAYER_UNIT_SPRITE,
  ENEMY_UNIT_SPRITE,
  BUILDING_SPRITE,
  PLAYER_BUILDING_SPRITE,
  ENEMY_BUILDING_SPRITE,
  BRIDGE_SPRITE,
  CRYSTAL_CHAMBER_ACTIVE_SPRITE,
  CRYSTAL_CAVE_ACTIVE_SPRITE,
  CRYSTAL_KHYRON_ACTIVE_SPRITE,
  TILE_SPRITE,
  TILE_STATUS_SPRITE,
  RESOURCE_SPRITE,
  TERRAIN_RESOURCE_SPRITE,
  TUNNEL_HOLE_SPRITE,
  TUNNEL_EARTHQUAKE_SPRITE,
  PORTAL_ENTRANCE_SPRITE,
  PORTAL_EXIT_SPRITE,
  MAGE_PORTAL_SPRITE,
} from './assetRegistry';

const loadedImages: HTMLImageElement[] = [];

async function decodeImage(image: HTMLImageElement): Promise<void> {
  try {
    await image.decode?.();
  } catch {
    // A failed decode must not block loading.
  }
}

export async function redecodeAssets(): Promise<void> {
  await Promise.all(loadedImages.map(decodeImage));
}

export function preloadAssets(): Promise<void> {
  const paths = [
    ...Object.values(UNIT_SPRITE),
    ...Object.values(PLAYER_UNIT_SPRITE),
    ...Object.values(ENEMY_UNIT_SPRITE),
    CRYSTAL_KHYRON_ACTIVE_SPRITE,
    ...Object.values(BUILDING_SPRITE),
    ...Object.values(PLAYER_BUILDING_SPRITE),
    ...Object.values(ENEMY_BUILDING_SPRITE),
    BRIDGE_SPRITE.NS,
    CRYSTAL_CHAMBER_ACTIVE_SPRITE,
    CRYSTAL_CAVE_ACTIVE_SPRITE,
    ...Object.values(TILE_SPRITE),
    ...Object.values(TILE_STATUS_SPRITE).flatMap((sprites) => Object.values(sprites)),
    ...Object.values(RESOURCE_SPRITE),
    ...Object.values(TERRAIN_RESOURCE_SPRITE),
    TUNNEL_HOLE_SPRITE,
    TUNNEL_EARTHQUAKE_SPRITE,
    PORTAL_ENTRANCE_SPRITE,
    PORTAL_EXIT_SPRITE,
    MAGE_PORTAL_SPRITE,
  ].filter((p): p is string => typeof p === 'string' && p !== '');

  if (paths.length === 0) return Promise.resolve();

  return Promise.all(Array.from(new Set(paths), (src) => new Promise<void>((resolve) => {
    try {
      const img = new Image();
      loadedImages.push(img);
      const settle = () => {
        img.onload = null;
        img.onerror = null;
        resolve();
      };
      img.onload = () => {
        img.onload = null;
        img.onerror = null;
        void decodeImage(img).then(settle);
      };
      img.onerror = settle;
      img.src = src;
    } catch {
      resolve();
    }
  }))).then(() => {});
}
