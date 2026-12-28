import { ApiError, NetworkError, type OrderRequest, type OrderResult } from '@tickforge/client';
import { expect, it, vi } from 'vitest';
import { newClientOrderId, submitOrder } from '../src/lib/submit-order.ts';

const order: OrderRequest = {
  clientOrderId: 'web-1',
  type: 'limit',
  side: 'buy',
  price: 5,
  quantity: 1,
};
const result = { orderId: 9 } as OrderResult;
const network = () => new NetworkError('lost');
const refusal = (status: number, code: string) => new ApiError(status, code, code);

/** Answers in the given order and records every order that was sent. */
async function submit(answers: readonly (Error | OrderResult)[], abort = new AbortController()) {
  const sent: OrderRequest[] = [];
  const onUnknown = vi.fn();
  const outcome = submitOrder(
    {
      placeOrder(request) {
        const answer = answers[sent.length] ?? expect.fail('Sent too often');
        sent.push(request);
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
    order,
    { signal: abort.signal, onUnknown, sleep: () => Promise.resolve() },
  );
  return { outcome: await outcome, sent, unknown: onUnknown.mock.calls.length };
}

it('sends an order once if the answer is clear', async () => {
  expect(await submit([result])).toEqual({
    outcome: { type: 'accepted', result },
    sent: [order],
    unknown: 0,
  });
  const refused = await submit([refusal(422, 'INSUFFICIENT_CASH')]);
  expect(refused.outcome).toEqual({ type: 'refused', code: 'INSUFFICIENT_CASH', status: 422 });
  expect(refused.unknown).toBe(0);
});

it('repeats the identical order until its outcome is known', async () => {
  const { outcome, sent, unknown } = await submit([
    network(),
    refusal(503, 'OUTCOME_UNKNOWN'),
    refusal(502, 'UNKNOWN'),
    result,
  ]);
  expect(outcome).toEqual({ type: 'accepted', result });
  expect(sent).toEqual([order, order, order, order]);
  expect(unknown).toBe(3);
});

it('trusts "not executed" only if no earlier attempt is in doubt', async () => {
  expect((await submit([refusal(503, 'UNAVAILABLE')])).outcome).toMatchObject({
    code: 'UNAVAILABLE',
  });
  const { outcome, sent } = await submit([
    network(),
    refusal(503, 'UNAVAILABLE'),
    refusal(503, 'QUEUE_FULL'),
    refusal(422, 'INSUFFICIENT_CASH'),
  ]);
  expect(outcome).toMatchObject({ type: 'refused', code: 'INSUFFICIENT_CASH' });
  expect(sent).toHaveLength(4);
});

it('stops when the page no longer needs the answer', async () => {
  const abort = new AbortController();
  abort.abort();
  await expect(submit([network()], abort)).rejects.toThrow();
});

it('creates IDs that the exchange accepts', () => {
  const ids = Array.from({ length: 1_000 }, newClientOrderId);
  expect(new Set(ids).size).toBe(1_000);
  expect(ids.every((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id))).toBe(true);
});
