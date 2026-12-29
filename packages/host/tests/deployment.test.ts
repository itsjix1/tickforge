import { readFileSync } from 'node:fs';
import { loadConfig as loadBotConfig } from '@tickforge/bots';
import { loadConfig } from '../../server/src/config.ts';
import { expect, it } from 'vitest';

const read = (file: string) =>
  readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

const blueprint = read('render.yaml');
const SECRETS = {
  DATABASE_URL: 'postgresql://user:password@name.eu-central-1.aws.example/database',
  BOT_SECRET: 'x'.repeat(43),
};

function blueprintValues(): Record<string, string> {
  const entries = [...blueprint.matchAll(/- key: (\w+)\n +value: "?([^"\n]+)"?\n/g)];
  return Object.fromEntries(entries.map(([, key = '', value = '']) => [key, value]));
}

it('has a blueprint that the server and the bots accept', () => {
  const env = { ...blueprintValues(), ...SECRETS, RENDER_EXTERNAL_URL: 'https://a.example' };
  const server = loadConfig(env);
  const bots = loadBotConfig(env);
  expect(server).toMatchObject({
    host: '0.0.0.0',
    databaseTls: true,
    publicUrl: 'https://a.example',
    stream: { allowedOrigins: ['https://a.example'] },
    limits: { address: { header: 'cf-connecting-ip' } },
  });
  // All bots share one address, so that they must stay below its limit.
  expect(bots.maxCommandsPerSecond * 60).toBeLessThan(server.limits.requestsPerIp);
  // Neon suspends after five minutes and would cut a connection that is still open.
  expect(server.databaseIdleMs).toBeGreaterThan(0);
  expect(server.databaseIdleMs).toBeLessThan(5 * 60_000);
});

it('contains no values of secrets', () => {
  for (const name of Object.keys(SECRETS)) {
    expect(blueprint).toContain(`- key: ${name}\n        sync: false\n`);
  }
  expect(blueprintValues()).not.toHaveProperty('DATABASE_URL');
  expect(blueprintValues()).not.toHaveProperty('BOT_SECRET');
  expect(read('.env.example')).toMatch(/^BOT_SECRET=$/m);
});

it('has an example that needs only the secret', () => {
  const lines = [...read('.env.example').matchAll(/^(\w+)=(.*)$/gm)];
  const env = Object.fromEntries(lines.map(([, key = '', value = '']) => [key, value]));
  expect(() => loadBotConfig(env)).toThrow('BOT_SECRET');
  expect(() => loadConfig(env)).not.toThrow();
  expect(() => loadBotConfig({ ...env, BOT_SECRET: SECRETS.BOT_SECRET })).not.toThrow();
});
