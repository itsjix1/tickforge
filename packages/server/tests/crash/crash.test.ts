import { expect, it } from 'vitest';
import type { ServerOutcome } from '../../src/state.ts';
import {
  call,
  cancelOrder,
  expectSameState,
  openAccount,
  orderIdOf,
  placeOrder,
  type OrderInput,
  type Reply,
  type TestAccount,
} from '../support/client.ts';
import { startServerProcess } from '../support/child.ts';
import { createDatabase, replayLog, type CleanReplay } from '../support/database.ts';

const ROUNDS = 8;
const WORKERS = 32;
const MAX_LOAD_MS = 600;

interface SentOrder {
  readonly account: TestAccount;
  readonly input: OrderInput;
  /** Stays `null` if the server died before it answered. */
  reply: Reply | null;
}

const randomInteger = (min: number, max: number) =>
  min + Math.floor(Math.random() * (max - min + 1));

function pick<T>(items: readonly T[]): T {
  return items[randomInteger(0, items.length - 1)] ?? expect.fail('Nothing to pick from');
}

function randomOrder(clientOrderId: string): OrderInput {
  const side = pick(['buy', 'sell'] as const);
  const quantity = randomInteger(1, 50);
  return Math.random() < 0.1
    ? { clientOrderId, type: 'market', side, quantity }
    : {
        clientOrderId,
        type: pick(['limit', 'limit', 'limit', 'ioc']),
        side,
        // Sometimes far too expensive, so that refusals are covered as well.
        price: Math.random() < 0.05 ? 1_000_000 : randomInteger(95, 105),
        quantity,
      };
}

/** What the API must have answered for an outcome of the clean replay. */
function expectReplyMatches(reply: Reply, outcome: ServerOutcome | undefined): void {
  if (outcome?.type !== 'orderPlaced') {
    expect.fail(`An acknowledged order is missing: ${JSON.stringify(reply.body)}`);
  }
  const { rejection, ...placement } = outcome.placement;
  if (rejection === null) {
    expect([reply.status, reply.body]).toEqual([201, placement]);
  } else {
    expect([reply.status, reply.body]).toEqual([422, { error: rejection }]);
  }
}

const orderKey = (accountId: number, clientOrderId: string) => `${accountId}/${clientOrderId}`;

function indexOrders({ results }: CleanReplay): Map<string, ServerOutcome> {
  const orders = new Map<string, ServerOutcome>();
  for (const { entry, outcome } of results) {
    if (entry.command.type === 'placeOrder') {
      const key = orderKey(entry.command.accountId, entry.command.clientOrderId);
      expect(orders.has(key), `Order ${key} was executed twice`).toBe(false);
      orders.set(key, outcome);
    }
  }
  return orders;
}

it('loses no acknowledged command and repeats none when killed at random points', async () => {
  const databaseUrl = await createDatabase();
  const accounts: TestAccount[] = [];
  const orders: SentOrder[] = [];
  const acknowledgedCancels: number[] = [];
  let server = await startServerProcess(databaseUrl);
  for (let i = 0; i < 8; i += 1) {
    accounts.push(await openAccount(server.url));
  }

  const load = async (url: string, worker: string) => {
    for (let count = 0; ; count += 1) {
      if (Math.random() < 0.02) {
        accounts.push(await openAccount(url));
      }
      const sent: SentOrder = {
        account: pick(accounts),
        input: randomOrder(`${worker}-${count}`),
        reply: null,
      };
      orders.push(sent);
      sent.reply = await placeOrder(url, sent.account, sent.input);
      if (sent.reply.status === 201 && Math.random() < 0.3) {
        const orderId = orderIdOf(sent.reply);
        if ((await cancelOrder(url, sent.account, orderId)).status === 200) {
          acknowledgedCancels.push(orderId);
        }
      }
    }
  };

  let unanswered = 0;
  for (let round = 1; round <= ROUNDS; round += 1) {
    const { url } = server;
    const firstOfRound = orders.length;
    const workers = Array.from({ length: WORKERS }, (_, index) =>
      // Workers run until the connection breaks.
      expect(load(url, `r${round}w${index}`)).rejects.toThrow('fetch failed'),
    );
    await new Promise((resolve) => setTimeout(resolve, randomInteger(20, MAX_LOAD_MS)));
    await server.kill();
    await Promise.all(workers);

    server = await startServerProcess(databaseUrl);

    const afterCrash = indexOrders(await replayLog(databaseUrl));
    for (const { account, input, reply } of orders) {
      if (reply !== null) {
        const key = orderKey(account.accountId, input.clientOrderId);
        expectReplyMatches(reply, afterCrash.get(key));
      }
    }

    // Retry everything sent in this round, answered or not.
    await Promise.all(
      orders.slice(firstOfRound).map(async (sent) => {
        const { account, input, reply } = sent;
        const retry = await placeOrder(server.url, account, input);
        const survived = afterCrash.has(orderKey(account.accountId, input.clientOrderId));
        expect(retry.headers.has('idempotent-replay')).toBe(survived);
        if (reply === null) {
          unanswered += 1;
          sent.reply = retry;
        } else {
          expect([retry.status, retry.body]).toEqual([reply.status, reply.body]);
        }
      }),
    );
  }

  const replay = await replayLog(databaseUrl);
  const executed = indexOrders(replay);
  expect(executed.size).toBe(orders.length);
  for (const { account, input, reply } of orders) {
    expectReplyMatches(
      reply ?? expect.fail('Every order was answered in the end'),
      executed.get(orderKey(account.accountId, input.clientOrderId)),
    );
  }
  const cancelled = replay.results.flatMap(({ outcome }) =>
    outcome.type === 'orderCancelled' ? [outcome.cancellation.orderId] : [],
  );
  expect(new Set(cancelled).size).toBe(cancelled.length);
  expect(cancelled).toEqual(expect.arrayContaining(acknowledgedCancels));

  await expectSameState(server.url, accounts, replay.state);
  const { accounts: balances, cashSupply, assetSupply } = replay.state.exchange.snapshot();
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  expect(total(balances.flatMap(({ cash }) => [cash.available, cash.reserved]))).toBe(cashSupply);
  expect(total(balances.flatMap(({ asset }) => [asset.available, asset.reserved]))).toBe(
    assetSupply,
  );

  // Otherwise the kills did not interrupt anything and proved nothing.
  expect(unanswered).toBeGreaterThan(0);
  expect((await call(server.url, 'GET', '/health')).status).toBe(200);
  expect(await server.stop()).toBe(0);

  console.info(
    `Crash test: ${ROUNDS} kills, ${orders.length} orders (${unanswered} unanswered at a kill), ` +
      `${accounts.length} accounts, ${acknowledgedCancels.length} acknowledged cancels`,
  );
}, 180_000);
