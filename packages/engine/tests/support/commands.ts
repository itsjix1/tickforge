import type {
  CancelCommand,
  Command,
  EngineEvent,
  IocCommand,
  LimitCommand,
  MarketCommand,
  Side,
} from '../../src/index.ts';
import { MatchingEngine } from '../../src/index.ts';

export const limit = (
  orderId: number,
  side: Side,
  price: number,
  quantity: number,
): LimitCommand => ({ type: 'limit', orderId, side, price, quantity });

export const ioc = (orderId: number, side: Side, price: number, quantity: number): IocCommand => ({
  type: 'ioc',
  orderId,
  side,
  price,
  quantity,
});

export const market = (orderId: number, side: Side, quantity: number): MarketCommand => ({
  type: 'market',
  orderId,
  side,
  quantity,
});

export const cancel = (orderId: number): CancelCommand => ({ type: 'cancel', orderId });

/** An engine with the given commands already applied. */
export function engineWith(...commands: Command[]): MatchingEngine {
  const engine = new MatchingEngine();
  for (const command of commands) {
    engine.submit(command);
  }
  return engine;
}

/** Compact `price x quantity (maker)` view of the trades in an event list. */
export function trades(events: readonly EngineEvent[]): string[] {
  return events
    .filter((event) => event.type === 'trade')
    .map((event) => `${event.price}x${event.quantity} (${event.makerOrderId})`);
}
