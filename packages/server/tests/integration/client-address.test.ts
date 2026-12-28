import { once } from 'node:events';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { checkClientAddress } from '../../dev/check-client-address.ts';
import { call } from '../support/client.ts';
import { createDatabase } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';

const CLIENT = '198.51.100.7';

/** A proxy that changes the headers of every request, and knows `CLIENT` as its client. */
async function startProxy(
  target: string,
  change: (headers: IncomingHttpHeaders) => IncomingHttpHeaders,
  trace = CLIENT,
): Promise<string> {
  const { hostname, port } = new URL(target);
  const proxy = createServer((incoming, outgoing) => {
    if (incoming.url === '/cdn-cgi/trace') {
      outgoing.end(`fl=1\nip=${trace}\nts=2\n`);
      return;
    }
    const { url, method } = incoming;
    const headers = change({ ...incoming.headers });
    incoming.pipe(
      request({ hostname, port, path: url, method, headers }, (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      }),
    );
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  onTestFinished(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  return `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
}

const append = (headers: IncomingHttpHeaders) => ({
  ...headers,
  'x-forwarded-for': [headers['x-forwarded-for'], CLIENT].filter(Boolean).join(', '),
});
const overwrite = (headers: IncomingHttpHeaders) => ({
  ...append(headers),
  'cf-connecting-ip': CLIENT,
});

async function check(url: string): Promise<{ isGood: boolean; failures: string[] }> {
  const lines: string[] = [];
  const isGood = await checkClientAddress(url, (line) => lines.push(line));
  return { isGood, failures: lines.filter((line) => line.startsWith('FAILED')) };
}

describe('the check of a deployed server', () => {
  it('finds nothing wrong if the proxy sets the header itself', async () => {
    const { url } = await startTestServer(await createDatabase(), {
      CLIENT_IP_HEADER: 'CF-Connecting-IP',
      RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '1',
    });
    const proxy = await startProxy(url, overwrite);
    expect(await check(proxy)).toEqual({ isGood: true, failures: [] });
    expect((await call(proxy, 'GET', '/v1/client')).body).toEqual({
      address: CLIENT,
      source: 'proxy',
    });
    // The limits count this address, whatever else the client claims.
    const open = (headers: Record<string, string>) =>
      fetch(`${proxy}/v1/accounts`, { method: 'POST', headers });
    expect((await open({})).status).toBe(201);
    expect((await open({ 'cf-connecting-ip': '1.1.1.1' })).status).toBe(429);
    expect((await open({ 'x-forwarded-for': '1.1.1.1' })).status).toBe(429);
  });

  it('notices a proxy that lets the header of a client through', async () => {
    const { url } = await startTestServer(await createDatabase(), {
      CLIENT_IP_HEADER: 'CF-Connecting-IP',
    });
    const naive = await startProxy(url, (headers) => ({ 'cf-connecting-ip': CLIENT, ...headers }));
    const { isGood, failures } = await check(naive);
    expect(isGood).toBe(false);
    expect(failures).toEqual([
      expect.stringContaining('one forged CF-Connecting-IP: seen as 203.0.113.77'),
      expect.stringContaining('two forged CF-Connecting-IP: seen as 127.0.0.1'),
    ]);
  });

  it('notices a missing header and an address that is not the real one', async () => {
    const { url, log } = await startTestServer(await createDatabase(), {
      CLIENT_IP_HEADER: 'CF-Connecting-IP',
    });
    const { failures } = await check(await startProxy(url, append));
    expect(failures).toContainEqual(expect.stringContaining('comes from the proxy'));
    expect(failures).toContainEqual(expect.stringContaining('Cloudflare sees'));
    expect(log()).not.toContain('203.0.113.77');
    const other = await check(await startProxy(url, overwrite, '192.0.2.1'));
    expect(other.failures).toEqual([expect.stringContaining('Cloudflare sees')]);
  });

  it('works with a list of trusted proxies as well', async () => {
    const { url } = await startTestServer(await createDatabase(), { TRUSTED_PROXIES: '127.0.0.1' });
    expect(await check(await startProxy(url, append))).toEqual({ isGood: true, failures: [] });
  });
});
