import { readFileSync } from 'node:fs';
import { loadConfig as loadBotConfig } from '@tickforge/bots';
import { loadConfig } from '../../server/src/config.ts';
import { expect, it } from 'vitest';

const read = (file: string) =>
  readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

/** Values of all lines such as `NAME=value`. */
const parse = (text: string): Record<string, string> =>
  Object.fromEntries(
    [...text.matchAll(/^(\w+)=(.*)$/gm)].map(([, key = '', value = '']) => [key, value]),
  );

const settings = parse(/^```dotenv\n(.*?)^```$/ms.exec(read('docs/deployment.md'))?.[1] ?? '');
const SECRETS = {
  DATABASE_URL: 'postgresql://user:password@name.eu-central-1.aws.example/database',
  BOT_SECRET: 'x'.repeat(43),
};

it('has a deployment guide with settings that the server and the bots accept', () => {
  const env = { ...settings, ...SECRETS };
  const server = loadConfig(env);
  const bots = loadBotConfig(env);
  expect(server).toMatchObject({
    host: '0.0.0.0',
    databaseTls: true,
    publicUrl: settings.PUBLIC_URL,
    stream: { allowedOrigins: [settings.PUBLIC_URL] },
    limits: { address: { header: 'x-real-ip' } },
  });
  // All bots share one address, so that they must stay below its limit.
  expect(bots.maxCommandsPerSecond * 60).toBeLessThan(server.limits.requestsPerIp);
  // Neon suspends after five minutes and would cut a connection that is still open.
  expect(server.databaseIdleMs).toBeGreaterThan(0);
  expect(server.databaseIdleMs).toBeLessThan(5 * 60_000);
});

it('contains no values of secrets', () => {
  for (const name of Object.keys(SECRETS)) {
    expect(settings).not.toHaveProperty(name);
  }
  expect(read('.env.example')).toMatch(/^BOT_SECRET=$/m);
});

it('has an example that needs only the secret', () => {
  const env = parse(read('.env.example'));
  expect(() => loadBotConfig(env)).toThrow('BOT_SECRET');
  expect(() => loadConfig(env)).not.toThrow();
  expect(() => loadBotConfig({ ...env, BOT_SECRET: SECRETS.BOT_SECRET })).not.toThrow();
});
