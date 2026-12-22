import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { splitCommand } from './tools/process.ts';
import { PathRefusedError, realPathInside } from './tools/safe-path.ts';

/** The settings file read when no `--config` is given. */
export const DEFAULT_CONFIG_PATH = 'graveyard.yml';

/** Settings files must be inside this folder: the repository the crew runs from. */
export const CONFIG_ROOT = resolve(import.meta.dirname, '..');

/** The extensions a settings file may have. */
export const CONFIG_EXTENSIONS: readonly string[] = ['.yml', '.yaml'];

/** Thrown for any problem with a settings file; `problems` lists one line per problem. */
export class ConfigError extends Error {
  readonly source: string;
  readonly problems: readonly string[];

  constructor(source: string, problems: readonly string[]) {
    super(`${source} is invalid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.source = source;
    this.problems = problems;
  }
}

const nonEmpty = z.string().trim().min(1, 'must not be empty');
const positiveInt = z.number().int('must be a whole number').positive('must be greater than 0');

const relativePath = nonEmpty.refine(
  (value) => !value.startsWith('/') && !value.split('/').includes('..'),
  'must be a path inside the repo (relative, without "..")',
);

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const GITHUB_REPO = /^github\.com\/[\w.-]+\/[\w.-]+$/;

const issueType = z.enum(['MAINTAINABILITY', 'RELIABILITY'], {
  error: (issue) =>
    issue.input === 'SECURITY'
      ? 'SECURITY is not allowed: security issues always go to a person'
      : 'must be MAINTAINABILITY or RELIABILITY',
});

const model = nonEmpty;

/**
 * How the Omega agents (Scout, Prover, Reporter) reach their models: `anthropic`, Anthropic's API with ANTHROPIC_API_KEY
 * from .env; `claude_code`, one headless `claude -p` call per model request, on the Claude Code login of this machine.
 */
export const MODEL_PROVIDERS = ['anthropic', 'claude_code'] as const;
export type ModelProviderName = (typeof MODEL_PROVIDERS)[number];

/** Variables the crew sets itself; a target's `env` may not replace them. */
const RESERVED_ENV: readonly string[] = ['PATH', 'HOME', 'CI'];

/**
 * Environment settings for the target's tests and Stryker, locally and in its CI (like `TZ: UTC`). `null` leaves a
 * variable out: the crew's runs set NO_COLOR and FORCE_COLOR for plain output, and a target whose tests need colours
 * (Hono's check whether NO_COLOR is there at all) sets `NO_COLOR: null`.
 */
const targetEnv = z
  .record(
    z
      .string()
      .regex(ENV_NAME, 'must be an environment variable name, like TZ')
      .refine((name) => !RESERVED_ENV.includes(name), 'is set by the crew and cannot be changed here'),
    z
      .string()
      .refine((value) => !value.includes('\n'), 'must be one line')
      .nullable(),
  )
  .default({});

// A path in the target repo that may hold `*`, like packages/*/node_modules.
const cachePath = nonEmpty.refine(
  (value) => !value.startsWith('/') && !value.split('/').includes('..') && /^[\w.*/-]+$/.test(value),
  'must be a path inside the repo (relative, without ".."; letters, digits, . _ - / and *)',
);

/**
 * The crew's Vitest settings file for a target with `vitest` settings: `npm run target-ci` writes it into the target's
 * package folder, next to the target's own Vitest settings, and the test command, Stryker and the target's CI read it.
 */
export const CREW_VITEST_CONFIG = 'vitest.graveyard-shift.config.mts';

/** A Vitest project name or name pattern (`--project`), like main or jsx-*. */
const vitestProject = nonEmpty.regex(/^[\w.:@*-]+$/, 'must be a Vitest project name (letters, digits, . : @ _ - and *)');

// A glob of test files inside the package folder, like build/**.
const testGlob = nonEmpty.refine(
  (value) => !value.startsWith('/') && !value.split('/').includes('..') && /^[\w.*/-]+$/.test(value),
  'must be a glob inside the package folder (relative, without ".."; letters, digits, . _ - / and *)',
);

/**
 * Which of the target's Vitest tests the crew runs, when not all of them suit it (projects for another runtime, tests
 * that need a build first). They go into CREW_VITEST_CONFIG, so the tests, Stryker and the target's CI run the same ones.
 */
const vitestSettings = z.strictObject({
  /** The Vitest projects to run (like `--project main`); all by default. */
  projects: z.array(vitestProject).min(1, 'must list at least one project').optional(),
  /** Test files left out (globs), added to Vitest's own exclusions. */
  exclude: z.array(testGlob).min(1, 'must list at least one glob').optional(),
});

/** True when the test command reads `file` as its Vitest settings (`--config <file>` or `--config=<file>`). */
export function readsVitestConfig(testCommand: string, file: string): boolean {
  const words = testCommand.trim().split(/\s+/);
  return words.some((word, index) => word === `--config=${file}` || (word === '--config' && words[index + 1] === file));
}

/** True when the command can run without a shell (plain words: no quotes, pipes, redirects, variables or globs). */
function plainWords(command: string): boolean {
  if (command.trim() === '') return true; // reported as empty already
  try {
    splitCommand(command);
    return true;
  } catch {
    return false;
  }
}

/**
 * The project's own formatter, run from the repo root on the files the crew changed (their paths go after it), like
 * `npx prettier --write --ignore-unknown`. It must write the files in place.
 */
const formatCommand = nonEmpty.refine(plainWords, 'must be plain words: it runs without a shell (no quotes, pipes, redirects, variables or globs)');

/** Settings for the target's CI only (npm run target-ci); the night itself uses install_command. */
const targetCi = z.strictObject({
  /** The CI's install; install_command by default. Install no more than the tests need: CI sets the night's pace. */
  install_command: nonEmpty.optional(),
  /** The Node version the CI runs, like the target's own .nvmrc (`24.22.1`); 22.18 by default. */
  node_version: z.string().regex(/^\d+(\.\d+){0,2}$/, 'must be a Node version, like 24.22.1').optional(),
  /** What the CI keeps between runs (actions/cache), keyed by the hash of `key_files` (lockfiles). */
  cache: z
    .strictObject({
      paths: z.array(cachePath).min(1, 'must list at least one path'),
      key_files: z.array(relativePath).min(1, 'must list at least one file, like the lockfile'),
    })
    .optional(),
});

const settingsSchema = z.strictObject({
  repo: z.string().regex(GITHUB_REPO, 'must look like github.com/OWNER/NAME'),
  package_path: relativePath,
  install_command: nonEmpty,
  test_command: nonEmpty,
  test_runner: z.enum(['vitest', 'jest'], { error: 'must be vitest or jest' }),
  /** The project's own formatter, run on the changed files after each Writer run; the Prover fails unformatted files. */
  format_command: formatCommand.optional(),
  env: targetEnv,
  sonarqube_project: nonEmpty,
  /** The SonarQube Cloud organization key; the target's CI (templates/target-ci.yml) needs it. */
  sonarqube_organization: nonEmpty.optional(),
  base_branch: nonEmpty,
  allowed_paths: z.array(relativePath).min(1, 'must list at least one path'),
  /** Folders or files inside allowed_paths the crew leaves alone (code its test command does not reach). */
  excluded_paths: z.array(relativePath).default([]),
  issue_types: z.array(issueType).min(1, 'must list at least one issue type'),
  max_prs_per_night: positiveInt,
  max_lines_changed_per_fix: positiveInt,
  max_test_lines_per_file: positiveInt,
  budget_usd: z.number().positive('must be greater than 0'),
  stop_at: z.string().regex(HH_MM, 'must be a 24-hour time in quotes, like "06:55"'),
  min_hours: z.number().positive('must be greater than 0').max(24, 'must be at most 24'),
  report: z.strictObject({
    discord_webhook_env: z
      .string()
      .regex(ENV_NAME, 'must be an environment variable name, like DISCORD_WEBHOOK_URL'),
    /** The macOS voice (`say -v`) the Reporter reads the voice note in; the Mac's default voice when it is not installed. */
    voice: z.string().trim().min(1, 'must name a macOS voice, like Samantha').default('Samantha'),
  }),
  dry_run: z.boolean().default(false),
  /** Only the mutation survey for this target: no file jobs and no pull requests (for a fork without its CI yet). */
  survey_only: z.boolean().default(false),
  ci: targetCi.optional(),
  vitest: vitestSettings.optional(),
  models: z.strictObject({
    /** The agents' way to their models; Tirion (the Writer) is not affected. */
    provider: z.enum(MODEL_PROVIDERS, { error: 'must be anthropic or claude_code' }).default('anthropic'),
    writer: model,
    scout: model,
    gatekeeper: model,
    prover: model,
    reporter: model,
  }),
});

export const configSchema = settingsSchema.superRefine((settings, context) => {
  if (settings.vitest === undefined) return;
  if (settings.test_runner !== 'vitest') {
    context.addIssue({ code: 'custom', path: ['vitest'], message: 'is for Vitest only (test_runner is jest)' });
  } else if (!readsVitestConfig(settings.test_command, CREW_VITEST_CONFIG)) {
    context.addIssue({
      code: 'custom',
      path: ['test_command'],
      message: `must read the crew's Vitest settings when vitest is set: add --config ${CREW_VITEST_CONFIG}`,
    });
  }
});

