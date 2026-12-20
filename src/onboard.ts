// `npm run onboard -- <github repo>` (docs/plan.md §5 step 13): a new target in minutes.
//
//   1. forks the repo with gh (none when it is already yours);
//   2. clones the fork and finds its package manager, test runner, formatter, package folder, base branch and Node
//      version (src/tools/detect-target.ts);
//   3. writes targets/<name>.yml (an existing one is kept: delete it to detect again);
//   4. opens a pull request in the fork that adds its CI: templates/target-ci.yml filled in, and the Stryker→SonarQube
//      converter (src/tools/target-ci.ts), on the branch graveyard-shift/target-ci; never merged by the crew;
//   5. prints what only a person can do: enable Actions on the fork, import it into SonarQube Cloud, switch off
//      Automatic Analysis, add the SONAR_TOKEN secret, then merge that pull request.
//
// Every step can run again: an existing fork, settings file, pushed branch or open pull request is reused.
// `--dry-run` forks nothing and pushes nothing: it clones the upstream repo into a temp folder, and writes the settings
// file and the CI files there, to show what a real run would write.
//
//   npm run onboard -- <OWNER/NAME | github.com/OWNER/NAME | https://github.com/OWNER/NAME> [--dry-run] [--package-path <folder>]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { CONFIG_ROOT, type GraveyardConfig, parseConfig } from './config.ts';
import { type Detected, detectTarget, renderTargetFile, withoutTrailingSlashes } from './tools/detect-target.ts';
import { commitAll, git, pushBranch, remoteBranchSha } from './tools/git.ts';
import { type GhRunner, GitHubRepo } from './tools/github.ts';
import { minimalEnv, runProcess } from './tools/process.ts';
import { WORKFLOW_TARGET_PATH, renderTargetCi, writeTargetCi } from './tools/target-ci.ts';

export const ONBOARD_USAGE = 'usage: npm run onboard -- <OWNER/NAME or a github.com URL> [--dry-run] [--package-path <folder>]';
/** The fork's branch that adds its CI. Not `graveyard/…`: those are the night's file branches. */
export const CI_BRANCH = 'graveyard-shift/target-ci';
export const CI_PR_TITLE = 'Graveyard Shift CI: tests with coverage, Stryker on changed lines, SonarQube Cloud';

const NAME = /^[\w.-]+$/;

export interface RepoRef {
  readonly owner: string;
  readonly name: string;
}

export function slugOf(ref: RepoRef): string {
  return `${ref.owner}/${ref.name}`;
}

/** Reads `OWNER/NAME`, `github.com/OWNER/NAME` or `https://github.com/OWNER/NAME(.git)`; undefined when it is none. */
export function parseRepoArg(arg: string): RepoRef | undefined {
  const text = arg
    .trim()
    .replace(/^(https?:\/\/|git@)/, '')
    .replace(/^(www\.)?github\.com[/:]/, '')
    .replace(/\.git$/, '');
  const [owner, name, ...rest] = withoutTrailingSlashes(text).split('/');
  if (owner === undefined || name === undefined || rest.length > 0 || !NAME.test(owner) || !NAME.test(name) || name === '.' || name === '..') return undefined;
  return { owner, name };
}

export interface OnboardIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** Runs gh; runProcess by default (tests pass a fake). */
  readonly gh?: GhRunner;
  /** The URL git clones OWNER/NAME from; GitHub's by default (tests pass local folders). */
  readonly cloneUrl?: (slug: string) => string;
  /** Where a real run writes <name>.yml; targets/ of this repo by default. */
  readonly targetsDir?: string;
  /** A new empty folder for the clone; one in the system's temp folder by default. */
  readonly tempDir?: () => string;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
}

/** Thrown for an expected stop; the message is for the person (onboardMain prints every error's message). */
export class OnboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OnboardError';
  }
}

const forkViewSchema = z.object({
  nameWithOwner: z.string(),
  isFork: z.boolean(),
  parent: z.object({ name: z.string(), owner: z.object({ login: z.string() }) }).nullable().optional(),
});

