import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HUD from '../components/HUD';
import { useGameStore } from '../gameStore';
import { MARKET, SPECIALIST_DEFINITIONS } from '../gameConfig';
import { useMarketPanelStore } from '../marketPanelStore';
import { createMarket } from '../marketSystem';
import { useSpecialistHireStore } from '../specialistHireStore';
import { createInitialSpecialists } from '../specialistSystem';
import { t } from '../i18n/i18n';
import { specialistName } from '../i18n/entityText';
import { CAVE_SPECIALIST_ROB_REWARD_CRYSTALS } from '../../config/specialists';
import type { Unit } from '../types';

vi.mock('../useMusicPlayer', () => ({ stopGameMusic: vi.fn() }));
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
vi.mock('../marketPanelStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../marketPanelStore')>();
  return {
    ...actual,
    useMarketPanelStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useMarketPanelStore.getState>) => unknown) =>
        selector(actual.useMarketPanelStore.getState()),
      actual.useMarketPanelStore,
    ),
  };
});
vi.mock('../specialistHireStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../specialistHireStore')>();
  return {
    ...actual,
    useSpecialistHireStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useSpecialistHireStore.getState>) => unknown) =>
        selector(actual.useSpecialistHireStore.getState()),
      actual.useSpecialistHireStore,
    ),
  };
});

const [incomingId, firstId, secondId] = Object.keys(SPECIALIST_DEFINITIONS);

beforeEach(() => {
  useGameStore.setState({
    ...useGameStore.getInitialState(),
    specialists: createInitialSpecialists(),
    globalSpecialistStorage: [firstId, secondId],
    specialistSlotCap: 2,
    selectedUnitId: null,
    selectedBuildingId: null,
    selectedTilePos: null,
  });
  useMarketPanelStore.getState().closePanel();
  useSpecialistHireStore.setState({ mode: null, specialistId: null, onResolve: null, onCloseExhausted: null });
});

afterEach(() => {
  useMarketPanelStore.getState().closePanel();
  useSpecialistHireStore.setState({ mode: null, specialistId: null, onResolve: null, onCloseExhausted: null });
});

function openMarket(crystals: number) {
  const market = createMarket(null, { x: 0, y: 0 });
  market.marketSpecialistSlots = [incomingId];
  const trader = { id: 'trader', position: market.position, hasTradedThisTurn: false } as Unit;
  useGameStore.setState({
    buildings: { [market.id]: market },
    units: { [trader.id]: trader },
    arcaneCrystals: crystals,
  });
  useMarketPanelStore.getState().openPanel(market.id, trader.id);
  useMarketPanelStore.getState().beginSpecialistSwap(0);
}

describe('shared specialist replacement popup', () => {
  it('renders market and replacement cards with price and cancel', () => {
    openMarket(MARKET.SPECIALIST_PRICE_CRYSTAL);
    const markup = renderToStaticMarkup(createElement(HUD));
    expect(markup).toContain('market-panel-card');
    expect(markup.match(/class="cave-kill-swap-current-card"/g)).toHaveLength(2);
    expect(markup).toContain(t('hud.market.replaceForCrystals', { cost: MARKET.SPECIALIST_PRICE_CRYSTAL }));
    expect(markup).toContain(t('hud.market.specialistCost', { cost: MARKET.SPECIALIST_PRICE_CRYSTAL }));
    expect(markup).toContain(t('common.cancel'));
    expect(markup).toContain('specialist-info-upkeep');
    expect(markup).not.toContain('market-panel-swap-row');
    expect(markup).not.toMatch(/class="cave-kill-btn cave-kill-btn--replace" disabled/);
    expect(markup.match(/class="cave-kill-swap-info-hint"/g)).toHaveLength(2);
    useMarketPanelStore.getState().cancelSpecialistSwap();
    expect(useMarketPanelStore.getState().open).toBe(true);
    expect(useMarketPanelStore.getState().pendingSpecialistSlot).toBeNull();
  });

  it('disables replacement without enough crystals and renders definition fallbacks', () => {
    openMarket(MARKET.SPECIALIST_PRICE_CRYSTAL - 1);
    useGameStore.setState({ specialists: {} });
    const markup = renderToStaticMarkup(createElement(HUD));
    expect(markup.match(/class="cave-kill-swap-current-card"/g)).toHaveLength(2);
    expect(markup.match(/class="cave-kill-btn cave-kill-btn--replace" disabled/g)).toHaveLength(2);
    expect(markup.match(/class="cave-kill-swap-current-info"[^>]*disabled/g)).toHaveLength(2);
    expect(markup).toContain(specialistName(incomingId));
    expect(markup).toContain(specialistName(firstId));
  });

  it('keeps Rob instead of Cancel in the cave swap', () => {
    useSpecialistHireStore.getState().showSwap(incomingId, vi.fn());
    const markup = renderToStaticMarkup(createElement(HUD));
    expect(markup.match(/class="cave-kill-swap-current-card"/g)).toHaveLength(2);
    expect(markup).toContain(t('hud.caveKill.rob', { crystals: CAVE_SPECIALIST_ROB_REWARD_CRYSTALS }));
    expect(markup).not.toContain(t('common.cancel'));
  });
});
