import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const readJson = (path: string) => JSON.parse(read(path)) as unknown;
const find = (text: string, pattern: RegExp) =>
  pattern.exec(text)?.[1] ?? expect.fail(`Nothing matches ${pattern}`);

const manifest = readJson('public/manifest.webmanifest') as Record<string, unknown>;
const build = read('../../android/app/build.gradle.kts');
const androidColors = read('../../android/app/src/main/res/values/colors.xml');

describe('files of the app', () => {
  it('have the colors of the page', () => {
    const css = read('src/styles/base.css');
    const canvas = find(css, /--canvas: (#\w+);/);
    expect(manifest.background_color).toBe(canvas);
    expect(manifest.theme_color).toBe(canvas);
    expect(read('index.html')).toContain(`<meta name="theme-color" content="${canvas}" />`);
    expect(find(androidColors, /name="canvas">(#\w+)</)).toBe(canvas);
    expect(find(androidColors, /name="card">(#\w+)</)).toBe(find(css, /--card: (#\w+);/));
  });

  it('have one name', () => {
    const strings = read('../../android/app/src/main/res/values/strings.xml');
    expect(manifest.name).toBe('Tickforge');
    expect(find(strings, /name="app_name"[^>]*>([^<]+)</)).toBe(manifest.name);
  });

  it('let the Android package open without an address bar', () => {
    const statements = readJson('public/.well-known/assetlinks.json');
    expect(statements).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: find(build, /applicationId = "([^"]+)"/),
          sha256_cert_fingerprints: [
            expect.stringMatching(/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/) as string,
          ],
        },
      },
    ]);
    expect(find(build, /applicationId = "([^"]+)"/)).toBe('com.itsjix1.tickforge');
    expect(read('../../README.md')).toContain(`https://${find(build, /siteHost = "([^"]+)"/)}`);
  });

  it('contain no signing key and no password', () => {
    expect(build).not.toMatch(/signingConfig|storePassword|keyPassword/);
    const ignored = read('../../.gitignore').split('\n');
    expect(ignored).toEqual(expect.arrayContaining(['*.apk', '*.jks', '*.keystore', '*.p12']));
  });
});
