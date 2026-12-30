import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const DIST = path('../../dist/');

/** The files that the service worker may store: the page and everything in `/assets/`. */
export const shellPaths = (): string[] =>
  ['/', ...readdirSync(`${DIST}assets`).map((name) => `/assets/${name}`)].sort();

export interface OtherVersion {
  /** For the setting `WEB_ROOT`. */
  readonly directory: string;
  remove(): void;
}

/** A copy of the build that looks like a later one: other contents, so another version. */
export function buildOtherVersion(): OtherVersion {
  const directory = path(`../../../../.data/e2e-web-${randomBytes(6).toString('hex')}`);
  mkdirSync(directory, { recursive: true });
  cpSync(DIST, directory, { recursive: true });
  const change = (file: string, from: RegExp, to: string) => {
    const before = readFileSync(`${directory}/${file}`, 'utf8');
    const after = before.replace(from, to);
    if (after === before) {
      throw new Error(`Nothing to change in ${file}`);
    }
    writeFileSync(`${directory}/${file}`, after);
  };
  change('index.html', /<head>/, '<head><meta name="test-version" content="next" />');
  change('sw.js', /"[0-9a-f]{16}"/, '"00000000000next"');
  return {
    directory,
    remove: () => {
      rmSync(directory, { recursive: true });
    },
  };
}
