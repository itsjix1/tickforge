import { MatchingEngine, type Command, type Side } from '../src/index.ts';

export interface Scenario {
  readonly name: string;
  readonly description: string;
  /** Commands applied before measuring starts. */
  readonly setup: readonly Command[];
  readonly commands: readonly Command[];
}

type Random = () => number;

/** Seeded xorshift32, so that every run measures the same commands. */
function createRandom(seed: number): Random {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

interface Mix {
  readonly name: string;
  readonly description: string;
  readonly setupOrders: number;
  readonly commands: number;
  /** Passive orders rest up to this many ticks away from the mid price. */
  readonly spreadTicks: number;
  /** Cumulative probabilities; the remainder are market orders. */
  readonly passive: number;
  readonly cancel: number;
  readonly ioc: number;
}

function generate(mix: Mix): Scenario {
  const random = createRandom(0x9e3779b9);
  const integer = (max: number) => 1 + Math.floor(random() * max);
  const mid = 500_000;

  // A shadow engine tells the generator which orders are still open, so that
  // cancels nearly always hit.
  const shadow = new MatchingEngine();
  const open: number[] = [];
  const position = new Map<number, number>();
  let nextId = 1;

  const forget = (orderId: number) => {
    const index = position.get(orderId);
    const last = open.pop();
    if (index === undefined || last === undefined) {
      return;
    }
    position.delete(orderId);
    if (last !== orderId) {
      open[index] = last;
      position.set(last, index);
    }
  };

  const apply = (command: Command): Command => {
    for (const event of shadow.submit(command)) {
      if (event.type === 'rested') {
        position.set(event.orderId, open.length);
        open.push(event.orderId);
      } else if (event.type === 'trade' && event.makerRemaining === 0) {
        forget(event.makerOrderId);
      } else if (event.type === 'cancelled' && event.reason === 'requested') {
        forget(event.orderId);
      }
    }
    return command;
  };

  const passive = (): Command => {
    const side: Side = random() < 0.5 ? 'buy' : 'sell';
    const offset = integer(mix.spreadTicks);
    return {
      type: 'limit',
      orderId: nextId++,
      side,
      price: side === 'buy' ? mid - offset : mid + offset,
      quantity: integer(100),
    };
  };

  const next = (): Command => {
    const roll = random();
    if (roll < mix.passive) {
      return passive();
    }
    if (roll < mix.cancel) {
      const orderId = open[Math.floor(random() * open.length)];
      return orderId === undefined ? passive() : { type: 'cancel', orderId };
    }
    const side: Side = random() < 0.5 ? 'buy' : 'sell';
    const quantity = integer(200);
    if (roll < mix.ioc) {
      const price = side === 'buy' ? mid + 10 : mid - 10;
      return { type: 'ioc', orderId: nextId++, side, price, quantity };
    }
    return { type: 'market', orderId: nextId++, side, quantity };
  };

  return {
    name: mix.name,
    description: mix.description,
    setup: Array.from({ length: mix.setupOrders }, () => apply(passive())),
    commands: Array.from({ length: mix.commands }, () => apply(next())),
  };
}

export function createScenarios(): Scenario[] {
  return [
    generate({
      name: 'mixed',
      description: '50% limit, 40% cancel, 5% IOC, 5% market; about 200 price levels',
      setupOrders: 10_000,
      commands: 500_000,
      spreadTicks: 100,
      passive: 0.5,
      cancel: 0.9,
      ioc: 0.95,
    }),
    generate({
      name: 'sparse',
      description: '50% limit, 50% cancel; tens of thousands of one-order price levels',
      setupOrders: 50_000,
      commands: 500_000,
      spreadTicks: 400_000,
      passive: 0.5,
      cancel: 1,
      ioc: 1,
    }),
  ];
}
