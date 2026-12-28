import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';

/** Refuses anything but an address or a range such as `10.0.0.0/8`. */
export function parseProxies(text: string): BlockList {
  const proxies = new BlockList();
  for (const entry of text.split(',').map((part) => part.trim())) {
    if (entry === '') {
      continue;
    }
    const [address = '', prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    const bits = version === 4 ? 32 : 128;
    const length = prefix === undefined ? bits : /^\d{1,3}$/.test(prefix) ? Number(prefix) : -1;
    if (version === 0 || rest.length > 0 || length < 0 || length > bits) {
      throw new Error('TRUSTED_PROXIES must list IP addresses or ranges such as 10.0.0.0/8');
    }
    proxies.addSubnet(address, length, version === 4 ? 'ipv4' : 'ipv6');
  }
  return proxies;
}

/** How the proxies in front of the server tell who sent a request. */
export interface AddressOptions {
  /** Proxies that append to `X-Forwarded-For`. */
  readonly trustedProxies: BlockList;
  /**
   * Header with nothing but the address, which the proxy in front sets on every request
   * and never takes over from the client. `null` if there is none.
   */
  readonly header: string | null;
}

export interface ClientAddress {
  /** As text without a fixed form. */
  readonly address: string;
  /** Who says so: a proxy, or only the connection itself. */
  readonly source: 'proxy' | 'connection';
}

/** Refuses headers that a client can write to, because proxies only append to them. */
export function parseAddressHeader(text: string): string | null {
  const name = text.trim().toLowerCase();
  if (name === '') {
    return null;
  }
  if (!/^[a-z\d-]+$/.test(name) || name === 'x-forwarded-for' || name === 'forwarded') {
    throw new Error(
      'CLIENT_IP_HEADER must name a header with a single address, such as CF-Connecting-IP',
    );
  }
  return name;
}

/**
 * Address of the client that sent a request.
 *
 * Anyone can send any header, so each one counts only as far as a proxy is known to
 * write it. If the expected header is missing or is not one single address, the address
 * of the connection counts. Clients then share the limits of the proxy, which is
 * inconvenient, but nobody can choose an address.
 */
export function clientAddress(request: IncomingMessage, options: AddressOptions): ClientAddress {
  const connection = withoutMapping(request.socket.remoteAddress ?? '');
  const { header, trustedProxies } = options;
  if (header === null) {
    const address = forwardedAddress(request, connection, trustedProxies);
    return { address, source: isTrusted(connection, trustedProxies) ? 'proxy' : 'connection' };
  }
  // Node.js joins repeated headers with a comma, which is not an address either.
  const value = request.headers[header];
  const address = withoutMapping(typeof value === 'string' ? value.trim() : '');
  return isIP(address) === 0
    ? { address: connection, source: 'connection' }
    : { address, source: 'proxy' };
}

/**
 * Every proxy adds the address it was contacted from at the end of `X-Forwarded-For`.
 * The list is therefore read from the end, and the first address that is not a trusted
 * proxy is the client. Everything before it was claimed by the client itself.
 */
function forwardedAddress(
  request: IncomingMessage,
  connection: string,
  proxies: BlockList,
): string {
  let address = connection;
  const header = request.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header.join(',') : (header ?? '')).split(',');
  while (isTrusted(address, proxies)) {
    const next = withoutMapping(forwarded.pop()?.trim() ?? '');
    if (isIP(next) === 0) {
      // Nothing more is known, so the clients of this proxy share its limits.
      return address;
    }
    address = next;
  }
  return address;
}

/** True for connections from this computer, such as those of the bots. */
export const isLocal = ({ socket }: IncomingMessage) =>
  /^(127\.|::1$)/.test(withoutMapping(socket.remoteAddress ?? ''));

/**
 * Key under which the uses of a client are counted. An IPv6 customer usually has
 * at least a /64 network and could use another address for every request.
 */
export function limitKey(address: string): string {
  if (isIP(address) !== 6) {
    return address;
  }
  const [head = '', tail = ''] = withoutZone(address).toLowerCase().split('::');
  const groups = (text: string) => (text === '' ? [] : text.split(':'));
  const first = groups(head);
  const last = groups(tail);
  const zeros = Array.from({ length: Math.max(0, 8 - first.length - last.length) }, () => '0');
  return [...first, ...zeros, ...last]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}

function isTrusted(address: string, proxies: BlockList): boolean {
  const version = isIP(address);
  return version !== 0 && proxies.check(withoutZone(address), version === 4 ? 'ipv4' : 'ipv6');
}

/** IPv4 clients of an IPv6 socket look like `::ffff:192.0.2.1`. */
const withoutMapping = (address: string) => address.replace(/^::ffff:(?=\d+\.)/i, '');

const withoutZone = (address: string) => address.replace(/%.*$/, '');
