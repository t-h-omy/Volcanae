import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { MAGE, MAP, SPECIALIST_DEFINITIONS, UNIT_DEFINITIONS } from '../gameConfig';
import { generateInitialGameState } from '../mapGenerator';
import { createMarket, setMarketRandomSource } from '../marketSystem';
import { useAnimationStore } from '../animationStore';
import { useGameStore } from '../gameStore';
import { useMarketPanelStore } from '../marketPanelStore';
import {
  canUnitPerformRemainingAction,
  getActionablePlayerUnits,
} from '../unitActions';
import {
  canUnitCast,
  canUnitCastSpell,
  castSpell,
  getCastableSpellIds,
  registerSpellCast,
} from '../spellSystem';
import { Faction, GamePhase, SpellId, TileStatus, TileType, UnitTag, UnitType } from '../types';
import type { GameState, Position, Unit } from '../types';

const MARKET_POSITION: Position = { x: 5, y: 5 };
const SPELL_TARGET: Position = { x: 6, y: 5 };
const RESOURCE_OFFER = {
  give: { currency: 'WOOD' as const, amount: 1 },
  gain: { currency: 'IRON' as const, amount: 1 },
};

function makeMage(): Unit {
  const definition = UNIT_DEFINITIONS[UnitType.CRYSTAL_MAGE];
  return {
    id: 'trade-test-mage',
    type: UnitType.CRYSTAL_MAGE,
    faction: Faction.PLAYER,
    position: { ...MARKET_POSITION },
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange ?? 0,
      movementActions: definition.movementActions ?? 1,
      attackRange: definition.attackRange,
    },
    tags: [...definition.tags],
    hasMovedThisTurn: false,
    hasAttackedThisTurn: false,
    hasConstructedThisTurn: false,
    hasDestroyedThisTurn: false,
    hasCapturedThisTurn: false,
    hasTradedThisTurn: false,
    hasUsedPostAttackMoveThisTurn: false,
    bloodlustAttackAvailable: false,
    spellsCastThisTurn: 0,
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
  };
}

function makeState(options: { specialistSwap?: boolean } = {}): GameState {
  const state = generateInitialGameState();
  const mage = makeMage();
  state.phase = GamePhase.PLAYER_TURN;
  state.turn = 1;
  state.units = { [mage.id]: mage };
  for (const row of state.grid) {
    for (const tile of row) tile.unitId = null;
  }
  state.grid[MARKET_POSITION.y][MARKET_POSITION.x].unitId = mage.id;
  Object.assign(state.grid[SPELL_TARGET.y][SPELL_TARGET.x], {
    terrainType: TileType.WATER,
    status: null,
    isLava: false,
    isRevealed: true,
    unitId: null,
    buildingId: null,
  });
  state.unlockedSpells = [SpellId.FROSTCRAFT];
  state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST * 5;
  state.resources = { iron: 1000, wood: 1000 };

  for (const [buildingId, building] of Object.entries(state.buildings)) {
    if (
      (building.position.x === MARKET_POSITION.x && building.position.y === MARKET_POSITION.y)
      || (building.position.x === SPELL_TARGET.x && building.position.y === SPELL_TARGET.y)
    ) delete state.buildings[buildingId];
  }
  state.grid[MARKET_POSITION.y][MARKET_POSITION.x].buildingId = null;
  state.grid[SPELL_TARGET.y][SPELL_TARGET.x].buildingId = null;
  const market = createMarket(null, MARKET_POSITION);
  market.marketResourceSlots = [{ ...RESOURCE_OFFER }];
  const specialistIds = Object.keys(SPECIALIST_DEFINITIONS);
  market.marketSpecialistSlots = [specialistIds[1] ?? specialistIds[0] ?? null];
  market.marketOffersInitialized = true;
  market.lastFreeRestockTurn = undefined;
  state.buildings[market.id] = market;
  state.grid[MARKET_POSITION.y][MARKET_POSITION.x].buildingId = market.id;
  if (options.specialistSwap) {
    state.globalSpecialistStorage = [specialistIds[0]!];
    state.specialistSlotCap = 1;
    market.marketSpecialistSlots = [specialistIds[1] ?? null];
  }
  return state;
}

