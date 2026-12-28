import { describe, expect, it } from 'vitest';
import { describeEnd } from '../src/components/season.tsx';
import { ar } from '../src/i18n/ar.ts';
import { en } from '../src/i18n/en.ts';
import { minutesLeft, splitMinutes } from '../src/lib/time-left.ts';

describe('time left', () => {
  it('counts whole minutes and becomes negative at the end', () => {
    const end = 10_000_000;
    expect(minutesLeft(end, end - 120_000)).toBe(2);
    expect(minutesLeft(end, end - 119_999)).toBe(1);
    expect(minutesLeft(end, end - 1)).toBe(0);
    expect(minutesLeft(end, end)).toBe(0);
    expect(minutesLeft(end, end + 1)).toBe(-1);
  });

  it.each([
    [2 * 1_440 + 4 * 60 + 59, '2 d 4 h left', 'باقٍ 2 ي 4 س'],
    [1_440, '1 d 0 h left', 'باقٍ 1 ي 0 س'],
    [1_439, '23 h 59 min left', 'باقٍ 23 س 59 د'],
    [60, '1 h 0 min left', 'باقٍ 1 س 0 د'],
    [59, '59 min left', 'باقٍ 59 د'],
    [0, 'Less than a minute left', 'باقٍ أقل من دقيقة'],
  ])('describes %i minutes', (minutes, english, arabic) => {
    expect(en.season.left(splitMinutes(minutes))).toBe(english);
    expect(ar.season.left(splitMinutes(minutes))).toBe(arabic);
  });
});

it('describes every way in which a season can end', () => {
  const endsAt = new Date(2026, 11, 28, 14, 5).getTime();
  expect(describeEnd({ endsAt, commandsLeft: null }, en.season)).toBe(
    'This season ends on 28/12 at 14:05.',
  );
  expect(describeEnd({ endsAt, commandsLeft: 1_200 }, en.season)).toBe(
    'This season ends on 28/12 at 14:05, or earlier after 1,200 more orders and cancellations in the whole market.',
  );
  expect(describeEnd({ endsAt: null, commandsLeft: 1_200 }, en.season)).toBe(
    'This season ends after 1,200 more orders and cancellations in the whole market.',
  );
  expect(describeEnd({ endsAt: null, commandsLeft: null }, en.season)).toBe(
    'This season has no planned end.',
  );
});
