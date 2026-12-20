// The target's CI (docs/plan.md §5 step 13; design decisions 8 and 11): templates/target-ci.yml filled in from a
// target's settings, plus the Stryker→SonarQube converter the workflow runs. Both go into the target repo:
//
//   .github/workflows/graveyard-shift.yml        the workflow
//   .github/graveyard-shift/stryker-to-sonar.mts a copy of src/tools/stryker-to-sonar.ts (Node runs it as it is;
//                                                .mts, so it is an ES module even in a CommonJS package)
//
// and, for a target with `vitest` settings (the Vitest projects to run, the test files to leave out):
//
//   <package_path>/vitest.graveyard-shift.config.mts  the target's own Vitest settings with those (test_command reads it
//                                                with --config; the crew's Stryker finds it in the package folder)
//   .github/graveyard-shift/stryker.config.json  the CI's Stryker settings: load that Vitest file (Stryker's command line
//                                                has no option for it)
//
// Every value goes into the workflow as a JSON string or after a strict check, and no value may hold a GitHub
// expression (`${{`) or a line break, so a settings file cannot add steps or read the target's secrets.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { CREW_VITEST_CONFIG, type GraveyardConfig } from '../config.ts';
import { VITEST_CONFIGS } from './detect-target.ts';
import { STRYKER_VERSION, type TestRunner } from './stryker.ts';

export const TEMPLATE_PATH = resolve(import.meta.dirname, '..', '..', 'templates', 'target-ci.yml');
export const CONVERTER_PATH = resolve(import.meta.dirname, 'stryker-to-sonar.ts');

/** Where the files go in the target repo. */
export const WORKFLOW_TARGET_PATH = '.github/workflows/graveyard-shift.yml';
export const CONVERTER_TARGET_PATH = '.github/graveyard-shift/stryker-to-sonar.mts';
export const STRYKER_CONFIG_TARGET_PATH = '.github/graveyard-shift/stryker.config.json';

/** Test files SonarQube should not count as source when they sit next to it. */
export const SONAR_TEST_EXCLUSIONS = ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/__mocks__/**'];

/**
 * The Node version the target's CI runs unless `ci.node_version` says otherwise (the cache key names it: node_modules
 * built for one Node may not suit another).
 */
export const CI_NODE_VERSION = '22.18';

/** actions/cache, pinned to a commit like the other actions. */
export const CACHE_ACTION = 'actions/cache@cdf6c1fa76f9f475f3d7449005a359c84ca0f306 # v5.0.3';

const PATH_PART = /^[\w.-]+$/;
const GLOB_PART = /^[\w.*-]+$/;
const SONAR_KEY = /^[\w.:-]+$/;

/** Thrown when a setting cannot go into the workflow safely. */
export class TargetCiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TargetCiError';
  }
}

/**
 * The test command with coverage written as lcov to `coverage/lcov.info` in the package folder, wherever the target's
 * own settings put its reports (Hono's Vitest settings write to coverage/raw/default).
 */
export function coverageCommand(testCommand: string, testRunner: TestRunner): string {
  return testRunner === 'jest'
    ? `${testCommand} --coverage --coverageDirectory=coverage --coverageReporters=lcov --coverageReporters=text-summary`
    : `${testCommand} --coverage.enabled --coverage.reportsDirectory=coverage --coverage.reporter=lcov --coverage.reporter=text-summary`;
}

function checkText(name: string, value: string): string {
  if (value.includes('${{')) throw new TargetCiError(`${name} must not contain a GitHub expression ("\${{")`);
  if (/[\r\n]/.test(value)) throw new TargetCiError(`${name} must be one line`);
  return value;
}

function safePath(name: string, value: string): string {
  let end = value.length;
  while (end > 1 && value[end - 1] === '/') end -= 1;
  const path = posix.normalize(value.slice(0, end));
  const parts = path.split('/');
  if (!parts.every((part) => PATH_PART.test(part)) || parts.includes('..')) {
    throw new TargetCiError(`${name} "${value}" must be a plain relative path (letters, digits, . _ - /)`);
  }
  return path;
}

/** A cache path: a plain relative path whose parts may hold `*`. */
function cachePath(value: string): string {
  const path = posix.normalize(value.endsWith('/') ? value.slice(0, -1) : value);
  const parts = path.split('/');
  if (!parts.every((part) => GLOB_PART.test(part)) || parts.includes('..') || path.startsWith('/')) {
    throw new TargetCiError(`ci.cache.paths "${value}" must be a plain relative path (letters, digits, . _ - / *)`);
  }
  return path;
}

/** The CI's Node version: `ci.node_version`, or CI_NODE_VERSION. */
export function nodeVersion(config: GraveyardConfig): string {
  const version = config.ci?.node_version ?? CI_NODE_VERSION;
  if (!/^\d+(\.\d+){0,2}$/.test(version)) throw new TargetCiError(`ci.node_version "${version}" is not a Node version`);
  return version;
}

