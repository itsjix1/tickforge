import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { expect, it, onTestFinished } from 'vitest';
import { createDatabase } from '../support/database.ts';
import { startTestServer } from '../support/server.ts';

function webRoot(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(fileURLToPath(new URL('../../../../.data/test-web-', import.meta.url)));
  onTestFinished(() => {
    rmSync(root, { recursive: true });
  });
  mkdirSync(join(root, 'assets'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
}

/** Sends the path exactly as given, which `fetch` would normalize. */
const statusOf = (url: string, path: string) =>
  new Promise<number | undefined>((resolve, reject) => {
    const { hostname, port } = new URL(url);
    request({ hostname, port, path }, (response) => {
      response.resume();
      resolve(response.statusCode);
    })
      .on('error', reject)
      .end();
  });

it('serves exactly the built files with a strict policy', async () => {
  const script = 'console.log(1);'.repeat(100);
  const root = webRoot({
    'index.html': '<!doctype html><title>Test</title>',
    'assets/app-1a2b.js': script,
  });
  const { url } = await startTestServer(await createDatabase(), { WEB_ROOT: root });

  const page = await fetch(url);
  expect(await page.text()).toContain('<title>Test</title>');
  expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(page.headers.get('cache-control')).toBe('no-cache');
  const policy = page.headers.get('content-security-policy');
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("script-src 'self'");
  expect(policy).not.toContain('unsafe');

  const asset = `${url}/assets/app-1a2b.js`;
  const plain = await fetch(asset, { headers: { 'accept-encoding': 'identity' } });
  expect(plain.headers.get('cache-control')).toContain('immutable');
  expect(plain.headers.get('content-encoding')).toBeNull();
  expect(await plain.text()).toBe(script);
  const compressed = await new Promise<Buffer>((resolve, reject) => {
    request(asset, { headers: { 'accept-encoding': 'gzip' } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        resolve(Buffer.concat(chunks));
      });
    })
      .on('error', reject)
      .end();
  });
  expect(gunzipSync(compressed).toString()).toBe(script);

  for (const path of ['/../package.json', '/assets/../../package.json', '/%2e%2e/package.json', '/assets']) {
    expect(await statusOf(url, path), path).toBe(404);
  }
  expect((await fetch(`${url}/health`)).headers.get('content-security-policy')).toBeNull();
});

it('serves what an installed app needs, and lets nobody keep an answer of the API', async () => {
  const root = webRoot({
    'index.html': '<!doctype html><title>Test</title>',
    'manifest.webmanifest': '{"name":"Test"}',
    'sw.js': 'self.skipWaiting();',
    '.well-known/assetlinks.json': '[]',
  });
  const { url } = await startTestServer(await createDatabase(), { WEB_ROOT: root });
  const policy = (await fetch(url)).headers.get('content-security-policy');
  expect(policy).toContain("manifest-src 'self'");
  expect(policy).toContain("worker-src 'self'");

  for (const [path, type] of [
    ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['/sw.js', 'text/javascript; charset=utf-8'],
    ['/.well-known/assetlinks.json', 'application/json; charset=utf-8'],
  ] as const) {
    // Android accepts no redirect for the last one.
    const response = await fetch(url + path, { redirect: 'error' });
    expect(response.status, path).toBe(200);
    expect(response.headers.get('content-type'), path).toBe(type);
    expect(response.headers.get('cache-control'), path).toBe('no-cache');
  }

  for (const path of ['/health', '/v1/book', '/v1/trades', '/v1/leaderboard', '/v1/account']) {
    expect((await fetch(url + path)).headers.get('cache-control'), path).toBe('no-store');
  }
  const account = await fetch(`${url}/v1/accounts`, { method: 'POST' });
  expect(account.headers.get('cache-control')).toBe('no-store');
});

it('gives links for previews the public address, and nothing else', async () => {
  const page =
    '<!doctype html><meta property="og:url" content="/" />' +
    '<meta property="og:image" content="/preview.png" /><link href="/icon.svg" />';
  const files = { 'index.html': page, 'preview.png': 'image' };
  const start = (env: Record<string, string>) =>
    createDatabase().then((databaseUrl) =>
      startTestServer(databaseUrl, { WEB_ROOT: webRoot(files), ...env }),
    );
  const [plain, known] = await Promise.all([start({}), start({ PUBLIC_URL: 'https://a.example' })]);
  expect(await (await fetch(plain.url)).text()).toBe(page);
  expect(await (await fetch(known.url)).text()).toBe(
    '<!doctype html><meta property="og:url" content="https://a.example/" />' +
      '<meta property="og:image" content="https://a.example/preview.png" /><link href="/icon.svg" />',
  );
  const image = await fetch(`${known.url}/preview.png`);
  expect(image.headers.get('content-type')).toBe('image/png');
  expect(image.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
});

it('refuses to start with a directory that holds no build', async () => {
  const databaseUrl = await createDatabase();
  await expect(startTestServer(databaseUrl, { WEB_ROOT: webRoot({}) })).rejects.toThrow('WEB_ROOT');
});
