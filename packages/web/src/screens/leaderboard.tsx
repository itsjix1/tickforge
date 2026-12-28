import { useEffect, useState } from 'react';
import type { AccountKind, Leaderboard, LeaderboardEntry } from '@tickforge/client';
import { Empty, Loading, Num } from '../components/basics.tsx';
import { DirectionIcon } from '../components/icons.tsx';
import { useText } from '../i18n/language.tsx';
import { formatQuantity, formatReturn } from '../lib/format.ts';
import { useSession } from '../market/context.ts';

const REFRESH_MS = 5_000;

function useLeaderboard() {
  const session = useSession();
  const [data, setData] = useState<Leaderboard | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  useEffect(() => {
    let isOpen = true;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      try {
        const next = await session.http.leaderboard();
        if (isOpen) {
          setData(next);
          setHasFailed(false);
        }
      } catch (error) {
        if (isOpen && !session.handleUnauthorized(error)) {
          setHasFailed(true);
        }
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      isOpen = false;
      clearInterval(timer);
    };
  }, [session]);
  return { data, hasFailed };
}

function Return({ bps }: { readonly bps: number }) {
  return (
    <span className={bps > 0 ? 'side side-buy' : bps < 0 ? 'side side-sell' : 'side'}>
      {bps !== 0 && <DirectionIcon isUp={bps > 0} />}
      <Num>{formatReturn(bps)}</Num>
    </span>
  );
}

function Ranking({
  kind,
  entries,
  own,
}: {
  readonly kind: AccountKind;
  readonly entries: readonly LeaderboardEntry[];
  readonly own: string | null;
}) {
  const text = useText().leaderboard;
  const isBots = kind === 'bot';
  const heading = isBots ? text.bots : text.people;
  return (
    <section className="card ranking-card" aria-labelledby={`${kind}-heading`}>
      <h2 id={`${kind}-heading`}>{heading}</h2>
      {isBots && <p className="hint">{text.botsNote}</p>}
      {entries.length === 0 ? (
        <Empty>{isBots ? text.emptyBots : text.emptyPeople}</Empty>
      ) : (
        <table className="ranking">
          <thead>
            <tr>
              <th scope="col">{text.rank}</th>
              <th scope="col">{text.name}</th>
              <th scope="col">{text.result}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(({ rank, name, returnBps }) => (
              <tr key={name} className={name === own ? 'ranking-own' : undefined}>
                <td>
                  <Num>{formatQuantity(rank)}</Num>
                </td>
                <td>
                  <bdi>{name}</bdi>
                  {isBots && <span className="tag">{text.bot}</span>}
                  {name === own && <span className="tag tag-own">{text.you}</span>}
                </td>
                <td>
                  <Return bps={returnBps} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function LeaderboardScreen() {
  const text = useText().leaderboard;
  const { data, hasFailed } = useLeaderboard();
  const own = data?.you ?? null;
  return (
    <div className="page">
      <h1>{text.heading}</h1>
      <p className="lead">{text.intro}</p>
      {hasFailed && (
        <p className="banner" role="status">
          {text.failed}
        </p>
      )}
      {data === null ? (
        !hasFailed && <Loading>{text.loading}</Loading>
      ) : (
        <>
          {own !== null && (
            <p className="own-rank">
              {text.yourRank}: <Num>{formatQuantity(own.rank)}</Num>
              <Return bps={own.returnBps} />
            </p>
          )}
          <div className="rankings">
            <Ranking kind="person" entries={data.people} own={own?.name ?? null} />
            <Ranking kind="bot" entries={data.bots} own={own?.name ?? null} />
          </div>
        </>
      )}
    </div>
  );
}
