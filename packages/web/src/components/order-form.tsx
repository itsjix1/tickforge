import { useId, useRef, useState, type ReactNode, type RefObject, type SubmitEvent } from 'react';
import type { OrderResult } from '@tickforge/client';
import { useText } from '../i18n/language.tsx';
import type { Messages } from '../i18n/en.ts';
import { formatQuantity, formatTicks } from '../lib/format.ts';
import {
  checkTicket,
  largestQuantity,
  shareOf,
  type Ticket,
  type TicketCheck,
} from '../lib/order-ticket.ts';
import { useSlice } from '../lib/slice.ts';
import type { Submission } from '../lib/submit-order.ts';
import { useConnection } from '../market/connection.ts';
import { useSession } from '../market/context.ts';
import { Num, Segmented } from './basics.tsx';

const SHARES = [25, 50, 75, 100];
const EMPTY_BOOK = { bids: [], asks: [] };

function averagePrice(total: bigint, quantity: number): bigint {
  return (total + BigInt(quantity) / 2n) / BigInt(quantity);
}

function describeResult(result: OrderResult, text: Messages['order']): string {
  const { side, quantity, price, filledQuantity, fills, status, cancelReason } = result;
  const rest = formatQuantity(quantity - filledQuantity);
  const isOwnOrderNext = cancelReason === 'selfTrade';
  if (filledQuantity === 0) {
    if (isOwnOrderNext) {
      return text.ownOrderNext(rest);
    }
    return status === 'open' && price !== null
      ? text.placed(formatQuantity(quantity), formatTicks(price))
      : text.nothingFilled;
  }
  const total = fills.reduce((sum, f) => sum + BigInt(f.price) * BigInt(f.quantity), 0n);
  const average = formatTicks(averagePrice(total, filledQuantity));
  const done = (side === 'buy' ? text.bought : text.sold)(formatQuantity(filledQuantity), average);
  if (isOwnOrderNext) {
    return `${done}. ${text.ownOrderNext(rest)}`;
  }
  if (status === 'open') {
    return `${done}. ${text.resting(rest)}.`;
  }
  return status === 'cancelled' ? `${done}. ${text.unfilled(rest)}.` : done;
}

function describeRefusal(code: string, refusals: Messages['refusals']): string {
  return Object.hasOwn(refusals, code) ? refusals[code as keyof typeof refusals] : refusals.other;
}

function ResultMessage({ submission }: { readonly submission: Submission }) {
  const text = useText();
  return submission.type === 'accepted' ? (
    <p className="form-result">{describeResult(submission.result, text.order)}</p>
  ) : (
    <p className="form-result form-error">{describeRefusal(submission.code, text.refusals)}</p>
  );
}

