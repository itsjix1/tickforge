import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
import type { ClientInfo } from '@tickforge/protocol';

/** Reserved for documentation, so it is never the address of a real client. */
const FORGED = '203.0.113.77';

/** Headers in which proxies pass on the address of a client. */
const HEADERS = [
  'X-Forwarded-For',
  'CF-Connecting-IP',
  'CF-Connecting-IPv6',
  'True-Client-IP',
  'X-Real-IP',
  'X-Client-IP',
  'X-Cluster-Client-IP',
  'X-Original-Forwarded-For',
  'Fastly-Client-IP',
  'Forwarded',
];

interface Answer {
  readonly status: number;
  readonly body: string;
}

/** Always over IPv4, because a computer has another address for each version. */
function get(url: URL, headers: Record<string, string | string[]> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? requestHttps : requestHttp;
    const outgoing = send(url, { family: 4, headers, timeout: 90_000 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
      response.on('error', reject);
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('No answer within 90 seconds')));
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function parseInfo({ status, body }: Answer): ClientInfo | null {
  try {
    const info = JSON.parse(body) as Partial<ClientInfo>;
    return status === 200 && typeof info.address === 'string' ? (info as ClientInfo) : null;
  } catch {
    return null;
  }
}

/**
 * Finds out whether a deployed server sees the real address of a client, and whether a
 * client can make it see another one. Returns true if everything is as it should be.
 */
export async function checkClientAddress(
  baseUrl: string,
  report: (line: string) => void,
): Promise<boolean> {
  const url = new URL('/v1/client', baseUrl);
  const info = parseInfo(await get(url));
  if (info === null) {
    report('FAILED  The server did not tell the address. Is it awake and up to date?');
    return false;
  }
  let isGood = true;
  const check = (isOk: boolean, text: string) => {
    isGood &&= isOk;
    report(`${isOk ? 'ok     ' : 'FAILED '} ${text}`);
  };
  report(`The server sees this computer as ${info.address}`);
  check(info.source === 'proxy', 'The address comes from the proxy, not from the connection');

  for (const name of HEADERS) {
    const value = name === 'Forwarded' ? `for=${FORGED}` : FORGED;
    for (const [form, forged] of [
      ['one', value],
      ['two', [value, value]],
    ] as const) {
      const answer = await get(url, { [name]: typeof forged === 'string' ? forged : [...forged] });
      const seen = parseInfo(answer);
      check(
        // A proxy that refuses such a request is safe as well.
        seen === null ? answer.status >= 400 && answer.status < 500 : seen.address === info.address,
        `${form} forged ${name}: ${seen === null ? `refused with ${answer.status}` : `seen as ${seen.address}`}`,
      );
    }
  }

  // Cloudflare tells every client its address, independently of this server.
  const trace = await get(new URL('/cdn-cgi/trace', baseUrl)).catch(() => null);
  const actual = /^ip=(.+)$/m.exec(trace?.body ?? '')?.[1];
  if (actual !== undefined && isIP(actual) !== 0) {
    check(actual === info.address, `Cloudflare sees this computer as ${actual}`);
  } else {
    report('note    Compare the address above with the public address of this computer');
  }
  return isGood;
}
