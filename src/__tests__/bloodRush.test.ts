import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'immer';
import { ANIMATION } from '../../config/animation';
import { BUILDING_DEFINITIONS, MAGE, TECH_TREE, UNIT_DEFINITIONS, computeResearchCost } from '../gameConfig';
import { resolveAttack } from '../combatSystem';
import {
  canUnitCast,
  castSpell,
  explainInvalidSpellTarget,
  getMageCastBudget,
  getValidSpellTargets,
  registerSpellCast,
} from '../spellSystem';
import {
  canUnitAttack,
  canUnitCapture,
  canUnitConstruct,
  canUnitMove,
  canUnitPerformRemainingAction,
  canUnitTrade,
  getActionablePlayerUnits,
  getRemainingActions,
  isUnitDisplayExhausted,
} from '../unitActions';
import { generateInitialGameState } from '../mapGenerator';
import { createMarket } from '../marketSystem';
import { getRecruitableUnitTypes, recruitUnit as recruitUnitLogic } from '../resourceSystem';
import { applyEffectsForSpecialist } from '../specialistSystem';
import { unlockTech } from '../techSystem';
import { useGameStore } from '../gameStore';
import { useAnimationStore } from '../animationStore';
import { useMarketPanelStore } from '../marketPanelStore';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { useShockwaveStore } from '../shockwaveStore';
import { BuildingType, Faction, GamePhase, SpellId, TileStatus, TileType, UnitTag, UnitType } from '../types';
import type { Building, GameState, Position, Unit } from '../types';

function makeUnit(
  id: string,
  type: UnitType,
  position: Position,
  tags: UnitTag[] = [],
  faction: Faction = Faction.PLAYER,
): Unit {
  const definition = UNIT_DEFINITIONS[type];
  return {
    id,
    type,
    faction,
    position: { ...position },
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
    tags: [...tags],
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

function makeState(units: Unit[]): GameState {
  const state = generateInitialGameState();
  state.turn = 1;
  state.phase = GamePhase.PLAYER_TURN;
  state.units = Object.fromEntries(units.map((unit) => [unit.id, unit]));
  state.grid = state.grid.map((row) => row.map((tile) => ({
    ...tile,
    isRevealed: true,
    unitId: null,
    buildingId: null,
    isLava: false,
    isRuin: false,
    isStrongholdRuin: false,
    terrainType: TileType.PLAINS,
  })));
  for (const unit of units) state.grid[unit.position.y][unit.position.x].unitId = unit.id;
  state.unlockedSpells = [SpellId.BLOOD_RUSH];
  state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST * 3;
  return state;
}

function recruitUnitInState(
  state: GameState,
  type: UnitType,
  buildingType: BuildingType = BuildingType.BARRACKS,
  position: Position = { x: 6, y: 5 },
): Unit {
  state.resources = { iron: 1000, wood: 1000 };
  state.arcaneCrystals = 1000;
  state.buildings['blood-rush-housing'] = {
    id: 'blood-rush-housing',
    type: BuildingType.STRONGHOLD,
    faction: Faction.PLAYER,
    position: { x: 1, y: 1 },
    populationCount: 10,
    strongholdNobles: 10,
  } as Building;
  if (buildingType === BuildingType.CRYSTAL_CHAMBER) {
    const eligibleMageCount = Object.values(state.units).filter((unit) =>
      unit.faction === Faction.PLAYER && getRecruitableUnitTypes(buildingType).includes(unit.type),
    ).length;
    const unitLimit = BUILDING_DEFINITIONS[buildingType].unitLimit ?? eligibleMageCount;
    const neededChambers = Math.floor(eligibleMageCount / unitLimit) + 1;
    for (let index = 1; index < neededChambers; index++) {
      const supportId = `blood-rush-support-chamber-${index}`;
      state.buildings[supportId] = {
        id: supportId,
        type: buildingType,
        faction: Faction.PLAYER,
        position: { x: index + 1, y: 1 },
        isDisabledForTurns: 0,
        lastRecruitmentTurn: 0,
        resonanceTurnsRemaining: 1,
      } as Building;
    }
  }
  const id = `recruitment-building-${type}-${position.x}-${position.y}`;
  const building: Building = {
    id,
    type: buildingType,
    faction: Faction.PLAYER,
    position: { ...position },
    isDisabledForTurns: 0,
    lastRecruitmentTurn: 0,
    resonanceTurnsRemaining: 1,
  } as Building;
  state.buildings[id] = building;
  state.grid[position.y][position.x].buildingId = id;
  const existingIds = new Set(Object.keys(state.units));
  recruitUnitLogic(state, id, type);
  const recruited = Object.values(state.units).find((unit) => !existingIds.has(unit.id));
  if (!recruited) throw new Error(`Failed to recruit ${type} for Blood Rush test`);
  return recruited;
}

function cast(state: GameState, target: Unit, recipients?: Position[]) {
  const mage = Object.values(state.units).find((unit) => unit.type === UnitType.EMBER_CULTIST)!;
  expect(canUnitCast(mage, state)).toBe(true);
  expect(getValidSpellTargets(state, mage.id, SpellId.BLOOD_RUSH)).toContainEqual(target.position);
  return produce(state, (draft) => {
    expect(castSpell(draft, mage.id, SpellId.BLOOD_RUSH, target.position, undefined, recipients)).toBe(true);
  });
}

beforeEach(() => {
  useAnimationStore.getState().clear();
  useCombatAnimationStore.setState({
    lineVfx: [],
    tileFlashes: new Map(),
    unitAnimations: new Map(),
    buildingAnimations: new Map(),
    projectiles: [],
    slideKillGhosts: new Map(),
    leashBurstPairs: [],
    cleaveVfxList: [],
    tileVfx: [],
  });
  useShockwaveStore.setState({ shockwaves: [] });
});

afterEach(() => {
  useGameStore.setState(generateInitialGameState());
  useMarketPanelStore.getState().closePanel();
});

describe('Brandmarked sacrifice targets', () => {
    it.each([SpellId.EXPLODE, SpellId.BLOOD_RUSH])('%s excludes Brandmarked units and rejects their sacrifice', (spellId) => {
      const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
      const marked = makeUnit('marked', UnitType.GUARD, { x: 5, y: 4 }, [UnitTag.BRANDMARKED]);
      const normal = makeUnit('normal', UnitType.GUARD, { x: 4, y: 5 });
      const state = makeState([caster, marked, normal]);
      state.unlockedSpells = [spellId];

      expect(getValidSpellTargets(state, caster.id, spellId)).toContainEqual(normal.position);
      expect(getValidSpellTargets(state, caster.id, spellId)).not.toContainEqual(marked.position);
      expect(explainInvalidSpellTarget(state, caster.id, spellId, marked.position)?.key)
        .toBe('reason.spell.sacrificeBrandmarked');

      const after = produce(state, (draft) => {
        expect(castSpell(draft, caster.id, spellId, marked.position)).toBe(false);
      });
      expect(after).toEqual(state);
      expect(after.arcaneCrystals).toBe(state.arcaneCrystals);
    });

    it('explains Brandmarked Blood Rush targets before checking remaining actions', () => {
      const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
      const marked = makeUnit('marked', UnitType.GUARD, { x: 5, y: 4 }, [UnitTag.BRANDMARKED]);
      marked.hasMovedThisTurn = true;
      marked.hasAttackedThisTurn = true;
      const state = makeState([caster, marked]);
      expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, marked.position)?.key)
        .toBe('reason.spell.sacrificeBrandmarked');
    });
});

