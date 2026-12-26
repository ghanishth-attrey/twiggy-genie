/** Codes are part of the public contract: agents branch on them, tests assert them. */
export type ErrorCode =
  | 'ALLERGEN_BLOCKED'
  | 'DIET_BLOCKED'
  | 'RESTAURANT_CLOSED'
  | 'OUT_OF_AREA'
  | 'DIFFERENT_RESTAURANT'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'EMPTY_CART'
  | 'OVER_MAX_TOTAL'
  | 'CART_CHANGED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'HIGH_VALUE_CONFIRMATION_REQUIRED'
  | 'WHICH_ORDER'
  | 'TOO_LATE_TO_CANCEL'
  | 'UNAUTHORIZED'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'AI_BUSY'
  | 'AI_NOT_SET_UP'
  | 'EMAIL_DOWN';

const STATUS: Partial<Record<ErrorCode, number>> = {
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  UNAUTHORIZED: 401,
  RATE_LIMITED: 429,
  AI_BUSY: 503,
  AI_NOT_SET_UP: 503,
  EMAIL_DOWN: 503,
};

/** An expected refusal. The message is written so an agent can repeat it to the user as is. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
  get status() {
    return STATUS[this.code] ?? 409;
  }
  toJSON() {
    return { error: this.code, message: this.message, ...this.details };
  }
}
