import {
  cancelOrder,
  orderIdOf,
  placeOrder,
  type OrderInput,
  type TestAccount,
} from './client.ts';

/** Sends random orders and cancels that keep a book of about 40 levels moving. */
export async function sendTraffic(
  url: string,
  accounts: readonly TestAccount[],
  commands: number,
  prefix: string,
): Promise<void> {
  let next = 0;
  const worker = async (account: TestAccount) => {
    const open: number[] = [];
    for (let index = next++; index < commands; index = next++) {
      const orderId = Math.random() < 0.3 ? open.shift() : undefined;
      if (orderId !== undefined) {
        await cancelOrder(url, account, orderId);
        continue;
      }
      const side = Math.random() < 0.5 ? 'buy' : 'sell';
      const offset = Math.floor(Math.random() * 25) - 5;
      const order: OrderInput = {
        clientOrderId: `${prefix}-${index}`,
        type: Math.random() < 0.15 ? 'ioc' : 'limit',
        side,
        price: side === 'buy' ? 100 - offset : 100 + offset,
        quantity: 1 + Math.floor(Math.random() * 20),
      };
      const reply = await placeOrder(url, account, order);
      if (reply.status === 201 && (reply.body as { status: string }).status === 'open') {
        open.push(orderIdOf(reply));
      }
    }
  };
  // Several workers per account, so that batches contain more than one command.
  await Promise.all([...accounts, ...accounts, ...accounts, ...accounts].map(worker));
}
