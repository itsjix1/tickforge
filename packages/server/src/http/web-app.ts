import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';

/** Output of `@tickforge/web`. The same for the sources and the compiled server. */
const DEFAULT_ROOT = fileURLToPath(new URL('../../../web/dist', import.meta.url));
const INDEX = 'index.html';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.css', '.html', '.js', '.svg', '.txt']);

/** Everything comes from this server, and nothing is executed from the page itself. */
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

export interface WebFile {
  /** Path in the URL, such as `/assets/index-1a2b.js`. */
  readonly path: string;
  readonly contentType: string;
  readonly content: Buffer;
  readonly brotli: Buffer | null;
  readonly gzip: Buffer | null;
}

/**
 * Reads the built web interface into memory. Without an explicit directory, a
 * missing build only means that the server offers nothing but the API.
 */
export async function loadWebApp(root: string | null): Promise<WebFile[]> {
  const directory = root ?? DEFAULT_ROOT;
  if (!existsSync(join(directory, INDEX))) {
    if (root !== null) {
      throw new Error(`WEB_ROOT must be a directory with an ${INDEX}`);
    }
    return [];
  }
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        return readWebFile(file, `/${relative(directory, file).split(sep).join('/')}`);
      }),
  );
}

async function readWebFile(file: string, path: string): Promise<WebFile> {
  const extension = extname(file);
  const contentType = CONTENT_TYPES[extension];
  if (contentType === undefined) {
    throw new Error(`The web interface contains a file of an unknown type: ${path}`);
  }
  const content = await readFile(file);
  const isCompressible = COMPRESSIBLE.has(extension);
  return {
    path,
    contentType,
    content,
    brotli: isCompressible
      ? await promisify(brotliCompress)(content, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
        })
      : null,
    gzip: isCompressible ? await promisify(gzip)(content) : null,
  };
}

/** One route for each file, so that no request can reach any other file. */
export function registerWebApp(app: FastifyInstance, files: readonly WebFile[]): void {
  for (const file of files) {
    const isIndex = file.path === `/${INDEX}`;
    // Names in this directory contain a hash of the content.
    const isImmutable = file.path.startsWith('/assets/');
    app.get(isIndex ? '/' : file.path, (request, reply) => {
      const accepted = request.headers['accept-encoding'] ?? '';
      const encoding =
        file.brotli !== null && /\bbr\b/.test(accepted)
          ? 'br'
          : file.gzip !== null && /\bgzip\b/.test(accepted)
            ? 'gzip'
            : null;
      void reply.headers({
        ...SECURITY_HEADERS,
        'content-type': file.contentType,
        'cache-control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        vary: 'accept-encoding',
        ...(encoding !== null && { 'content-encoding': encoding }),
      });
      const body = { br: file.brotli, gzip: file.gzip };
      return reply.send((encoding === null ? null : body[encoding]) ?? file.content);
    });
  }
}
