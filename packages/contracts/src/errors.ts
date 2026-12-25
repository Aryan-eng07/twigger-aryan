export const PolicyErrorCodes = [
  "RESTAURANT_CLOSED",
  "DIET_VIOLATION",
  "ALLERGEN_VIOLATION",
  "CROSS_RESTAURANT_CONFLICT",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CART_VERSION_MISMATCH",
  "CART_EMPTY",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_STATE_TRANSITION",
  "DISH_UNAVAILABLE",
  "GROUP_CART_LOCKED",
  "VALIDATION_ERROR",
] as const;

export type PolicyErrorCode = (typeof PolicyErrorCodes)[number];

export interface ApiErrorPayload {
  error: {
    code: PolicyErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export class DomainError extends Error {
  public readonly code: PolicyErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: PolicyErrorCode,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }

  toPayload(): ApiErrorPayload {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}
