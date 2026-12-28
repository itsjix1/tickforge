const MINUTE_MS = 60_000;

/** Whole minutes from `now` to `end`, or a negative number once it is over. */
export const minutesLeft = (end: number, now: number) => Math.floor((end - now) / MINUTE_MS);

export interface TimeLeft {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
}

export const splitMinutes = (total: number): TimeLeft => ({
  days: Math.floor(total / 1_440),
  hours: Math.floor((total % 1_440) / 60),
  minutes: total % 60,
});
