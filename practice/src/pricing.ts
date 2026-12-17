// Practice code for Graveyard Shift. Its tests (test/pricing.test.ts) are weak on purpose,
// and issues.json holds the SonarQube issues the crew is asked to fix here.

export interface LineItem {
  readonly price: number;
  readonly quantity: number;
}

/** The sum of price × quantity over all items. */
export function subtotal(items: readonly LineItem[]): number {
  let total: number = 0;
  for (const item of items) {
    total += item.price * item.quantity;
  }
  return total;
}

/** Members get 10 %, or 15 % from 100 on; everyone else gets 5 % from 100 on. */
export function discountRate(total: number, isMember: boolean): number {
  if (isMember) {
    return total >= 100 ? 0.15 : 0.1;
  } else {
    if (total >= 100) {
      return 0.05;
    } else {
      return 0;
    }
  }
}

/** Free from 50 on; otherwise 4.99, or 9.99 for express. */
export function shippingCost(total: number, express: boolean): number {
  return total >= 50 ? 0 : express ? 9.99 : 4.99;
}