/** One run of onboard, with its settings and helpers. */
class Onboarding {
  readonly #io: OnboardIo;
  readonly #gh: GhRunner;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(io: OnboardIo) {
    this.#io = io;
    this.#gh = io.gh ?? runProcess;
    this.#sleep = io.sleep ?? ((ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)));
  }

  say(line = ''): void {
    this.#io.out(line);
  }

  async gh(args: readonly string[], what: string): Promise<string> {
    const result = await this.#gh(['gh', ...args], {
      cwd: process.cwd(),
      timeoutMs: 120_000,
      env: minimalEnv(process.env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }),
    });
    if (result.exitCode !== 0 || result.timedOut) {
      const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}: ${result.output.trim().split('\n').at(-1) ?? ''}`;
      throw new OnboardError(`${what} failed (${why})`);
    }
    return result.stdout;
  }

  /** gh's login, or undefined when gh is not signed in. */
  async login(): Promise<string | undefined> {
    try {
      const login = (await this.gh(['api', 'user', '--jq', '.login'], 'gh api user')).trim();
      return NAME.test(login) ? login : undefined;
    } catch {
      return undefined;
    }
  }

  /** Forks `upstream` into `login`'s account (or finds the fork made earlier); returns the fork. */
  async fork(upstream: RepoRef, login: string): Promise<RepoRef> {
    const fork = { owner: login, name: upstream.name };
    this.say(`forking ${slugOf(upstream)} into ${login}'s account with gh (an existing fork is used as it is)`);
    await this.gh(['repo', 'fork', slugOf(upstream), '--clone=false', '--default-branch-only'], `gh repo fork ${slugOf(upstream)}`);
    const view = await this.gh(['repo', 'view', slugOf(fork), '--json', 'nameWithOwner,isFork,parent'], `gh repo view ${slugOf(fork)}`);
    const parsed = forkViewSchema.safeParse(JSON.parse(view));
    const parent = parsed.success ? parsed.data.parent : undefined;
    const isFork = parsed.success && parsed.data.isFork;
    if (!isFork || parent?.owner.login.toLowerCase() !== upstream.owner.toLowerCase() || parent.name.toLowerCase() !== upstream.name.toLowerCase()) {
      throw new OnboardError(`${slugOf(fork)} exists but is not a fork of ${slugOf(upstream)}: rename it, or fork by hand and pass the fork`);
    }
    return fork;
  }

  /** A shallow clone of `slug`'s default branch; a new fork can take a few seconds to appear, so it is tried again. */
  async clone(slug: string, dir: string, attempts: number): Promise<void> {
    const url = (this.#io.cloneUrl ?? ((name: string) => `https://github.com/${name}.git`))(slug);
    for (let attempt = 1; ; attempt += 1) {
      const result = await runProcess(['git', 'clone', '--quiet', '--depth', '1', '--', url, dir], { cwd: resolve(dir, '..'), timeoutMs: 600_000, env: minimalEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }) });
      if (result.exitCode === 0) return;
      rmSync(dir, { recursive: true, force: true });
      if (attempt >= attempts) throw new OnboardError(`git clone ${url} failed (exit ${String(result.exitCode)}): ${result.output.trim().split('\n').at(-1) ?? ''}`);
      await this.#sleep(5_000);
    }
  }
}

function describeDetected(detected: Detected, baseBranch: string): string[] {
  return [
    `  package manager: ${detected.packageManager}${detected.packageManagerVersion === undefined ? '' : ` ${detected.packageManagerVersion}`}${detected.lockfile === undefined ? ' (no lockfile)' : ` (${detected.lockfile})`}`,
    `  install:         ${detected.installCommand}`,
    `  test runner:     ${detected.testRunner}`,
    `  test command:    ${detected.testCommand}${Object.keys(detected.env).length === 0 ? '' : ` (with ${Object.entries(detected.env).map(([name, value]) => `${name}=${value}`).join(' ')})`}`,
    `  formatter:       ${detected.format === undefined ? "none found in its CI or package.json's scripts (set format_command by hand)" : `${detected.format.command} (its format check: ${detected.format.source})`}`,
    `  package folder:  ${detected.packagePath}; allowed paths: ${detected.allowedPaths.join(', ')}`,
    `  base branch:     ${baseBranch}`,
    `  Node:            ${detected.node === undefined ? 'no version file (the CI uses 22.18)' : `${detected.node.version} (${detected.node.file})`}`,
    ...detected.notes.map((note) => `  check:           ${note}`),
  ];
}