/**
 * The step that keeps the dependencies between runs (`ci.cache`), keyed by the OS, the Node version, the install command
 * and the hash of the key files (the lockfile): a change to any of them starts afresh. Empty without `ci.cache`.
 */
export function cacheStep(config: GraveyardConfig, installCommand: string): string {
  const cache = config.ci?.cache;
  if (cache === undefined) return '';
  const paths = cache.paths.map(cachePath);
  const keyFiles = cache.key_files.map((file) => `'${safePath('ci.cache.key_files', file)}'`).join(', ');
  const install = createHash('sha256').update(installCommand).digest('hex').slice(0, 12);
  return [
    '      # The dependencies, kept between runs: with the same lockfile and install command the install finds them in place.',
    '      - name: Cache the dependencies',
    `        uses: ${CACHE_ACTION}`,
    '        with:',
    '          path: |',
    ...paths.map((path) => `            ${path}`),
    `          key: graveyard-deps-\${{ runner.os }}-node${nodeVersion(config)}-${install}-\${{ hashFiles(${keyFiles}) }}`,
  ].join('\n');
}

/**
 * Vitest's coverage needs @vitest/coverage-v8. A target without it (Actual's loot-core) gets the one matching its own
 * Vitest, installed in `.graveyard-tools/` and linked into the repo's node_modules: its package.json and lockfile stay
 * untouched. Empty for Jest, whose coverage is built in.
 */
export function coverageProviderStep(testRunner: TestRunner, packagePath: string): string {
  if (testRunner !== 'vitest') return '';
  return [
    "      # Vitest's coverage provider, when the target has none: the version matching its Vitest, in a folder of its own.",
    '      - name: Coverage provider (when the target has none)',
    `        working-directory: ${packagePath}`,
    '        run: |',
    `          if node --input-type=module -e "import.meta.resolve('@vitest/coverage-v8')" 2>/dev/null; then`,
    '            echo "the target has @vitest/coverage-v8"',
    '          else',
    `            version="$(node -p "require('vitest/package.json').version")"`,
    '            npm install --prefix "$GITHUB_WORKSPACE/.graveyard-tools" --no-package-lock --no-audit --no-fund --legacy-peer-deps "@vitest/coverage-v8@$version"',
    '            mkdir -p "$GITHUB_WORKSPACE/node_modules/@vitest"',
    '            ln -sfn "$GITHUB_WORKSPACE/.graveyard-tools/node_modules/@vitest/coverage-v8" "$GITHUB_WORKSPACE/node_modules/@vitest/coverage-v8"',
    '            echo "installed @vitest/coverage-v8@$version, for Vitest $version"',
    '          fi',
  ].join('\n');
}

function sonarKey(name: string, value: string): string {
  if (!SONAR_KEY.test(value)) throw new TargetCiError(`${name} "${value}" is not a SonarQube key`);
  return value;
}

/** The value of each `%%NAME%%` in the template. */
export function templateValues(config: GraveyardConfig): Record<string, string> {
  const organization = config.sonarqube_organization;
  if (organization === undefined) throw new TargetCiError('sonarqube_organization is required for the target CI');
  const packagePath = safePath('package_path', config.package_path);
  const allowed = config.allowed_paths.map((path) => safePath('allowed_paths', path));
  // A variable left out (null) is simply not set: GitHub's runners set neither NO_COLOR nor FORCE_COLOR.
  const env = Object.fromEntries(Object.entries(config.env).flatMap(([name, value]) => (value === null ? [] : [[name, checkText(`env.${name}`, value)]])));
  const installCommand = config.ci?.install_command === undefined ? checkText('install_command', config.install_command) : checkText('ci.install_command', config.ci.install_command);
  return {
    REPO: checkText('repo', config.repo),
    BASE_BRANCH: JSON.stringify(checkText('base_branch', config.base_branch)),
    ENV: JSON.stringify(env),
    NODE_VERSION: nodeVersion(config),
    PACKAGE_PATH: packagePath,
    CACHE_STEP: cacheStep(config, installCommand),
    INSTALL_COMMAND: JSON.stringify(installCommand),
    COVERAGE_PROVIDER_STEP: coverageProviderStep(config.test_runner, packagePath),
    COVERAGE_COMMAND: JSON.stringify(coverageCommand(checkText('test_command', config.test_command), config.test_runner)),
    CONVERTER: CONVERTER_TARGET_PATH,
    INCLUDE_ARGS: allowed.map((path) => `--include ${path}`).join(' '),
    STRYKER_VERSION,
    TEST_RUNNER: config.test_runner,
    SONAR_ORGANIZATION: sonarKey('sonarqube_organization', organization),
    SONAR_PROJECT: sonarKey('sonarqube_project', config.sonarqube_project),
    SONAR_SOURCES: allowed.map((path) => posix.join(packagePath, path)).join(','),
    SONAR_EXCLUSIONS: SONAR_TEST_EXCLUSIONS.join(','),
    LCOV_PATH: posix.join(packagePath, 'coverage', 'lcov.info'),
    STRYKER_CONFIG_ARG: config.vitest === undefined ? '' : ` "$GITHUB_WORKSPACE/${STRYKER_CONFIG_TARGET_PATH}"`,
  };
}