describe('getRemainingActions', () => {
  it('does not restore capture eligibility after arriving this turn', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const sacrifice = makeUnit('sacrifice', UnitType.GUARD, { x: 5, y: 4 });
    const recipient = makeUnit('recipient', UnitType.GUARD, { x: 4, y: 5 }, [UnitTag.BUILDANDCAPTURE]);
    const state = makeState([caster, sacrifice, recipient]);
    recipient.hasMovedThisTurn = true;
    recipient.lastMovedTurn = state.turn;
    const after = cast(state, sacrifice, [recipient.position]);
    expect(after.units[recipient.id].hasMovedThisTurn).toBe(false);
    expect(canUnitCapture(after.units[recipient.id], after.turn)).toBe(false);
    expect(canUnitCapture(after.units[recipient.id], after.turn + 1)).toBe(true);
  });
  it('reports the five remaining action types from their action flags and capabilities', () => {
    const mage = makeUnit('mage', UnitType.CRYSTAL_MAGE, { x: 2, y: 2 });
    const built = makeUnit('built', UnitType.GUARD, { x: 3, y: 2 }, [UnitTag.BUILDANDCAPTURE]);
    const state = makeState([mage, built]);

    expect(getRemainingActions(state, built)).toEqual({
      move: true,
      attack: true,
      capture: true,
      construct: true,
      cast: false,
      trade: true,
    });

    built.hasMovedThisTurn = true;
    expect(getRemainingActions(state, built)).toMatchObject({ move: false, attack: true });

    built.hasAttackedThisTurn = true;
    expect(getRemainingActions(state, built)).toMatchObject({
      move: false,
      attack: false,
      capture: true,
      construct: true,
    });

    const passive = makeUnit('passive', UnitType.GUARD, { x: 4, y: 2 }, [UnitTag.PASSIVE]);
    expect(getRemainingActions(state, passive).attack).toBe(false);

    const unskilled = makeUnit('unskilled', UnitType.GUARD, { x: 5, y: 2 });
    expect(getRemainingActions(state, unskilled)).toMatchObject({ capture: false, construct: false });

    const embalmed = makeUnit(
      'embalmed',
      UnitType.GUARD,
      { x: 6, y: 2 },
      [UnitTag.BUILDANDCAPTURE, UnitTag.EMBALMED],
    );
    expect(getRemainingActions(state, embalmed)).toMatchObject({ capture: false, construct: false });

    expect(getRemainingActions(state, mage).cast).toBe(true);
    mage.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    expect(getRemainingActions(state, mage).cast).toBe(false);
  });

  it('reports trade only when the unit can still trade, without requiring a Market', () => {
    const trader = makeUnit('trader', UnitType.GUARD, { x: 3, y: 3 });
    const state = makeState([trader]);
    expect(getRemainingActions(state, trader).trade).toBe(true);
    expect(canUnitTrade(trader, state.turn)).toBe(true);

    trader.hasTradedThisTurn = true;
    expect(getRemainingActions(state, trader).trade).toBe(false);
    trader.hasTradedThisTurn = false;
    trader.hasMovedThisTurn = true;
    expect(getRemainingActions(state, trader).trade).toBe(false);
    trader.hasMovedThisTurn = false;
    trader.lastMovedTurn = state.turn;
    expect(getRemainingActions(state, trader).trade).toBe(false);

    const summoned = makeUnit('summoned-trader', UnitType.GUARD, { x: 4, y: 3 }, [UnitTag.SUMMONED]);
    const mech = makeUnit('mech-trader', UnitType.GUARD, { x: 5, y: 3 }, [UnitTag.MECH]);
    expect(getRemainingActions(makeState([summoned]), summoned).trade).toBe(false);
    expect(getRemainingActions(makeState([mech]), mech).trade).toBe(false);
  });
});

