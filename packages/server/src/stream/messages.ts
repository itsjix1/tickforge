import {
  CANDLE_INTERVALS,
  type CandleInterval,
  type ChannelName,
  type ClientMessage,
} from '@tickforge/protocol';

const ALLOWED_FIELDS = {
  auth: ['type', 'token'],
  subscribe: ['type', 'channel', 'interval', 'viewer'],
  unsubscribe: ['type', 'channel', 'interval'],
};

/** Returns `null` for anything that is not exactly a known message. */
export function parseClientMessage(text: string): ClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const message = value as Readonly<Record<string, unknown>>;
  const { type, token, viewer } = message;
  if (type !== 'auth' && type !== 'subscribe' && type !== 'unsubscribe') {
    return null;
  }
  if (!Object.keys(message).every((name) => ALLOWED_FIELDS[type].includes(name))) {
    return null;
  }
  if (type === 'auth') {
    return typeof token === 'string' ? { type, token } : null;
  }
  const name = parseChannelName(message);
  if (name === null || (viewer !== undefined && typeof viewer !== 'boolean')) {
    return null;
  }
  return type === 'subscribe' && viewer !== undefined
    ? { type, ...name, viewer }
    : { type, ...name };
}

/** The part of a message that names its channel. */
export function channelNameOf(name: ChannelName): ChannelName {
  return name.channel === 'candles'
    ? { channel: name.channel, interval: name.interval }
    : { channel: name.channel };
}

function parseChannelName({
  channel,
  interval,
}: Readonly<Record<string, unknown>>): ChannelName | null {
  if (channel === 'candles') {
    return isCandleInterval(interval) ? { channel, interval } : null;
  }
  if (interval !== undefined) {
    return null;
  }
  return channel === 'book' ||
    channel === 'trades' ||
    channel === 'viewers' ||
    channel === 'account'
    ? { channel }
    : null;
}

function isCandleInterval(value: unknown): value is CandleInterval {
  return typeof value === 'string' && Object.hasOwn(CANDLE_INTERVALS, value);
}
