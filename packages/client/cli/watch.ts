import { StreamClient, type PriceLevel, type StreamStatus, type Trade } from '../src/index.ts';

/** Live terminal view of the order book, the last price and recent trades. */
const baseUrl = process.argv[2] ?? process.env.TICKFORGE_URL ?? 'http://127.0.0.1:3000';
const LEVELS = 10;
const TRADES = 10;
const FRAME_MS = 100;

const interactive = process.stdout.isTTY;
const color = (code: number, text: string) => (interactive ? `\x1b[${code}m${text}\x1b[0m` : text);
const green = (text: string) => color(32, text);
const red = (text: string) => color(31, text);
const dim = (text: string) => color(2, text);
const number = (value: number) => value.toLocaleString('en-US');

let status: StreamStatus = 'connecting';
let viewers = 0;
let trades: Trade[] = [];
let missedTrades = 0;
let isDirty = true;

const touch = () => {
  isDirty = true;
};
const stream = new StreamClient({
  baseUrl,
  channels: [{ channel: 'book' }, { channel: 'trades' }, { channel: 'viewers' }],
  handlers: {
    onStatus(next) {
      status = next;
      touch();
    },
    onBook: touch,
    onTrades({ trades: fresh, missed, isInitial }) {
      trades = [...(isInitial ? [] : trades), ...fresh].slice(-TRADES);
      missedTrades += missed;
      touch();
    },
    onViewers(count) {
      viewers = count;
      touch();
    },
  },
});

function levelLine(level: PriceLevel | undefined, largest: number, paint: typeof green): string {
  if (level === undefined) {
    return '';
  }
  const bar = '█'.repeat(Math.ceil((level.quantity / largest) * 20));
  return `${paint(number(level.price).padStart(12))}  ${number(level.quantity).padStart(10)}  ${dim(bar)}`;
}

function render(): string[] {
  const bids = stream.book.bids.slice(0, LEVELS);
  const asks = stream.book.asks.slice(0, LEVELS);
  const largest = Math.max(1, ...[...bids, ...asks].map((level) => level.quantity));
  const last = trades.at(-1);
  const before = trades.at(-2);
  const rising = last !== undefined && (before === undefined || last.price >= before.price);
  const lastPrice = last === undefined ? '-' : (rising ? green : red)(number(last.price));
  const spread =
    asks[0] !== undefined && bids[0] !== undefined ? number(asks[0].price - bids[0].price) : '-';
  const state = stream.isSynchronized('book') ? green('live') : red(status);

  const asksDown = Array.from({ length: LEVELS }, (_, index) => asks[LEVELS - 1 - index]);
  const bidsDown = Array.from({ length: LEVELS }, (_, index) => bids[index]);
  const tradeLines = Array.from({ length: TRADES }, (_, index) => {
    const trade = trades.at(-1 - index);
    if (trade === undefined) {
      return '';
    }
    const time = new Date(trade.timestamp).toLocaleTimeString('en-GB');
    const paint = trade.takerSide === 'buy' ? green : red;
    return `${dim(time)} ${paint(number(trade.price).padStart(12))}  ${number(trade.quantity).padStart(10)}`;
  });
  return [
    `Tickforge ${dim(baseUrl)}  ${state}  viewers ${viewers}`,
    '',
    dim('       Price    Quantity'),
    ...asksDown.map((level) => levelLine(level, largest, red)),
    `  last ${lastPrice}   spread ${spread}`,
    ...bidsDown.map((level) => levelLine(level, largest, green)),
    '',
    `Recent trades${missedTrades > 0 ? dim(` (${number(missedTrades)} missed while offline)`) : ''}`,
    ...tradeLines,
    '',
    dim('Ctrl+C to quit'),
  ];
}

const frames = setInterval(() => {
  if (!isDirty) {
    return;
  }
  isDirty = false;
  // Overwrites the previous frame in place, which avoids flicker.
  const lines = render();
  process.stdout.write(
    interactive ? `\x1b[H${lines.map((line) => `${line}\x1b[K`).join('\n')}\x1b[J` : `${lines.join('\n')}\n`,
  );
}, FRAME_MS);

function quit(): void {
  clearInterval(frames);
  stream.close();
  if (interactive) {
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  }
}

if (interactive) {
  // Alternate screen without cursor, restored on exit.
  process.stdout.write('\x1b[?1049h\x1b[?25l');
}
process.once('SIGINT', quit);
process.once('SIGTERM', quit);
stream.start();
