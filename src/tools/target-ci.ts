// The target's CI (docs/plan.md §5 step 13; design decisions 8 and 11): templates/target-ci.yml filled in from a
// target's settings, plus the Stryker→SonarQube converter the workflow runs. Both go into the target repo:
//
//   .github/workflows/graveyard-shift.yml        the workflow
//   .github/graveyard-shift/stryker-to-sonar.mts a copy of src/tools/stryker-to-sonar.ts (Node runs it as it is;
//                                                .mts, so it is an ES module even in a CommonJS package)
//
// Every value goes into the workflow as a JSON string or after a strict check, and no value may hold a GitHub
// expression (`${{`) or a line break, so a settings file cannot add steps or read the target's secrets.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import type { GraveyardConfig } from '../config.ts';
import { STRYKER_VERSION, type TestRunner } from './stryker.ts';

export const TEMPLATE_PATH = resolve(import.meta.dirname, '..', '..', 'templates', 'target-ci.yml');
export const CONVERTER_PATH = resolve(import.meta.dirname, 'stryker-to-sonar.ts');

/** Where the files go in the target repo. */
export const WORKFLOW_TARGET_PATH = '.github/workflows/graveyard-shift.yml';
export const CONVERTER_TARGET_PATH = '.github/graveyard-shift/stryker-to-sonar.mts';

/** Test files SonarQube should not count as source when they sit next to it. */
export const SONAR_TEST_EXCLUSIONS = ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/__mocks__/**'];

const PATH_PART = /^[\w.-]+$/;
const SONAR_KEY = /^[\w.:-]+$/;

/** Thrown when a setting cannot go into the workflow safely. */
export class TargetCiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TargetCiError';
  }
}

/** The test command with coverage written as lcov (`coverage/lcov.info` in the package folder). */
export function coverageCommand(testCommand: string, testRunner: TestRunner): string {
  return testRunner === 'jest'
    ? `${testCommand} --coverage --coverageReporters=lcov --coverageReporters=text-summary`
    : `${testCommand} --coverage.enabled --coverage.reporter=lcov --coverage.reporter=text-summary`;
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
  for (const [name, value] of Object.entries(config.env)) checkText(`env.${name}`, value);
  return {
    REPO: checkText('repo', config.repo),
    BASE_BRANCH: JSON.stringify(checkText('base_branch', config.base_branch)),
    ENV: JSON.stringify(config.env),
    PACKAGE_PATH: packagePath,
    INSTALL_COMMAND: JSON.stringify(checkText('install_command', config.install_command)),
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
  };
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

/** The target's workflow, from the template and its settings. */
export function renderTargetCi(config: GraveyardConfig, template: string = readFileSync(TEMPLATE_PATH, 'utf8')): string {
  return fillTemplate(template, templateValues(config));
}

export interface TargetFile {
  /** Relative to the target repo's root. */
  readonly path: string;
  readonly content: string;
}

/** The files the target's CI needs in the target repo. */
export function targetCiFiles(config: GraveyardConfig): TargetFile[] {
  return [
    { path: WORKFLOW_TARGET_PATH, content: renderTargetCi(config) },
    { path: CONVERTER_TARGET_PATH, content: readFileSync(CONVERTER_PATH, 'utf8') },
  ];
}

/** Writes the target's CI files into a checkout of the target repo; returns their paths. */
export function writeTargetCi(config: GraveyardConfig, repoDir: string): string[] {
  return targetCiFiles(config).map((file) => {
    const path = join(repoDir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
    return path;
  });
}
