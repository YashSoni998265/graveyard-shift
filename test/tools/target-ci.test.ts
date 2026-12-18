import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type GraveyardConfig, loadConfig, validateConfig } from '../../src/config.ts';
import { STRYKER_VERSION } from '../../src/tools/stryker.ts';
import {
  CONVERTER_PATH,
  CONVERTER_TARGET_PATH,
  TargetCiError,
  WORKFLOW_TARGET_PATH,
  coverageCommand,
  fillTemplate,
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
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe('npx jest --coverage --coverageReporters=lcov --coverageReporters=text-summary');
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
    expect(stryker.run).toBe('npx stryker run --testRunner jest --coverageAnalysis perTest --reporters json,clear-text --mutate "$MUTATE"');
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
});

describe('renderTargetCi for other targets', () => {
  it('uses the package folder, the Vitest runner and several allowed paths', () => {
    const flow = workflow(withSettings({ package_path: 'packages/core/', test_runner: 'vitest', test_command: 'npx vitest run', allowed_paths: ['src/', 'lib'], env: {} }));
    expect(flow.env).toEqual({});
    expect(step(flow, 'Install')['working-directory']).toBe('packages/core');
    expect(step(flow, 'Tests with coverage (lcov)').run).toBe('npx vitest run --coverage.enabled --coverage.reporter=lcov --coverage.reporter=text-summary');
    expect(step(flow, 'Lines this pull request changed').run).toContain('--package-path packages/core --include src --include lib');
    const args = step(flow, 'SonarQube Cloud scan').with?.args ?? '';
    expect(args).toContain('-Dsonar.sources=packages/core/src,packages/core/lib');
    expect(args).toContain('-Dsonar.javascript.lcov.reportPaths=packages/core/coverage/lcov.info');
    expect(step(flow, 'Install Stryker').run).toContain('@stryker-mutator/vitest-runner@');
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