function Field({
  label,
  suffix,
  value,
  error,
  inputMode,
  enterKeyHint,
  inputRef,
  onChange,
}: {
  readonly label: string;
  readonly suffix?: ReactNode;
  readonly value: string;
  readonly error: string | null;
  readonly inputMode: 'decimal' | 'numeric';
  readonly enterKeyHint: 'next' | 'send';
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-box">
        <input
          id={id}
          ref={inputRef}
          dir="ltr"
          type="text"
          inputMode={inputMode}
          enterKeyHint={enterKeyHint}
          autoComplete="off"
          maxLength={20}
          value={value}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-error`}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
        {suffix !== undefined && <span className="field-suffix">{suffix}</span>}
      </div>
      {error !== null && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function EstimateLines({ ticket, check }: { readonly ticket: Ticket; readonly check: TicketCheck }) {
  const text = useText().order;
  const { estimate } = check;
  const isMarket = ticket.type === 'market';
  const label =
    ticket.side === 'buy'
      ? isMarket
        ? text.costAbout
        : text.costAtMost
      : isMarket
        ? text.receiveAbout
        : text.receiveAtLeast;
  const isPartial =
    isMarket && check.order !== null && estimate !== null && estimate.fillable < check.order.quantity;
  return (
    <>
      <dl className="estimate">
        <div>
          <dt>{label}</dt>
          <dd className="estimate-total">
            <Num>{estimate === null ? '0.00' : formatTicks(estimate.total)}</Num>
          </dd>
        </div>
        {isMarket && estimate !== null && (
          <div>
            <dt>{text.averagePrice}</dt>
            <dd>
              <Num>{formatTicks(averagePrice(estimate.total, estimate.fillable))}</Num>
            </dd>
          </div>
        )}
      </dl>
      {isPartial && <p className="hint">{text.partial(formatQuantity(estimate.fillable))}</p>}
    </>
  );
}

export function OrderFormCard({
  ticket,
  onChange,
}: {
  readonly ticket: Ticket;
  readonly onChange: (change: Partial<Ticket>) => void;
}) {
  const all = useText();
  const text = all.order;
  const { account: accountSlice, book: bookSlice, desk } = useSession();
  const account = useSlice(accountSlice);
  const book = useSlice(bookSlice) ?? EMPTY_BOOK;
  const { phase, submission } = useSlice(desk.state);
  const [showsMissing, setShowsMissing] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const { side, type } = ticket;
  const isBusy = phase !== 'idle';
  // Otherwise it would be sent much later, at prices that nobody can see now.
  const isOffline = useConnection() === 'offline';

  const check = checkTicket(ticket, account, book);
  const largest = account === null ? null : largestQuantity(ticket, account, book);
  // An empty field is an error only after an attempt to send the order.
  const visible = (error: TicketCheck['priceError'] | TicketCheck['quantityError']) =>
    error === null || (!showsMissing && error.endsWith('Missing')) ? null : all.errors[error];

  const change = (next: Partial<Ticket>) => {
    desk.clearResult();
    onChange(next);
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (account === null || isBusy || isOffline) {
      return;
    }
    // Based on the newest book, which may be ahead of the last frame.
    const latest = checkTicket(ticket, accountSlice.latest, bookSlice.latest ?? EMPTY_BOOK);
    if (latest.order === null) {
      setShowsMissing(true);
      (latest.priceError === null ? quantityRef : priceRef).current?.focus();
      return;
    }
    if (desk.submit(latest.order)) {
      setShowsMissing(false);
      // Prevents sending the same order twice by accident.
      onChange({ quantity: '' });
    }
  };

  return (
    <section className="card order-card" aria-labelledby="order-heading" data-tour="order">
      <h2 id="order-heading">{text.heading}</h2>
      <form onSubmit={submit} noValidate>
        <Segmented
          legend={text.side}
          className="segmented-side"
          value={side}
          disabled={isBusy}
          onChange={(value) => {
            change({ side: value });
          }}
          options={[
            { value: 'buy', label: text.buy, className: 'segment-buy' },
            { value: 'sell', label: text.sell, className: 'segment-sell' },
          ]}
        />
        <Segmented
          legend={text.type}
          value={type}
          disabled={isBusy}
          onChange={(value) => {
            change({ type: value });
          }}
          options={[
            { value: 'limit', label: text.limit },
            { value: 'market', label: text.market },
          ]}
        />
        <p className="hint">{type === 'limit' ? text.limitHint : text.marketHint}</p>

        {type === 'limit' && (
          <Field
            label={text.price}
            value={ticket.price}
            inputMode="decimal"
            enterKeyHint="next"
            inputRef={priceRef}
            error={visible(check.priceError)}
            onChange={(price) => {
              change({ price });
            }}
          />
        )}
        <Field
          label={text.quantity}
          suffix={text.units}
          value={ticket.quantity}
          inputMode="numeric"
          enterKeyHint="send"
          inputRef={quantityRef}
          error={visible(check.quantityError)}
          onChange={(quantity) => {
            change({ quantity });
          }}
        />
        <div className="shares" role="group" aria-label={text.shortcuts}>
          {SHARES.map((percent) => (
            <button
              key={percent}
              type="button"
              disabled={largest === null || largest === 0 || isBusy}
              onClick={() => {
                change({ quantity: String(shareOf(largest ?? 0, percent)) });
              }}
            >
              {percent === 100 ? text.max : <Num>{percent}%</Num>}
            </button>
          ))}
        </div>

        <dl className="estimate">
          <div>
            <dt>{text.available}</dt>
            <dd>
              {account === null ? (
                '\u2013'
              ) : side === 'buy' ? (
                <Num>{formatTicks(account.cash.available)}</Num>
              ) : (
                <>
                  <Num>{formatQuantity(account.asset.available)}</Num> {text.units}
                </>
              )}
            </dd>
          </div>
        </dl>
        <EstimateLines ticket={ticket} check={check} />

        <button
          type="submit"
          className={`button button-${side}`}
          disabled={account === null}
          aria-disabled={isBusy || isOffline}
        >
          {isBusy ? text.sending : side === 'buy' ? text.submitBuy : text.submitSell}
        </button>
        <div role="status" className="form-status">
          {isOffline && !isBusy && <p className="form-result">{text.offline}</p>}
          {phase === 'unknown' && (
            <p className="form-result form-waiting">
              <span className="spinner" aria-hidden="true" />
              {text.unknown}
            </p>
          )}
          {submission !== null && <ResultMessage submission={submission} />}
        </div>
      </form>
    </section>
  );
}
