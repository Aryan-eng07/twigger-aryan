import {
  DEFAULT_DELIVERY_FEE_PAISE,
  HIGH_VALUE_THRESHOLD_PAISE,
  TAX_RATE_BPS,
} from "@twiggy/contracts";

export interface PricedLineInput {
  unitPricePaise: number;
  quantity: number;
}

export interface OrderPricingBreakdown {
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  totalInr: number;
  requiresHighValueConfirmation: boolean;
}

export function calculateOrderPricing(items: readonly PricedLineInput[]): OrderPricingBreakdown {
  const subtotalPaise = items.reduce(
    (sum, item) => sum + item.unitPricePaise * item.quantity,
    0
  );
  const deliveryFeePaise = items.length > 0 ? DEFAULT_DELIVERY_FEE_PAISE : 0;
  const taxPaise = Math.round((subtotalPaise * TAX_RATE_BPS) / 10_000);
  const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;

  return {
    subtotalPaise,
    deliveryFeePaise,
    taxPaise,
    totalPaise,
    totalInr: Number((totalPaise / 100).toFixed(2)),
    requiresHighValueConfirmation: totalPaise > HIGH_VALUE_THRESHOLD_PAISE,
  };
}

export function paiseToInr(paise: number): number {
  return Number((paise / 100).toFixed(2));
}
