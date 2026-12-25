import type { Draft } from 'immer';
import { GHOUL } from './gameConfig';
import type { GameEvent } from './gameEvents';
import type { GameState } from './types';
import { Faction, UnitTag } from './types';
import { isUnitTagSuppressed } from './tileStatusSystem';
import { ANIMATION } from '../config/animation';
import { useCombatAnimationStore } from './combatAnimationStore';
import { useFloaterStore } from './floaterStore';

export function isPlayerGhoul(state: GameState | Draft<GameState>, unitId: string): boolean {
  const unit = state.units[unitId];
  return !!unit && unit.tags.includes(UnitTag.GRAVE_CONSUME)
    && unit.faction === Faction.PLAYER && unit.stats.currentHp > 0;
}

export function applyGhoulKillHeal(
  state: Draft<GameState>,
  killerId: string,
  victimHpBeforeHit: number,
  events?: GameEvent[],
  positionOverride?: { x: number; y: number },
): number {
  const killer = state.units[killerId];
  const position = positionOverride ? { ...positionOverride } : killer ? { ...killer.position } : null;
  if (!killer || !killer.tags.includes(UnitTag.KILL_HEAL)
    || isUnitTagSuppressed(state, killer, UnitTag.KILL_HEAL, position ?? undefined)
    || killer.tags.includes(UnitTag.BRANDMARKED) || killer.stats.currentHp <= 0) return 0;

  const heal = Math.min(
    killer.stats.maxHp - killer.stats.currentHp,
    Math.floor(victimHpBeforeHit * GHOUL.KILL_HEAL_PERCENT / 100),
  );
  if (heal <= 0) return 0;

  killer.stats.currentHp += heal;
  const healPosition = position ?? { ...killer.position };
  if (events) {
    events.push({ type: 'UNIT_HEAL', unitId: killerId, position: healPosition, amount: heal });
  } else {
    useFloaterStore.getState().addFloater({
      value: heal,
      x: healPosition.x,
      y: healPosition.y,
      isEnemy: killer.faction === Faction.ENEMY,
      floaterType: 'heal',
    });
    useCombatAnimationStore.getState().addTileVfx({
      id: crypto.randomUUID(),
      x: healPosition.x,
      y: healPosition.y,
      variant: 'HEAL',
      durationMs: ANIMATION.HEAL_VFX_MS,
    });
  }
  return heal;
}
