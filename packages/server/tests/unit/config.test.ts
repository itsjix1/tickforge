import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const DATABASE_URL = 'postgresql://user:hunter2@db.example/app';

describe('loadConfig', () => {
  it('needs only a database URL', () => {
    expect(loadConfig({ DATABASE_URL })).toMatchObject({
      databaseUrl: DATABASE_URL,
      host: '127.0.0.1',
      port: 3000,
      seasonLengthMs: 0,
      seasonMaxCommands: 0,
    });
  });

  it.each([
    [{}, null, []],
    [{ RENDER_EXTERNAL_URL: 'https://a.example' }, 'https://a.example', ['https://a.example']],
    [
      { RENDER_EXTERNAL_URL: 'https://a.example', PUBLIC_URL: 'https://b.example/' },
      'https://b.example',
      ['https://b.example'],
    ],
    [
      { PUBLIC_URL: 'https://b.example', STREAM_ALLOWED_ORIGINS: 'https://c.example' },
      'https://b.example',
      ['https://b.example', 'https://c.example'],
    ],
  ])('allows the public URL as an origin: %j', (env, publicUrl, allowedOrigins) => {
    expect(loadConfig({ DATABASE_URL, ...env })).toMatchObject({
      publicUrl,
      stream: { allowedOrigins },
    });
  });

  it.each([
    ['db.example', '', true],
    ['db.example', '?sslmode=require&channel_binding=require', true],
    ['db.example', '?sslmode=verify-full&sslrootcert=system', true],
    ['db.example', '?sslmode=disable', false],
    ['127.0.0.1:5433', '', false],
    ['localhost', '', false],
    ['127.0.0.1', '?sslmode=verify-full', true],
    ['127.evil.example', '', true],
  ])('verifies the certificate of %s with "%s": %s', (host, query, databaseTls) => {
    const databaseUrl = `postgresql://user:hunter2@${host}/app`;
    expect(loadConfig({ DATABASE_URL: databaseUrl + query })).toMatchObject({
      databaseUrl,
      databaseTls,
    });
  });

  it.each([
    [{}, 'DATABASE_URL'],
    [{ DATABASE_URL: 'mysql://user:hunter2@db.example/app' }, 'DATABASE_URL'],
    [{ DATABASE_URL: 'postgresql://user:hunter2@bad host/app' }, 'DATABASE_URL'],
    [{ DATABASE_URL: `${DATABASE_URL}?sslmode=no-verify` }, 'sslmode=verify-full'],
    [{ DATABASE_URL: `${DATABASE_URL}?sslmode=prefer` }, 'sslmode=verify-full'],
    [{ DATABASE_URL: 'postgresql://user:hunter2@ep-a-1-pooler.db.example/app' }, 'direct'],
    [{ DATABASE_URL, DATABASE_IDLE_MS: '-1' }, 'DATABASE_IDLE_MS'],
    [{ DATABASE_URL, PUBLIC_URL: 'market.example' }, 'PUBLIC_URL'],
    [{ DATABASE_URL, PUBLIC_URL: 'https://market.example/path' }, 'PUBLIC_URL'],
    [{ DATABASE_URL, PORT: '70000' }, 'PORT'],
    [{ DATABASE_URL, MAX_QUEUE: '0' }, 'MAX_QUEUE'],
    [{ DATABASE_URL, DEMO_CASH: '1.5' }, 'DEMO_CASH'],
    [{ DATABASE_URL, LOG_LEVEL: 'loud' }, 'LOG_LEVEL'],
    [{ DATABASE_URL, RATE_LIMIT_NEW_ACCOUNTS_PER_IP: '-1' }, 'RATE_LIMIT_NEW_ACCOUNTS_PER_IP'],
    [{ DATABASE_URL, SEASON_LENGTH_MINUTES: '0.5' }, 'SEASON_LENGTH_MINUTES'],
    [{ DATABASE_URL, SEASON_MAX_COMMANDS: '-1' }, 'SEASON_MAX_COMMANDS'],
    [{ DATABASE_URL, CLIENT_IP_HEADER: 'X-Forwarded-For' }, 'CLIENT_IP_HEADER'],
    [{ DATABASE_URL, CLIENT_IP_HEADER: 'a', TRUSTED_PROXIES: '10.0.0.1' }, 'not both'],
    [{ DATABASE_URL, TRUSTED_PROXIES: 'localhost' }, 'TRUSTED_PROXIES'],
    [{ DATABASE_URL, TRUSTED_PROXIES: '10.0.0.0/33' }, 'TRUSTED_PROXIES'],
    [{ DATABASE_URL, TRUSTED_PROXIES: '10.0.0.1, *' }, 'TRUSTED_PROXIES'],
  ])('rejects %j without repeating the password', (env, name) => {
    expect(() => loadConfig(env)).toThrow(name);
    expect(() => loadConfig(env)).not.toThrow('hunter2');
  });
});