export type GraveyardConfig = z.output<typeof configSchema>;

function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') {
      out += `[${String(key)}]`;
    } else {
      out += out === '' ? String(key) : `.${String(key)}`;
    }
  }
  return out;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    const where = issue.path.length > 0 ? ` in ${formatPath(issue.path)}` : '';
    return `unknown setting${issue.keys.length > 1 ? 's' : ''}${where}: ${issue.keys.join(', ')}`;
  }
  const where = issue.path.length > 0 ? formatPath(issue.path) : '(top level)';
  // A bad key in a mapping (like env's names) carries its own reason inside.
  const message = issue.code === 'invalid_key' ? (issue.issues[0]?.message ?? issue.message) : issue.message;
  return `${where}: ${message}`;
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'a mapping' : `a ${typeof value}`;
}

function expectedName(expected: string): string {
  if (expected === 'array') return 'a list';
  if (expected === 'object') return 'a mapping';
  return `a ${expected}`;
}

/** Validates already-parsed settings. `source` names the file in error messages. */
export function validateConfig(data: unknown, source = DEFAULT_CONFIG_PATH): GraveyardConfig {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new ConfigError(source, [`expected a mapping of settings, got ${typeName(data)}`]);
  }
  const result = configSchema.safeParse(data, {
    error: (issue) => {
      if (issue.code === 'invalid_type' && issue.input === undefined) return 'is required';
      if (issue.code === 'invalid_type') {
        return `must be ${expectedName(issue.expected)}, got ${typeName(issue.input)}`;
      }
      return undefined;
    },
  });
  if (!result.success) {
    throw new ConfigError(source, result.error.issues.map(describeIssue));
  }
  return result.data;
}

