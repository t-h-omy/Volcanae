import { Faction } from './types';
import type { RecruitmentAction, Unit } from './types';

const RECRUITMENT_ACTIONS: readonly RecruitmentAction[] = [
  'move',
  'attack',
  'capture',
  'construct',
  'cast',
  'trade',
];

export function isRecruitmentAction(value: unknown): value is RecruitmentAction {
  return typeof value === 'string'
    && RECRUITMENT_ACTIONS.includes(value as RecruitmentAction);
}

export function hasRecruitmentActionLock(unit: Unit): boolean {
  return unit.faction === Faction.PLAYER && unit.recruitmentActionGrants !== undefined;
}

export function isRecruitmentActionAllowed(
  unit: Unit,
  action: RecruitmentAction,
): boolean {
  const lock = unit.recruitmentActionGrants;
  if (!hasRecruitmentActionLock(unit) || !lock) return true;
  return lock.actions.includes(action);
}
