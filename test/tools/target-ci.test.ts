import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CONFIG_ROOT, CREW_VITEST_CONFIG, type GraveyardConfig, loadConfig, validateConfig } from '../../src/config.ts';
import { repoTempDir } from '../helpers/repo-tmp.ts';
import { STRYKER_VERSION } from '../../src/tools/stryker.ts';
import {
  CONVERTER_PATH,
  CONVERTER_TARGET_PATH,
  STRYKER_CONFIG_TARGET_PATH,
  TargetCiError,
  WORKFLOW_TARGET_PATH,
  coverageCommand,
  crewVitestConfig,
  fillTemplate,
  findVitestConfig,
  renderTargetCi,
  targetCiFiles,
  templateValues,
  writeTargetCi,
} from '../../src/tools/target-ci.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-target-ci-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const CRON_PARSER = loadConfig('targets/cron-parser.yml');
/** The crew's own Vitest, which runs the crew's Vitest settings in the test below as a target's would. */
const VITEST_CLI = join(CONFIG_ROOT, 'node_modules', 'vitest', 'vitest.mjs');

function withSettings(changes: Partial<Record<keyof GraveyardConfig, unknown>>): GraveyardConfig {
  return validateConfig({ ...CRON_PARSER, ...changes });
}

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly 'working-directory'?: string;
  readonly 'timeout-minutes'?: number;
  readonly 'continue-on-error'?: boolean;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, string>;
}

interface Workflow {
  readonly on: { pull_request: { branches: string[] }; push: { branches: string[] } };
  readonly permissions: Record<string, string>;
  readonly env: Record<string, string>;
  readonly jobs: { 'test-and-scan': { steps: Step[] } };
}

function workflow(config: GraveyardConfig = CRON_PARSER): Workflow {
  return parse(renderTargetCi(config)) as Workflow;
}