function mageFrom(state: GameState): Unit {
  return state.units['trade-test-mage']!;
}

function attemptFrostcraft(state: GameState): GameState {
  return produce(state, (draft) => {
    const mage = draft.units['trade-test-mage']!;
    expect(castSpell(draft, mage.id, SpellId.FROSTCRAFT, SPELL_TARGET)).toBe(true);
    registerSpellCast(mage);
  });
}

beforeEach(() => {
  setMarketRandomSource(() => 0.5);
  useAnimationStore.getState().clear();
  useMarketPanelStore.getState().closePanel();
});

afterEach(() => {
  setMarketRandomSource(undefined);
  useMarketPanelStore.getState().closePanel();
  useAnimationStore.getState().clear();
});

describe('Mage trade cast lock', () => {
  it('allows an owned spell to execute before trading', () => {
    const state = makeState();
    const mage = mageFrom(state);
    expect(canUnitCast(mage, state)).toBe(true);
    expect(canUnitCastSpell(state, mage, SpellId.FROSTCRAFT)).toBe(true);

    const after = attemptFrostcraft(state);
    expect(after.arcaneCrystals).toBe(state.arcaneCrystals - MAGE.SPELL_CAST_CRYSTAL_COST);
    expect(after.units[mage.id]?.spellsCastThisTurn).toBe(1);
    expect(after.grid[SPELL_TARGET.y][SPELL_TARGET.x]?.status).toBe(TileStatus.FROZEN);
  });

  it.each([
    ['resource purchase', (marketId: string) => useGameStore.getState().buyMarketOffer(marketId, 0)],
    ['specialist hire', (marketId: string) => useGameStore.getState().buyMarketSpecialist(marketId, 0)],
    ['paid reroll', (marketId: string) => useGameStore.getState().restockMarket(marketId)],
    ['free reroll', (marketId: string) => useGameStore.getState().freeRestockMarket(marketId)],
  ])('blocks spell execution and targeting after a successful %s', (_label, transact) => {
    const state = makeState();
    const mage = mageFrom(state);
    useGameStore.setState(state);
    const marketId = Object.values(state.buildings).find((building) =>
      building.position.x === MARKET_POSITION.x && building.position.y === MARKET_POSITION.y,
    )!.id;
    useGameStore.getState().openMarket(mage.id, marketId);
    transact(marketId);

    const tradedState = useGameStore.getState();
    const tradedMage = tradedState.units[mage.id]!;
    expect(tradedMage.hasTradedThisTurn).toBe(true);
    expect(canUnitCast(tradedMage, tradedState)).toBe(false);
    expect(canUnitCastSpell(tradedState, tradedMage, SpellId.FROSTCRAFT)).toBe(true);
    expect(getCastableSpellIds(tradedState, tradedMage)).toContain(SpellId.FROSTCRAFT);
    expect(canUnitPerformRemainingAction(tradedState, tradedMage)).toBe(false);
    expect(getActionablePlayerUnits(tradedState)).not.toContainEqual(tradedMage);

    useGameStore.getState().startSpellCast(mage.id, SpellId.FROSTCRAFT);
    expect(useGameStore.getState().pendingSpellCast).toBeNull();
    const crystalsBefore = tradedState.arcaneCrystals;
    const castCountBefore = tradedMage.spellsCastThisTurn;
    const afterAttempt = produce(tradedState, (draft) => {
      expect(castSpell(draft, mage.id, SpellId.FROSTCRAFT, SPELL_TARGET)).toBe(false);
    });
    expect(afterAttempt.arcaneCrystals).toBe(crystalsBefore);
    expect(afterAttempt.units[mage.id]?.spellsCastThisTurn).toBe(castCountBefore);
    expect(afterAttempt.grid[SPELL_TARGET.y][SPELL_TARGET.x]?.status).not.toBe(TileStatus.FROZEN);
  });

  it('blocks casting after a successful specialist swap', () => {
    const state = makeState({ specialistSwap: true });
    const mage = mageFrom(state);
    useGameStore.setState(state);
    const marketId = Object.values(state.buildings).find((building) =>
      building.position.x === MARKET_POSITION.x && building.position.y === MARKET_POSITION.y,
    )!.id;
    useGameStore.getState().openMarket(mage.id, marketId);
    useGameStore.getState().buyMarketSpecialist(marketId, 0, state.globalSpecialistStorage[0]);
    const afterSwap = useGameStore.getState();
    expect(afterSwap.units[mage.id]?.hasTradedThisTurn).toBe(true);
    expect(canUnitCast(afterSwap.units[mage.id]!, afterSwap)).toBe(false);
  });

  it('does not spend casting when the Market is opened or cancelled or a purchase fails', () => {
    const state = makeState();
    const mage = mageFrom(state);
    const market = Object.values(state.buildings).find((building) =>
      building.position.x === MARKET_POSITION.x && building.position.y === MARKET_POSITION.y,
    )!;
    market.marketResourceSlots = [{
      give: { currency: 'WOOD', amount: state.resources.wood + 1 },
      gain: { currency: 'IRON', amount: 1 },
    }];
    useGameStore.setState(state);

    useGameStore.getState().openMarket(mage.id, market.id);
    useGameStore.getState().closeMarket();
    useGameStore.getState().buyMarketOffer(market.id, 0);
    const afterFailure = useGameStore.getState();
    expect(afterFailure.units[mage.id]?.hasTradedThisTurn).toBe(false);
    expect(afterFailure.resources).toEqual(state.resources);
    expect(canUnitCast(afterFailure.units[mage.id]!, afterFailure)).toBe(true);

    useGameStore.getState().startSpellCast(mage.id, SpellId.FROSTCRAFT);
    expect(useGameStore.getState().pendingSpellCast).toEqual({
      mageId: mage.id,
      spellId: SpellId.FROSTCRAFT,
    });
    const afterCast = attemptFrostcraft(state);
    expect(afterCast.grid[SPELL_TARGET.y][SPELL_TARGET.x]?.status).toBe(TileStatus.FROZEN);
  });

  it('restores cast eligibility at the next normal turn', () => {
    const state = makeState();
    const mage = mageFrom(state);
    mage.hasTradedThisTurn = true;
    useGameStore.setState(state);

    useGameStore.getState().endPlayerTurn();

    const nextTurn = useAnimationStore.getState().resolvedState ?? useGameStore.getState();
    const nextMage = nextTurn.units[mage.id]!;
    expect(nextTurn.turn).toBeGreaterThan(state.turn);
    expect(nextMage.hasTradedThisTurn).toBe(false);
    expect(canUnitCast(nextMage, nextTurn)).toBe(true);
  });

  it('preserves READY, PREP, concentration, and non-Mage eligibility rules', () => {
    const state = makeState();
    const mage = mageFrom(state);
    mage.tags.push(UnitTag.READY);
    expect(canUnitCast(mage, state)).toBe(true);

    mage.hasMovedThisTurn = true;
    expect(canUnitCast(mage, state)).toBe(false);
    mage.bloodRushCastReadyTurn = state.turn;
    expect(canUnitCast(mage, state)).toBe(true);

    mage.hasMovedThisTurn = false;
    mage.bloodRushCastReadyTurn = undefined;
    mage.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    mage.concentrationCharges = 1;
    expect(canUnitCast(mage, state)).toBe(true);

    const nonMage = {
      ...mage,
      type: UnitType.SPEARMAN,
      hasTradedThisTurn: false,
      spellsCastThisTurn: 0,
      concentrationCharges: 0,
    };
    expect(canUnitCast(nonMage, state)).toBe(false);
    expect(canUnitCastSpell(state, mage, SpellId.EMBERBIND)).toBe(false);
  });
});
