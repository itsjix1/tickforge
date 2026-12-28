import type { ReactNode } from 'react';
import { performanceOf, type Balance } from '@tickforge/client';
import { Loading, MovingNumber, Num } from '../components/basics.tsx';
import { DirectionIcon } from '../components/icons.tsx';
import { useText } from '../i18n/language.tsx';
import { formatQuantity, formatReturn, formatSignedTicks, formatTicks } from '../lib/format.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';

function ValueCard() {
  const text = useText().portfolio;
  const session = useSession();
  const account = useSlice(session.account);
  const profile = useSlice(session.profile);
  const price = useSlice(session.referencePrice);
  if (account === null || profile === null) {
    return (
      <section className="value-card">
        <Loading>{text.loading}</Loading>
      </section>
    );
  }
  const performance = performanceOf(account, profile.opening, price);
  return (
    <section className="value-card" aria-labelledby="value-heading">
      <h2 id="value-heading">{text.totalValue}</h2>
      {performance === null ? (
        <p>{text.noPrice}</p>
      ) : (
        <>
          <p className="value-number">
            <MovingNumber value={performance.value} format={formatTicks} />
          </p>
          <p className="value-change">
            <strong>
              {performance.profit !== 0n && (
                <DirectionIcon isUp={performance.profit > 0n} size={12} />
              )}
              {performance.profit === 0n ? (
                text.unchanged
              ) : (
                <>
                  {performance.profit > 0n ? text.profit : text.loss}{' '}
                  <Num>{formatSignedTicks(performance.profit)}</Num>{' '}
                  <Num>({formatReturn(performance.returnBps)})</Num>
                </>
              )}
            </strong>{' '}
            <span>
              {text.since} <Num>{formatTicks(performance.openingValue)}</Num>
            </span>
          </p>
        </>
      )}
      <p className="value-name">
        {text.name}: <bdi>{profile.name}</bdi>
      </p>
    </section>
  );
}

/** Splits an amount into its available and its reserved part. */
function BalanceCard({
  heading,
  balance,
  format,
  children,
}: {
  readonly heading: string;
  readonly balance: Balance;
  readonly format: (amount: bigint) => string;
  readonly children?: ReactNode;
}) {
  const text = useText().portfolio;
  const total = BigInt(balance.available) + BigInt(balance.reserved);
  const share = total === 0n ? 0 : Number((BigInt(balance.reserved) * 1_000n) / total) / 10;
  return (
    <section className="card balance-card">
      <h2>{heading}</h2>
      <p className="balance-total">
        <MovingNumber value={total} format={format} />
      </p>
      {children}
      <div className="balance-bar" aria-hidden="true">
        <span className="balance-available" style={{ flexGrow: total === 0n ? 0 : 100 - share }} />
        {balance.reserved > 0 && (
          <span className="hatched" style={{ flexGrow: share, minWidth: 6 }} />
        )}
      </div>
      <dl className="balance-legend">
        <div>
          <dt>
            <span className="swatch balance-available" aria-hidden="true" />
            {text.available}
          </dt>
          <dd>
            <Num>{format(BigInt(balance.available))}</Num>
          </dd>
        </div>
        <div>
          <dt>
            <span className="swatch hatched" aria-hidden="true" />
            {text.reserved}
          </dt>
          <dd>
            <Num>{format(BigInt(balance.reserved))}</Num>
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function PortfolioScreen() {
  const text = useText().portfolio;
  const session = useSession();
  const account = useSlice(session.account);
  const price = useSlice(session.referencePrice);
  const units =
    account === null ? 0n : BigInt(account.asset.available) + BigInt(account.asset.reserved);
  return (
    <div className="page">
      <h1>{text.heading}</h1>
      <ValueCard />
      {account !== null && (
        <div className="balances">
          <BalanceCard heading={text.cash} balance={account.cash} format={formatTicks} />
          <BalanceCard heading={text.asset} balance={account.asset} format={formatQuantity}>
            {price !== null && (
              <p className="muted">
                {text.assetValue} <Num>{formatTicks(units * BigInt(price))}</Num>
              </p>
            )}
          </BalanceCard>
        </div>
      )}
      <p className="note">{text.reservedNote}</p>
      <p className="note">{text.method}</p>
    </div>
  );
}
