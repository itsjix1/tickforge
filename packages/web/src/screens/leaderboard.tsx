import { useEffect, useState } from 'react';
import type {
  AccountKind,
  FinishedSeason,
  Leaderboard,
  LeaderboardEntry,
  Seasons,
} from '@tickforge/client';
import { Empty, Loading, Num } from '../components/basics.tsx';
import { DirectionIcon } from '../components/icons.tsx';
import { describeEnd, hasSeasons } from '../components/season.tsx';
import { useText } from '../i18n/language.tsx';
import { formatDay, formatMinute, formatQuantity, formatReturn } from '../lib/format.ts';
import { useSlice } from '../lib/slice.ts';
import { useSession } from '../market/context.ts';

const REFRESH_MS = 5_000;

interface Result {
  readonly number: number | null;
  readonly board: Leaderboard | FinishedSeason;
}

/** The current leaderboard, or for the number of a finished season its last one. */
function useLeaderboard(number: number | null) {
  const session = useSession();
  const [result, setResult] = useState<Result | null>(null);
  const [seasons, setSeasons] = useState<Seasons | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  useEffect(() => {
    let isOpen = true;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      try {
        const [board, nextSeasons] = await Promise.all([
          number === null ? session.http.leaderboard() : session.http.finishedSeason(number),
          session.http.seasons(),
        ]);
        if (isOpen) {
          setResult({ number, board });
          setSeasons(nextSeasons);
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
  }, [session, number]);
  return { board: result?.number === number ? result.board : null, seasons, hasFailed };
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

function SeasonChoice({
  seasons: { current, finished },
  chosen,
  onChoose,
}: {
  readonly seasons: Seasons;
  readonly chosen: number | null;
  readonly onChoose: (number: number | null) => void;
}) {
  const text = useText().season;
  const name = (number: number) => text.name(formatQuantity(number));
  return (
    <p className="season-choice">
      <label htmlFor="season">{text.choose}</label>
      <select
        id="season"
        value={chosen ?? ''}
        onChange={({ target }) => {
          onChoose(target.value === '' ? null : Number(target.value));
        }}
      >
        <option value="">{text.current(name(current.number))}</option>
        {finished.map(({ number }) => (
          <option key={number} value={number}>
            {name(number)}
          </option>
        ))}
      </select>
    </p>
  );
}

/** Own place in a finished season, if it is among those that were kept. */
function findOwn({ people, bots }: FinishedSeason, name: string | undefined) {
  return [...people, ...bots].find((entry) => entry.name === name) ?? null;
}

export function LeaderboardScreen() {
  const { leaderboard: text, season: seasonText } = useText();
  const session = useSession();
  const [chosen, setChosen] = useState<number | null>(null);
  const { board, seasons, hasFailed } = useLeaderboard(chosen);
  const withSeasons = hasSeasons(useSlice(session.season));
  const ownName = useSlice(session.profile)?.name;
  const own = board === null ? null : 'you' in board ? board.you : findOwn(board, ownName);
  return (
    <div className="page">
      <h1>{text.heading}</h1>
      <p className="lead">{withSeasons ? seasonText.intro : text.intro}</p>
      {seasons !== null && seasons.finished.length > 0 && (
        <SeasonChoice seasons={seasons} chosen={chosen} onChoose={setChosen} />
      )}
      {withSeasons && board !== null && (
        <p className="hint">
          {'season' in board
            ? describeEnd(board.season, seasonText)
            : seasonText.ended(formatDay(board.endedAt), formatMinute(board.endedAt))}
        </p>
      )}
      {hasFailed && (
        <p className="banner" role="status">
          {text.failed}
        </p>
      )}
      {board === null ? (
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
            <Ranking kind="person" entries={board.people} own={own?.name ?? null} />
            <Ranking kind="bot" entries={board.bots} own={own?.name ?? null} />
          </div>
        </>
      )}
    </div>
  );
}
