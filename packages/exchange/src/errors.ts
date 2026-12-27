export type RejectionCode =
  | 'INVALID_COMMAND'
  | 'INVALID_AMOUNT'
  | 'INVALID_CLIENT_ORDER_ID'
  | 'INVALID_ORDER_TYPE'
  | 'INVALID_SIDE'
  | 'INVALID_PRICE'
  | 'INVALID_QUANTITY'
  | 'NOTIONAL_TOO_LARGE'
  | 'SUPPLY_EXCEEDED'
  | 'CAPACITY_REACHED'
  | 'ACCOUNT_NOT_FOUND'
  | 'DUPLICATE_CLIENT_ORDER_ID'
  | 'INSUFFICIENT_CASH'
  | 'INSUFFICIENT_ASSET'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_OPEN';

/** Rejections are plain data, because replay must reproduce them. */
export interface Rejection {
  readonly code: RejectionCode;
  readonly message: string;
}

export function rejection(code: RejectionCode, message: string): Rejection {
  return { code, message };
}

/** The state can no longer be trusted and must be rebuilt from the log. */
export class InvariantError extends Error {
  override readonly name = 'InvariantError';
}
