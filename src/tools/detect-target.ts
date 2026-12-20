// What `npm run onboard` finds in a checkout of a target repo (docs/plan.md §5 step 13): its package manager and install
// command, its test runner and test command, the package folder the night works in (a monorepo's package with the most
// source), the Node version its own files ask for, its own formatter (from its CI and scripts), and what a person should
// check before the first night. Then the target's settings file (targets/<name>.yml), written like the hand-made ones
// and checked with the settings schema.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CREW_VITEST_CONFIG, type GraveyardConfig, parseConfig } from '../config.ts';
import type { TestRunner } from './stryker.ts';

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

/** Thrown when the checkout is not something the crew can work on (no tests it knows how to run, no source folder). */
export class DetectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DetectError';
  }
}

export interface Detected {
  readonly packageManager: PackageManager;
  /** From package.json's `packageManager` (`pnpm@12.6.0`), when it names one. */
  readonly packageManagerVersion?: string;
  /** The lockfile at the repo root, when there is one. */
  readonly lockfile?: string;
  readonly installCommand: string;
  readonly testRunner: TestRunner;
  readonly testCommand: string;
  /** `.` for a single-package repo. */
  readonly packagePath: string;
  readonly allowedPaths: readonly string[];
  /** Variables the package's test script sets (`cross-env TZ=UTC jest`). */
  readonly env: Readonly<Record<string, string>>;
  /** From .nvmrc, .node-version or .tool-versions, with the file it came from. */
  readonly node?: { readonly version: string; readonly file: string };
  /** What the target's CI keeps between runs (none for npm: `npm ci` starts from an empty node_modules). */
  readonly cache?: { readonly paths: readonly string[]; readonly key_files: readonly string[] };
  /** The project's own formatter, from its CI and package.json's scripts (`format_command`); none when neither names one. */
  readonly format?: DetectedFormat;
  /** Things a person should check before the first night, one line each. */
  readonly notes: readonly string[];
}

export type Formatter = 'vp' | 'oxfmt' | 'prettier' | 'biome' | 'dprint';

export interface DetectedFormat {
  readonly formatter: Formatter;
  /** `format_command`: the formatter writing the files it is given, through the package manager. */
  readonly command: string;
  /** Where its format check was found, like `.github/workflows/check.yml: yarn lint → oxfmt --check .`. */
  readonly source: string;
}

export interface DetectOptions {
  /** The package folder, when the person names it (`--package-path`). */
  readonly packagePath?: string;
}

interface PackageJson {
  readonly packageManager?: unknown;
  readonly workspaces?: unknown;
  readonly scripts?: Readonly<Record<string, unknown>>;
  readonly dependencies?: Readonly<Record<string, unknown>>;
  readonly devDependencies?: Readonly<Record<string, unknown>>;
}

const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
];
const CODE_FILE = /\.(c|m)?(t|j)sx?$/;
const TEST_FILE = /(\.|_)(test|spec)\.(c|m)?(t|j)sx?$|\.d\.(c|m)?ts$/;
const SKIPPED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '__tests__', '__mocks__']);
const NODE_VERSION = /^v?(\d+(?:\.\d+){0,2})$/;
/** A variable a test script sets, like TZ=UTC; quotes are taken off. */
const ENV_ASSIGNMENT = /^([A-Z_][A-Z0-9_]*)=['"]?([\w./:@-]*)['"]?$/;
/** Vitest's settings files, in the order Vitest looks for them. */
export const VITEST_CONFIGS: readonly string[] = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.js', 'vitest.config.mjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

function readPackageJson(dir: string): PackageJson | undefined {
  const path = join(dir, 'package.json');
  if (!existsSync(path)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? data : undefined;
  } catch {
    throw new DetectError(`${path} is not valid JSON`);
  }
}

function dependencyNames(pkg: PackageJson | undefined): Set<string> {
  return new Set([...Object.keys(pkg?.dependencies ?? {}), ...Object.keys(pkg?.devDependencies ?? {})]);
}

/** `text` without the slashes at its end (a loop, not a regular expression: no backtracking on long input). */
export function withoutTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end -= 1;
  return text.slice(0, end);
}

const MANAGER_NAMES: readonly string[] = ['npm', 'yarn', 'pnpm', 'bun'];

