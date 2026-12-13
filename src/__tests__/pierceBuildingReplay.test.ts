import { describe, expect, it } from 'vitest';
import { useGameStore } from '../gameStore';
import { useAnimationStore } from '../animationStore';
import { UNIT_DEFINITIONS } from '../gameConfig';
import { BuildingType, DestroyBehavior, Faction, GamePhase, TileStatus, UnitType } from '../types';
import { runEnemyTurn } from '../enemySystem';
import type { Building, GameState, Unit } from '../types';

function makeReplayUnit(id: string, type: UnitType, faction: Faction, position: { x: number; y: number }): Unit {
  const definition = UNIT_DEFINITIONS[type];
  return {
    id,
    type,
    faction,
    position,
    stats: {
      maxHp: definition.maxHp,
      currentHp: definition.maxHp,
      attack: definition.attack,
      defense: definition.defense,
      moveRange: definition.moveRange,
      discoverRadius: definition.discoverRadius,
      triggerRange: definition.triggerRange,
      movementActions: definition.movementActions,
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
    xp: 0,
    level: 1,
    pinnedUntilTurn: 0,
    distractionDefPenalty: 0,
    lastMovedTurn: 0,
  };
}

describe('PIERCE building replay', () => {
  it('includes XP from a lethal PIERCE building secondary in the player attack event', () => {
    const attackerId = 'pierce-replay-secondary-xp-attacker';
    const primaryId = 'pierce-replay-secondary-xp-primary';
    const buildingId = 'pierce-replay-secondary-xp-outpost';
    const attackerPosition = { x: 3, y: 5 };
    const primaryPosition = { x: 4, y: 5 };
    const buildingPosition = { x: 5, y: 5 };
    const attacker = makeReplayUnit(attackerId, UnitType.LANCER, Faction.PLAYER, attackerPosition);
    const primary = makeReplayUnit(primaryId, UnitType.LAVA_GRUNT, Faction.ENEMY, primaryPosition);
    const outpost = {
      id: buildingId,
      type: BuildingType.OUTPOST,
      faction: Faction.ENEMY,
      position: buildingPosition,
      hp: 1,
      maxHp: 100,
      specialistSlot: null,
      isDisabledForTurns: 0,
      wasAttackedLastEnemyTurn: false,
      captureProgress: 0,
      isBeingCapturedBy: null,
      discoverRadius: 1,
      turnCapturedByPlayer: null,
      wasEnemyOwnedBeforeCapture: false,
      combatStats: { attack: 0, defense: 0, attackRange: 1 },
      hasAttackedThisTurn: false,
      tags: [],
      consumesUnitOnCapture: false,
      populationCount: 0,
      populationCap: 0,
      populationGrowthCounter: 0,
      strongholdNobles: 0,
      emberSpawnCounter: 0,
      recruitmentQueue: null,
      destroyBehavior: DestroyBehavior.NONE,
      resonanceTurnsRemaining: 0,
      spawnCooldownRemaining: 0,
      lastRecruitmentTurn: 0,
    } as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) => ({
      ...tile,
      unitId: x === attackerPosition.x && y === attackerPosition.y
        ? attackerId
        : x === primaryPosition.x && y === primaryPosition.y
          ? primaryId
          : null,
      buildingId: x === buildingPosition.x && y === buildingPosition.y ? buildingId : null,
      isRevealed: true,
    })));
    useAnimationStore.getState().clear();
    useGameStore.setState({
      phase: GamePhase.PLAYER_TURN,
      units: { [attackerId]: attacker, [primaryId]: primary },
      buildings: { [buildingId]: outpost },
      grid,
    });

    try {
      useGameStore.getState().attackUnit(attackerId, primaryId);

      const attackEvent = useAnimationStore.getState().eventQueue.find(
        (event) => event.type === 'PLAYER_ATTACK' && event.defenderId === primaryId,
      );
      expect(attackEvent?.type === 'PLAYER_ATTACK' ? attackEvent.attackerXpGained : null).toBeGreaterThan(0);
      expect(useAnimationStore.getState().resolvedState?.buildings[buildingId]).toBeUndefined();
    } finally {
      useGameStore.setState(storeBefore);
      useAnimationStore.getState().clear();
    }
  });

  it('records positive primary tower damage and granted XP in the player attack event', () => {
    const attackerId = 'pierce-replay-primary-attacker';
    const towerId = 'pierce-replay-primary-tower';
    const attackerPosition = { x: 3, y: 5 };
    const towerPosition = { x: 4, y: 5 };
    const definition = UNIT_DEFINITIONS[UnitType.LANCER];
    const attacker = {
      id: attackerId,
      type: UnitType.LANCER,
      faction: Faction.PLAYER,
      position: attackerPosition,
      stats: {
        ...definition,
        currentHp: definition.maxHp,
        maxHp: definition.maxHp,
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
      xp: 0,
      level: 1,
      pinnedUntilTurn: 0,
      distractionDefPenalty: 0,
      lastMovedTurn: 0,
    } as Unit;
    const tower = {
      id: towerId,
      type: BuildingType.WATCHTOWER,
      faction: Faction.ENEMY,
      position: towerPosition,
      hp: 1,
      maxHp: 100,
      specialistSlot: null,
      isDisabledForTurns: 0,
      wasAttackedLastEnemyTurn: false,
      captureProgress: 0,
      isBeingCapturedBy: null,
      discoverRadius: 1,
      turnCapturedByPlayer: null,
      wasEnemyOwnedBeforeCapture: false,
      combatStats: { attack: 0, defense: 0, attackRange: 1 },
      hasAttackedThisTurn: false,
      tags: [],
      consumesUnitOnCapture: false,
      populationCount: 0,
      populationCap: 0,
      populationGrowthCounter: 0,
      strongholdNobles: 0,
      emberSpawnCounter: 0,
      recruitmentQueue: null,
      destroyBehavior: DestroyBehavior.NONE,
      resonanceTurnsRemaining: 0,
      spawnCooldownRemaining: 0,
      lastRecruitmentTurn: 0,
    } as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) => ({
      ...tile,
      unitId: x === attackerPosition.x && y === attackerPosition.y ? attackerId : null,
      buildingId: x === towerPosition.x && y === towerPosition.y ? towerId : null,
      isRevealed: true,
    })));
    useAnimationStore.getState().clear();
    useGameStore.setState({
      phase: GamePhase.PLAYER_TURN,
      units: { [attackerId]: attacker },
      buildings: { [towerId]: tower },
      grid,
    });

    try {
      useGameStore.getState().attackBuilding(attackerId, towerId);

      const attackEvent = useAnimationStore.getState().eventQueue.find(
        (event) => event.type === 'UNIT_ATTACK_BUILDING' && event.buildingId === towerId,
      );
      expect(attackEvent?.type === 'UNIT_ATTACK_BUILDING' ? attackEvent.buildingHpLost : 0).toBeGreaterThan(0);
      expect(attackEvent?.type === 'UNIT_ATTACK_BUILDING' ? attackEvent.attackerXpGained : null).toBeGreaterThan(0);
    } finally {
      useGameStore.setState(storeBefore);
      useAnimationStore.getState().clear();
    }
  });

  it('records positive primary tower damage in the enemy attack event', () => {
    const attackerId = 'pierce-replay-enemy-attacker';
    const towerId = 'pierce-replay-enemy-primary-tower';
    const outpostId = 'pierce-replay-enemy-secondary-outpost';
    const attackerPosition = { x: 3, y: 5 };
    const towerPosition = { x: 4, y: 5 };
    const outpostPosition = { x: 5, y: 5 };
    const definition = UNIT_DEFINITIONS[UnitType.LANCER];
    const attacker = {
      id: attackerId,
      type: UnitType.LANCER,
      faction: Faction.ENEMY,
      position: attackerPosition,
      stats: {
        ...definition,
        currentHp: definition.maxHp,
        maxHp: definition.maxHp,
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
      xp: 0,
      level: 1,
      pinnedUntilTurn: 0,
      distractionDefPenalty: 0,
      lastMovedTurn: 0,
    } as Unit;
    const makeBuilding = (
      id: string,
      type: BuildingType,
      faction: Faction,
      position: { x: number; y: number },
      hp: number,
      combatStats: Building['combatStats'],
    ): Building => ({
      id,
      type,
      faction,
      position,
      hp,
      maxHp: 100,
      specialistSlot: null,
      isDisabledForTurns: 0,
      wasAttackedLastEnemyTurn: false,
      captureProgress: 0,
      isBeingCapturedBy: null,
      discoverRadius: 1,
      turnCapturedByPlayer: null,
      wasEnemyOwnedBeforeCapture: false,
      combatStats,
      hasAttackedThisTurn: false,
      tags: [],
      consumesUnitOnCapture: false,
      populationCount: 0,
      populationCap: 0,
      populationGrowthCounter: 0,
      strongholdNobles: 0,
      emberSpawnCounter: 0,
      recruitmentQueue: null,
      destroyBehavior: DestroyBehavior.NONE,
      resonanceTurnsRemaining: 0,
      spawnCooldownRemaining: 0,
      lastRecruitmentTurn: 0,
    });
    const tower = makeBuilding(
      towerId,
      BuildingType.WATCHTOWER,
      Faction.PLAYER,
      towerPosition,
      1,
      { attack: 0, defense: 0, attackRange: 1 },
    );
    const outpost = makeBuilding(
      outpostId,
      BuildingType.OUTPOST,
      Faction.PLAYER,
      outpostPosition,
      1,
      { attack: 0, defense: 0, attackRange: 1 },
    );
    const playerStronghold = makeBuilding(
      'pierce-replay-player-stronghold',
      BuildingType.STRONGHOLD,
      Faction.PLAYER,
      { x: 0, y: 0 },
      100,
      null,
    );
    const enemyStronghold = makeBuilding(
      'pierce-replay-enemy-stronghold',
      BuildingType.STRONGHOLD,
      Faction.ENEMY,
      { x: 8, y: 75 },
      100,
      null,
    );
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) => ({
      ...tile,
      unitId: x === attackerPosition.x && y === attackerPosition.y ? attackerId : null,
      buildingId: x === towerPosition.x && y === towerPosition.y
        ? towerId
        : x === outpostPosition.x && y === outpostPosition.y
          ? outpostId
          : x === 0 && y === 0
            ? playerStronghold.id
            : x === 8 && y === 75
              ? enemyStronghold.id
              : null,
      isRevealed: true,
    })));
    const state = {
      ...useGameStore.getInitialState(),
      phase: GamePhase.ENEMY_TURN,
      units: { [attackerId]: attacker },
      buildings: {
        [towerId]: tower,
        [outpostId]: outpost,
        [playerStronghold.id]: playerStronghold,
        [enemyStronghold.id]: enemyStronghold,
      },
      grid,
    } as GameState;

    const result = runEnemyTurn(state);
    const attackEvent = result.events.find(
      (event) => event.type === 'UNIT_ATTACK_BUILDING' && event.buildingId === towerId,
    );

    expect(attackEvent?.type === 'UNIT_ATTACK_BUILDING' ? attackEvent.buildingHpLost : 0).toBeGreaterThan(0);
    expect(result.finalState.buildings[towerId]?.faction).toBeNull();
    expect(result.finalState.buildings[outpostId]).toBeUndefined();
  });

  it('neutralizes a rear watchtower at the shared impact event', () => {
    const towerId = 'pierce-replay-tower';
    const position = { x: 5, y: 5 };
    const tower = {
      id: towerId,
      type: BuildingType.WATCHTOWER,
      faction: Faction.ENEMY,
      position,
      hp: 1,
      maxHp: 100,
      specialistSlot: 'test',
      hasAttackedThisTurn: true,
      turnCapturedByPlayer: 1,
      wasEnemyOwnedBeforeCapture: true,
    } as unknown as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) =>
      x === position.x && y === position.y
        ? { ...tile, buildingId: towerId }
        : tile,
    ));
    useGameStore.setState({
      buildings: { ...storeBefore.buildings, [towerId]: tower },
      grid,
    });

    try {
      useGameStore.getState().applyEvent({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId: towerId,
        position,
        amount: 1,
        isEnemy: true,
        attackerPosition: { x: 3, y: 5 },
        primaryDefenderPosition: { x: 4, y: 5 },
      }, { silent: true });

      const replayedTower = useGameStore.getState().buildings[towerId];
      expect(replayedTower?.faction).toBeNull();
      expect(replayedTower?.hp).toBe(tower.maxHp);
      expect(replayedTower?.hasAttackedThisTurn).toBe(false);
      expect(replayedTower?.specialistSlot).toBeNull();
      expect(replayedTower?.turnCapturedByPlayer).toBeNull();
      expect(replayedTower?.wasEnemyOwnedBeforeCapture).toBe(false);
    } finally {
      useGameStore.setState({ buildings: storeBefore.buildings, grid: storeBefore.grid });
    }
  });

  it('does not alter a zero-amount VFX-only event even if the building has zero HP', () => {
    const towerId = 'pierce-replay-zero-damage-tower';
    const position = { x: 5, y: 5 };
    const tower = {
      id: towerId,
      type: BuildingType.WATCHTOWER,
      faction: Faction.ENEMY,
      position,
      hp: 0,
      maxHp: 100,
      specialistSlot: 'test',
      hasAttackedThisTurn: true,
      turnCapturedByPlayer: 1,
      wasEnemyOwnedBeforeCapture: true,
    } as unknown as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) =>
      x === position.x && y === position.y
        ? { ...tile, buildingId: towerId }
        : tile,
    ));
    useGameStore.setState({
      buildings: { ...storeBefore.buildings, [towerId]: tower },
      grid,
    });

    try {
      useGameStore.getState().applyEvent({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId: towerId,
        position,
        amount: 0,
        isEnemy: true,
        attackerPosition: { x: 3, y: 5 },
        primaryDefenderPosition: { x: 4, y: 5 },
      }, { silent: true });

      expect(useGameStore.getState().buildings[towerId]).toMatchObject({
        hp: 0,
        faction: Faction.ENEMY,
        hasAttackedThisTurn: true,
      });
    } finally {
      useGameStore.setState({ buildings: storeBefore.buildings, grid: storeBefore.grid });
    }
  });

  it('clears a RESOURCE building tile like normal lethal building replay', () => {
    const buildingId = 'pierce-replay-resource-outpost';
    const position = { x: 5, y: 5 };
    const outpost = {
      id: buildingId,
      type: BuildingType.OUTPOST,
      faction: Faction.ENEMY,
      position,
      hp: 1,
      maxHp: 100,
      destroyBehavior: DestroyBehavior.RESOURCE,
    } as unknown as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) =>
      x === position.x && y === position.y
        ? { ...tile, buildingId, status: TileStatus.CORRUPTED }
        : tile,
    ));
    useGameStore.setState({
      buildings: { ...storeBefore.buildings, [buildingId]: outpost },
      grid,
    });

    try {
      useGameStore.getState().applyEvent({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId,
        position,
        amount: 1,
        isEnemy: true,
        attackerPosition: { x: 3, y: 5 },
        primaryDefenderPosition: { x: 4, y: 5 },
      }, { silent: true });

      expect(useGameStore.getState().buildings[buildingId]).toBeUndefined();
      expect(useGameStore.getState().grid[position.y][position.x]).toMatchObject({
        buildingId: null,
        status: null,
      });
    } finally {
      useGameStore.setState({ buildings: storeBefore.buildings, grid: storeBefore.grid });
    }
  });

  it('removes a player outpost when a hostile PIERCE impact is replayed', () => {
    const buildingId = 'pierce-replay-player-outpost';
    const position = { x: 5, y: 5 };
    const outpost = {
      id: buildingId,
      type: BuildingType.OUTPOST,
      faction: Faction.PLAYER,
      position,
      hp: 1,
      maxHp: 100,
      destroyBehavior: DestroyBehavior.NONE,
    } as unknown as Building;
    const storeBefore = useGameStore.getState();
    const grid = storeBefore.grid.map((row, y) => row.map((tile, x) =>
      x === position.x && y === position.y
        ? { ...tile, buildingId }
        : tile,
    ));
    useGameStore.setState({
      buildings: { ...storeBefore.buildings, [buildingId]: outpost },
      grid,
    });

    try {
      useGameStore.getState().applyEvent({
        type: 'PIERCE_DAMAGE',
        unitId: null,
        buildingId,
        position,
        amount: 1,
        isEnemy: false,
        attackerPosition: { x: 3, y: 5 },
        primaryDefenderPosition: { x: 4, y: 5 },
      }, { silent: true });

      expect(useGameStore.getState().buildings[buildingId]).toBeUndefined();
      expect(useGameStore.getState().grid[position.y][position.x].buildingId).toBeNull();
    } finally {
      useGameStore.setState({ buildings: storeBefore.buildings, grid: storeBefore.grid });
    }
  });
});
