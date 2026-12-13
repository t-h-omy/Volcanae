import type { GameplayResourceTransaction } from './aiTrace';

export type GameplayResourceTransactionInput = Omit<
  GameplayResourceTransaction,
  'id' | 'phase' | 'actionId'
>;

let activeTransactions: GameplayResourceTransactionInput[] | null = null;

export function withGameplayResourceCapture<T>(callback: () => T): {
  result: T;
  transactions: GameplayResourceTransactionInput[];
} {
  if (activeTransactions) {
    return { result: callback(), transactions: [] };
  }

  const transactions: GameplayResourceTransactionInput[] = [];
  activeTransactions = transactions;
  try {
    return { result: callback(), transactions };
  } finally {
    activeTransactions = null;
  }
}

export function recordGameplayResourceTransaction(
  transaction: GameplayResourceTransactionInput,
): void {
  activeTransactions?.push(transaction);
}
