import { describe, expect, it } from 'vitest';
import { resolveLayerFx, resolveUnitBackgroundEffect, resolveUnitPresentationPosition } from '../unitPresentation';

describe('resolveUnitPresentationPosition', () => {
  it('copies the live position and falls back when the unit is missing', () => {
    const position = { x: 2, y: 3 };
    const fallback = { x: 1, y: 1 };
    const units = { unit: { position } };
    expect(resolveUnitPresentationPosition(units, 'unit', fallback)).toEqual(position);
    expect(resolveUnitPresentationPosition(units, 'unit', fallback)).not.toBe(position);
    expect(resolveUnitPresentationPosition(units, 'missing', fallback)).toBe(fallback);
  });
});

describe('resolveLayerFx', () => {
  it('reports a pool rise as recharge', () => {
    expect(resolveLayerFx(0, 50)).toBe('recharge');
  });

  it('reports a drop above zero as absorb', () => {
    expect(resolveLayerFx(50, 40)).toBe('absorb');
  });

  it('reports a drop to zero as break', () => {
    expect(resolveLayerFx(10, 0)).toBe('break');
  });

  it('reports unchanged pools as null', () => {
    expect(resolveLayerFx(20, 20)).toBeNull();
  });

  it('reports an undefined to positive pool change as recharge', () => {
    expect(resolveLayerFx(undefined, 20)).toBe('recharge');
  });
});

describe('resolveUnitBackgroundEffect', () => {
  it('returns null for no active effects', () => {
    expect(resolveUnitBackgroundEffect([])).toBeNull();
  });

  it('returns a single active effect', () => {
    expect(resolveUnitBackgroundEffect(['MAGE_AURA'])).toBe('MAGE_AURA');
  });

  it('ignores unknown ids', () => {
    expect(resolveUnitBackgroundEffect(['UNKNOWN_EFFECT'])).toBeNull();
  });

  it('uses priority order when multiple ids are active', () => {
    expect(resolveUnitBackgroundEffect(['UNKNOWN_EFFECT', 'MAGE_AURA'])).toBe('MAGE_AURA');
  });
});
