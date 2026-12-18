// The crew's secrets (docs/design.md, "The input" 4): read from the project's .env for the night's own code only.
// They never go into process.env, so no child process (tests, Stryker, git, gh, Tirion) can see them, and the
// holder never shows its values: printing it, logging it or turning it into JSON gives the names only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect, parseEnv } from 'node:util';
import { CONFIG_ROOT } from './config.ts';

/** The project's .env. */
export const ENV_FILE = join(CONFIG_ROOT, '.env');

/** Thrown when a secret the night needs is missing; it names the secret, never a value. */
export class MissingSecretError extends Error {
  readonly secret: string;

  constructor(secret: string, source: string) {
    super(`${secret} is not set (add it to ${source})`);
    this.name = 'MissingSecretError';
    this.secret = secret;
  }
}

/** Secret values by name. Only `require` and `get` hand out a value. */
export class Secrets {
  readonly #values: ReadonlyMap<string, string>;
  /** Where the values came from, for error messages. */
  readonly source: string;

  constructor(values: Readonly<Record<string, string | undefined>>, source = '.env') {
    const kept = new Map<string, string>();
    for (const [name, value] of Object.entries(values)) {
      if (value !== undefined && value.trim() !== '') kept.set(name, value.trim());
    }
    this.#values = kept;
    this.source = source;
  }

  /** Reads `path` (the project's .env by default). A missing file gives no secrets. */
  static load(path: string = ENV_FILE): Secrets {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Secrets({}, path);
      throw new Error(`${path} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`, { cause: error });
    }
    return new Secrets(parseEnv(text), path);
  }

  has(name: string): boolean {
    return this.#values.has(name);
  }

  get(name: string): string | undefined {
    return this.#values.get(name);
  }

  /** The value, or MissingSecretError. */
  require(name: string): string {
    const value = this.#values.get(name);
    if (value === undefined) throw new MissingSecretError(name, this.source);
    return value;
  }

  /** The names that have a value, sorted. */
  names(): string[] {
    return [...this.#values.keys()].sort((a, b) => a.localeCompare(b));
  }

  toString(): string {
    return `Secrets(${this.names().join(', ')})`;
  }

  toJSON(): { readonly secrets: readonly string[] } {
    return { secrets: this.names() };
  }

  [inspect.custom](): string {
    return this.toString();
  }
}
