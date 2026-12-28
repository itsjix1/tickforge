import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientAddress, limitKey, parseProxies } from '../../src/client-address.ts';

const from = (remoteAddress: string, forwarded?: string) =>
  ({
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  }) as unknown as IncomingMessage;

describe('clientAddress', () => {
  it('never believes the header without a trusted proxy', () => {
    const nobody = parseProxies('');
    expect(clientAddress(from('203.0.113.5', '1.1.1.1'), nobody)).toBe('203.0.113.5');
    expect(clientAddress(from('127.0.0.1', '1.1.1.1'), nobody)).toBe('127.0.0.1');
    const other = parseProxies('10.0.0.0/8');
    expect(clientAddress(from('203.0.113.5', '1.1.1.1'), other)).toBe('203.0.113.5');
  });

  it.each([
    ['198.51.100.7', '198.51.100.7'],
    // The client itself sent the first address.
    ['1.1.1.1, 198.51.100.7', '198.51.100.7'],
    ['10.9.9.9, 198.51.100.7', '198.51.100.7'],
    ['1.1.1.1, 198.51.100.7, 10.0.0.2,10.0.0.3', '198.51.100.7'],
    ['2001:db8::7', '2001:db8::7'],
    ['::ffff:198.51.100.7', '198.51.100.7'],
    // Without a usable address, the last trusted proxy counts.
    [undefined, '10.0.0.1'],
    ['', '10.0.0.1'],
    ['1.1.1.1, unknown', '10.0.0.1'],
    ['1.1.1.1, unknown, 10.0.0.2', '10.0.0.2'],
    ['10.0.0.3, 10.0.0.2', '10.0.0.3'],
  ])('reads the header %j of a trusted proxy from the end', (header, expected) => {
    const proxies = parseProxies(' 10.0.0.0/8 , ::1');
    expect(clientAddress(from('10.0.0.1', header), proxies)).toBe(expected);
    expect(clientAddress(from('::ffff:10.0.0.1', header), proxies)).toBe(expected);
  });

  it('trusts IPv6 proxies and single addresses', () => {
    const proxies = parseProxies('::1,fd00::/8,192.0.2.1');
    for (const proxy of ['::1', 'fd12::1', '192.0.2.1', 'fd00::1%eth0']) {
      expect(clientAddress(from(proxy, '198.51.100.7'), proxies)).toBe('198.51.100.7');
    }
    expect(clientAddress(from('192.0.2.2', '198.51.100.7'), proxies)).toBe('192.0.2.2');
  });
});

describe('limitKey', () => {
  it('counts a whole IPv6 network as one client', () => {
    const keys = ['2001:db8:1:2::1', '2001:DB8:1:2:ffff:1:2:3', '2001:0db8:0001:0002::'].map(limitKey);
    expect(new Set(keys)).toEqual(new Set(['2001:db8:1:2']));
    expect(limitKey('2001:db8::1')).toBe('2001:db8:0:0');
    expect(limitKey('::1')).toBe('0:0:0:0');
    expect(limitKey('2001:db8:1:3::1')).not.toBe(keys[0]);
    expect(limitKey('198.51.100.7')).toBe('198.51.100.7');
  });
});