/** `pnpm@12.6.0+sha512.…` → pnpm and 12.6.0; undefined for anything else. */
export function parsePackageManagerField(value: unknown): { name: PackageManager; version?: string } | undefined {
  if (typeof value !== 'string') return undefined;
  const [spec = '', ...hash] = value.trim().split('+');
  if (hash.length > 1) return undefined;
  const at = spec.indexOf('@');
  const name = at === -1 ? spec : spec.slice(0, at);
  if (!MANAGER_NAMES.includes(name)) return undefined;
  if (at === -1) return { name: name as PackageManager };
  const version = spec.slice(at + 1);
  return /^\d+\.\d+\.\d+(?:[-.][\w.-]*)?$/.test(version) ? { name: name as PackageManager, version } : undefined;
}

function detectManager(repoDir: string, root: PackageJson | undefined): Pick<Detected, 'packageManager' | 'packageManagerVersion' | 'lockfile'> {
  const field = parsePackageManagerField(root?.packageManager);
  const found = LOCKFILES.filter(([file]) => existsSync(join(repoDir, file)));
  const packageManager = field?.name ?? found[0]?.[1] ?? 'npm';
  const lockfile = found.find(([, manager]) => manager === packageManager)?.[0];
  return {
    packageManager,
    ...(field?.version === undefined ? {} : { packageManagerVersion: field.version }),
    ...(lockfile === undefined ? {} : { lockfile }),
  };
}

function isYarnBerry(repoDir: string, version: string | undefined): boolean {
  if (version !== undefined) return Number(version.split('.')[0]) >= 2;
  return existsSync(join(repoDir, '.yarnrc.yml'));
}

/**
 * The install command, plain words (the night runs it without a shell): the lockfile as it is, through corepack for
 * yarn (the version package.json names, like the other targets), npx for bun, and npx for pnpm when package.json names
 * its version (corepack 0.29 can neither verify nor start pnpm 12; npx runs the named version with any Node).
 */
export function installCommand(repoDir: string, manager: Pick<Detected, 'packageManager' | 'packageManagerVersion' | 'lockfile'>): string {
  const locked = manager.lockfile !== undefined;
  switch (manager.packageManager) {
    case 'pnpm':
      return `${manager.packageManagerVersion === undefined ? 'corepack pnpm' : `npx --yes pnpm@${manager.packageManagerVersion}`} install${locked ? ' --frozen-lockfile' : ''}`;
    case 'yarn':
      if (!locked) return 'corepack yarn install';
      return `corepack yarn install ${isYarnBerry(repoDir, manager.packageManagerVersion) ? '--immutable' : '--frozen-lockfile'}`;
    case 'bun':
      return `npx --yes bun${manager.packageManagerVersion === undefined ? '' : `@${manager.packageManagerVersion}`} install${locked ? ' --frozen-lockfile' : ''}`;
    case 'npm':
      return locked ? 'npm ci' : 'npm install';
  }
}

/** The folders a workspace pattern names: `packages/*` lists one level, anything else is taken as it is. */
function expandPattern(repoDir: string, pattern: string): string[] {
  const clean = posix.normalize(withoutTrailingSlashes(pattern).replace(/^\.\//, ''));
  if (clean.startsWith('!') || clean.startsWith('..') || clean.startsWith('/')) return [];
  const star = clean.indexOf('*');
  if (star === -1) return [clean];
  const parent = clean.slice(0, clean.lastIndexOf('/', star) + 1).replace(/\/$/, '');
  const dir = join(repoDir, parent);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIPPED_DIRS.has(entry.name))
    .map((entry) => (parent === '' ? entry.name : `${parent}/${entry.name}`))
    .sort((a, b) => a.localeCompare(b));
}

/** The workspace patterns of package.json (`workspaces`) and pnpm-workspace.yaml (`packages`). */
function workspacePatterns(repoDir: string, root: PackageJson | undefined): string[] {
  const patterns: string[] = [];
  const field = root?.workspaces;
  const list: unknown = Array.isArray(field) ? field : (field as { packages?: unknown } | undefined)?.packages;
  if (Array.isArray(list)) patterns.push(...list.filter((item): item is string => typeof item === 'string'));
  const pnpmFile = join(repoDir, 'pnpm-workspace.yaml');
  if (existsSync(pnpmFile)) {
    const data = parseYaml(readFileSync(pnpmFile, 'utf8')) as { packages?: unknown } | null;
    if (Array.isArray(data?.packages)) patterns.push(...data.packages.filter((item): item is string => typeof item === 'string'));
  }
  return patterns;
}

/** How many source files (not tests, not declarations) a folder holds, at any depth. */
export function countSourceFiles(dir: string): number {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith('.')) count += countSourceFiles(join(dir, entry.name));
    } else if (CODE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
      count += 1;
    }
  }
  return count;
}

