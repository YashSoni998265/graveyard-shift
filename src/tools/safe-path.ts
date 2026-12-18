// Paths that come from the command line (`--config`, the practice script's file) may only name files inside one
// folder: the real path is resolved (symbolic links and `..` included) and must lie under the folder's real path,
// and the file must have one of the allowed extensions. An agent or a typo cannot make the crew read anything else.
import { realpathSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

/** A path the rules refuse; the message says why, ready to show to a person. */
export class PathRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathRefusedError';
  }
}

export interface InsideOptions {
  /** The folder the file must be inside. */
  readonly root: string;
  /** How messages name the folder, like "the repository". */
  readonly rootName: string;
  /** Allowed extensions with their dot, like ".yml"; compared exactly. */
  readonly extensions: readonly string[];
  /** Where a relative path starts; default the working directory. */
  readonly base?: string;
}

function describeExtensions(extensions: readonly string[]): string {
  if (extensions.length === 1) return `a ${extensions[0] ?? ''} file`;
  return `a ${extensions.slice(0, -1).join(', ')} or ${extensions.at(-1) ?? ''} file`;
}

function isInside(candidate: string, root: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix);
}

/**
 * Returns the real path of `path` when it names a file inside `options.root` with an allowed extension. Throws
 * PathRefusedError when the rules refuse it, and the file system's own error (ENOENT, ELOOP, …) when a path inside
 * the folder cannot be resolved. A path outside the folder gets the same refusal whether or not the file exists.
 */
export function realPathInside(path: string, options: InsideOptions): string {
  const where = `${options.rootName} (${options.root})`;
  const kind = describeExtensions(options.extensions);
  if (path.trim() === '') throw new PathRefusedError('the path is empty');
  if (path.includes('\0')) throw new PathRefusedError('the path contains a NUL character');
  if (!options.extensions.includes(extname(path))) throw new PathRefusedError(`must be ${kind}`);

  const lexicalRoot = resolve(options.root);
  const realRoot = realpathSync(lexicalRoot);
  const lexical = resolve(options.base ?? process.cwd(), path);
  const lexicallyInside = isInside(lexical, lexicalRoot) || isInside(lexical, realRoot);
  const outside = new PathRefusedError(`is outside ${where}; only files inside it are accepted`);

  let real: string;
  try {
    real = realpathSync(lexical);
  } catch (error) {
    // The same answer whether or not a file outside the folder exists.
    if (!lexicallyInside) throw outside;
    throw error;
  }
  if (!isInside(real, realRoot)) {
    if (!lexicallyInside) throw outside;
    throw new PathRefusedError(`resolves to ${real}, which is outside ${where}; only files inside it are accepted`);
  }
  if (!options.extensions.includes(extname(real))) {
    throw new PathRefusedError(`resolves to ${real}, which is not ${kind}`);
  }
  return real;
}