describe('Blood Rush', () => {
  function addMarketForUnit(state: GameState, unit: Unit) {
    const position = { ...unit.position };
    for (const [id, building] of Object.entries(state.buildings)) {
      if (building.position.x === position.x && building.position.y === position.y) {
        delete state.buildings[id];
      }
    }
    const market = createMarket(null, position);
    market.marketResourceSlots = [{
      give: { currency: 'WOOD', amount: 1 },
      gain: { currency: 'IRON', amount: 1 },
    }];
    market.marketOffersInitialized = true;
    state.buildings[market.id] = market;
    state.grid[position.y][position.x].buildingId = market.id;
    state.resources = { iron: 100, wood: 100 };
    return market;
  }

  function makeTradeOnlyDonor() {
    const donor = makeUnit('trade-donor', UnitType.GUARD, { x: 5, y: 5 });
    donor.hasAttackedThisTurn = true;
    donor.hasCapturedThisTurn = true;
    donor.hasConstructedThisTurn = true;
    donor.hasDestroyedThisTurn = true;
    return donor;
  }

  it('grants a recruited unit exactly the attainable move and trade actions', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const state = makeState([caster, donor]);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    expect(recruited.recruitmentActionGrants).toEqual({ turn: state.turn, actions: [] });
    expect(getRemainingActions(state, donor)).toEqual({
      move: true,
      attack: false,
      capture: false,
      construct: false,
      cast: false,
      trade: true,
    });
    const market = addMarketForUnit(state, recruited);

    const after = cast(state, donor);
    const granted = after.units[recruited.id]!;
    expect(granted.recruitmentActionGrants).toEqual({
      turn: state.turn,
      actions: ['move', 'trade'],
    });
    expect(canUnitMove(granted, after)).toBe(true);
    expect(canUnitTrade(granted, after.turn)).toBe(true);
    expect(canUnitAttack(granted, after)).toBe(false);
    expect(canUnitCapture(granted, after.turn)).toBe(false);
    expect(canUnitConstruct(granted)).toBe(false);
    expect(isUnitDisplayExhausted(granted, after)).toBe(false);
    expect(getActionablePlayerUnits(after)).toContainEqual(granted);
    expect(canUnitPerformRemainingAction(after, granted)).toBe(true);

    useGameStore.setState(after);
    const resourcesBeforeDeniedActions = { ...after.resources };
    const flagsBeforeDeniedActions = {
      moved: granted.hasMovedThisTurn,
      attacked: granted.hasAttackedThisTurn,
      captured: granted.hasCapturedThisTurn,
      constructed: granted.hasConstructedThisTurn,
    };
    useGameStore.getState().attackUnit(granted.id, 'missing-target');
    useGameStore.getState().captureBuilding(granted.id, 'missing-building');
    useGameStore.getState().constructBuilding(
      granted.id,
      { x: 7, y: 5 },
      BuildingType.WOODCUTTER,
    );
    expect(useGameStore.getState().resources).toEqual(resourcesBeforeDeniedActions);
    expect(useGameStore.getState().units[granted.id]).toMatchObject({
      hasMovedThisTurn: flagsBeforeDeniedActions.moved,
      hasAttackedThisTurn: flagsBeforeDeniedActions.attacked,
      hasCapturedThisTurn: flagsBeforeDeniedActions.captured,
      hasConstructedThisTurn: flagsBeforeDeniedActions.constructed,
    });

    useGameStore.getState().moveUnit(granted.id, { x: 7, y: 5 });
    const afterMove = useGameStore.getState();
    expect(afterMove.units[granted.id]?.position).toEqual({ x: 7, y: 5 });
    expect(afterMove.units[granted.id]?.recruitmentActionGrants?.actions).toEqual(['move', 'trade']);
    expect(canUnitTrade(afterMove.units[granted.id]!, afterMove.turn)).toBe(false);
    expect(isUnitDisplayExhausted(afterMove.units[granted.id]!, afterMove)).toBe(true);
    expect(getActionablePlayerUnits(afterMove)).not.toContainEqual(afterMove.units[granted.id]);
    expect(afterMove.buildings[market.id]).toBeDefined();
  });

  it('transfers move alone when arrival and Mage predicates make it the donor’s only action', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit(
      'move-donor',
      UnitType.CRYSTAL_MAGE,
      { x: 5, y: 5 },
      [UnitTag.PASSIVE],
    );
    const state = makeState([caster, donor]);
    donor.lastMovedTurn = state.turn;
    donor.spellsCastThisTurn = getMageCastBudget(state, donor);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    expect(getRemainingActions(state, donor)).toEqual({
      move: true,
      attack: false,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });

    const after = cast(state, donor);
    expect(after.units[recruited.id]?.recruitmentActionGrants?.actions).toEqual(['move']);
    expect(canUnitMove(after.units[recruited.id]!, after)).toBe(true);
    expect(canUnitAttack(after.units[recruited.id]!, after)).toBe(false);
    expect(canUnitTrade(after.units[recruited.id]!, after.turn)).toBe(false);
    useGameStore.setState(after);
    useGameStore.getState().moveUnit(recruited.id, { x: 7, y: 5 });
    expect(useGameStore.getState().units[recruited.id]?.position).toEqual({ x: 7, y: 5 });
  });

  it('transfers and executes move plus attack when the donor arrived earlier this turn', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('move-attack-donor', UnitType.GUARD, { x: 5, y: 5 });
    const enemy = makeUnit('move-attack-enemy', UnitType.GUARD, { x: 7, y: 6 }, [], Faction.ENEMY);
    enemy.stats.attack = 0;
    const state = makeState([caster, donor, enemy]);
    donor.lastMovedTurn = state.turn;
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    expect(getRemainingActions(state, donor)).toEqual({
      move: true,
      attack: true,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });

    const after = cast(state, donor);
    expect(after.units[recruited.id]?.recruitmentActionGrants?.actions).toEqual(['move', 'attack']);
    useGameStore.setState(after);
    useGameStore.getState().moveUnit(recruited.id, { x: 6, y: 6 });
    const moved = useGameStore.getState();
    expect(canUnitAttack(moved.units[recruited.id]!, moved)).toBe(true);
    const attacked = produce(moved, (draft) => {
      expect(resolveAttack(draft, recruited.id, enemy.id, true)).toBeDefined();
    });
    expect(attacked.units[recruited.id]?.hasMovedThisTurn).toBe(true);
    expect(attacked.units[recruited.id]?.hasAttackedThisTurn).toBe(true);
    expect(attacked.units[recruited.id]?.recruitmentActionGrants?.actions).toEqual(['move', 'attack']);
    expect(canUnitTrade(attacked.units[recruited.id]!, attacked.turn)).toBe(false);
  });

  it('executes a recruited unit trade restored by Blood Rush without granting movement', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const state = makeState([caster, donor]);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    recruited.recruitmentActionGrants = { turn: state.turn, actions: ['trade'] };
    recruited.hasAttackedThisTurn = true;
    recruited.hasCapturedThisTurn = true;
    recruited.hasConstructedThisTurn = true;
    const market = addMarketForUnit(state, recruited);
    const offer = market.marketResourceSlots![0]!;
    market.marketResourceSlots = [offer, offer];

    useGameStore.setState(state);
    useGameStore.getState().openMarket(recruited.id, market.id);
    useGameStore.getState().buyMarketOffer(market.id, 0);
    const afterFirstTrade = useGameStore.getState();
    expect(afterFirstTrade.units[recruited.id]?.hasTradedThisTurn).toBe(true);
    useMarketPanelStore.getState().closePanel();

    const afterRush = cast(afterFirstTrade, donor);
    const restored = afterRush.units[recruited.id]!;
    expect(restored.hasTradedThisTurn).toBe(false);
    expect(restored.recruitmentActionGrants?.actions).toEqual(['trade', 'move']);
    expect(restored.hasAttackedThisTurn).toBe(true);
    expect(restored.hasCapturedThisTurn).toBe(true);
    expect(restored.hasConstructedThisTurn).toBe(true);
    expect(canUnitTrade(restored, afterRush.turn)).toBe(true);

    useGameStore.setState(afterRush);
    useGameStore.getState().openMarket(recruited.id, market.id);
    useGameStore.getState().buyMarketOffer(market.id, 1);
    const tradedAgain = useGameStore.getState();
    expect(tradedAgain.units[recruited.id]?.hasTradedThisTurn).toBe(true);
    expect(canUnitTrade(tradedAgain.units[recruited.id]!, tradedAgain.turn)).toBe(false);
    expect(canUnitMove(tradedAgain.units[recruited.id]!, tradedAgain)).toBe(false);
    expect(tradedAgain.resources.wood).toBeLessThan(afterRush.resources.wood);
    expect(tradedAgain.resources.iron).toBeGreaterThan(afterRush.resources.iron);
  });

  it('executes and repeats an attack-only grant on a newly recruited unit', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('attack-donor', UnitType.GUARD, { x: 5, y: 5 });
    donor.hasMovedThisTurn = true;
    const enemy = makeUnit('enemy', UnitType.GUARD, { x: 7, y: 5 }, [], Faction.ENEMY);
    enemy.stats.attack = 0;
    const state = makeState([caster, donor, enemy]);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    expect(getRemainingActions(state, donor)).toEqual({
      move: false,
      attack: true,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });

    const after = cast(state, donor);
    const granted = after.units[recruited.id]!;
    expect(granted.recruitmentActionGrants?.actions).toEqual(['attack']);
    expect(canUnitAttack(granted, after)).toBe(true);
    expect(canUnitMove(granted, after)).toBe(false);
    expect(canUnitCapture(granted, after.turn)).toBe(false);
    expect(canUnitConstruct(granted)).toBe(false);
    expect(getRemainingActions(after, granted)).toEqual({
      move: false,
      attack: true,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });
    expect(getValidSpellTargets(after, caster.id, SpellId.BLOOD_RUSH)).toContainEqual(granted.position);

    useGameStore.setState(after);
    useGameStore.getState().attackUnit(granted.id, enemy.id);
    const attacked = useAnimationStore.getState().resolvedState!;
    expect(attacked.units[recruited.id]?.hasAttackedThisTurn).toBe(true);
    expect(attacked.units[recruited.id]?.hasMovedThisTurn).toBe(false);
    expect(attacked.units[recruited.id]?.hasAttackedThisTurn).toBe(true);
    expect(attacked.units[enemy.id]?.stats.currentHp).toBeLessThan(enemy.stats.currentHp);
    expect(getRemainingActions(attacked, attacked.units[recruited.id]!)).toMatchObject({
      move: false,
      attack: false,
      capture: false,
      construct: false,
      trade: false,
    });
    expect(getValidSpellTargets(attacked, caster.id, SpellId.BLOOD_RUSH))
      .not.toContainEqual(recruited.position);
    expect(isUnitDisplayExhausted(attacked.units[recruited.id]!, attacked)).toBe(true);

    useGameStore.setState(attacked);
    const enemyHpBeforeDeniedAttack = useGameStore.getState().units[enemy.id]!.stats.currentHp;
    useGameStore.getState().attackUnit(recruited.id, enemy.id);
    expect(useGameStore.getState().units[recruited.id]?.hasAttackedThisTurn).toBe(true);
    expect(useGameStore.getState().units[enemy.id]?.stats.currentHp).toBe(enemyHpBeforeDeniedAttack);

    const repeatedDonor = makeUnit('repeated-attack-donor', UnitType.GUARD, { x: 5, y: 6 });
    repeatedDonor.hasMovedThisTurn = true;
    const withRepeatedDonor = produce(attacked, (draft) => {
      draft.units[repeatedDonor.id] = repeatedDonor;
      draft.grid[repeatedDonor.position.y][repeatedDonor.position.x].unitId = repeatedDonor.id;
    });
    const repeated = cast(withRepeatedDonor, repeatedDonor);
    expect(repeated.units[recruited.id]?.recruitmentActionGrants?.actions).toEqual(['attack']);
    expect(repeated.units[recruited.id]?.hasAttackedThisTurn).toBe(false);
    expect(canUnitMove(repeated.units[recruited.id]!, repeated)).toBe(false);
    expect(getRemainingActions(repeated, repeated.units[recruited.id]!)).toMatchObject({
      move: false,
      attack: true,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });
  });

  it('allows a newly recruited unit to execute a transferred attack against a building', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('attack-donor', UnitType.GUARD, { x: 5, y: 5 });
    donor.hasMovedThisTurn = true;
    const state = makeState([caster, donor]);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    const enemyBuilding = createMarket(null, { x: 7, y: 5 });
    enemyBuilding.type = BuildingType.STRONGHOLD;
    enemyBuilding.faction = Faction.ENEMY;
    enemyBuilding.hp = 1000;
    enemyBuilding.maxHp = 1000;
    state.buildings[enemyBuilding.id] = enemyBuilding;
    state.grid[enemyBuilding.position.y][enemyBuilding.position.x].buildingId = enemyBuilding.id;

    const after = cast(state, donor);
    expect(after.units[recruited.id]?.recruitmentActionGrants?.actions).toEqual(['attack']);
    expect(canUnitAttack(after.units[recruited.id]!, after)).toBe(true);
    useGameStore.setState(after);
    useGameStore.getState().attackBuilding(recruited.id, enemyBuilding.id);

    const resolved = useAnimationStore.getState().resolvedState;
    expect(resolved?.buildings[enemyBuilding.id]?.hp).toBeLessThan(enemyBuilding.hp);
    expect(resolved?.units[recruited.id]?.hasAttackedThisTurn).toBe(true);
  });

  it('does not let a HIT_AND_RUN recruit use a move that Blood Rush did not transfer', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('attack-donor', UnitType.GUARD, { x: 5, y: 5 });
    donor.hasMovedThisTurn = true;
    const state = makeState([caster, donor]);
    const rider = recruitUnitInState(state, UnitType.RIDER, BuildingType.RIDER_CAMP);
    expect(rider.tags).toContain(UnitTag.HIT_AND_RUN);
    expect(rider.stats.defense).toBe(UNIT_DEFINITIONS[UnitType.RIDER].defense);

    const after = cast(state, donor);
    const granted = after.units[rider.id]!;
    expect(granted.recruitmentActionGrants?.actions).toEqual(['attack']);
    expect(canUnitAttack(granted, after)).toBe(true);
    expect(canUnitMove(granted, after)).toBe(false);
    useGameStore.setState(after);
    useGameStore.getState().moveUnit(granted.id, { x: 7, y: 5 });
    expect(useGameStore.getState().units[granted.id]?.position).toEqual(rider.position);

    const ordinaryRider = makeUnit(
      'ordinary-rider',
      UnitType.RIDER,
      { x: 8, y: 5 },
      [UnitTag.HIT_AND_RUN],
    );
    expect(canUnitMove(ordinaryRider, after)).toBe(true);
  });

  it('keeps Rider Hit and Run through a Knight upgrade and the Bloodlust specialist', () => {
    expect(TECH_TREE.some((tech) => tech.id === 'HIT_AND_RUN')).toBe(false);
    const rider = makeUnit('upgraded-rider', UnitType.RIDER, { x: 6, y: 5 }, UNIT_DEFINITIONS[UnitType.RIDER].tags);
    const state = makeState([rider]);
    state.globalSpecialistStorage = ['spec_02'];
    state.specialists.spec_02.dormant = false;
    const defenseBefore = rider.stats.defense;
    const knights = TECH_TREE.find((tech) => tech.id === 'KNIGHTS')!;
    state.techNodes[knights.requires[0]].unlocked = true;
    state.arcaneCrystals = computeResearchCost(knights.cost!, state.ember);

    const upgraded = produce(state, (draft) => {
      applyEffectsForSpecialist(draft, draft.specialists.spec_02);
      unlockTech(draft, 'KNIGHTS');
    });
    const upgradedRider = upgraded.units[rider.id];

    expect(upgradedRider.tags).toContain(UnitTag.HIT_AND_RUN);
    expect(upgradedRider.tags).toContain(UnitTag.KNIGHT);
    expect(upgradedRider.tags).toContain(UnitTag.BLOODLUST);
    expect(upgradedRider.stats.defense).toBe(defenseBefore);
    const afterAttack = produce(upgraded, (draft) => {
      draft.turn += 1;
      draft.units[rider.id].hasAttackedThisTurn = true;
    });
    expect(canUnitMove(afterAttack.units[rider.id], afterAttack)).toBe(true);
  });

  it('executes an unspent cast grant on a recruited Mage without treating ungranted trade as spent', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('cast-donor', UnitType.NECROMANCER, { x: 5, y: 5 });
    donor.hasMovedThisTurn = true;
    donor.hasAttackedThisTurn = true;
    const state = makeState([caster, donor]);
    state.unlockedSpells = [SpellId.BLOOD_RUSH, SpellId.FROSTCRAFT];
    state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST * 3;
    const recruited = recruitUnitInState(state, UnitType.CRYSTAL_MAGE, BuildingType.CRYSTAL_CHAMBER);
    const movedRecruit = recruitUnitInState(
      state,
      UnitType.CRYSTAL_MAGE,
      BuildingType.CRYSTAL_CHAMBER,
      { x: 6, y: 4 },
    );
    movedRecruit.recruitmentActionGrants = { turn: state.turn, actions: ['move'] };
    const waterPosition = { x: 7, y: 5 };
    state.grid[waterPosition.y][waterPosition.x].terrainType = TileType.WATER;
    expect(getRemainingActions(state, donor)).toEqual({
      move: false,
      attack: false,
      capture: false,
      construct: false,
      cast: true,
      trade: false,
    });

    useGameStore.setState(state);
    useGameStore.getState().moveUnit(movedRecruit.id, { x: 5, y: 4 });
    const afterMove = useGameStore.getState();
    expect(canUnitCast(afterMove.units[movedRecruit.id]!, afterMove)).toBe(false);
    const after = cast(afterMove, donor);
    const grantedMage = after.units[recruited.id]!;
    const movedGrantedMage = after.units[movedRecruit.id]!;
    expect(grantedMage.recruitmentActionGrants?.actions).toEqual(['cast']);
    expect(canUnitCast(grantedMage, after)).toBe(true);
    expect(canUnitTrade(grantedMage, after.turn)).toBe(false);
    expect(movedGrantedMage.recruitmentActionGrants?.actions).toEqual(['move', 'cast']);
    expect(movedGrantedMage.bloodRushCastReadyTurn).toBe(after.turn);
    expect(canUnitCast(movedGrantedMage, after)).toBe(true);
    const crystalsBeforeCast = after.arcaneCrystals;
    const afterCast = produce(after, (draft) => {
      const mage = draft.units[recruited.id]!;
      expect(castSpell(draft, mage.id, SpellId.FROSTCRAFT, waterPosition)).toBe(true);
      registerSpellCast(mage);
    });
    expect(afterCast.arcaneCrystals).toBe(crystalsBeforeCast - MAGE.SPELL_CAST_CRYSTAL_COST);
    expect(afterCast.units[recruited.id]?.spellsCastThisTurn).toBe(1);
    expect(afterCast.grid[waterPosition.y][waterPosition.x]?.status).toBe(TileStatus.FROZEN);
  });

  it('restores a spent trade on a recruited Mage without removing its separate cast grant', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const state = makeState([caster, donor]);
    state.unlockedSpells = [SpellId.BLOOD_RUSH, SpellId.FROSTCRAFT];
    const recruited = recruitUnitInState(state, UnitType.CRYSTAL_MAGE, BuildingType.CRYSTAL_CHAMBER);
    recruited.recruitmentActionGrants = { turn: state.turn, actions: ['trade', 'cast'] };
    recruited.hasTradedThisTurn = true;
    const waterPosition = { x: 7, y: 5 };
    state.grid[waterPosition.y][waterPosition.x].terrainType = TileType.WATER;
    const after = cast(state, donor);

    const restored = after.units[recruited.id]!;
    expect(restored.recruitmentActionGrants?.actions).toEqual(['trade', 'cast', 'move']);
    expect(restored.hasTradedThisTurn).toBe(false);
    expect(canUnitCast(restored, after)).toBe(true);
    const afterCast = produce(after, (draft) => {
      const mage = draft.units[recruited.id]!;
      expect(castSpell(draft, mage.id, SpellId.FROSTCRAFT, waterPosition)).toBe(true);
      registerSpellCast(mage);
    });
    expect(afterCast.units[recruited.id]?.spellsCastThisTurn).toBe(1);
    expect(afterCast.grid[waterPosition.y][waterPosition.x]?.status).toBe(TileStatus.FROZEN);
  });

  it('executes capture-only and construction-only grants for a capable recruit', () => {
    const casterForCapture = makeUnit('capture-caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const captureDonor = makeUnit(
      'capture-donor',
      UnitType.SWORDSMAN,
      { x: 5, y: 5 },
      [UnitTag.BUILDANDCAPTURE],
    );
    captureDonor.hasMovedThisTurn = true;
    captureDonor.hasConstructedThisTurn = true;
    captureDonor.hasDestroyedThisTurn = true;
    const captureState = makeState([casterForCapture, captureDonor]);
    const captureRecruit = recruitUnitInState(captureState, UnitType.SWORDSMAN);
    for (const [id, building] of Object.entries(captureState.buildings)) {
      if (
        building.position.x === captureRecruit.position.x
        && building.position.y === captureRecruit.position.y
      ) delete captureState.buildings[id];
    }
    const enemyStronghold = createMarket(null, captureRecruit.position);
    enemyStronghold.type = BuildingType.STRONGHOLD;
    enemyStronghold.faction = Faction.ENEMY;
    captureState.buildings[enemyStronghold.id] = enemyStronghold;
    captureState.grid[captureRecruit.position.y][captureRecruit.position.x].buildingId = enemyStronghold.id;
    expect(getRemainingActions(captureState, captureDonor)).toMatchObject({
      move: false,
      attack: false,
      capture: true,
      construct: false,
      trade: false,
    });

    const afterCaptureGrant = cast(captureState, captureDonor);
    expect(afterCaptureGrant.units[captureRecruit.id]?.recruitmentActionGrants?.actions)
      .toEqual(['capture']);
    expect(canUnitCapture(afterCaptureGrant.units[captureRecruit.id]!, afterCaptureGrant.turn)).toBe(true);
    expect(canUnitConstruct(afterCaptureGrant.units[captureRecruit.id]!)).toBe(false);
    useGameStore.setState(afterCaptureGrant);
    useGameStore.getState().captureBuilding(captureRecruit.id, enemyStronghold.id);
    expect(useGameStore.getState().buildings[enemyStronghold.id]?.faction).toBe(Faction.PLAYER);
    expect(useGameStore.getState().units[captureRecruit.id]?.hasCapturedThisTurn).toBe(true);

    const casterForConstruct = makeUnit('construct-caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const constructDonor = makeUnit(
      'construct-donor',
      UnitType.SWORDSMAN,
      { x: 5, y: 5 },
      [UnitTag.BUILDANDCAPTURE],
    );
    constructDonor.hasMovedThisTurn = true;
    constructDonor.hasCapturedThisTurn = true;
    constructDonor.hasDestroyedThisTurn = true;
    const constructState = makeState([casterForConstruct, constructDonor]);
    const constructRecruit = recruitUnitInState(constructState, UnitType.SWORDSMAN);
    constructState.unlockedBuildings = [BuildingType.CHARCOAL_KILN];
    constructState.grid[constructRecruit.position.y][constructRecruit.position.x].terrainType = TileType.FOREST;
    delete constructState.buildings[`recruitment-building-${UnitType.SWORDSMAN}-6-5`];
    constructState.grid[constructRecruit.position.y][constructRecruit.position.x].buildingId = null;
    expect(getRemainingActions(constructState, constructDonor)).toMatchObject({
      move: false,
      attack: false,
      capture: false,
      construct: true,
      trade: false,
    });

    const afterConstructGrant = cast(constructState, constructDonor);
    expect(afterConstructGrant.units[constructRecruit.id]?.recruitmentActionGrants?.actions)
      .toEqual(['construct']);
    expect(canUnitConstruct(afterConstructGrant.units[constructRecruit.id]!)).toBe(true);
    expect(canUnitCapture(afterConstructGrant.units[constructRecruit.id]!, afterConstructGrant.turn)).toBe(false);
    useGameStore.setState(afterConstructGrant);
    const resourcesBeforeConstruct = { ...afterConstructGrant.resources };
    useGameStore.getState().constructBuilding(
      constructRecruit.id,
      constructRecruit.position,
      BuildingType.CHARCOAL_KILN,
    );
    const afterConstruct = useGameStore.getState();
    expect(afterConstruct.grid[constructRecruit.position.y][constructRecruit.position.x]?.buildingId).toBeTruthy();
    expect(afterConstruct.units[constructRecruit.id]?.hasConstructedThisTurn).toBe(true);
    expect(afterConstruct.resources.wood).toBeLessThan(resourcesBeforeConstruct.wood);
  });

  it('does not allow a newly recruited unit with an empty grant list to be sacrificed', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const state = makeState([caster]);
    const recruited = recruitUnitInState(state, UnitType.SWORDSMAN);
    expect(recruited.recruitmentActionGrants).toEqual({ turn: state.turn, actions: [] });
    expect(getRemainingActions(state, recruited)).toEqual({
      move: false,
      attack: false,
      capture: false,
      construct: false,
      cast: false,
      trade: false,
    });
    expect(getValidSpellTargets(state, caster.id, SpellId.BLOOD_RUSH))
      .not.toContainEqual(recruited.position);
    const after = produce(state, (draft) => {
      expect(castSpell(draft, caster.id, SpellId.BLOOD_RUSH, recruited.position)).toBe(false);
    });
    expect(after).toEqual(state);
  });

  it('restores only the sacrifice move that remains and affects all own neighboring units', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const sacrifice = makeUnit('sacrifice', UnitType.GUARD, { x: 5, y: 5 });
    sacrifice.hasAttackedThisTurn = true;
    const neighborPositions = [
      { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 },
      { x: 4, y: 5 }, { x: 6, y: 5 },
      { x: 4, y: 6 }, { x: 5, y: 6 }, { x: 6, y: 6 },
    ];
    const neighbors = neighborPositions.slice(1).map((position, index) =>
      makeUnit(`neighbor-${index}`, UnitType.GUARD, position),
    );
    const summoned = makeUnit('summoned', UnitType.EMBER_DEMON, { x: 6, y: 4 }, [UnitTag.SUMMONED]);
    const mech = makeUnit('mech', UnitType.CRYSTAL_KHYRON, { x: 4, y: 6 }, [UnitTag.MECH]);
    const enemy = makeUnit('enemy', UnitType.GUARD, { x: 4, y: 5 }, [], Faction.ENEMY);
    const outside = makeUnit('outside', UnitType.GUARD, { x: 7, y: 5 });
    const state = makeState([caster, sacrifice, ...neighbors, summoned, mech, enemy, outside]);
    caster.hasMovedThisTurn = true;
    for (const unit of [...neighbors, summoned, mech, outside]) {
      unit.hasMovedThisTurn = true;
      unit.hasAttackedThisTurn = true;
      unit.hasCapturedThisTurn = true;
      unit.hasConstructedThisTurn = true;
    }
    enemy.hasMovedThisTurn = true;

    const recipientPositions: Position[] = [];
    const after = cast(state, sacrifice, recipientPositions);

    expect(after.units[sacrifice.id]).toBeUndefined();
    expect(after.gameStats.unitsLost).toBe(state.gameStats.unitsLost + 1);
    expect(after.units[caster.id]).toMatchObject({
      hasMovedThisTurn: false,
      hasAttackedThisTurn: false,
      hasCapturedThisTurn: false,
      hasConstructedThisTurn: false,
    });
    expect(after.units[neighbors[0].id]).toMatchObject({
      hasMovedThisTurn: false,
      hasAttackedThisTurn: true,
      hasCapturedThisTurn: true,
      hasConstructedThisTurn: true,
    });
    expect(after.units[summoned.id].hasMovedThisTurn).toBe(false);
    expect(after.units[mech.id].hasMovedThisTurn).toBe(false);
    expect(after.units[enemy.id].hasMovedThisTurn).toBe(true);
    expect(after.units[outside.id].hasMovedThisTurn).toBe(true);
    expect(recipientPositions).toHaveLength(7);
  });

  it('rejects the caster, Summoned and Mech units, and sacrifices with no actions', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const summoned = makeUnit('summoned', UnitType.GUARD, { x: 5, y: 4 }, [UnitTag.SUMMONED]);
    const mech = makeUnit('mech', UnitType.GUARD, { x: 5, y: 5 }, [UnitTag.MECH]);
    const spent = makeUnit('spent', UnitType.GUARD, { x: 4, y: 5 });
    spent.hasMovedThisTurn = true;
    spent.hasAttackedThisTurn = true;
    const state = makeState([caster, summoned, mech, spent]);

    expect(getValidSpellTargets(state, caster.id, SpellId.BLOOD_RUSH)).toEqual([]);
    expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, caster.position)?.key)
      .toBe('reason.spell.bloodRushSelf');
    expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, summoned.position)?.key)
      .toBe('reason.spell.bloodRushSummoned');
    expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, mech.position)?.key)
      .toBe('reason.spell.bloodRushMech');
    expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, spent.position)?.key)
      .toBe('reason.spell.bloodRushNoAction');
  });

  it('accepts an unspent trader away from a Market and rejects one whose trade is spent', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const state = makeState([caster, donor]);
    expect(getValidSpellTargets(state, caster.id, SpellId.BLOOD_RUSH)).toContainEqual(donor.position);
    expect(explainInvalidSpellTarget(state, caster.id, SpellId.BLOOD_RUSH, donor.position)).toBeNull();

    donor.hasTradedThisTurn = true;
    expect(getRemainingActions(state, donor).trade).toBe(false);
    expect(getValidSpellTargets(state, caster.id, SpellId.BLOOD_RUSH)).toContainEqual(donor.position);
    const recipient = makeUnit('traded-recipient', UnitType.GUARD, { x: 4, y: 5 });
    recipient.hasTradedThisTurn = true;
    state.units[recipient.id] = recipient;
    state.grid[recipient.position.y][recipient.position.x].unitId = recipient.id;
    const afterSpentDonor = cast(state, donor);
    expect(afterSpentDonor.units[recipient.id]?.hasTradedThisTurn).toBe(true);
  });

  it('restores only trade for an already-traded Mage, who can trade again and is cast-locked after success', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const recipient = makeUnit('recipient-mage', UnitType.CRYSTAL_MAGE, { x: 6, y: 5 });
    recipient.hasTradedThisTurn = true;
    const state = makeState([caster, donor, recipient]);
    state.unlockedSpells = [SpellId.BLOOD_RUSH, SpellId.FROSTCRAFT];
    state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST * 3;
    const market = addMarketForUnit(state, recipient);
    const after = cast(state, donor);

    const restoredMage = after.units[recipient.id]!;
    expect(restoredMage.hasTradedThisTurn).toBe(false);
    expect(canUnitTrade(restoredMage, after.turn)).toBe(true);
    expect(restoredMage.hasMovedThisTurn).toBe(false);
    expect(restoredMage.hasAttackedThisTurn).toBe(false);

    useGameStore.setState(after);
    useGameStore.getState().openMarket(recipient.id, market.id);
    useGameStore.getState().buyMarketOffer(market.id, 0);
    const tradedState = useGameStore.getState();
    expect(tradedState.units[recipient.id]?.hasTradedThisTurn).toBe(true);
    expect(canUnitCast(tradedState.units[recipient.id]!, tradedState)).toBe(false);
  });

  it('lets a restored Mage cast on a separate fixture without changing other action state', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const recipient = makeUnit('recipient-mage', UnitType.CRYSTAL_MAGE, { x: 6, y: 5 });
    recipient.hasTradedThisTurn = true;
    const state = makeState([caster, donor, recipient]);
    state.unlockedSpells = [SpellId.BLOOD_RUSH, SpellId.FROSTCRAFT];
    state.arcaneCrystals = MAGE.SPELL_CAST_CRYSTAL_COST * 3;
    const waterPosition = { x: 6, y: 4 };
    state.grid[waterPosition.y][waterPosition.x].terrainType = TileType.WATER;
    const after = cast(state, donor);

    const restoredMage = after.units[recipient.id]!;
    expect(restoredMage.hasTradedThisTurn).toBe(false);
    expect(restoredMage.hasMovedThisTurn).toBe(false);
    expect(restoredMage.hasAttackedThisTurn).toBe(false);
    expect(restoredMage.spellsCastThisTurn).toBe(0);
    expect(canUnitCast(restoredMage, after)).toBe(true);
    expect(getValidSpellTargets(after, restoredMage.id, SpellId.FROSTCRAFT)).toContainEqual(waterPosition);
    const afterFrostcraft = produce(after, (draft) => {
      const mage = draft.units[recipient.id]!;
      expect(castSpell(draft, mage.id, SpellId.FROSTCRAFT, waterPosition)).toBe(true);
      registerSpellCast(mage);
    });
    expect(afterFrostcraft.units[recipient.id]?.spellsCastThisTurn).toBe(1);
    expect(afterFrostcraft.grid[waterPosition.y][waterPosition.x]?.status).toBe(TileStatus.FROZEN);
  });

  it('does not restore trade for ineligible recipients or clear a real trade lock for cast-only transfer', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeUnit('cast-donor', UnitType.NECROMANCER, { x: 5, y: 5 });
    donor.hasMovedThisTurn = true;
    donor.hasAttackedThisTurn = true;
    donor.spellsCastThisTurn = MAGE.SPELLS_PER_TURN - 1;
    const tradedMage = makeUnit('traded-mage', UnitType.CRYSTAL_MAGE, { x: 6, y: 5 });
    tradedMage.hasTradedThisTurn = true;
    tradedMage.spellsCastThisTurn = 0;
    const summoned = makeUnit('summoned-recipient', UnitType.GUARD, { x: 5, y: 4 }, [UnitTag.SUMMONED]);
    const mech = makeUnit('mech-recipient', UnitType.GUARD, { x: 6, y: 4 }, [UnitTag.MECH]);
    summoned.hasTradedThisTurn = true;
    mech.hasTradedThisTurn = true;
    const state = makeState([caster, donor, tradedMage, summoned, mech]);
    const after = cast(state, donor);

    expect(after.units[tradedMage.id]?.hasTradedThisTurn).toBe(true);
    expect(after.units[tradedMage.id]?.spellsCastThisTurn).toBe(0);
    expect(canUnitCast(after.units[tradedMage.id]!, after)).toBe(false);
    expect(after.units[summoned.id]?.hasTradedThisTurn).toBe(true);
    expect(after.units[mech.id]?.hasTradedThisTurn).toBe(true);
  });

  it('keeps trade spent for SUMMONED and MECH recipients and preserves same-turn arrival restrictions', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const arrived = makeUnit('arrived-recipient', UnitType.GUARD, { x: 6, y: 5 });
    arrived.hasTradedThisTurn = true;
    arrived.lastMovedTurn = 1;
    const summoned = makeUnit('summoned-recipient', UnitType.GUARD, { x: 5, y: 4 }, [UnitTag.SUMMONED]);
    summoned.hasTradedThisTurn = true;
    const mech = makeUnit('mech-recipient', UnitType.GUARD, { x: 6, y: 4 }, [UnitTag.MECH]);
    mech.hasTradedThisTurn = true;
    const state = makeState([caster, donor, arrived, summoned, mech]);
    const after = cast(state, donor);

    expect(after.units[arrived.id]?.hasTradedThisTurn).toBe(false);
    expect(after.units[arrived.id]?.lastMovedTurn).toBe(state.turn);
    expect(canUnitTrade(after.units[arrived.id]!, after.turn)).toBe(false);
    expect(after.units[summoned.id]?.hasTradedThisTurn).toBe(true);
    expect(after.units[mech.id]?.hasTradedThisTurn).toBe(true);
  });

  it('does not replenish an exhausted Mage cast budget when trade is restored', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const donor = makeTradeOnlyDonor();
    const recipient = makeUnit('recipient-mage', UnitType.CRYSTAL_MAGE, { x: 6, y: 5 });
    recipient.hasTradedThisTurn = true;
    recipient.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    const state = makeState([caster, donor, recipient]);
    const after = cast(state, donor);

    expect(after.units[recipient.id]?.hasTradedThisTurn).toBe(false);
    expect(after.units[recipient.id]?.spellsCastThisTurn).toBe(MAGE.SPELLS_PER_TURN);
    expect(canUnitCast(after.units[recipient.id]!, after)).toBe(false);
  });

  it('restores Mage casts, including after movement, and lets the caster receive the cast', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const sacrifice = makeUnit('sacrifice', UnitType.NECROMANCER, { x: 5, y: 5 });
    sacrifice.hasMovedThisTurn = true;
    sacrifice.hasAttackedThisTurn = true;
    const movedMage = makeUnit('moved-mage', UnitType.CRYSTAL_MAGE, { x: 6, y: 5 }, [UnitTag.PREP]);
    movedMage.hasMovedThisTurn = true;
    movedMage.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    movedMage.concentrationCharges = 1;
    movedMage.concentrationCastsThisTurn = 1;
    movedMage.tags.push(UnitTag.CONCENTRATED);
    const otherMage = makeUnit('other-mage', UnitType.NECROMANCER, { x: 5, y: 4 });
    otherMage.spellsCastThisTurn = MAGE.SPELLS_PER_TURN;
    const state = makeState([caster, sacrifice, movedMage, otherMage]);
    const after = cast(state, sacrifice);

    expect(after.units[movedMage.id].spellsCastThisTurn).toBe(0);
    expect(after.units[movedMage.id].concentrationCastsThisTurn).toBe(0);
    expect(after.units[movedMage.id].concentrationCharges).toBe(1);
    expect(after.units[movedMage.id].tags).toContain(UnitTag.CONCENTRATED);
    expect(after.units[movedMage.id].bloodRushCastReadyTurn).toBe(state.turn);
    expect(canUnitCast(after.units[movedMage.id], after)).toBe(true);
    expect(after.units[otherMage.id].spellsCastThisTurn).toBe(0);
    expect(after.units[caster.id].spellsCastThisTurn).toBe(0);
  });

  it('leaves a qualifying Gravestone without triggering a Brandmark Demon', () => {
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const sacrifice = makeUnit('sacrifice', UnitType.GUARD, { x: 5, y: 5 }, [
      UnitTag.LEAVES_GRAVESTONE,
    ]);
    const state = makeState([caster, sacrifice]);
    state.grid[5][5].terrainType = TileType.PLAINS;
    const after = cast(state, sacrifice);
    const graveId = after.grid[5][5].buildingId;
    expect(graveId).toBeTruthy();
    expect(after.buildings[graveId!].type).toBe(BuildingType.GRAVESTONE);
    expect(after.buildings[graveId!].gravesUnitType).toBe(sacrifice.type);
    expect(Object.values(after.units).some((unit) => unit.type === UnitType.EMBER_DEMON)).toBe(false);
  });

  it('plays the Ember shockwave and staggered transfer lines with arrival flashes', () => {
    vi.useFakeTimers();
    const caster = makeUnit('caster', UnitType.EMBER_CULTIST, { x: 4, y: 4 });
    const sacrifice = makeUnit('sacrifice', UnitType.GUARD, { x: 5, y: 5 }, [UnitTag.LEAVES_GRAVESTONE]);
    sacrifice.hasAttackedThisTurn = true;
    const first = makeUnit('first', UnitType.GUARD, { x: 5, y: 4 });
    const second = makeUnit('second', UnitType.GUARD, { x: 6, y: 5 });
    const state = makeState([caster, sacrifice, first, second]);
    first.hasMovedThisTurn = true;
    second.hasMovedThisTurn = true;
    useGameStore.setState({
      ...state,
      pendingSpellCast: { mageId: caster.id, spellId: SpellId.BLOOD_RUSH },
    });

    useGameStore.getState().castSpell(sacrifice.position);

    const graveId = useGameStore.getState().grid[5][5].buildingId!;
    expect(useCombatAnimationStore.getState().buildingAnimations.get(graveId)).toBe('GRAVESTONE_RISE');
    expect(useShockwaveStore.getState().shockwaves).toEqual([
      expect.objectContaining({ variant: 'ember' }),
    ]);
    const lines = useCombatAnimationStore.getState().lineVfx
      .filter((line) => line.variant === 'BLOOD_RUSH');
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => line.variant)).toEqual(['BLOOD_RUSH', 'BLOOD_RUSH', 'BLOOD_RUSH']);
    expect(lines.map((line) => line.delayMs)).toEqual([
      0,
      ANIMATION.BLOOD_RUSH_LINE_STAGGER_MS,
      ANIMATION.BLOOD_RUSH_LINE_STAGGER_MS * 2,
    ]);
    expect(lines[0].fromPx).not.toEqual(lines[0].toPx);

    vi.advanceTimersByTime(ANIMATION.BLOOD_RUSH_LINE_MS + ANIMATION.BLOOD_RUSH_LINE_STAGGER_MS);
    expect(useCombatAnimationStore.getState().tileFlashes.get('5,4')).toMatchObject({
      durationMs: ANIMATION.BLOOD_RUSH_RECIPIENT_FLASH_MS,
      variant: 'ember',
    });
    vi.useRealTimers();
  });
});
