import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UI } from '../../config/ui';
import App from '../App';
import HUD_TSX from '../components/HUD.tsx?raw';
import HUD_CSS from '../components/HUD.css?raw';
import { GamePhase } from '../types';

// Preserve hook state and effect cleanup between SSR snapshots without a DOM engine.
const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: [] as Array<{
    deps: unknown[];
    run: () => void | (() => void);
    cleanup?: () => void;
    pending: boolean;
  }>,
  stateIndex: 0,
  refIndex: 0,
  effectIndex: 0,
  dirty: false,
  game: { turn: 1, phase: 'PLAYER_TURN' },
  autoReady: true,
  loadingReady: null as (() => void) | null,
}));

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = hooks.stateIndex++;
    if (!(index in hooks.states)) {
      hooks.states[index] = typeof initial === 'function' ? initial() : initial;
    }
    return [hooks.states[index], (next: unknown) => {
      const value = typeof next === 'function' ? next(hooks.states[index]) : next;
      if (!Object.is(value, hooks.states[index])) {
        hooks.states[index] = value;
        hooks.dirty = true;
      }
    }];
  },
  useRef: (initial: unknown) => {
    const index = hooks.refIndex++;
    return hooks.refs[index] ??= { current: initial };
  },
  useEffect: (run: () => void | (() => void), deps: unknown[] = []) => {
    const index = hooks.effectIndex++;
    const previous = hooks.effects[index];
    if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
      hooks.effects[index] = { deps, run, cleanup: previous?.cleanup, pending: true };
    }
  },
}));
vi.mock('../gameStore', () => ({
  useGameStore: (selector: (state: typeof hooks.game) => unknown) => selector(hooks.game),
}));
vi.mock('../menuStore', () => ({
  useMenuStore: (selector: (state: { screen: string }) => unknown) => selector({ screen: 'GAME' }),
}));
vi.mock('../i18n/useText', () => ({ useText: () => ({ t: (key: string) => key }) }));
vi.mock('../graphicsOptionsStore', () => ({ useReduceMotionClass: () => {} }));
vi.mock('../useAnimationEngine', () => ({ useAnimationEngine: () => {} }));
vi.mock('../useMusicPlayer', () => ({ useMusicPlayer: () => {} }));
vi.mock('../assetLoader', () => ({ preloadAssets: () => Promise.resolve() }));
vi.mock('../loadingGate', () => ({
  startLoadingGate: (_work: unknown, ready: () => void) => {
    hooks.loadingReady = ready;
    if (hooks.autoReady) ready();
    return () => {};
  },
}));
vi.mock('../terrain/terrainRenderStore', () => ({
  useTerrainRenderStore: {
    getState: () => ({ contextPending: false }),
    subscribe: () => () => {},
  },
}));
vi.mock('../components/LoadingOverlay', () => ({ default: () => null }));
vi.mock('../components/GridRenderer', () => ({ default: () => null }));
vi.mock('../components/FlyToHudLayer', () => ({ default: () => null }));
vi.mock('../components/MainMenu', () => ({ default: () => null }));
vi.mock('../components/HUD', () => ({
  default: ({ popupTurn }: { popupTurn: number | null }) =>
    popupTurn === null ? null : createElement('output', { 'data-popup-turn': popupTurn }),
}));

function renderApp() {
  let markup: string;
  do {
    hooks.dirty = false;
    hooks.stateIndex = 0;
    hooks.refIndex = 0;
    hooks.effectIndex = 0;
    markup = renderToStaticMarkup(createElement(App));
    for (const effect of hooks.effects) {
      if (!effect.pending) continue;
      effect.pending = false;
      effect.cleanup?.();
      effect.cleanup = effect.run() || undefined;
    }
  } while (hooks.dirty);
  return markup;
}

const lifetime = UI.TURN_POPUP_DISPLAY_MS + UI.TURN_POPUP_FADE_MS;

