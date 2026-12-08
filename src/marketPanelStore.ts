/**
 * Zustand store for the Market trade panel.
 *
 * The panel opens when a player unit triggers the Trade action on a Market
 * building. It stays open until the player explicitly closes it.
 *
 * Opening and closing the panel is free — it does NOT set hasTradedThisTurn.
 * A completed purchase or restock ends the unit's turn (handled in gameStore.ts).
 *
 * `pendingSpecialistSlot` is non-null when the player has tapped a specialist
 * offer and storage is full: the sub-view lists owned specialists to swap out.
 * Cancelling resets it to null without charging crystals.
 */

import { create } from 'zustand';

interface MarketPanelState {
  open: boolean;
  marketId: string | null;
  unitId: string | null;
  /** Non-null when the player has initiated a specialist swap (storage full). */
  pendingSpecialistSlot: number | null;
  restockCount: number;
}

interface MarketPanelActions {
  openPanel: (marketId: string, unitId: string) => void;
  closePanel: () => void;
  beginSpecialistSwap: (slotIndex: number) => void;
  cancelSpecialistSwap: () => void;
  markRestocked: () => void;
}

export const useMarketPanelStore = create<MarketPanelState & MarketPanelActions>((set) => ({
  open: false,
  marketId: null,
  unitId: null,
  pendingSpecialistSlot: null,
  restockCount: 0,

  openPanel: (marketId, unitId) =>
    set({ open: true, marketId, unitId, pendingSpecialistSlot: null, restockCount: 0 }),

  closePanel: () =>
    set({ open: false, marketId: null, unitId: null, pendingSpecialistSlot: null, restockCount: 0 }),

  markRestocked: () => set((state) => ({ restockCount: state.restockCount + 1 })),

  beginSpecialistSwap: (slotIndex) =>
    set({ pendingSpecialistSlot: slotIndex }),

  cancelSpecialistSwap: () =>
    set({ pendingSpecialistSlot: null }),
}));
