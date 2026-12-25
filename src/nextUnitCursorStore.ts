import { create } from 'zustand';
import type { Position } from './types';

export interface NextUnitCursor {
  unitId: string;
  position: Position;
}

interface NextUnitCursorState {
  cursor: NextUnitCursor | null;
  setCursor: (cursor: NextUnitCursor) => void;
  reset: () => void;
}

export const useNextUnitCursorStore = create<NextUnitCursorState>((set) => ({
  cursor: null,
  setCursor: (cursor) => set({ cursor }),
  reset: () => set({ cursor: null }),
}));
