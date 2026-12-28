/**
 * Prices and cash are integers in ticks, a hundredth of the unit shown. They are
 * formatted as text and never divided, so no digit can be lost to rounding.
 */
const TICK_DIGITS = 2;
const MINUS = '\u2212';

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, ',');

/** 10080 becomes `100.80`. */
export function formatTicks(ticks: number | bigint): string {
  const value = BigInt(ticks);
  const digits = (value < 0n ? -value : value).toString().padStart(TICK_DIGITS + 1, '0');
  const whole = group(digits.slice(0, -TICK_DIGITS));
  return `${value < 0n ? MINUS : ''}${whole}.${digits.slice(-TICK_DIGITS)}`;
}

/** Like `formatTicks`, but gains have a plus sign as well. */
export function formatSignedTicks(ticks: number | bigint): string {
  return `${ticks > 0 ? '+' : ''}${formatTicks(ticks)}`;
}

/** 125 hundredths of a percent become `+1.25%`. */
export function formatReturn(bps: number): string {
  return `${formatSignedTicks(bps)}%`;
}

export function formatQuantity(quantity: number | bigint): string {
  const value = BigInt(quantity);
  return value < 0n ? `${MINUS}${group((-value).toString())}` : group(value.toString());
}

/** Text for an input field, without separators. */
export function ticksToInput(ticks: number): string {
  return formatTicks(ticks).replaceAll(',', '');
}

const twoDigits = (value: number) => String(value).padStart(2, '0');

/** Local time such as `14:05:09`, the same in every language. */
export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(':');
}

/** Local time such as `14:05`. */
export const formatMinute = (timestamp: number) => formatTime(timestamp).slice(0, 5);

/** Local date such as `28/12`. */
export function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  return `${twoDigits(date.getDate())}/${twoDigits(date.getMonth() + 1)}`;
}