function sourceFolder(packageDir: string): string | undefined {
  return ['src', 'lib'].find((name) => countSourceFiles(join(packageDir, name)) > 0);
}

/** Vitest or Jest from a package's dependencies (Vite+ runs Vitest); both: the one its test script runs. */
function runnerOf(pkg: PackageJson | undefined, fallback?: PackageJson): TestRunner | undefined {
  const deps = dependencyNames(pkg);
  const vitest = deps.has('vitest') || deps.has('vite-plus');
  const jest = deps.has('jest') || deps.has('ts-jest');
  if (vitest && jest) {
    const script = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test : '';
    return /\bjest\b/.test(script) && !/\bvitest\b|\bvp test\b/.test(script) ? 'jest' : 'vitest';
  }
  if (vitest) return 'vitest';
  if (jest) return 'jest';
  return fallback === undefined ? undefined : runnerOf(fallback);
}

interface Candidate {
  readonly path: string;
  readonly runner: TestRunner;
  readonly sources: number;
  readonly pkg: PackageJson | undefined;
}

function candidates(repoDir: string, root: PackageJson | undefined): Candidate[] {
  const paths = ['.', ...workspacePatterns(repoDir, root).flatMap((pattern) => expandPattern(repoDir, pattern))];
  const seen = new Set<string>();
  const found: Candidate[] = [];
  for (const path of paths) {
    if (seen.has(path)) continue;
    seen.add(path);
    const dir = join(repoDir, path);
    const pkg = readPackageJson(dir);
    if (pkg === undefined) continue;
    const runner = runnerOf(pkg, path === '.' ? undefined : root);
    const folder = sourceFolder(dir);
    if (runner === undefined || folder === undefined) continue;
    found.push({ path, runner, sources: countSourceFiles(join(dir, folder)), pkg });
  }
  return found;
}

/** The test script's command that runs the test runner, split from the steps around it (`tsc … && vp test --run`). */
function runnerSegment(script: string): string | undefined {
  return script
    .split(/&&|\|\||;/)
    .map((part) => part.trim())
    .find((part) => /(^|\s)(vitest|jest|vp test)(\s|$)/.test(part));
}

/** The environment variables a test command sets before its program (`cross-env TZ=UTC jest`, `ENV=node vitest`). */
export function scriptEnv(segment: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const word of segment.split(/\s+/)) {
    if (word === 'cross-env' || word === 'env') continue;
    const match = ENV_ASSIGNMENT.exec(word);
    if (match === null) break;
    env[match[1] ?? ''] = match[2] ?? '';
  }
  return env;
}

function readNodeVersion(repoDir: string): Detected['node'] {
  for (const file of ['.nvmrc', '.node-version']) {
    const path = join(repoDir, file);
    if (!existsSync(path)) continue;
    const match = NODE_VERSION.exec(readFileSync(path, 'utf8').trim());
    if (match?.[1] !== undefined) return { version: match[1], file };
  }
  const tools = join(repoDir, '.tool-versions');
  if (existsSync(tools)) {
    for (const line of readFileSync(tools, 'utf8').split('\n')) {
      const [tool, version] = line.trim().split(/\s+/);
      const match = NODE_VERSION.exec(version ?? '');
      if ((tool === 'nodejs' || tool === 'node') && match?.[1] !== undefined) return { version: match[1], file: '.tool-versions' };
    }
  }
  return undefined;
}