/** The workflows the repo brings along; on the fork they would add checks the crew's pull requests cannot pass. */
export function upstreamWorkflows(repoDir: string): string[] {
  const dir = join(repoDir, '.github', 'workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name) && `.github/workflows/${name}` !== WORKFLOW_TARGET_PATH)
    .sort((a, b) => a.localeCompare(b));
}

/** What only a person can do, in order, with the commands where there are some. */
export function manualSteps(options: { fork: string; config: GraveyardConfig; prNumber?: number; workflows: readonly string[]; targetFile: string }): string[] {
  const { fork, config } = options;
  const pr = options.prNumber === undefined ? 'the CI pull request' : `pull request #${String(options.prNumber)}`;
  const steps = [
    `Enable GitHub Actions on the fork (forks start with them off): open https://github.com/${fork}/actions and enable workflows.`,
    ...(options.workflows.length === 0
      ? []
      : [
          `Switch off the fork's upstream workflows, so the night's pull requests carry only the crew's check: ${options.workflows
            .map((name) => `gh workflow disable ${name} --repo ${fork}`)
            .join('; ')}`,
        ]),
    `Import the fork into SonarQube Cloud: https://sonarcloud.io/projects/create, organization ${config.sonarqube_organization ?? '?'}, repository ${fork}; the project key must be ${config.sonarqube_project} (as in ${options.targetFile}).`,
    'Switch off Automatic Analysis: in the project, Administration → Analysis Method → Automatic Analysis off (the fork\'s CI scans instead, with coverage and the mutants).',
    `Add the SONAR_TOKEN secret: create a token at https://sonarcloud.io/account/security, then run gh secret set SONAR_TOKEN --repo ${fork}`,
    `Start the check on ${pr} (close and reopen it: gh pr close ${String(options.prNumber ?? '<number>')} --repo ${fork} && gh pr reopen ${String(options.prNumber ?? '<number>')} --repo ${fork}), wait for it to pass, and merge it: the crew never merges.`,
    `Try it: npm run night -- --dry-run --config ${options.targetFile}`,
  ];
  return steps.map((step, index) => `  ${String(index + 1)}. ${step}`);
}

function prBody(upstream: string, targetFile: string): string {
  return [
    `Adds Graveyard Shift's CI to this fork of ${upstream} (written by \`npm run onboard\` from templates/target-ci.yml):`,
    '',
    `- \`${WORKFLOW_TARGET_PATH}\`: on pull requests and pushes to the base branch, the tests with lcov coverage and the SonarQube Cloud scan (it waits for the quality gate); on pull requests, Stryker on the changed source lines, whose surviving mutants go to SonarQube as external issues.`,
    '- `.github/graveyard-shift/stryker-to-sonar.mts`: the Stryker → SonarQube converter the workflow runs.',
    '',
    `The settings come from \`${targetFile}\` in graveyard-shift. The check needs the \`SONAR_TOKEN\` secret and the project imported into SonarQube Cloud with Automatic Analysis off.`,
  ].join('\n');
}

function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Runs the command; returns the exit code. */
export async function onboardMain(argv: readonly string[], io: OnboardIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: { 'dry-run': { type: 'boolean' }, 'package-path': { type: 'string' } }, allowPositionals: true, strict: true });
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${ONBOARD_USAGE}`);
    return 2;
  }
  const [arg] = parsed.positionals;
  const upstream = arg === undefined ? undefined : parseRepoArg(arg);
  if (upstream === undefined || parsed.positionals.length !== 1) {
    io.err(arg === undefined ? ONBOARD_USAGE : `"${arg}" is not a GitHub repo: write it as OWNER/NAME\n${ONBOARD_USAGE}`);
    return 2;
  }
  const dryRun = parsed.values['dry-run'] === true;
  const packagePath = parsed.values['package-path'];
  const run = new Onboarding(io);
  const temp = (io.tempDir ?? (() => mkdtempSync(join(tmpdir(), 'graveyard-onboard-'))))();
  try {
    return await onboard(run, io, { upstream, dryRun, temp, ...(packagePath === undefined ? {} : { packagePath }) });
  } catch (error) {
    // Every stop says what failed in one message (a step that finished stays done: run onboard again to carry on).
    io.err(`onboard: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    // A dry run keeps its folder so the person can read what it would write; a real run's clone has done its job.
    if (!dryRun) rmSync(temp, { recursive: true, force: true });
  }
}

interface OnboardRequest {
  readonly upstream: RepoRef;
  readonly dryRun: boolean;
  readonly temp: string;
  readonly packagePath?: string;
}

