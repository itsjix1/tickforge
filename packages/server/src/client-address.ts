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

/**
 * Address of the client that sent a request, as text without a fixed form.
 *
 * Anyone can send an `X-Forwarded-For` header, so it counts only if the
 * connection comes from a trusted proxy. Every proxy adds the address it was
 * contacted from at the end. The list is therefore read from the end, and the
 * first address that is not a trusted proxy is the client. Everything before it
 * was claimed by the client itself.
 */
export function clientAddress(request: IncomingMessage, proxies: BlockList): string {
  let address = withoutMapping(request.socket.remoteAddress ?? '');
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