describe('turn announcement lifecycle', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    hooks.states = [];
    hooks.refs = [];
    hooks.effects = [];
    hooks.autoReady = true;
    hooks.loadingReady = null;
    hooks.game = { turn: 1, phase: GamePhase.PLAYER_TURN };
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      navigator: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    renderApp();
    await Promise.resolve();
    expect(renderApp()).not.toContain('data-popup-turn');
  });

  afterEach(() => {
    for (const effect of hooks.effects) effect.cleanup?.();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('replaces a visible turn with the next turn for a fresh full display and fade', () => {
    hooks.game.turn = 2;
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="2"');
    vi.advanceTimersByTime(UI.TURN_POPUP_DISPLAY_MS);

    hooks.game.turn = 3;
    renderApp();
    vi.advanceTimersByTime(0);
    const replaced = renderApp();
    expect(replaced).toContain('data-popup-turn="3"');
    expect(replaced).not.toContain('data-popup-turn="2"');

    vi.advanceTimersByTime(lifetime - 1);
    expect(renderApp()).toContain('data-popup-turn="3"');
    vi.advanceTimersByTime(1);
    expect(renderApp()).not.toContain('data-popup-turn');
  });

  it('does not announce a loaded turn until the draw gate is ready', () => {
    for (const effect of hooks.effects) effect.cleanup?.();
    hooks.states = [];
    hooks.refs = [];
    hooks.effects = [];
    hooks.autoReady = false;
    hooks.game.turn = 2;
    renderApp();
    vi.advanceTimersByTime(lifetime);
    expect(renderApp()).not.toContain('data-popup-turn');
    hooks.loadingReady?.();
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="2"');
  });

  it('dismisses during the enemy phase and announces the next player turn', () => {
    hooks.game.turn = 2;
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="2"');
    vi.advanceTimersByTime(UI.TURN_POPUP_DISPLAY_MS);

    hooks.game.phase = GamePhase.ENEMY_TURN;
    expect(renderApp()).toContain('data-popup-turn="2"');
    vi.advanceTimersByTime(UI.TURN_POPUP_FADE_MS - 1);
    expect(renderApp()).toContain('data-popup-turn="2"');
    vi.advanceTimersByTime(1);
    expect(renderApp()).not.toContain('data-popup-turn');

    hooks.game = { turn: 3, phase: GamePhase.PLAYER_TURN };
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="3"');
    vi.advanceTimersByTime(lifetime);
    expect(renderApp()).not.toContain('data-popup-turn');
  });

  it.each([0, 1])('allows the same turn to be announced after a reset to %s', (resetTurn) => {
    hooks.game.turn = 2;
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="2"');
    vi.advanceTimersByTime(lifetime);
    expect(renderApp()).not.toContain('data-popup-turn');

    hooks.game.phase = GamePhase.ENEMY_TURN;
    renderApp();
    hooks.game.phase = GamePhase.PLAYER_TURN;
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).not.toContain('data-popup-turn');

    hooks.game.turn = resetTurn;
    expect(renderApp()).not.toContain('data-popup-turn');
    hooks.game.turn = 2;
    renderApp();
    vi.advanceTimersByTime(0);
    expect(renderApp()).toContain('data-popup-turn="2"');
  });

  it('keys each announcement by turn and layers it above the hint backdrop and banner', () => {
    expect(HUD_TSX).toContain('<TurnAnnouncementPopup key={popupTurn} turn={popupTurn}');
    const popupRule = HUD_CSS.match(/\.hud-turn-popup \{([^}]*)\}/)![1];
    const popupLayer = Number(popupRule.match(/z-index:\s*(\d+)/)![1]);
    for (const selector of ['hud-hint-backdrop', 'hud-hint-banner']) {
      const rule = HUD_CSS.match(new RegExp(`\\.${selector} \\{([^}]*)\\}`))![1];
      expect(popupLayer).toBeGreaterThan(Number(rule.match(/z-index:\s*(\d+)/)![1]));
    }
    expect(popupRule).toContain('pointer-events: none');
  });
});