/** Parses and validates the text of a settings file. */
export function parseConfig(text: string, source = DEFAULT_CONFIG_PATH): GraveyardConfig {
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new ConfigError(
      source,
      doc.errors.map((error) => `YAML syntax error: ${error.message.split('\n')[0] ?? error.code}`),
    );
  }
  if (doc.contents === null) {
    throw new ConfigError(source, ['the file is empty']);
  }
  return validateConfig(doc.toJS(), source);
}

function readFailureReason(error: unknown): string {
  if (error instanceof PathRefusedError) return error.message;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case 'ENOENT':
      return 'file not found (copy the sample graveyard.yml or pass --config)';
    case 'EISDIR':
      return 'is a directory, not a file';
    case 'EACCES':
      return 'permission denied';
    case 'ENOTDIR':
      return 'a folder in the path is a file';
    case 'ELOOP':
      return 'too many symbolic links (a link loop?)';
    default:
      return `cannot be read (${code ?? String(error)})`;
  }
}

/**
 * Reads, parses and validates a settings file (default `graveyard.yml`). The file must be a .yml or .yaml file
 * whose real path is inside the repository (CONFIG_ROOT); anything else is refused before it is read.
 */
export function loadConfig(path = DEFAULT_CONFIG_PATH): GraveyardConfig {
  let text: string;
  try {
    const realPath = realPathInside(path, { root: CONFIG_ROOT, rootName: 'the repository', extensions: CONFIG_EXTENSIONS });
    text = readFileSync(realPath, 'utf8');
  } catch (error) {
    throw new ConfigError(path, [readFailureReason(error)]);
  }
  return parseConfig(text, path);
}
