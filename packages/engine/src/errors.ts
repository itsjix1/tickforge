export type EngineErrorCode =
  | 'INVALID_COMMAND'
  | 'INVALID_ORDER_ID'
  | 'ORDER_ID_NOT_INCREASING'
  | 'INVALID_SIDE'
  | 'INVALID_PRICE'
  | 'INVALID_QUANTITY'
  | 'ORDER_NOT_FOUND';

/** Errors are plain data so that rejections can be logged and replayed. */
export interface EngineError {
  readonly code: EngineErrorCode;
  readonly message: string;
}
