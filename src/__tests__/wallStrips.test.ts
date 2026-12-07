import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RENDER } from '../../config/render';
import { TERRAIN_RENDER } from '../../config/terrain';
import { TILE_SPRITE } from '../assetRegistry';
import GridRenderer from '../components/GridRenderer';
import { MAP } from '../gameConfig';
import { useGameStore } from '../gameStore';
import { useTerrainTransitionStore } from '../terrain/terrainTransitionStore';

const mode = vi.hoisted(() => ({ value: 'png' as 'png' | 'shader' }));

vi.mock('../terrain/terrainRenderStore', () => ({ useTerrainRenderMode: () => mode.value }));
vi.mock('../gameStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gameStore')>();
  return {
    ...actual,
    useGameStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useGameStore.getState>) => unknown) =>
        selector(actual.useGameStore.getState()),
      actual.useGameStore,
    ),
  };
});
vi.mock('../terrain/terrainTransitionStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../terrain/terrainTransitionStore')>();
  return {
    ...actual,
    useTerrainTransitionStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useTerrainTransitionStore.getState>) => unknown) =>
        selector(actual.useTerrainTransitionStore.getState()),
      actual.useTerrainTransitionStore,
    ),
  };
});

function wallRows(markup: string): string[] {
  return markup.split(/(?=<div class="wall-strip-row )/).slice(1)
    .map((row) => row.split('<div class="grid-playfield"')[0]);
}

describe('PNG wall strips', () => {
  const originalGame = useGameStore.getState();
  const originalTransition = useTerrainTransitionStore.getState();

  beforeEach(() => {
    mode.value = 'png';
    const grid = originalGame.grid.map((row) => row.map((tile) => ({
      ...tile,
      isRevealed: true,
      isLava: false,
    })));
    grid[0][0].isRevealed = false;
    grid[1][MAP.GRID_WIDTH - 1].isRevealed = false;
    grid[2][0].isRevealed = false;
    grid[2][0].isLava = true;
    grid[3][0].isRevealed = false;
    grid[3][MAP.GRID_WIDTH - 1].isRevealed = false;
    useGameStore.setState({ grid });
    useTerrainTransitionStore.setState({
      lavaFlow: { row: 3, startedAt: 0, durationMs: 1, phase: 'flow' },
    });
  });

  afterEach(() => {
    useGameStore.setState(originalGame, true);
    useTerrainTransitionStore.setState(originalTransition, true);
  });

  it('renders the registered sprite on fog-free strips and fog on unrevealed edges', () => {
    expect(TILE_SPRITE.barrier).toBe(`${import.meta.env.BASE_URL}sprites/tiles/terrain_barrier_100px.png`);
    expect(existsSync(new URL('../../public/sprites/tiles/terrain_barrier_100px.png', import.meta.url))).toBe(true);
    expect(TILE_SPRITE.unrevealed).toBeTruthy();
    const markup = renderToStaticMarkup(createElement(GridRenderer));
    const rows = wallRows(markup);
    const tileSize = RENDER.TILE_SIZE_DESKTOP;
    const borderPx = TERRAIN_RENDER.BORDER_COLS * tileSize;
    expect(rows).toHaveLength(2 * MAP.GRID_HEIGHT);
    expect(rows[0]).toContain(`background-image:url(&quot;${TILE_SPRITE.unrevealed}&quot;)`);
    expect(rows[0]).toContain(`background-size:${tileSize}px ${tileSize}px`);
    expect(rows[0]).toContain('left:0');
    expect(rows[0]).toContain(`width:${borderPx}px`);
    expect(rows[1]).toContain(`left:${borderPx + MAP.GRID_WIDTH * tileSize}px`);
    expect(rows[1]).toContain(`background-image:url(&quot;${TILE_SPRITE.barrier}&quot;)`);
    expect(rows[1]).not.toContain('class="missing-sprite"');
    expect(rows[3]).toContain(`background-image:url(&quot;${TILE_SPRITE.unrevealed}&quot;)`);
    expect(rows[4]).toContain(`background-image:url(&quot;${TILE_SPRITE.barrier}&quot;)`);
    expect(rows[6]).toContain(`background-image:url(&quot;${TILE_SPRITE.barrier}&quot;)`);
    expect(rows[7]).toContain(`background-image:url(&quot;${TILE_SPRITE.barrier}&quot;)`);
    expect(rows[6]).toContain(`top:${3 * tileSize}px`);
  });

  it('does not render PNG strips in shader mode', () => {
    mode.value = 'shader';
    expect(renderToStaticMarkup(createElement(GridRenderer))).not.toContain('wall-strip-row');
  });

  it('renders placeholders for a missing barrier sprite', () => {
    const previous = TILE_SPRITE.barrier;
    TILE_SPRITE.barrier = '';
    try {
      const rows = wallRows(renderToStaticMarkup(createElement(GridRenderer)));
      expect(rows[1].match(/class="missing-sprite"/g)).toHaveLength(TERRAIN_RENDER.BORDER_COLS);
      expect(rows[0]).toContain(`background-image:url(&quot;${TILE_SPRITE.unrevealed}&quot;)`);
    } finally {
      TILE_SPRITE.barrier = previous;
    }
  });
});