/** A note when the package's Vitest settings define projects: the test command runs every one of them. */
function vitestProjectsNote(packageDir: string, packagePath: string): string | undefined {
  const file = VITEST_CONFIGS.find((name) => existsSync(join(packageDir, name)));
  if (file === undefined) return undefined;
  const text = readFileSync(join(packageDir, file), 'utf8');
  if (!/\b(projects|workspace)\s*:/.test(text)) return undefined;
  const names = [...text.matchAll(/\bname:\s*['"]([\w.:-]+)['"]/g)].map((match) => match[1] ?? '');
  const shown = posix.join(packagePath, file);
  return `${shown} defines Vitest projects${names.length === 0 ? '' : ` (${names.join(', ')})`}: the test command runs them all; if some need another runtime, name the ones to run in vitest.projects (and add --config ${CREW_VITEST_CONFIG} to test_command) and run it once by hand`;
}

/** The formatters onboard knows, each found by a command a script or a CI step runs. */
const FORMATTER_PATTERNS: readonly (readonly [Formatter, RegExp])[] = [
  ['vp', /(^|\s)vp\s+(fmt|check)(\s|$)/],
  ['oxfmt', /(^|\s)oxfmt(\s|$)/],
  ['prettier', /(^|\s)prettier(\s|$)/],
  ['biome', /(^|\s)biome\s+(format|check|ci)(\s|$)/],
  ['dprint', /(^|\s)dprint\s+(check|fmt)(\s|$)/],
];

/** Each formatter writing the files it is given, quiet about a file it ignores or cannot format. */
const FORMATTER_WORDS: Readonly<Record<Formatter, string>> = {
  vp: 'vp fmt --no-error-on-unmatched-pattern',
  oxfmt: 'oxfmt --no-error-on-unmatched-pattern',
  prettier: 'prettier --write --ignore-unknown',
  biome: 'biome format --write --no-errors-on-unmatched',
  dprint: 'dprint fmt --allow-no-files',
};

/** How many scripts deep a CI step is followed (`npm test` → `npm run lint` → `eslint .`). */
const MAX_SCRIPT_DEPTH = 6;
const MAX_SHOWN_CHARS = 80;

/** One command a CI step or a script runs, and the way there. */
interface Reached {
  readonly segment: string;
  readonly via: readonly string[];
}

/** The commands of a shell line, one by one: split at `&&`, `||`, `;`, `|` and new lines. */
export function commandSegments(text: string): string[] {
  return text
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** A segment's words without what runs before the program: `cross-env`, `env` and variables (`TZ=UTC`). */
function programWords(segment: string): string[] {
  const words = segment.split(/\s+/).filter((word) => word !== '');
  let start = 0;
  while (start < words.length && (words[start] === 'cross-env' || words[start] === 'env' || /^[A-Za-z_]\w*=/.test(words[start] ?? ''))) start += 1;
  return words.slice(start);
}

/** The package.json script a command runs (`npm test`, `pnpm run format`, `yarn lint`, `corepack yarn lint`), if any. */
export function scriptCalled(segment: string, scripts: Readonly<Record<string, string>>): string | undefined {
  const words = programWords(segment);
  if (words[0] === 'corepack') words.shift();
  const [manager, ...rest] = words;
  if (manager === undefined || !MANAGER_NAMES.includes(manager)) return undefined;
  const args = rest.filter((word) => !word.startsWith('-'));
  let name = args[0];
  if (name === 'run' || name === 'run-script') name = args[1];
  if (name === 't') name = 'test';
  return name !== undefined && Object.hasOwn(scripts, name) ? name : undefined;
}

/** The `run:` lines of the repo's workflows, with their file; the crew's own workflow left out. */
function workflowRuns(repoDir: string): { readonly file: string; readonly run: string }[] {
  const dir = join(repoDir, '.github', 'workflows');
  if (!existsSync(dir)) return [];
  const runs: { file: string; run: string }[] = [];
  const files = readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name) && name !== 'graveyard-shift.yml')
    .sort((a, b) => a.localeCompare(b));
  for (const name of files) {
    let data: unknown;
    try {
      data = parseYaml(readFileSync(join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    const jobs = (data as { jobs?: unknown } | null)?.jobs;
    if (typeof jobs !== 'object' || jobs === null) continue;
    for (const job of Object.values(jobs as Record<string, unknown>)) {
      const steps = (job as { steps?: unknown } | null)?.steps;
      if (!Array.isArray(steps)) continue;
      for (const step of steps) {
        const run = (step as { run?: unknown } | null)?.run;
        if (typeof run === 'string') runs.push({ file: `.github/workflows/${name}`, run });
      }
    }
  }
  return runs;
}

/** Every command the starts run, following the package.json scripts they call. */
function reach(starts: readonly Reached[], scripts: Readonly<Record<string, string>>): Reached[] {
  const reached: Reached[] = [];
  const queue = [...starts];
  const expanded = new Set<string>();
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    reached.push(next);
    const name = scriptCalled(next.segment, scripts);
    if (name === undefined || expanded.has(name) || next.via.length > MAX_SCRIPT_DEPTH) continue;
    expanded.add(name);
    for (const segment of commandSegments(scripts[name] ?? '')) queue.push({ segment, via: [...next.via, next.segment] });
  }
  return reached;
}

function shown(segment: string): string {
  return segment.length > MAX_SHOWN_CHARS ? `${segment.slice(0, MAX_SHOWN_CHARS - 1)}…` : segment;
}

/** The formatter a command runs; ESLint counts as Prettier when it runs eslint-plugin-prettier. */
function formatterOf(segment: string, prettierThroughEslint: boolean): Formatter | undefined {
  const words = programWords(segment).join(' ');
  const found = FORMATTER_PATTERNS.find(([, pattern]) => pattern.test(words))?.[0];
  if (found !== undefined) return found;
  return prettierThroughEslint && /(^|\s)eslint(\s|$)/.test(words) ? 'prettier' : undefined;
}

/** True when the command checks the format rather than writing it (`--check`, `vp check`, ESLint without `--fix`). */
function checksFormat(segment: string): boolean {
  if (/(^|\s)(--fix|--write)(\s|=|$)/.test(segment)) return false;
  return /(^|\s)(--check|--list-different|-l)(\s|$)|(^|\s)(vp\s+check|biome\s+ci|biome\s+check|dprint\s+check|eslint)(\s|$)/.test(segment);
}

/**
 * The project's own formatter: the one its CI's format check runs (through the package.json scripts it calls), else one
 * its CI runs at all, else one a script runs (a check first). Its command runs from the repo root on the files the crew
 * changed, through the package manager like test_command.
 */
export function detectFormat(repoDir: string, root: PackageJson | undefined, manager: PackageManager): DetectedFormat | undefined {
  const scripts = Object.fromEntries(Object.entries(root?.scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const throughEslint = dependencyNames(root).has('eslint-plugin-prettier');
  const fromCi = reach(
    workflowRuns(repoDir).flatMap(({ file, run }) => commandSegments(run).map((segment) => ({ segment, via: [file] }))),
    scripts,
  );
  const fromScripts = Object.entries(scripts).flatMap(([name, text]) => commandSegments(text).map((segment) => ({ segment, via: [`package.json script "${name}"`] })));
  const checks = (list: readonly Reached[]): Reached[] => list.filter((candidate) => checksFormat(candidate.segment));
  for (const candidate of [...checks(fromCi), ...fromCi, ...checks(fromScripts), ...fromScripts]) {
    const formatter = formatterOf(candidate.segment, throughEslint);
    if (formatter === undefined) continue;
    const prefix = manager === 'yarn' ? 'corepack yarn' : 'npx';
    const [where, ...steps] = candidate.via;
    const chain = [...steps, candidate.segment].map(shown).join(' → ');
    const eslint = formatter === 'prettier' && !/(^|\s)prettier(\s|$)/.test(candidate.segment) ? ' (eslint-plugin-prettier)' : '';
    return { formatter, command: `${prefix} ${FORMATTER_WORDS[formatter]}`, source: `${where ?? 'package.json'}: ${chain}${eslint}` };
  }
  return undefined;
}

/** The settings every new target starts with (like targets/cron-parser.yml); a person tunes them after a first night. */
export const TARGET_DEFAULTS = {
  issue_types: ['MAINTAINABILITY', 'RELIABILITY'],
  max_prs_per_night: 8,
  max_lines_changed_per_fix: 120,
  max_test_lines_per_file: 300,
  budget_usd: 15,
  stop_at: '06:55',
  min_hours: 6,
  discord_webhook_env: 'DISCORD_WEBHOOK_URL',
  models: { writer: 'claude-sonnet-5-5', scout: 'claude-haiku-5-5', gatekeeper: 'claude-haiku-5-5', prover: 'claude-sonnet-5-5', reporter: 'claude-opus-5-5' },
} as const;

/** SonarQube Cloud's key for a GitHub repo it imports: `OWNER_NAME`. */
export function sonarProjectKey(slug: string): string {
  return slug.replace('/', '_');
}

/** SonarQube Cloud's organization key for a GitHub account it imports: the login in lower case. */
export function sonarOrganization(slug: string): string {
  return (slug.split('/')[0] ?? '').toLowerCase();
}

/** A YAML scalar: plain when that reads back as the same string, else double-quoted (JSON is valid YAML). */
export function yamlScalar(value: string): string {
  const plain = /^[\w./@][\w./@ +=-]*$/.test(value) && !value.endsWith(' ') && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(value) && !/^[\d.+-]+$/.test(value);
  return plain ? value : JSON.stringify(value);
}

function yamlList(values: readonly string[]): string {
  return `[${values.map(yamlScalar).join(', ')}]`;
}

export interface TargetFileInput {
  /** OWNER/NAME of the repo the fork comes from. */
  readonly upstream: string;
  /** OWNER/NAME of the fork the crew works on. */
  readonly fork: string;
  readonly baseBranch: string;
  readonly detected: Detected;
  /** The command that wrote it, for the file's first line. */
  readonly command: string;
  /** YYYY-MM-DD. */
  readonly date: string;
  /** The file's name, for error messages. */
  readonly source: string;
}

/** targets/<name>.yml for a new target, with what was found in its comments; checked against the settings schema. */
export function renderTargetFile(input: TargetFileInput): { readonly text: string; readonly config: GraveyardConfig } {
  const { detected } = input;
  const found = [
    `${detected.packageManager}${detected.packageManagerVersion === undefined ? '' : ` ${detected.packageManagerVersion}`}${detected.lockfile === undefined ? ' (no lockfile)' : ` (${detected.lockfile})`}`,
    detected.testRunner === 'vitest' ? 'Vitest' : 'Jest',
    `package folder ${detected.packagePath}`,
    `base branch ${input.baseBranch}`,
    detected.node === undefined ? 'no Node version file' : `Node ${detected.node.version} (${detected.node.file})`,
  ];
  const envEntries = Object.entries(detected.env);
  const lines = [
    `# Our fork of ${input.upstream}, written by \`${input.command}\` on ${input.date}.`,
    `# Found: ${found.join(', ')}.`,
    ...(detected.notes.length === 0 ? [] : ['# Check before the first night:', ...detected.notes.map((note) => `#   - ${note}`)]),
    `# Use with \`npm run night -- --dry-run --config ${input.source}\` (one --only file is a short test run).`,
    '# See docs/design.md, "The input"; graveyard.yml documents every setting.',
    `repo: github.com/${input.fork}`,
    `package_path: ${yamlScalar(detected.packagePath)}`,
    `install_command: ${yamlScalar(detected.installCommand)}`,
    `test_command: ${yamlScalar(detected.testCommand)}`,
    `test_runner: ${detected.testRunner}`,
    detected.format === undefined
      ? "# format_command: no formatter found in its CI or package.json's scripts; name the project's own here"
      : `format_command: ${yamlScalar(detected.format.command)}   # its format check: ${detected.format.source}`,
    `env: {${envEntries.length === 0 ? '' : ` ${envEntries.map(([name, value]) => `${name}: ${yamlScalar(value)}`).join(', ')} `}}`,
    `sonarqube_project: ${yamlScalar(sonarProjectKey(input.fork))}`,
    `sonarqube_organization: ${yamlScalar(sonarOrganization(input.fork))}`,
    `base_branch: ${yamlScalar(input.baseBranch)}`,
    `allowed_paths: ${yamlList(detected.allowedPaths)}`,
    `issue_types: ${yamlList(TARGET_DEFAULTS.issue_types)}`,
    `max_prs_per_night: ${String(TARGET_DEFAULTS.max_prs_per_night)}`,
    `max_lines_changed_per_fix: ${String(TARGET_DEFAULTS.max_lines_changed_per_fix)}`,
    `max_test_lines_per_file: ${String(TARGET_DEFAULTS.max_test_lines_per_file)}`,
    `budget_usd: ${String(TARGET_DEFAULTS.budget_usd)}`,
    `stop_at: "${TARGET_DEFAULTS.stop_at}"`,
    `min_hours: ${String(TARGET_DEFAULTS.min_hours)}`,
    `report: { discord_webhook_env: ${TARGET_DEFAULTS.discord_webhook_env} }`,
    'dry_run: false',
    'survey_only: false',
    ...(detected.node === undefined && detected.cache === undefined
      ? []
      : [
          'ci:                                      # the fork\'s CI only (templates/target-ci.yml)',
          ...(detected.node === undefined ? [] : [`  node_version: ${JSON.stringify(detected.node.version)}   # ${detected.node.file}`]),
          ...(detected.cache === undefined
            ? []
            : ['  cache:', `    paths: ${yamlList(detected.cache.paths)}`, `    key_files: ${yamlList(detected.cache.key_files)}`]),
        ]),
    'models:',
    ...Object.entries(TARGET_DEFAULTS.models).map(([role, model]) => `  ${role}: ${model}`),
    '',
  ];
  const text = lines.join('\n');
  return { text, config: parseConfig(text, input.source) };
}

/** What the crew needs to know about the checkout at `repoDir` (a clone of the target's default branch). */
export function detectTarget(repoDir: string, options: DetectOptions = {}): Detected {
  const root = readPackageJson(repoDir);
  if (root === undefined) throw new DetectError('there is no package.json at the repo root: the crew works on JavaScript and TypeScript repos');
  const manager = detectManager(repoDir, root);
  const found = candidates(repoDir, root);
  const notes: string[] = [];
  let chosen: Candidate | undefined;
  if (options.packagePath !== undefined) {
    const path = posix.normalize(withoutTrailingSlashes(options.packagePath)) || '.';
    const pkg = readPackageJson(join(repoDir, path));
    if (pkg === undefined) throw new DetectError(`--package-path ${path} has no package.json`);
    const runner = runnerOf(pkg, root);
    const folder = sourceFolder(join(repoDir, path));
    if (runner === undefined) throw new DetectError(`${path} uses neither Vitest nor Jest: the crew's Stryker runs only those`);
    if (folder === undefined) throw new DetectError(`${path} has no src/ or lib/ folder with source files`);
    chosen = { path, runner, sources: countSourceFiles(join(repoDir, path, folder)), pkg };
  } else {
    const rootCandidate = found.find((candidate) => candidate.path === '.');
    chosen = rootCandidate ?? [...found].sort((a, b) => b.sources - a.sources)[0];
    if (chosen === undefined) {
      throw new DetectError('no package uses Vitest or Jest with a src/ or lib/ folder: the crew needs one (name it with --package-path when it is there)');
    }
    const others = found.filter((candidate) => candidate.path !== chosen?.path).map((candidate) => candidate.path);
    if (others.length > 0) notes.push(`other packages with tests: ${others.slice(0, 8).join(', ')}${others.length > 8 ? ', …' : ''}; choose one with --package-path`);
  }
  const packageDir = join(repoDir, chosen.path);
  const folder = sourceFolder(packageDir) ?? 'src';
  const script = typeof chosen.pkg?.scripts?.test === 'string' ? chosen.pkg.scripts.test : '';
  const segment = runnerSegment(script);
  const env = segment === undefined ? {} : scriptEnv(segment);
  const runnerWords = chosen.runner === 'vitest' ? 'vitest run' : 'jest';
  const testCommand = manager.packageManager === 'yarn' ? `corepack yarn ${runnerWords}` : `npx ${runnerWords}`;
  if (script === '') notes.push(`${posix.join(chosen.path, 'package.json')} has no test script: check that \`${testCommand}\` runs its tests`);
  else if (segment !== undefined && segment !== script.trim()) notes.push(`its test script also runs more than the tests (\`${script}\`); the night runs only \`${testCommand}\``);
  const projects = chosen.runner === 'vitest' ? vitestProjectsNote(packageDir, chosen.path) : undefined;
  if (projects !== undefined) notes.push(projects);
  if (manager.packageManager === 'bun') notes.push('bun is not set up by the target CI (setup-node only): the install runs through npx');
  const node = readNodeVersion(repoDir);
  const cachePaths = chosen.path === '.' ? ['node_modules'] : ['node_modules', posix.join(chosen.path, 'node_modules')];
  if (manager.packageManager === 'yarn' && isYarnBerry(repoDir, manager.packageManagerVersion)) cachePaths.unshift('.yarn/cache');
  const cache = manager.packageManager === 'npm' || manager.lockfile === undefined ? undefined : { paths: cachePaths, key_files: [manager.lockfile] };
  const format = detectFormat(repoDir, root, manager.packageManager);
  return {
    ...manager,
    installCommand: installCommand(repoDir, manager),
    testRunner: chosen.runner,
    testCommand,
    packagePath: chosen.path,
    allowedPaths: [`${folder}/`],
    env,
    ...(node === undefined ? {} : { node }),
    ...(cache === undefined ? {} : { cache }),
    ...(format === undefined ? {} : { format }),
    notes,
  };
}
