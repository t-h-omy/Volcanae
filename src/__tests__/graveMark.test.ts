import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { ANIMATION } from '../../config/animation';
import { ABILITIES, BUILDING_DEFINITIONS, MAGE, UNIT_DEFINITIONS } from '../gameConfig';
import { processInfestedFactionTurn } from '../infestedSystem';
import { generateInitialGameState } from '../mapGenerator';
import { processTileStatusEndOfTurn } from '../tileStatusSystem';
import { castSpell, explainInvalidSpellTarget, getValidSpellTargets } from '../spellSystem';
import { getGravestoneDefensePenalty, resolveAttack, resolveBuildingAttack, tryLeaveGravestone } from '../combatSystem';
import { useGameStore } from '../gameStore';
import { useAnimationStore } from '../animationStore';
import { useCombatAnimationStore } from '../combatAnimationStore';
import { isTileWithinEdgeCircleRange } from '../rangeUtils';
import {
  BuildingType,
  DestroyBehavior,
  Faction,
  GamePhase,
  SpellId,
  TileStatus,
  TileType,
  UnitTag,
  UnitType,
} from '../types';
import type { Building, GameState, Position, Unit } from '../types';

let id = 0;

function makeUnit(type: UnitType, position: Position, faction: Faction, tags: UnitTag[] = []): Unit {
  const definition = UNIT_DEFINITIONS[type];
  return {
    id: `grave-mark-unit-${++id}`,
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
    tags: [...definition.tags, ...tags],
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

function makeBuilding(type: BuildingType, position: Position): Building {
  const definition = BUILDING_DEFINITIONS[type];
  return {
    id: `grave-mark-building-${++id}`,
    type,
    faction: Faction.PLAYER,
    position: { ...position },
    hp: definition.maxHp ?? 100,
    maxHp: definition.maxHp ?? 100,
    specialistSlot: null,
    isDisabledForTurns: 0,
    wasAttackedLastEnemyTurn: false,
    captureProgress: 0,
    isBeingCapturedBy: null,
    discoverRadius: definition.discoverRadius,
    turnCapturedByPlayer: null,
    wasEnemyOwnedBeforeCapture: false,
    combatStats: definition.combatStats ? { ...definition.combatStats } : null,
    hasAttackedThisTurn: false,
    tags: [],
    consumesUnitOnCapture: false,
    populationCount: 0,
    populationCap: 0,
    populationGrowthCounter: 0,
    strongholdNobles: 0,
    emberSpawnCounter: 0,
    recruitmentQueue: null,
    destroyBehavior: definition.destroyBehavior ?? DestroyBehavior.NONE,
    resonanceTurnsRemaining: 0,
    spawnCooldownRemaining: 0,
    lastRecruitmentTurn: 0,
  } as Building;
}

function makeState(units: Unit[], buildings: Building[] = []): GameState {
  const state = generateInitialGameState();
  state.units = Object.fromEntries(units.map((unit) => [unit.id, unit]));
  state.buildings = Object.fromEntries(buildings.map((building) => [building.id, building]));
  for (const row of state.grid) {
    for (const tile of row) {
      tile.isRevealed = true;
      tile.unitId = null;
      tile.buildingId = null;
      tile.isLava = false;
      tile.isRuin = false;
      tile.isStrongholdRuin = false;
      tile.terrainType = TileType.PLAINS;
      tile.status = null;
    }
  }
  for (const unit of units) state.grid[unit.position.y][unit.position.x].unitId = unit.id;
  for (const building of buildings) state.grid[building.position.y][building.position.x].buildingId = building.id;
  state.unlockedSpells = [];
  state.arcaneCrystals = 10;
  return state;
}

function gravestoneAt(state: GameState, position: Position): Building | undefined {
  const buildingId = state.grid[position.y][position.x].buildingId;
  return buildingId ? state.buildings[buildingId] : undefined;
}

function makeMarkedGraveState(position: Position, units: Unit[] = []): {
  state: GameState;
  graveId: string;
} {
  const enemy = makeUnit(
    UnitType.SWORDSMAN,
    position,
    Faction.ENEMY,
    [UnitTag.GRAVE_MARKED],
  );
  const state = makeState([...units, enemy]);
  let graveId: string | null = null;
  const result = produce(state, (draft) => {
    draft.grid[position.y][position.x].unitId = null;
    delete draft.units[enemy.id];
    graveId = tryLeaveGravestone(draft, enemy, position);
  });
  if (!graveId) throw new Error('Expected marked enemy to leave a Gravestone');
  return { state: result, graveId };
}

describe('Grave Mark', () => {
  it('emits wisps to newly marked enemies after casting and back to the mage on death', () => {
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const first = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    const second = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 6 }, Faction.ENEMY);
    const state = makeState([mage, first, second]);
    state.unlockedSpells = [SpellId.GRAVE_MARK];
    state.pendingSpellCast = { mageId: mage.id, spellId: SpellId.GRAVE_MARK };
    useAnimationStore.getState().clear();
    useCombatAnimationStore.setState({ lineVfx: [] });
    useGameStore.setState(state);
    useGameStore.getState().castSpell(first.position);
    const wisps = useCombatAnimationStore.getState().lineVfx.filter((line) => line.variant === 'SOUL_WISP');
    expect(wisps).toHaveLength(2);
    expect(wisps.map((line) => line.delayMs)).toEqual([0, ANIMATION.SOUL_WISP_STAGGER_MS]);
    const live = useGameStore.getState();
    const resolved = produce(live, (draft) => {
      draft.grid[first.position.y][first.position.x].unitId = null;
      delete draft.units[first.id];
      tryLeaveGravestone(draft, live.units[first.id], first.position);
    });
    useAnimationStore.getState().enqueue([], resolved);
    useGameStore.getState().applyEvent({ type: 'UNIT_DEATH', unitId: first.id, position: first.position, faction: Faction.ENEMY });
    const after = useCombatAnimationStore.getState().lineVfx.filter((line) => line.variant === 'SOUL_WISP');
    expect(after).toHaveLength(3);
    expect(after[2].tone).toBe('NECRO');
    useAnimationStore.getState().clear();
  });
  it('marks all revealed unmarked enemies in the area and records the caster', () => {
    const center = { x: 5, y: 5 };
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const near = makeUnit(UnitType.LAVA_GRUNT, center, Faction.ENEMY);
    const second = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 6 }, Faction.ENEMY);
    const hidden = makeUnit(UnitType.LAVA_GRUNT, { x: 6, y: 5 }, Faction.ENEMY);
    const far = makeUnit(UnitType.LAVA_GRUNT, { x: 8, y: 5 }, Faction.ENEMY);
    expect(isTileWithinEdgeCircleRange(center.x, center.y, second.position.x, second.position.y, MAGE.GRAVE_MARK_RADIUS)).toBe(true);
    expect(isTileWithinEdgeCircleRange(center.x, center.y, far.position.x, far.position.y, MAGE.GRAVE_MARK_RADIUS)).toBe(false);
    const state = makeState([mage, near, second, hidden, far]);
    state.grid[hidden.position.y][hidden.position.x].isRevealed = false;
    state.unlockedSpells = [SpellId.GRAVE_MARK];
    expect(getValidSpellTargets(state, mage.id, SpellId.GRAVE_MARK)).toContainEqual(center);
    const result = produce(state, (draft) => {
      expect(castSpell(draft, mage.id, SpellId.GRAVE_MARK, center)).toBe(true);
    });

    for (const enemy of [near, second]) {
      expect(result.units[enemy.id].tags).toContain(UnitTag.GRAVE_MARKED);
      expect(result.units[enemy.id].graveMarkedByUnitId).toBe(mage.id);
    }
    for (const enemy of [hidden, far]) expect(result.units[enemy.id].tags).not.toContain(UnitTag.GRAVE_MARKED);
    expect(getValidSpellTargets(result, mage.id, SpellId.GRAVE_MARK)).not.toContainEqual(center);
    expect(explainInvalidSpellTarget(result, mage.id, SpellId.GRAVE_MARK, center)?.key).toBe('reason.spell.graveMarkAlreadyMarked');
  });

  it('does not mark an underground enemy absent from the tile', () => {
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY);
    enemy.tunnelState = 'UNDERGROUND';
    const state = makeState([mage, enemy]);
    state.grid[enemy.position.y][enemy.position.x].unitId = null;
    expect(getValidSpellTargets(state, mage.id, SpellId.GRAVE_MARK)).not.toContainEqual(enemy.position);
    expect(explainInvalidSpellTarget(state, mage.id, SpellId.GRAVE_MARK, enemy.position)).toBeNull();
    enemy.tags.push(UnitTag.GRAVE_MARKED);
    expect(explainInvalidSpellTarget(state, mage.id, SpellId.GRAVE_MARK, enemy.position)).toBeNull();
  });

  it('emits a death wisp when Explode creates a marked enemy grave', () => {
    const mage = makeUnit(UnitType.EMBER_CULTIST, { x: 3, y: 4 }, Faction.PLAYER);
    const marker = makeUnit(UnitType.NECROMANCER, { x: 3, y: 5 }, Faction.PLAYER);
    const sacrifice = makeUnit(UnitType.SWORDSMAN, { x: 4, y: 4 }, Faction.PLAYER);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 4 }, Faction.ENEMY, [UnitTag.GRAVE_MARKED]);
    enemy.graveMarkedByUnitId = marker.id;
    enemy.stats.currentHp = 1;
    const state = makeState([mage, marker, sacrifice, enemy]);
    state.unlockedSpells = [SpellId.EXPLODE];
    state.pendingSpellCast = { mageId: mage.id, spellId: SpellId.EXPLODE };
    useCombatAnimationStore.setState({ lineVfx: [] });
    useGameStore.setState(state);
    useGameStore.getState().castSpell(sacrifice.position);
    expect(gravestoneAt(useGameStore.getState(), enemy.position)?.type).toBe(BuildingType.GRAVESTONE);
    expect(useCombatAnimationStore.getState().lineVfx.filter((line) => line.variant === 'SOUL_WISP')).toHaveLength(1);
  });

  it('applies the curse only to enemies on player Gravestones', () => {
    const attacker = makeUnit(UnitType.SWORDSMAN, { x: 3, y: 5 }, Faction.PLAYER);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 4, y: 5 }, Faction.ENEMY);
    const grave = makeBuilding(BuildingType.GRAVESTONE, enemy.position);
    const state = makeState([attacker, enemy], [grave]);
    expect(getGravestoneDefensePenalty(state, enemy)).toBe(ABILITIES.GRAVESTONE_CURSE_DEFENSE_PENALTY);
    expect(getGravestoneDefensePenalty(state, { ...enemy, faction: Faction.PLAYER })).toBe(0);
    expect(getGravestoneDefensePenalty({ ...state, buildings: { [grave.id]: { ...grave, faction: Faction.ENEMY } } }, enemy)).toBe(0);
    let cursedDamage = 0;
    produce(state, (draft) => { cursedDamage = resolveAttack(draft, attacker.id, enemy.id, true)!.defenderDamage; });
    let normalDamage = 0;
    produce(state, (draft) => {
      draft.grid[enemy.position.y][enemy.position.x].buildingId = null;
      normalDamage = resolveAttack(draft, attacker.id, enemy.id, true)!.defenderDamage;
    });
    expect(cursedDamage).toBeGreaterThan(normalDamage);
  });

  it.each(['resolved', 'absent', 'fallback'] as const)('replays a %s grave correctly', (mode) => {
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 5 }, Faction.ENEMY, [UnitTag.GRAVE_MARKED]);
    const live = makeState([enemy]);
    const grave = makeBuilding(BuildingType.GRAVESTONE, enemy.position);
    const resolved = makeState([], mode === 'resolved' ? [grave] : []);
    useAnimationStore.getState().clear();
    useGameStore.setState(live);
    if (mode !== 'fallback') useAnimationStore.getState().enqueue([], resolved);
    useGameStore.getState().applyEvent({ type: 'UNIT_DEATH', unitId: enemy.id, position: enemy.position, faction: enemy.faction }, { silent: true });
    const result = gravestoneAt(useGameStore.getState(), enemy.position);
    if (mode === 'absent') expect(result).toBeUndefined();
    else {
      expect(result?.type).toBe(BuildingType.GRAVESTONE);
      if (mode === 'resolved') expect(result?.id).toBe(grave.id);
    }
    useAnimationStore.getState().clear();
  });

  it.each([
    [SpellId.RAISE_SKELETON, UnitType.SKELETON],
    [SpellId.SUMMON_GHOUL, UnitType.GHOUL],
  ])('animates the unit raised by %s', (spell, type) => {
    const position = { x: 5, y: 5 };
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const grave = makeBuilding(BuildingType.GRAVESTONE, position);
    const state = makeState([mage], [grave]);
    state.unlockedSpells = [spell];
    state.pendingSpellCast = { mageId: mage.id, spellId: spell };
    useCombatAnimationStore.setState({ unitAnimations: new Map(), tileVfx: [] });
    useGameStore.setState(state);
    useGameStore.getState().castSpell(position);
    const unit = Object.values(useGameStore.getState().units).find((candidate) => candidate.type === type);
    expect(unit).toBeDefined();
    expect(useCombatAnimationStore.getState().unitAnimations.get(unit!.id)?.type).toBe('RISE');
    expect(useCombatAnimationStore.getState().tileVfx.some((vfx) => vfx.variant === 'GRAVESTONE_CONSUMED')).toBe(true);
  });

  it('animates a Gargoyle raised from a Gravestone', () => {
    const grave = makeBuilding(BuildingType.GRAVESTONE, { x: 5, y: 5 });
    const state = makeState([], [grave]);
    state.globalSpecialistStorage = ['spec_05'];
    useCombatAnimationStore.setState({ unitAnimations: new Map(), tileVfx: [] });
    useGameStore.setState(state);
    useGameStore.getState().raiseGargoyle(grave.id);
    const unit = Object.values(useGameStore.getState().units).find((candidate) => candidate.type === UnitType.GARGOYLE);
    expect(unit).toBeDefined();
    expect(useCombatAnimationStore.getState().unitAnimations.get(unit!.id)?.type).toBe('RISE');
    expect(useCombatAnimationStore.getState().tileVfx.some((vfx) => vfx.variant === 'GRAVESTONE_CONSUMED')).toBe(true);
  });
  it('marks an unmarked enemy in range and rejects a second mark', () => {
    const mage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 4 }, Faction.PLAYER);
    const enemy = makeUnit(UnitType.LAVA_GRUNT, { x: 5, y: 4 }, Faction.ENEMY);
    const state = makeState([mage, enemy]);
    state.unlockedSpells = [SpellId.GRAVE_MARK];

    expect(getValidSpellTargets(state, mage.id, SpellId.GRAVE_MARK)).toContainEqual(enemy.position);
    expect(explainInvalidSpellTarget(state, mage.id, SpellId.GRAVE_MARK, enemy.position)).toBeNull();
    const marked = produce(state, (draft) => {
      expect(castSpell(draft, mage.id, SpellId.GRAVE_MARK, enemy.position)).toBe(true);
    });
    expect(marked.units[enemy.id].tags).toContain(UnitTag.GRAVE_MARKED);
    expect(explainInvalidSpellTarget(marked, mage.id, SpellId.GRAVE_MARK, enemy.position)?.key)
      .toBe('reason.spell.graveMarkAlreadyMarked');
    expect(getValidSpellTargets(marked, mage.id, SpellId.GRAVE_MARK)).not.toContainEqual(enemy.position);
  });

  it('creates a player Gravestone with no buried unit type only for a marked unit', () => {
    const markedEnemy = makeUnit(
      UnitType.LAVA_GRUNT,
      { x: 5, y: 5 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    const player = makeUnit(
      UnitType.SWORDSMAN,
      { x: 3, y: 5 },
      Faction.PLAYER,
      [UnitTag.LEAVES_GRAVESTONE],
    );
    const state = makeState([markedEnemy, player]);
    let markedGraveId: string | null = null;
    let unmarkedGraveId: string | null = null;
    let playerGraveId: string | null = null;
    const result = produce(state, (draft) => {
      draft.grid[5][5].unitId = null;
      draft.grid[5][3].unitId = null;
      markedGraveId = tryLeaveGravestone(draft, markedEnemy, { x: 5, y: 5 });
      unmarkedGraveId = tryLeaveGravestone(draft, { ...markedEnemy, tags: [] }, { x: 6, y: 5 });
      playerGraveId = tryLeaveGravestone(draft, player, { x: 3, y: 5 });
    });

    expect(markedGraveId).not.toBeNull();
    expect(result.buildings[markedGraveId!]).toMatchObject({
      type: BuildingType.GRAVESTONE,
      faction: Faction.PLAYER,
      gravesUnitType: null,
    });
    expect(unmarkedGraveId).toBeNull();
    expect(playerGraveId).not.toBeNull();
    expect(result.buildings[playerGraveId!].gravesUnitType).toBe(UnitType.SWORDSMAN);
  });

  it.each([
    ['forest', (state: GameState, pos: Position) => { state.grid[pos.y][pos.x].terrainType = TileType.FOREST; }],
    ['building', (state: GameState, pos: Position) => { state.grid[pos.y][pos.x].buildingId = 'occupied'; }],
    ['ruin', (state: GameState, pos: Position) => { state.grid[pos.y][pos.x].isRuin = true; }],
    ['lava', (state: GameState, pos: Position) => { state.grid[pos.y][pos.x].isLava = true; }],
  ])('does not create a Gravestone on a %s tile', (_name, setInvalidTile) => {
    const enemy = makeUnit(
      UnitType.LAVA_GRUNT,
      { x: 5, y: 5 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    const state = makeState([enemy]);
    const position = enemy.position;
    setInvalidTile(state, position);
    let graveId: string | null = null;
    produce(state, (draft) => {
      draft.grid[position.y][position.x].unitId = null;
      graveId = tryLeaveGravestone(draft, enemy, position);
    });
    expect(graveId).toBeNull();
  });

  it.each([
    ['melee', UnitType.SWORDSMAN, { x: 3, y: 5 }],
    ['ranged', UnitType.ARCHER, { x: 2, y: 5 }],
  ])('leaves a Gravestone after a %s kill', (_name, attackerType, attackerPosition) => {
    const attacker = makeUnit(attackerType, attackerPosition, Faction.PLAYER);
    const enemy = makeUnit(
      UnitType.LAVA_GRUNT,
      { x: 4, y: 5 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    enemy.stats.currentHp = 1;
    const state = makeState([attacker, enemy]);
    const result = produce(state, (draft) => {
      resolveAttack(draft, attacker.id, enemy.id, true);
    });

    expect(gravestoneAt(result, enemy.position)).toMatchObject({
      type: BuildingType.GRAVESTONE,
      faction: Faction.PLAYER,
      gravesUnitType: null,
    });
    if (_name === 'melee') expect(result.units[attacker.id].position).toEqual(enemy.position);
  });

  it('leaves a Gravestone when a Crystal Tower kills a marked enemy', () => {
    const tower = makeBuilding(BuildingType.CRYSTAL_TOWER, { x: 3, y: 5 });
    const enemy = makeUnit(
      UnitType.SWORDSMAN,
      { x: 4, y: 5 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    enemy.stats.currentHp = 1;
    const state = makeState([enemy], [tower]);
    const result = produce(state, (draft) => {
      resolveBuildingAttack(draft, tower.id, enemy.id, true);
    });
    expect(gravestoneAt(result, enemy.position)?.gravesUnitType).toBeNull();
  });

  it('leaves a Gravestone when a marked enemy dies from Burning or an Infested tick', () => {
    for (const cause of ['burning', 'infested'] as const) {
      const tags = [UnitTag.GRAVE_MARKED, ...(cause === 'infested' ? [UnitTag.INFESTED] : [])];
      const enemy = makeUnit(UnitType.SWORDSMAN, { x: 5, y: 5 }, Faction.ENEMY, tags);
      enemy.stats.currentHp = 1;
      const state = makeState([enemy]);
      if (cause === 'burning') state.grid[5][5].status = TileStatus.BURNING;
      const result = produce(state, (draft) => {
        if (cause === 'burning') processTileStatusEndOfTurn(draft);
        else processInfestedFactionTurn(draft, Faction.ENEMY, []);
      });
      expect(gravestoneAt(result, enemy.position)?.gravesUnitType).toBeNull();
    }
  });

  it('leaves a Gravestone when Crystal Lightning kills a marked enemy', () => {
    const mage = makeUnit(UnitType.CRYSTAL_MAGE, { x: 4, y: 4 }, Faction.PLAYER);
    const enemy = makeUnit(
      UnitType.LAVA_GRUNT,
      { x: 5, y: 5 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    enemy.stats.currentHp = 1;
    const chamber = makeBuilding(BuildingType.CRYSTAL_CHAMBER, { x: 4, y: 5 });
    const state = makeState([mage, enemy], [chamber]);
    state.unlockedSpells = [SpellId.CRYSTAL_LIGHTNING];
    const result = produce(state, (draft) => {
      expect(castSpell(draft, mage.id, SpellId.CRYSTAL_LIGHTNING, chamber.position)).toBe(true);
    });
    expect(gravestoneAt(result, enemy.position)?.gravesUnitType).toBeNull();
  });

  it('leaves Gravestones for marked enemies killed by Explode', () => {
    const mage = makeUnit(UnitType.EMBER_CULTIST, { x: 2, y: 4 }, Faction.PLAYER);
    const sacrifice = makeUnit(UnitType.SWORDSMAN, { x: 4, y: 4 }, Faction.PLAYER);
    const enemy = makeUnit(
      UnitType.LAVA_GRUNT,
      { x: 5, y: 4 },
      Faction.ENEMY,
      [UnitTag.GRAVE_MARKED],
    );
    enemy.stats.currentHp = 1;
    const state = makeState([mage, sacrifice, enemy]);
    state.unlockedSpells = [SpellId.EXPLODE];
    const result = produce(state, (draft) => {
      expect(castSpell(draft, mage.id, SpellId.EXPLODE, sacrifice.position)).toBe(true);
    });
    expect(gravestoneAt(result, enemy.position)?.gravesUnitType).toBeNull();
  });

  it('lets marked-enemy Gravestones raise a Skeleton or summon a Ghoul', () => {
    const position = { x: 5, y: 5 };
    const skeletonMage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const skeletonState = makeMarkedGraveState(position, [skeletonMage]);
    const skeletonReady = produce(skeletonState.state, (draft) => {
      draft.unlockedSpells = [SpellId.RAISE_SKELETON];
    });
    const raised = produce(skeletonReady, (draft) => {
      expect(castSpell(draft, skeletonMage.id, SpellId.RAISE_SKELETON, position)).toBe(true);
    });
    expect(raised.buildings[skeletonState.graveId]).toBeUndefined();
    expect(Object.values(raised.units).some((unit) => unit.type === UnitType.SKELETON)).toBe(true);

    const ghoulMage = makeUnit(UnitType.NECROMANCER, { x: 4, y: 5 }, Faction.PLAYER);
    const ghoulState = makeMarkedGraveState(position, [ghoulMage]);
    const ghoulReady = produce(ghoulState.state, (draft) => {
      draft.unlockedSpells = [SpellId.SUMMON_GHOUL];
    });
    const summoned = produce(ghoulReady, (draft) => {
      expect(castSpell(draft, ghoulMage.id, SpellId.SUMMON_GHOUL, position)).toBe(true);
    });
    expect(summoned.buildings[ghoulState.graveId]).toBeUndefined();
    expect(Object.values(summoned.units).some((unit) => unit.type === UnitType.GHOUL)).toBe(true);

  });

  it('lets a Ghoul consume a marked-enemy Gravestone', () => {
    const position = { x: 5, y: 5 };
    const ghoul = makeUnit(UnitType.GHOUL, position, Faction.PLAYER);
    const { state, graveId } = makeMarkedGraveState(position);
    const occupied = produce(state, (draft) => {
      draft.units[ghoul.id] = ghoul;
      draft.grid[position.y][position.x].unitId = ghoul.id;
      draft.phase = GamePhase.PLAYER_TURN;
    });
    useGameStore.setState(occupied);
    useGameStore.getState().consumeGravestone(ghoul.id);
    expect(useGameStore.getState().buildings[graveId]).toBeUndefined();
    expect(useGameStore.getState().units[ghoul.id]?.level).toBe(2);
  });
});