/**
 * The crew's Vitest settings for a target with `vitest` settings: the target's own settings file in the package folder
 * (`baseConfig`, one of VITEST_CONFIGS; none when it has none) merged with the projects and exclusions. Values go in as
 * JSON, after the settings schema's checks.
 */
export function crewVitestConfig(config: GraveyardConfig, baseConfig: string | undefined): string {
  const vitest = config.vitest;
  if (vitest === undefined) throw new TargetCiError('the crew\'s Vitest settings need `vitest` in the target\'s settings');
  if (baseConfig !== undefined && !VITEST_CONFIGS.includes(baseConfig)) throw new TargetCiError(`${baseConfig} is not a Vitest settings file`);
  const parts: string[] = [];
  if (vitest.projects !== undefined) parts.push(`project: ${JSON.stringify(vitest.projects)}`);
  // Added to Vitest's own exclusions (node_modules and the like), which an `exclude` setting would otherwise replace.
  if (vitest.exclude !== undefined) parts.push(`exclude: [...configDefaults.exclude, ${vitest.exclude.map((glob) => JSON.stringify(glob)).join(', ')}]`);
  const crew = `{ test: { ${parts.join(', ')} } }`;
  return [
    `// Graveyard Shift's Vitest settings for ${config.repo}, written by graveyard-shift (src/tools/target-ci.ts) from the`,
    '// `vitest` settings of its target file: the repo\'s own settings, running only the tests the crew runs. The crew\'s',
    `// test command reads it (--config ${CREW_VITEST_CONFIG}), and so do its Stryker and this repo's Graveyard Shift CI.`,
    `import { ${vitest.exclude === undefined ? '' : 'configDefaults, '}defineConfig, mergeConfig } from 'vitest/config';`,
    ...(baseConfig === undefined ? [] : [`import base from './${baseConfig}';`]),
    '',
    `const crew = ${crew};`,
    '',
    baseConfig === undefined
      ? 'export default defineConfig(crew);'
      : 'export default defineConfig(async (env) => mergeConfig(typeof base === \'function\' ? await base(env) : await base, crew));',
    '',
  ].join('\n');
}

/** The CI's Stryker settings for a target with `vitest` settings: Vitest loads the crew's settings file. */
export function strykerCiConfig(): string {
  return `${JSON.stringify({ vitest: { configFile: CREW_VITEST_CONFIG } }, null, 2)}\n`;
}

/** Fills in `%%NAME%%` placeholders; an unknown or leftover placeholder is an error. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  const filled = template.replace(/%%([A-Z_]+)%%/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new TargetCiError(`the template has an unknown placeholder %%${name}%%`);
    return value;
  });
  if (filled.includes('%%')) throw new TargetCiError('the template has a malformed placeholder');
  return filled;
}

/** The target's workflow, from the template and its settings; a step left out leaves no blank line. */
export function renderTargetCi(config: GraveyardConfig, template: string = readFileSync(TEMPLATE_PATH, 'utf8')): string {
  const values = templateValues(config);
  const lines = template.split('\n').filter((line) => {
    const whole = /^%%([A-Z_]+)%%$/.exec(line);
    return whole === null || values[whole[1] ?? ''] !== '';
  });
  return fillTemplate(lines.join('\n'), values);
}

export interface TargetFile {
  /** Relative to the target repo's root. */
  readonly path: string;
  readonly content: string;
}

/** The target's own Vitest settings file in `packageDir`, the first of VITEST_CONFIGS there; undefined when none. */
export function findVitestConfig(packageDir: string): string | undefined {
  return VITEST_CONFIGS.find((name) => existsSync(join(packageDir, name)));
}

/**
 * The files the target's CI needs in the target repo. With `vitest` settings they include the crew's Vitest settings,
 * built on the target's own settings file in the checkout at `repoDir` (needed then).
 */
export function targetCiFiles(config: GraveyardConfig, repoDir?: string): TargetFile[] {
  const files = [
    { path: WORKFLOW_TARGET_PATH, content: renderTargetCi(config) },
    { path: CONVERTER_TARGET_PATH, content: readFileSync(CONVERTER_PATH, 'utf8') },
  ];
  if (config.vitest === undefined) return files;
  if (repoDir === undefined) throw new TargetCiError('the crew\'s Vitest settings are built on the target\'s own: pass its checkout');
  const packagePath = safePath('package_path', config.package_path);
  return [
    ...files,
    { path: STRYKER_CONFIG_TARGET_PATH, content: strykerCiConfig() },
    { path: posix.join(packagePath, CREW_VITEST_CONFIG), content: crewVitestConfig(config, findVitestConfig(join(repoDir, packagePath))) },
  ];
}

/** Writes the target's CI files into a checkout of the target repo; returns their paths. */
export function writeTargetCi(config: GraveyardConfig, repoDir: string): string[] {
  return targetCiFiles(config, repoDir).map((file) => {
    const path = join(repoDir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
    return path;
  });
}