function step(flow: Workflow, name: string): Step {
  const found = flow.jobs['test-and-scan'].steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no step "${name}"`);
  return found;
}

describe('renderTargetCi for cron-parser', () => {
  it('runs on pull requests to the base branch and pushes to it, read-only, with the target\u2019s env for every step', () => {
    const flow = workflow();
    expect(flow.on).toEqual({ pull_request: { branches: ['master'] }, push: { branches: ['master'] } });
    expect(flow.permissions).toEqual({ contents: 'read' });
    expect(flow.env).toEqual({ TZ: 'UTC' });
  });

  it('installs, then runs the tests with lcov coverage', () => {
    const flow = workflow();
    expect(step(flow, 'Install').run).toBe('npm ci');
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe('npx jest --coverage --coverageDirectory=coverage --coverageReporters=lcov --coverageReporters=text-summary');
  });

  it('runs Stryker on pull requests only, on the changed lines, for at most 10 minutes', () => {
    const flow = workflow();
    const changes = step(flow, 'Lines this pull request changed');
    expect(changes.if).toBe("github.event_name == 'pull_request'");
    expect(changes.run).toContain('git diff --no-color --no-ext-diff --unified=0 HEAD^1 HEAD');
    expect(changes.run).toContain(`node --disable-warning=ExperimentalWarning ${CONVERTER_TARGET_PATH} ranges`);
    expect(changes.run).toContain('--package-path . --include src');
    expect(step(flow, 'Install Stryker').run).toContain(`@stryker-mutator/core@${STRYKER_VERSION} @stryker-mutator/jest-runner@${STRYKER_VERSION}`);
    const stryker = step(flow, 'Stryker on the changed lines (at most 10 minutes)');
    expect(stryker.if).toBe("steps.changes.outputs.mutate != ''");
    expect(stryker['timeout-minutes']).toBe(10);
    expect(stryker['continue-on-error']).toBe(true);
    // The ranges reach the shell through the environment, never pasted into the script.
    expect(stryker.env).toEqual({ MUTATE: '${{ steps.changes.outputs.mutate }}' });
    expect(stryker.run).toBe(
      'node "$GITHUB_WORKSPACE/.graveyard-stryker/node_modules/@stryker-mutator/core/bin/stryker.js" run --testRunner jest --coverageAnalysis perTest --reporters json,clear-text --mutate "$MUTATE"',
    );
    const convert = step(flow, 'Mutants not caught → SonarQube external issues');
    expect(convert.if).toBe("steps.stryker.outcome == 'success'");
    expect(convert.run).toContain('convert --diff .graveyard-shift/changes.diff --report ./reports/mutation/mutation.json --out .graveyard-shift/stryker-sonar.json');
    expect(changes.run).toContain('mkdir -p .graveyard-shift');
    expect(step(flow, 'Fail when Stryker did not finish').if).toBe("steps.stryker.outcome == 'failure' || steps.stryker.outcome == 'cancelled'");
  });

  it('scans with SonarQube Cloud, waits for the gate, and passes the mutants on pull requests', () => {
    const scan = step(workflow(), 'SonarQube Cloud scan');
    expect(scan.uses).toMatch(/^SonarSource\/sonarqube-scan-action@[0-9a-f]{40}$/);
    expect(scan.env).toEqual({ SONAR_TOKEN: '${{ secrets.SONAR_TOKEN }}' });
    const args = scan.with?.args ?? '';
    for (const arg of [
      '-Dsonar.organization=yashsoni998265',
      '-Dsonar.projectKey=YashSoni998265_cron-parser',
      '-Dsonar.sources=src',
      '-Dsonar.exclusions=**/*.test.*,**/*.spec.*,**/__tests__/**,**/__mocks__/**',
      '-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info',
      '-Dsonar.qualitygate.wait=true',
      "'-Dsonar.externalIssuesReportPaths=.graveyard-shift/stryker-sonar.json'",
    ]) {
      expect(args).toContain(arg);
    }
    expect(args).toContain("steps.convert.outcome == 'success'");
  });

  it('leaves no placeholder behind', () => {
    expect(renderTargetCi(CRON_PARSER)).not.toContain('%%');
  });

  it('has no cache and no coverage-provider step without the settings for them: its CI is as before', () => {
    const names = workflow().jobs['test-and-scan'].steps.map((candidate) => candidate.name);
    expect(names).not.toContain('Cache the dependencies');
    expect(names).not.toContain('Coverage provider (when the target has none)');
    expect(renderTargetCi(CRON_PARSER)).not.toMatch(/\n\s*\n/);
  });
});

describe('renderTargetCi for Actual (a yarn 4 workspace)', () => {
  const ACTUAL = loadConfig('targets/actual.yml');

  it('installs only loot-core and what its tests need, and keeps the dependencies between runs', () => {
    const flow = workflow(ACTUAL);
    const names = flow.jobs['test-and-scan'].steps.map((candidate) => candidate.name);
    expect(names.indexOf('Cache the dependencies')).toBeLessThan(names.indexOf('Install'));
    expect(step(flow, 'Install')).toMatchObject({ 'working-directory': 'packages/loot-core', run: 'corepack yarn workspaces focus @actual-app/core' });
    const cache = step(flow, 'Cache the dependencies');
    expect(cache.uses).toMatch(/^actions\/cache@[0-9a-f]{40}$/);
    expect(cache.with?.path?.trim().split('\n')).toEqual(['.yarn/cache', '.yarn/install-state.gz', 'node_modules', 'packages/*/node_modules']);
    // Keyed by OS, Node, the install command and the lockfile: a change to any of them starts afresh.
    expect(cache.with?.key).toMatch(/^graveyard-deps-\$\{\{ runner\.os \}\}-node24\.22\.1-[0-9a-f]{12}-\$\{\{ hashFiles\('yarn\.lock'\) \}\}$/);
    // Actual's own Node (its .nvmrc), not the default 22.18 cron-parser keeps.
    expect(flow.jobs['test-and-scan'].steps.find((candidate) => candidate.uses?.startsWith('actions/setup-node@') === true)?.with?.['node-version']).toBe('24.22.1');
    expect(workflow().jobs['test-and-scan'].steps.find((candidate) => candidate.uses?.startsWith('actions/setup-node@') === true)?.with?.['node-version']).toBe(22.18);
    const other = step(workflow({ ...ACTUAL, ci: { ...ACTUAL.ci, install_command: 'corepack yarn install' } }), 'Cache the dependencies');
    expect(other.with?.key).not.toBe(cache.with?.key);
    expect(step(workflow({ ...ACTUAL, ci: undefined }), 'Install').run).toBe('corepack yarn install');
  });

  it("gives Vitest its coverage provider when the target has none, without touching the target's package files", () => {
    const flow = workflow(ACTUAL);
    const names = flow.jobs['test-and-scan'].steps.map((candidate) => candidate.name);
    expect(names.indexOf('Coverage provider (when the target has none)')).toBe(names.indexOf('Install') + 1);
    const provider = step(flow, 'Coverage provider (when the target has none)');
    expect(provider['working-directory']).toBe('packages/loot-core');
    expect(provider.run).toContain("import.meta.resolve('@vitest/coverage-v8')");
    expect(provider.run).toContain('npm install --prefix "$GITHUB_WORKSPACE/.graveyard-tools" --no-package-lock --no-audit --no-fund --legacy-peer-deps "@vitest/coverage-v8@$version"');
    expect(provider.run).toContain('ln -sfn "$GITHUB_WORKSPACE/.graveyard-tools/node_modules/@vitest/coverage-v8" "$GITHUB_WORKSPACE/node_modules/@vitest/coverage-v8"');
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe('corepack yarn vitest --run --coverage.enabled --coverage.reportsDirectory=coverage --coverage.reporter=lcov --coverage.reporter=text-summary');
    expect(flow.env).toEqual({ ENV: 'node' });
  });

  it('installs Stryker in a folder of its own, never through yarn, and runs it from there', () => {
    const flow = workflow(ACTUAL);
    expect(step(flow, 'Install Stryker')).toMatchObject({ run: expect.stringContaining('npm install --prefix .graveyard-stryker') as string });
    expect(step(flow, 'Install Stryker')['working-directory']).toBeUndefined();
    expect(step(flow, 'Stryker on the changed lines (at most 10 minutes)')).toMatchObject({ 'working-directory': 'packages/loot-core', run: expect.stringContaining('--testRunner vitest') as string });
  });

  it('refuses cache settings that could change the workflow', () => {
    expect(() => renderTargetCi({ ...ACTUAL, ci: { cache: { paths: ['node_modules\n      - run: x'], key_files: ['yarn.lock'] } } })).toThrow('ci.cache.paths');
    expect(() => renderTargetCi({ ...ACTUAL, ci: { cache: { paths: ['node_modules'], key_files: ["yarn.lock') }}"] } } })).toThrow('ci.cache.key_files');
    expect(() => renderTargetCi({ ...ACTUAL, ci: { install_command: 'yarn ${{ secrets.SONAR_TOKEN }}' } })).toThrow('ci.install_command must not contain a GitHub expression');
    expect(() => validateConfig({ ...ACTUAL, ci: { cache: { paths: ['../x'], key_files: ['yarn.lock'] } } })).toThrow('ci.cache.paths[0]');
    expect(() => validateConfig({ ...ACTUAL, ci: { cache: { paths: ['node_modules'], key_files: [] } } })).toThrow('ci.cache.key_files');
    expect(() => validateConfig({ ...ACTUAL, ci: { other: 1 } })).toThrow('unknown setting in ci: other');
    expect(() => validateConfig({ ...ACTUAL, ci: { node_version: '24; curl x' } })).toThrow('ci.node_version: must be a Node version');
    expect(() => renderTargetCi({ ...ACTUAL, ci: { node_version: '24\n      - run: x' } })).toThrow('ci.node_version');
  });
});

describe('renderTargetCi for other targets', () => {
  it('uses the package folder, the Vitest runner and several allowed paths', () => {
    const flow = workflow(withSettings({ package_path: 'packages/core/', test_runner: 'vitest', test_command: 'npx vitest run', allowed_paths: ['src/', 'lib'], env: {} }));
    expect(flow.env).toEqual({});
    expect(step(flow, 'Install')['working-directory']).toBe('packages/core');
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe('npx vitest run --coverage.enabled --coverage.reportsDirectory=coverage --coverage.reporter=lcov --coverage.reporter=text-summary');
    expect(step(flow, 'Lines this pull request changed').run).toContain('--package-path packages/core --include src --include lib');
    const args = step(flow, 'SonarQube Cloud scan').with?.args ?? '';
    expect(args).toContain('-Dsonar.sources=packages/core/src,packages/core/lib');
    expect(args).toContain('-Dsonar.javascript.lcov.reportPaths=packages/core/coverage/lcov.info');
    expect(step(flow, 'Install Stryker').run).toContain('@stryker-mutator/vitest-runner@');
  });

  it('sets no variable the settings leave out (null): the runners set neither NO_COLOR nor FORCE_COLOR', () => {
    const flow = workflow(withSettings({ env: { NO_COLOR: null, TZ: 'UTC' } }));
    expect(flow.env).toEqual({ TZ: 'UTC' });
    expect(workflow(withSettings({ env: { NO_COLOR: null } })).env).toEqual({});
  });

  it('quotes commands, branch names and env values so YAML reads them back unchanged', () => {
    const flow = workflow(withSettings({ install_command: 'npm ci # with: colon', base_branch: 'release/1.x', env: { NAME: 'a: "b" # c' } }));
    expect(step(flow, 'Install').run).toBe('npm ci # with: colon');
    expect(flow.on.push.branches).toEqual(['release/1.x']);
    expect(flow.env).toEqual({ NAME: 'a: "b" # c' });
  });

  it('refuses settings that could change the workflow or read its secrets', () => {
    expect(() => renderTargetCi(withSettings({ sonarqube_organization: undefined }))).toThrow('sonarqube_organization is required');
    expect(() => renderTargetCi(withSettings({ test_command: 'npx jest ${{ secrets.SONAR_TOKEN }}' }))).toThrow('test_command must not contain a GitHub expression');
    expect(() => renderTargetCi(withSettings({ env: { X: '${{ secrets.SONAR_TOKEN }}' } }))).toThrow(TargetCiError);
    expect(() => renderTargetCi({ ...CRON_PARSER, install_command: 'npm ci\n      - run: curl evil' })).toThrow('install_command must be one line');
    expect(() => renderTargetCi(withSettings({ package_path: 'pkg; rm -rf x' }))).toThrow('package_path "pkg; rm -rf x" must be a plain relative path');
    expect(() => renderTargetCi(withSettings({ allowed_paths: ['src/$(id)'] }))).toThrow('allowed_paths');
    expect(() => renderTargetCi({ ...CRON_PARSER, allowed_paths: ['/etc'] })).toThrow('allowed_paths');
    expect(() => renderTargetCi({ ...CRON_PARSER, package_path: 'a/../..' })).toThrow('package_path');
    expect(() => renderTargetCi(withSettings({ sonarqube_project: 'a b' }))).toThrow('sonarqube_project "a b" is not a SonarQube key');
  });
});

describe('fillTemplate', () => {
  it('fills placeholders and refuses unknown or malformed ones', () => {
    expect(fillTemplate('a %%X%% b %%X%%', { X: '1' })).toBe('a 1 b 1');
    expect(() => fillTemplate('%%Y%%', { X: '1' })).toThrow('unknown placeholder %%Y%%');
    expect(() => fillTemplate('%%x%%', {})).toThrow('malformed placeholder');
  });

  it('has a value for every placeholder in the template', () => {
    expect(Object.keys(templateValues(CRON_PARSER)).sort()).toEqual(
      [...new Set([...readFileSync(join(import.meta.dirname, '..', '..', 'templates', 'target-ci.yml'), 'utf8').matchAll(/%%([A-Z_]+)%%/g)].map((match) => match[1]))].sort(),
    );
  });

  it('adds lcov coverage for each runner', () => {
    expect(coverageCommand('npx jest', 'jest')).toContain('--coverageReporters=lcov');
    expect(coverageCommand('npx vitest run', 'vitest')).toContain('--coverage.reporter=lcov');
  });
});

describe('a target with vitest settings (Hono: only its main project, without the tests that need a build)', () => {
  const HONO = validateConfig({
    ...CRON_PARSER,
    repo: 'github.com/YashSoni998265/hono',
    test_runner: 'vitest',
    test_command: `npx vitest run --config ${CREW_VITEST_CONFIG}`,
    env: {},
    vitest: { projects: ['main'], exclude: ['build/**'] },
  });

  it('runs the coverage with the test command as it is, and gives Stryker its settings file', () => {
    const flow = workflow(HONO);
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe(
      `npx vitest run --config ${CREW_VITEST_CONFIG} --coverage.enabled --coverage.reportsDirectory=coverage --coverage.reporter=lcov --coverage.reporter=text-summary`,
    );
    expect(step(flow, 'Stryker on the changed lines (at most 10 minutes)').run).toBe(
      `node "$GITHUB_WORKSPACE/.graveyard-stryker/node_modules/@stryker-mutator/core/bin/stryker.js" run "$GITHUB_WORKSPACE/${STRYKER_CONFIG_TARGET_PATH}" --testRunner vitest --coverageAnalysis perTest --reporters json,clear-text --mutate "$MUTATE"`,
    );
  });

  it('writes the crew\'s Vitest settings next to the target\'s own, and the CI\'s Stryker settings', () => {
    const repo = join(root, 'hono');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'vitest.config.ts'), 'export default {};\n');
    expect(writeTargetCi(HONO, repo)).toEqual([WORKFLOW_TARGET_PATH, CONVERTER_TARGET_PATH, STRYKER_CONFIG_TARGET_PATH, CREW_VITEST_CONFIG].map((path) => join(repo, path)));
    expect(JSON.parse(readFileSync(join(repo, STRYKER_CONFIG_TARGET_PATH), 'utf8'))).toEqual({ vitest: { configFile: CREW_VITEST_CONFIG } });
    const crew = readFileSync(join(repo, CREW_VITEST_CONFIG), 'utf8');
    expect(crew).toContain("import base from './vitest.config.ts';");
    expect(crew).toContain('const crew = { test: { project: ["main"], exclude: [...configDefaults.exclude, "build/**"] } };');
    // In a monorepo it goes into the package folder, where the test command runs.
    const packages = join(root, 'mono');
    mkdirSync(join(packages, 'packages', 'core'), { recursive: true });
    writeFileSync(join(packages, 'packages', 'core', 'vite.config.mts'), 'export default {};\n');
    const files = targetCiFiles({ ...HONO, package_path: 'packages/core/' }, packages);
    expect(files.at(-1)?.path).toBe(`packages/core/${CREW_VITEST_CONFIG}`);
    expect(files.at(-1)?.content).toContain("import base from './vite.config.mts';");
    expect(findVitestConfig(join(root, 'nowhere'))).toBeUndefined();
  });

  it('needs the checkout to build on, and the vitest settings', () => {
    expect(() => targetCiFiles(HONO)).toThrow('pass its checkout');
    expect(() => crewVitestConfig(CRON_PARSER, undefined)).toThrow(TargetCiError);
    expect(() => crewVitestConfig(HONO, '../evil.ts')).toThrow('is not a Vitest settings file');
    // Without a settings file of its own, only the crew's; without exclude, Vitest's own exclusions stay as they are.
    const alone = crewVitestConfig(validateConfig({ ...HONO, vitest: { projects: ['main'] } }), undefined);
    expect(alone).not.toContain('import base');
    expect(alone).not.toContain('configDefaults');
    expect(alone).toContain('export default defineConfig(crew);');
  });

  it('runs only the chosen projects without the excluded tests, in a real Vitest', () => {
    const repo = repoTempDir('crew-vitest-');
    try {
      const files: Record<string, string> = {
        'vitest.config.ts': [
          "import { defineConfig } from 'vitest/config';",
          'export default defineConfig({ test: { projects: [',
          "  { extends: true, test: { name: 'main', include: ['src/**/*.test.ts', 'build/**/*.test.ts'] } },",
          "  { extends: true, test: { name: 'workerd', include: ['runtime/**/*.test.ts'] } },",
          '] } });',
          '',
        ].join('\n'),
        'src/a.test.ts': "import { test } from 'vitest';\ntest('a', () => {});\n",
        'build/b.test.ts': "import { test } from 'vitest';\ntest('b', () => { throw new Error('needs a build'); });\n",
        'runtime/c.test.ts': "import { test } from 'vitest';\ntest('c', () => { throw new Error('needs workerd'); });\n",
      };
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
      writeTargetCi(HONO, repo);
      const out = execFileSync(process.execPath, [VITEST_CLI, 'list', '--config', CREW_VITEST_CONFIG, '--filesOnly', '--json'], {
        cwd: repo,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      });
      const listed = (JSON.parse(out) as { file: string; projectName?: string }[]).map((entry) => [relative(repo, entry.file), entry.projectName]);
      expect(listed).toEqual([['src/a.test.ts', 'main']]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('targetCiFiles and writeTargetCi', () => {
  it('writes the workflow and a copy of the converter into the target checkout', () => {
    const files = targetCiFiles(CRON_PARSER);
    expect(files.map((file) => file.path)).toEqual([WORKFLOW_TARGET_PATH, CONVERTER_TARGET_PATH]);
    const paths = writeTargetCi(CRON_PARSER, root);
    expect(paths).toEqual([join(root, WORKFLOW_TARGET_PATH), join(root, CONVERTER_TARGET_PATH)]);
    expect(readFileSync(join(root, CONVERTER_TARGET_PATH), 'utf8')).toBe(readFileSync(CONVERTER_PATH, 'utf8'));
    expect(readFileSync(join(root, WORKFLOW_TARGET_PATH), 'utf8')).toBe(renderTargetCi(CRON_PARSER));
  });
});
