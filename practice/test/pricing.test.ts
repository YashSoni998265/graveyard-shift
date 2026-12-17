// Weak on purpose: no test sits on a boundary (100 for discounts, 50 for shipping),
// so Stryker's `>=` → `>` mutants survive there.
import { describe, expect, it } from 'vitest';
import { discountRate, shippingCost, subtotal } from '../src/pricing.ts';

describe('subtotal', () => {
  it('adds price × quantity', () => {
    expect(subtotal([{ price: 2, quantity: 3 }, { price: 5, quantity: 1 }])).toBe(11);
  });

  it('is 0 for no items', () => {
    expect(subtotal([])).toBe(0);
  });
});

describe('discountRate', () => {
  it('gives members 15 % on big orders and 10 % on small ones', () => {
    expect(discountRate(200, true)).toBe(0.15);
    expect(discountRate(20, true)).toBe(0.1);
  });

  it('gives everyone else 5 % on big orders and nothing on small ones', () => {
    expect(discountRate(200, false)).toBe(0.05);
    expect(discountRate(20, false)).toBe(0);
  });
});

describe('shippingCost', () => {
  it('is free on big orders', () => {
    expect(shippingCost(80, false)).toBe(0);
  });

  it('costs 4.99 on small orders', () => {
    expect(shippingCost(10, false)).toBe(4.99);
  });
});
