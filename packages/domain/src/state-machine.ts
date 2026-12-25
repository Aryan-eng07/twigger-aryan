import { DomainError, type OrderStatus } from "@twiggy/contracts";

const NEXT_STAGE_MAP: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "PREPARING",
  PREPARING: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

const STAGE_MESSAGES: Record<OrderStatus, string> = {
  PLACED: "Order placed successfully.",
  ACCEPTED: "Restaurant has accepted your order.",
  PREPARING: "Kitchen is preparing your dishes.",
  OUT_FOR_DELIVERY: "Delivery partner is on the way.",
  DELIVERED: "Order delivered. Enjoy your meal!",
  CANCELLED: "Order has been cancelled.",
};

export function getNextOrderStatus(current: OrderStatus): OrderStatus | null {
  return NEXT_STAGE_MAP[current] ?? null;
}

export function getOrderStatusMessage(status: OrderStatus): string {
  return STAGE_MESSAGES[status];
}

export function assertCanCancelOrder(status: OrderStatus): void {
  if (status === "PLACED" || status === "ACCEPTED") {
    return;
  }
  if (status === "PREPARING") {
    throw new DomainError(
      "INVALID_STATE_TRANSITION",
      "Order is already being prepared and cannot be cancelled automatically.",
      409,
      { status }
    );
  }
  throw new DomainError(
    "INVALID_STATE_TRANSITION",
    `Order in status '${status}' cannot be cancelled.`,
    409,
    { status }
  );
}
