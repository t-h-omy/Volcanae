/**
 * Zustand store for damage floaters – purely visual, not part of GameState.
 */

import { create } from 'zustand';
import { UI } from '../config/ui';

// ============================================================================
// TYPES
// ============================================================================

export interface DamageFloater {
  id: string;
  value: number;
  /** Optional text label — shown instead of `value` when set */
  label?: string;
  x: number;
  y: number;
  /** true = enemy took damage (orange), false = player took damage (red) */
  isEnemy: boolean;
  /** Visual type that controls colour and style; defaults to 'damage' */
  floaterType?: 'damage' | 'heal' | 'levelup' | 'xp' | 'revive' | 'emberlevel';
  durationMs?: number;
}

interface FloaterState {
  floaters: DamageFloater[];
}

interface FloaterActions {
  addFloater: (floater: Omit<DamageFloater, 'id'> & { id?: string }) => void;
  removeFloater: (id: string) => void;
}

type FloaterStore = FloaterState & FloaterActions;

// ============================================================================
// STORE
// ============================================================================

export const useFloaterStore = create<FloaterStore>((set) => ({
  floaters: [],

  addFloater: (floater) => {
    const id = floater.id ?? crypto.randomUUID();
    set((state) => ({ floaters: [...state.floaters, { ...floater, id }] }));
    setTimeout(() => {
      useFloaterStore.getState().removeFloater(id);
    }, floater.durationMs ?? UI.DAMAGE_FLOAT_DURATION_MS);
  },

  removeFloater: (id) => {
    set((state) => ({ floaters: state.floaters.filter((f) => f.id !== id) }));
  },
}));
