import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

type Tokens = Record<string, Record<string, string>>;

/**
 * API tokens of the bots by server and bot name, in a file that must never be
 * committed. With them the bots keep their accounts when they are restarted.
 */
export class TokenStore {
  readonly #file: string;
  readonly #server: string;
  readonly #tokens: Tokens;

  constructor(file: string, server: string) {
    this.#file = file;
    this.#server = server;
    this.#tokens = read(file);
  }

  get(name: string): string | null {
    return this.#tokens[this.#server]?.[name] ?? null;
  }

  set(name: string, token: string): void {
    (this.#tokens[this.#server] ??= {})[name] = token;
    mkdirSync(dirname(this.#file), { recursive: true });
    // Renaming is atomic, so a crash cannot leave half a file.
    const temporary = `${this.#file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.#tokens, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#file);
  }
}

function read(file: string): Tokens {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  try {
    return JSON.parse(text) as Tokens;
  } catch {
    // The parser's message would quote the content.
    throw new Error(`The token file ${file} is not valid JSON`);
  }
}