async function onboard(run: Onboarding, io: OnboardIo, request: OnboardRequest): Promise<number> {
  const { upstream, dryRun, temp } = request;
  const name = upstream.name;
  const login = await run.login();
  if (login === undefined && !dryRun) throw new OnboardError('gh is not signed in (gh auth login): onboarding forks the repo and opens a pull request with gh');
  const owner = login ?? 'YOUR-GITHUB-LOGIN';
  const ownRepo = owner.toLowerCase() === upstream.owner.toLowerCase();
  run.say(dryRun ? `onboard ${slugOf(upstream)}, dry run: no fork, no push, no pull request; everything is written in ${temp}` : `onboard ${slugOf(upstream)}`);

  let fork: RepoRef = ownRepo ? upstream : { owner, name };
  if (dryRun) {
    run.say(ownRepo ? `${slugOf(upstream)} is already yours: no fork needed` : `would fork ${slugOf(upstream)} into ${owner}'s account: gh repo fork ${slugOf(upstream)} --clone=false --default-branch-only`);
  } else if (!ownRepo) {
    fork = await run.fork(upstream, owner);
  }
  const forkSlug = slugOf(fork);

  const cloneDir = join(temp, name);
  const cloneFrom = dryRun ? slugOf(upstream) : forkSlug;
  run.say(`cloning ${cloneFrom} (its default branch, shallow) into ${cloneDir}`);
  await run.clone(cloneFrom, cloneDir, dryRun ? 1 : 6);
  const baseBranch = (await git(cloneDir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const detected = detectTarget(cloneDir, request.packagePath === undefined ? {} : { packagePath: request.packagePath });
  run.say('found:');
  for (const line of describeDetected(detected, baseBranch)) run.say(line);

  const targetsDir = dryRun ? join(temp, 'targets') : (io.targetsDir ?? join(CONFIG_ROOT, 'targets'));
  const targetPath = join(targetsDir, `${name}.yml`);
  const shownTarget = dryRun ? targetPath : relative(CONFIG_ROOT, targetPath).startsWith('..') ? targetPath : relative(CONFIG_ROOT, targetPath);
  const settingsName = `targets/${name}.yml`;
  let config: GraveyardConfig;
  if (!dryRun && existsSync(targetPath)) {
    config = parseConfig(readFileSync(targetPath, 'utf8'), shownTarget);
    run.say(`kept ${shownTarget}: it was there already (delete it to detect again)`);
  } else {
    const rendered = renderTargetFile({
      upstream: slugOf(upstream),
      fork: forkSlug,
      baseBranch,
      detected,
      command: `npm run onboard -- ${slugOf(upstream)}`,
      date: today((io.now ?? (() => new Date()))()),
      source: settingsName,
    });
    config = rendered.config;
    mkdirSync(targetsDir, { recursive: true });
    writeFileSync(targetPath, rendered.text);
    run.say(`${dryRun ? 'would write' : 'wrote'} ${settingsName}${dryRun ? ` (here: ${targetPath})` : ''}:`);
    for (const line of rendered.text.trimEnd().split('\n')) run.say(`  | ${line}`);
  }
  // Rendering first checks every value the workflow takes, before anything is pushed.
  renderTargetCi(config);
  const workflows = upstreamWorkflows(cloneDir);

  let prNumber: number | undefined;
  if (dryRun) {
    const written = writeTargetCi(config, cloneDir);
    run.say(`would open a pull request in ${forkSlug} from ${CI_BRANCH} into ${baseBranch}, "${CI_PR_TITLE}", adding:`);
    for (const path of written) run.say(`  ${relative(cloneDir, path)}  (here: ${path})`);
  } else {
    prNumber = await openCiPullRequest(run, io, { fork: forkSlug, upstream: slugOf(upstream), cloneDir, baseBranch, config, settingsName });
  }

  run.say();
  run.say(dryRun ? 'After a real run, what only a person can do:' : 'What only a person can do now:');
  for (const line of manualSteps({ fork: forkSlug, config, ...(prNumber === undefined ? {} : { prNumber }), workflows, targetFile: settingsName })) run.say(line);
  return 0;
}

async function openCiPullRequest(
  run: Onboarding,
  io: OnboardIo,
  options: { fork: string; upstream: string; cloneDir: string; baseBranch: string; config: GraveyardConfig; settingsName: string },
): Promise<number> {
  const repo = new GitHubRepo(`github.com/${options.fork}`, { ...(io.gh === undefined ? {} : { run: io.gh }), cwd: options.cloneDir });
  const open = await repo.findOpenPullRequest(CI_BRANCH, options.baseBranch);
  if (open !== undefined) {
    run.say(`the CI pull request is open already: ${open.url}`);
    return open.number;
  }
  if ((await remoteBranchSha(options.cloneDir, CI_BRANCH)) === undefined) {
    await git(options.cloneDir, ['checkout', '-q', '-b', CI_BRANCH]);
    writeTargetCi(options.config, options.cloneDir);
    const sha = await commitAll(options.cloneDir, 'Graveyard Shift CI: tests with coverage, Stryker on changed lines, SonarQube Cloud');
    if (sha === undefined) throw new OnboardError(`the fork's ${options.baseBranch} has the CI files already: nothing to open a pull request for`);
    await pushBranch(options.cloneDir, CI_BRANCH);
    run.say(`pushed ${CI_BRANCH} (${sha.slice(0, 7)}) to ${options.fork}`);
  } else {
    run.say(`${CI_BRANCH} is on ${options.fork} already: opening its pull request`);
  }
  const bodyFile = join(resolve(options.cloneDir, '..'), 'pr-body.md');
  writeFileSync(bodyFile, prBody(options.upstream, options.settingsName));
  const pr = await repo.createPullRequest({ head: CI_BRANCH, base: options.baseBranch, title: CI_PR_TITLE, bodyFile });
  run.say(`opened ${pr.url}`);
  return pr.number;
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = await onboardMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
