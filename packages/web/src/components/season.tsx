import { useEffect, useState } from 'react';
import type { Messages } from '../i18n/en.ts';
import { useText } from '../i18n/language.tsx';
import { formatDay, formatMinute, formatQuantity } from '../lib/format.ts';
import { useSlice } from '../lib/slice.ts';
import { minutesLeft, splitMinutes } from '../lib/time-left.ts';
import { useSession } from '../market/context.ts';
import type { SeasonClock } from '../market/session.ts';

const TICK_MS = 1_000;

/** Whole minutes until the end, by the clock of the server. Renders once a minute. */
function useMinutesLeft(season: SeasonClock | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  const endsAt = season === null || season.endsAt === null ? null : season.endsAt - season.offsetMs;
  const left = endsAt === null ? null : minutesLeft(endsAt, now);
  useEffect(() => {
    if (endsAt === null) {
      return undefined;
    }
    const timer = setInterval(() => {
      const next = Date.now();
      setNow((shown) => (minutesLeft(endsAt, next) === minutesLeft(endsAt, shown) ? shown : next));
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [endsAt]);
  return left;
}

/** False on a market that has never started again and never will by itself. */
export const hasSeasons = (season: SeasonClock | null): season is SeasonClock =>
  season !== null &&
  (season.number > 1 || season.endsAt !== null || season.commandsLeft !== null);

/** Season and time left, on every screen. */
export function SeasonStatus() {
  const text = useText().season;
  const season = useSlice(useSession().season);
  const left = useMinutesLeft(season);
  if (!hasSeasons(season)) {
    return null;
  }
  return (
    <span className="season">
      <span>{text.name(formatQuantity(season.number))}</span>
      {left !== null && (
        <span>{left < 0 ? text.ending : text.left(splitMinutes(left))}</span>
      )}
    </span>
  );
}

/** When the current season ends, in a full sentence. */
export function describeEnd(
  { endsAt, commandsLeft }: { readonly endsAt: number | null; readonly commandsLeft: number | null },
  text: Messages['season'],
): string {
  const count = commandsLeft === null ? null : formatQuantity(commandsLeft);
  if (endsAt === null) {
    return count === null ? text.endsNever : text.endsAfter(count);
  }
  const day = formatDay(endsAt);
  const time = formatMinute(endsAt);
  return count === null ? text.endsAt(day, time) : text.endsAtOrAfter(day, time, count);
}
