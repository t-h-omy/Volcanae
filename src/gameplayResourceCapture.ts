import type { GameplayResourceTransaction } from './aiTrace';
import type { GameEvent } from './gameEvents';

export type GameplayResourceTransactionInput = Omit<
  GameplayResourceTransaction,
  'id' | 'phase' | 'actionId'
>;

export type GameplayResourceCaptureEvent = Extract<
  GameEvent,
  { type: 'GAMEPLAY_RESOURCE_TRANSACTION' }
>;

export function recordGameplayResourceTransaction(
  transaction: GameplayResourceTransactionInput,
  transactions?: GameplayResourceTransactionInput[],
  events?: GameEvent[],
): void {
  if (transactions) {
    transactions.push(transaction);
  } else if (events) {
    events.push({ type: 'GAMEPLAY_RESOURCE_TRANSACTION', transaction });
  }
}

export function isGameplayResourceCaptureEvent(
  event: GameEvent,
): event is GameplayResourceCaptureEvent {
  return event.type === 'GAMEPLAY_RESOURCE_TRANSACTION';
}

export function recordCapturedGameplayResourceTransactions(
  events: GameEvent[],
  transactions: GameplayResourceTransactionInput[],
): void {
  for (const event of events) {
    if (isGameplayResourceCaptureEvent(event)) transactions.push(event.transaction);
  }
}

export function stripGameplayResourceCaptureEvents(events: GameEvent[]): GameEvent[] {
  return events.filter((event) => !isGameplayResourceCaptureEvent(event));
}
