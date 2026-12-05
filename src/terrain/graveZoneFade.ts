import { ANIMATION } from '../../config/animation';
import { MAP } from '../../config/map';
import type { GraveZoneCell, Tile } from '../types';
import { GraveZone } from '../types';
import { edgeCircleDistance } from '../rangeUtils';

interface ChannelTransition {
  from: number;
  to: number;
  startsAt: number;
  durationMs: number;
}

export interface GraveZoneFadeState {
  initialized: boolean;
  zones: Array<GraveZoneCell['zone'] | null>;
  revealed: Uint8Array;
  values: Float32Array;
  transitions: Array<[ChannelTransition | null, ChannelTransition | null]>;
}

export interface GraveZoneFadeFrame {
  state: GraveZoneFadeState;
  data: Uint8Array;
  fading: boolean;
}

export function createGraveZoneFadeState(): GraveZoneFadeState {
  const tileCount = MAP.GRID_WIDTH * MAP.GRID_HEIGHT;
  return {
    initialized: false,
    zones: Array.from({ length: tileCount }, () => null),
    revealed: new Uint8Array(tileCount),
    values: new Float32Array(tileCount * 2),
    transitions: Array.from({ length: tileCount }, () => [null, null]),
  };
}

function transitionValue(transition: ChannelTransition, nowMs: number): number {
  if (nowMs <= transition.startsAt) return transition.from;
  const progress = Math.min(1, (nowMs - transition.startsAt) / transition.durationMs);
  return transition.from + (transition.to - transition.from) * progress;
}

export function advanceGraveZoneFade(
  previous: GraveZoneFadeState,
  zones: ReadonlyMap<string, GraveZoneCell>,
  grid: Tile[][],
  nowMs: number,
  reducedMotion: boolean,
): GraveZoneFadeFrame {
  const tileCount = MAP.GRID_WIDTH * MAP.GRID_HEIGHT;
  const next = createGraveZoneFadeState();
  next.initialized = true;
  const data = new Uint8Array(tileCount * 4);
  let fading = false;

  for (let y = 0; y < MAP.GRID_HEIGHT; y++) {
    for (let x = 0; x < MAP.GRID_WIDTH; x++) {
      const tileIndex = y * MAP.GRID_WIDTH + x;
      const tile = grid[y]?.[x];
      const revealed = tile?.isRevealed === true;
      const zoneCell = revealed ? zones.get(`${x},${y}`) ?? null : null;
      const zone = zoneCell?.zone ?? null;
      const oldZone = previous.zones[tileIndex] ?? null;
      const wasRevealed = previous.revealed[tileIndex] === 1;
      next.revealed[tileIndex] = revealed ? 1 : 0;
      next.zones[tileIndex] = zone;

      for (let channel = 0; channel < 2; channel++) {
        const offset = tileIndex * 2 + channel;
        const oldTransition = previous.transitions[tileIndex]?.[channel] ?? null;
        const current = previous.initialized
          ? oldTransition ? transitionValue(oldTransition, nowMs) : previous.values[offset]
          : 0;
        const target = revealed && (
          channel === 0 ? zone === GraveZone.EMBER_ROT : zone === GraveZone.GRAVE_BLESSING
        ) ? 1 : 0;

        if (!revealed) {
          next.values[offset] = 0;
          next.transitions[tileIndex][channel] = null;
        } else if (!previous.initialized) {
          next.values[offset] = target;
          next.transitions[tileIndex][channel] = null;
        } else if (zone !== oldZone || !wasRevealed) {
          if (current === target) {
            next.values[offset] = target;
            next.transitions[tileIndex][channel] = null;
          } else {
            const entering = target > current;
            const delay = entering && !reducedMotion && zoneCell
              ? edgeCircleDistance(zoneCell.sourceX, zoneCell.sourceY, x, y)
                * ANIMATION.GRAVE_ZONE_ENTER_STAGGER_MS
              : 0;
            const transition: ChannelTransition = {
              from: current,
              to: target,
              startsAt: nowMs + delay,
              durationMs: entering ? ANIMATION.GRAVE_ZONE_ENTER_MS : ANIMATION.GRAVE_ZONE_LEAVE_MS,
            };
            const value = transitionValue(transition, nowMs);
            next.values[offset] = value;
            next.transitions[tileIndex][channel] = value === target && nowMs >= transition.startsAt
              ? null
              : transition;
            if (next.transitions[tileIndex][channel]) fading = true;
          }
        } else if (oldTransition) {
          const value = transitionValue(oldTransition, nowMs);
          next.values[offset] = value;
          next.transitions[tileIndex][channel] = value === oldTransition.to ? null : oldTransition;
          if (next.transitions[tileIndex][channel]) fading = true;
        } else {
          next.values[offset] = current;
          next.transitions[tileIndex][channel] = null;
        }

        const byteOffset = tileIndex * 4 + channel;
        data[byteOffset] = Math.round(Math.max(0, Math.min(1, next.values[offset])) * 255);
      }

      data[tileIndex * 4 + 3] = 255;
    }
  }

  return { state: next, data, fading };
}
