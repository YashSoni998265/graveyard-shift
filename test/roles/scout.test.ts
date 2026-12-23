import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type GraveyardConfig, loadConfig } from '../../src/config.ts';
import { Secrets } from '../../src/env.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { NightBudget } from '../../src/state/budget.ts';
import {
  NO_COVERAGE,
  type RankedFile,
  SCOUT_MAX_FILES_PER_REPO,
  SCOUT_MAX_OUTPUT_TOKENS,
  type ReasonRequest,
  type ScoutSources,
  type ScoutTarget,
  capFiles,
  compareFiles,
  contentText,
  fallbackReason,
  filterIssues,
  keepOnly,
  omegaReasonWriter,
  parseReasons,
  rankFiles,
  reasonPrompt,
  renderPlan,
  riskOf,
  ruleCounts,
  scout,
  whyLeftOut,
} from '../../src/roles/scout.ts';
import type { OpenPullRequest } from '../../src/tools/github.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';
import type { FileMeasures } from '../../src/tools/sonarqube.ts';
import { readPlan } from '../../src/workflow/practice-scout.ts';

const BASE = loadConfig('targets/cron-parser.yml');

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-scout-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  counter += 1;
  return join(root, `case-${String(counter)}`);
}

function config(extra: Partial<GraveyardConfig> = {}): GraveyardConfig {
  return { ...BASE, ...extra };
}

function issue(key: string, path: string, quality: 'MAINTAINABILITY' | 'RELIABILITY' | 'SECURITY' = 'MAINTAINABILITY', extra: Partial<SonarIssue> = {}): SonarIssue {
  return {
    key,
    rule: 'typescript:S3776',
    component: `proj:${path}`,
    message: 'Refactor   this\nfunction',
    line: 3,
    textRange: { startLine: 3, endLine: 5, startOffset: 0, endOffset: 1 },
    impacts: [{ softwareQuality: quality, severity: 'HIGH' }],
    ...extra,
  };
}

function ranked(fileId: string, extra: Partial<RankedFile> = {}): RankedFile {
  return {
    repo: 'github.com/o/n',
    fileId,
    file: `src/${fileId}.ts`,
    projectPath: `src/${fileId}.ts`,
    issues: [issue(fileId, `src/${fileId}.ts`)],
    coverage: 50,
    cognitiveComplexity: 10,
    risk: 5,
    ...extra,
  };
}

describe('whyLeftOut', () => {
  const settings = config({ package_path: 'packages/core', allowed_paths: ['src'] });

  it('checks the file, SECURITY, issue_types, package_path and allowed_paths in that order', () => {
    expect(whyLeftOut(issue('a', 'x', 'MAINTAINABILITY', { component: 'proj' }), settings)).toBe('is on the project, not a file');
    const mixed = issue('b', 'packages/core/src/a.ts', 'RELIABILITY', {
      impacts: [
        { softwareQuality: 'RELIABILITY', severity: 'LOW' },
        { softwareQuality: 'SECURITY', severity: 'LOW' },
      ],
    });
    expect(whyLeftOut(mixed, settings)).toBe('has a SECURITY impact: a person handles it');
    expect(whyLeftOut(issue('c', 'packages/core/src/a.ts', 'RELIABILITY'), config({ issue_types: ['MAINTAINABILITY'] }))).toBe(
      'none of issue_types (MAINTAINABILITY); it has RELIABILITY',
    );
    expect(whyLeftOut(issue('d', 'packages/core/src/a.ts', 'MAINTAINABILITY', { impacts: [] }), settings)).toContain('it has no impact');
    expect(whyLeftOut(issue('e', 'packages/other/src/a.ts'), settings)).toBe('outside package_path (packages/core)');
    expect(whyLeftOut(issue('f', 'packages/core/scripts/a.ts'), settings)).toBe('outside allowed_paths');
    expect(whyLeftOut(issue('g', 'packages/core/src/a.ts'), settings)).toBeUndefined();
  });

  it('leaves out issues in excluded_paths, folders and files, after allowed_paths', () => {
    const excluding = config({ package_path: 'packages/core', allowed_paths: ['src'], excluded_paths: ['src/helper/adapter/', 'src/legacy.ts'] });
    expect(whyLeftOut(issue('a', 'packages/core/src/helper/adapter/index.ts'), excluding)).toBe('in excluded_paths');
    expect(whyLeftOut(issue('b', 'packages/core/src/legacy.ts'), excluding)).toBe('in excluded_paths');
    expect(whyLeftOut(issue('c', 'packages/core/scripts/a.ts'), excluding)).toBe('outside allowed_paths');
    // A folder whose name only starts like an excluded one, and a file next to it, stay in.
    expect(whyLeftOut(issue('d', 'packages/core/src/helper/adapters.ts'), excluding)).toBeUndefined();
    expect(whyLeftOut(issue('e', 'packages/core/src/helper/cookie/index.ts'), excluding)).toBeUndefined();
    const skipped = filterIssues([issue('f', 'packages/core/src/helper/adapter/index.ts')], { ...excluding, repo: BASE.repo }).skipped;
    expect(skipped).toEqual([{ repo: BASE.repo, key: 'f', file: 'packages/core/src/helper/adapter/index.ts', why: 'in excluded_paths' }]);
  });
});

describe('filterIssues', () => {
  it("groups kept issues by file inside the package, and leaves out files people's pull requests touch", () => {
    const settings = config({ package_path: 'pkg/', allowed_paths: ['src/'] });
    const prs: OpenPullRequest[] = [{ number: 12, author: 'alice', branch: 'x', files: ['pkg/src/b.ts'] }];
    const touched = new Map([['pkg/src/b.ts', prs]]);
    const result = filterIssues(
      [issue('1', 'pkg/src/a.ts'), issue('2', 'pkg/src/b.ts'), issue('3', 'pkg/src/a.ts'), issue('4', 'pkg/src/c.ts', 'SECURITY')],
      settings,
      touched,
    );
    expect([...result.byFile].map(([file, list]) => [file, list.map((one) => one.key)])).toEqual([['src/a.ts', ['1', '3']]]);
    expect(result.skipped).toEqual([
      { repo: BASE.repo, key: '2', file: 'pkg/src/b.ts', why: 'open pull request #12 by alice touches it' },
      { repo: BASE.repo, key: '4', file: 'pkg/src/c.ts', why: 'has a SECURITY impact: a person handles it' },
    ]);
    expect(filterIssues([issue('x', 'a', 'MAINTAINABILITY', { component: 'proj' })], settings).skipped[0]?.file).toBe('proj');
  });
});

describe('keepOnly', () => {
  it('keeps the --only file by its path in the package or the repo, and logs what it left out', () => {
    const dir = fresh();
    const log = new NightLog({ dir });
    const byFile = new Map([
      ['src/a.ts', [issue('A1', 'pkg/src/a.ts'), issue('A2', 'pkg/src/a.ts')]],
      ['src/b.ts', [issue('B1', 'pkg/src/b.ts')]],
    ]);
    const target = { repo: 'github.com/o/n', package_path: 'pkg' };
    expect([...keepOnly(byFile, './src/a.ts', target, log).keys()]).toEqual(['src/a.ts']);
    expect([...keepOnly(byFile, 'pkg/src/b.ts', target, log).keys()]).toEqual(['src/b.ts']);
    expect(keepOnly(byFile, 'src/c.ts', target, log).size).toBe(0);
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('github.com/o/n: --only src/a.ts: kept its 2 issues, left out 1 other file');
    expect(text).toContain('github.com/o/n: --only src/c.ts: it has no open issue the crew may fix, left out 2 other files');
  });
});

describe('ranking', () => {
  it('scores complexity times the uncovered share; no coverage measure counts as uncovered', () => {
    expect(riskOf({ path: 'a', coverage: 75, cognitiveComplexity: 20 })).toBe(5);
    expect(riskOf({ path: 'a', cognitiveComplexity: 7 })).toBe(7);
    expect(riskOf({ path: 'a', coverage: 120, cognitiveComplexity: 7 })).toBe(0);
    expect(riskOf(undefined)).toBe(0);
  });

  it('orders by risk, then complexity, then less coverage, then more issues, then path and repo', () => {
    const files = [
      ranked('e', { risk: 1, cognitiveComplexity: 2, coverage: 50 }),
      ranked('d', { risk: 1, cognitiveComplexity: 2, coverage: 50, issues: [issue('d1', 'src/d.ts'), issue('d2', 'src/d.ts')] }),
      ranked('c', { risk: 1, cognitiveComplexity: 2, coverage: 10 }),
      ranked('b', { risk: 1, cognitiveComplexity: 9 }),
      ranked('a', { risk: 3 }),
      ranked('e', { risk: 1, cognitiveComplexity: 2, coverage: 50, repo: 'github.com/a/a' }),
      ranked('n', { risk: 0, cognitiveComplexity: null, coverage: null }),
    ];
    expect(files.sort(compareFiles).map((item) => `${item.repo.slice(-1)}:${item.fileId}`)).toEqual(['n:a', 'n:b', 'n:c', 'n:d', 'a:e', 'n:e', 'n:n']);
  });

  it('ranks one repo with its measures and caps it at max_prs_per_night', () => {
    const target: ScoutTarget = { config: config({ package_path: 'pkg' }), configPath: 't.yml', idPrefix: 'n' };
    const byFile = new Map([
      ['src/low.ts', [issue('L', 'pkg/src/low.ts')]],
      ['src/high.ts', [issue('H', 'pkg/src/high.ts')]],
      ['src/none.ts', [issue('N1', 'pkg/src/none.ts'), issue('N2', 'pkg/src/none.ts')]],
    ]);
    const measures = new Map<string, FileMeasures>([
      ['pkg/src/low.ts', { path: 'pkg/src/low.ts', coverage: 90, cognitiveComplexity: 10 }],
      ['pkg/src/high.ts', { path: 'pkg/src/high.ts', coverage: 20, cognitiveComplexity: 30 }],
    ]);
    const files = rankFiles(target, byFile, measures);
    expect(files.map((item) => [item.fileId, item.projectPath, item.risk, item.coverage])).toEqual([
      ['n-src-high', 'pkg/src/high.ts', 24, 20],
      ['n-src-low', 'pkg/src/low.ts', 1, 90],
      ['n-src-none', 'pkg/src/none.ts', 0, null],
    ]);
    const capped = capFiles(files, 1);
    expect(capped.kept.map((item) => item.fileId)).toEqual(['n-src-high']);
    expect(capped.skipped.map((skip) => [skip.key, skip.why])).toEqual([
      ['L', 'over max_prs_per_night'],
      ['N1', 'over max_prs_per_night'],
      ['N2', 'over max_prs_per_night'],
    ]);
  });
});

describe('reason lines', () => {
  it("shows the model each file's measures and issues", () => {
    const prompt = reasonPrompt({ model: 'm', repo: 'github.com/o/n', files: [ranked('a', { issues: [issue('a1', 'src/a.ts'), issue('a2', 'src/a.ts', 'RELIABILITY', { textRange: undefined, line: undefined })] })] });
    expect(prompt).toContain('Repo: github.com/o/n');
    expect(prompt).toContain('fileId: a\nfile: src/a.ts (50% covered, cognitive complexity 10)\nissues (2):');
    expect(prompt).toContain('  - typescript:S3776 at line 3 (MAINTAINABILITY HIGH): Refactor this function');
    expect(prompt).toContain('at file (RELIABILITY HIGH)');
    expect(reasonPrompt({ model: 'm', repo: 'r', files: [ranked('b', { coverage: null, cognitiveComplexity: null })] })).toContain('(coverage unknown, no complexity measure)');
  });

  it('keeps one line per known file id from the JSON in the answer', () => {
    const ids = ['a', 'b', 'c'];
    const answer = '```json\n{"reasons": {"a": "Deeply   nested\\nlogic.", "b": 7, "c": "  ", "z": "unknown"}}\n```';
    expect([...parseReasons(answer, ids)]).toEqual([['a', 'Deeply nested logic.']]);
    expect([...parseReasons('{"a": "flat map"}', ids)]).toEqual([['a', 'flat map']]);
    expect(parseReasons(`{"a": "${'x'.repeat(300)}"}`, ids).get('a')).toHaveLength(200);
    expect(parseReasons('no json here', ids).size).toBe(0);
    expect(parseReasons('{broken', ids).size).toBe(0);
    expect(parseReasons('{"a": 1} trailing }', ids).size).toBe(0);
    expect(parseReasons('{}', ids).size).toBe(0);
  });

  it('writes its own line when the model gave none', () => {
    expect(fallbackReason(ranked('a', { issues: [issue('1', 'a'), issue('2', 'a', 'RELIABILITY')] }))).toBe(
      '2 maintainability/reliability issues in code with cognitive complexity 10, 50% covered.',
    );
    expect(fallbackReason(ranked('a', { issues: [issue('1', 'a', 'MAINTAINABILITY', { impacts: [] })], coverage: null }))).toBe(
      '1 issue in code with cognitive complexity 10, coverage unknown.',
    );
  });

  it("reads the text of an Omega answer", () => {
    expect(contentText('plain')).toBe('plain');
    expect(contentText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('ab');
  });

  it('asks the model through an Omega agent on Anthropic, keyed from .env', async () => {
    const seen: { url: string; key: string | null; body: { model?: string; system?: unknown; messages?: unknown } }[] = [];
    const fetchFake = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(input instanceof Request ? input.url : input), key: headers.get('x-api-key'), body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as never });
      // The provider streams: answer with the Messages API's server-sent events.
      const events = [
        { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"reasons": {"a": "It matters."}}' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ];
      const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    };
    const write = omegaReasonWriter(new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-fake' }), { fetch: fetchFake });
    const answer = await write({ model: 'claude-haiku-5-5', repo: 'github.com/o/n', files: [ranked('a')] });
    expect(answer).toBe('{"reasons": {"a": "It matters."}}');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toMatch(/\/v1\/messages$/);
    expect(seen[0]?.key).toBe('sk-ant-fake');
    expect(seen[0]?.body.model).toBe('claude-haiku-5-5');
    expect(JSON.stringify(seen[0]?.body.messages)).toContain('fileId: a');
    expect(JSON.stringify(seen[0]?.body.system)).toContain('You are the Scout of Graveyard Shift');
  });

  it("gives a full repo's answer room to finish: max_tokens is SCOUT_MAX_OUTPUT_TOKENS, not the budget's default 1,024", async () => {
    // P15's dry run: Actual's 30 files got 0 of 30 reasons, the answer cut off at the budget's 1,024 output tokens.
    const fileIds = Array.from({ length: SCOUT_MAX_FILES_PER_REPO }, (_, index) => `actual-packages-loot-core-src-server-budget-${String(index + 1)}`);
    const sentence = 'Nested branches in the budget sync path are hard to follow, and only part of them is covered by the tests today.';
    const reasons = Object.fromEntries(fileIds.map((id) => [id, sentence]));
    const answer = JSON.stringify({ reasons }, null, 2);
    const bodies: { max_tokens?: number }[] = [];
    const fetchFake = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { max_tokens?: number });
      const events = [
        { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], usage: { input_tokens: 4_000, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1_900 } },
        { type: 'message_stop' },
      ];
      const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    };
    const log = new NightLog({ dir: fresh() });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: log.eventsPath, since: '2000-01-01T00:00:00.000Z', id: 'n', log });
    const write = omegaReasonWriter(new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-fake' }), { budget, fetch: fetchFake });
    const text = await write({ model: 'claude-haiku-5-5', repo: 'github.com/o/actual', files: fileIds.map((id) => ranked(id)) });
    expect(parseReasons(text, fileIds).size).toBe(SCOUT_MAX_FILES_PER_REPO);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.max_tokens).toBe(SCOUT_MAX_OUTPUT_TOKENS);
    // Room for every line: a generous 3 characters per token for the whole 30-line answer, well past 1,024.
    expect(SCOUT_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(Math.ceil(answer.length / 3));
    expect(SCOUT_MAX_OUTPUT_TOKENS).toBeGreaterThan(1_024);
  });
});

/** Fake sources for two repos; records the model requests. */
function fakeSources(overrides: Partial<ScoutSources> = {}): { sources: ScoutSources; requests: ReasonRequest[] } {
  const requests: ReasonRequest[] = [];
  const issues: Record<string, SonarIssue[]> = {
    'proj-a': [
      issue('A1', 'src/big.ts'),
      issue('A2', 'src/big.ts', 'RELIABILITY'),
      issue('A3', 'src/small.ts'),
      issue('A4', 'src/taken.ts'),
      issue('A5', 'src/big.ts', 'SECURITY'),
      issue('A6', 'test/x.test.ts'),
    ],
    'proj-b': [issue('B1', 'lib/mid.ts')],
  };
  const measures: Record<string, FileMeasures[]> = {
    'proj-a': [
      { path: 'src/big.ts', coverage: 40, cognitiveComplexity: 50 },
      { path: 'src/small.ts', coverage: 100, cognitiveComplexity: 3 },
    ],
    'proj-b': [{ path: 'lib/mid.ts', coverage: 0, cognitiveComplexity: 12 }],
  };
  const sources: ScoutSources = {
    openIssues: (project) => Promise.resolve(issues[project] ?? []),
    fileMeasures: (project) => Promise.resolve(new Map((measures[project] ?? []).map((item) => [item.path, item]))),
    openPullRequests: (repo) =>
      Promise.resolve(
        repo.endsWith('/a')
          ? [
              { number: 5, author: 'alice', branch: 'fix', files: ['src/taken.ts'] },
              { number: 6, author: 'crew', branch: 'graveyard/a-src-small', files: ['src/small.ts'] },
            ]
          : [],
      ),
    writeReasons: (request) => {
      requests.push(request);
      const first = request.files[0];
      return Promise.resolve(first === undefined ? '{}' : JSON.stringify({ reasons: { [first.fileId]: `Why ${first.file} matters.` } }));
    },
    ...overrides,
  };
  return { sources, requests };
}

function targets(): ScoutTarget[] {
  return [
    { config: config({ repo: 'github.com/o/a', sonarqube_project: 'proj-a', allowed_paths: ['src/'] }), configPath: 'a.yml', idPrefix: 'a' },
    { config: config({ repo: 'github.com/o/b', sonarqube_project: 'proj-b', allowed_paths: ['lib/'], models: { ...BASE.models, scout: 'claude-other' } }), configPath: 'b.yml', idPrefix: 'b' },
  ];
}

describe('scout', () => {
  it('plans several repos as one ranked list, with reason lines from the model or the code', async () => {
    const runDir = fresh();
    const log = new NightLog({ dir: runDir });
    const { sources, requests } = fakeSources();
    const { planPath, plan } = await scout({ targets: targets(), sources, runDir, log, dryRun: true });

    // src/small.ts already has the crew's own open pull request #6 from an earlier run: it waits for review, not replanned.
    expect(plan.files.map((item) => [item.rank, item.fileId, item.risk, item.reasonBy])).toEqual([
      [1, 'a-src-big', 30, 'model'],
      [2, 'b-lib-mid', 12, 'model'],
    ]);
    expect(plan.files[0]?.issues.map((one) => one.key)).toEqual(['A1', 'A2']);
    expect(plan.files[0]?.reason).toBe('Why src/big.ts matters.');
    expect(plan.skipped.map((skip) => [skip.key, skip.why])).toEqual([
      ['A3', "waiting for review in #6 (the crew's own pull request from an earlier run)"],
      ['A4', 'open pull request #5 by alice touches it'],
      ['A5', 'has a SECURITY impact: a person handles it'],
      ['A6', 'outside allowed_paths'],
    ]);
    expect(plan.waiting).toEqual([{ repo: 'github.com/o/a', prNumber: 6, branch: 'graveyard/a-src-small', fileId: 'a-src-small', file: 'src/small.ts' }]);
    expect(plan.repos).toEqual([
      { repo: 'github.com/o/a', project: 'proj-a', configPath: 'a.yml', openIssues: 6, files: 1, skipped: 4, openPrsByPeople: 1, coverageMeasured: true },
      { repo: 'github.com/o/b', project: 'proj-b', configPath: 'b.yml', openIssues: 1, files: 1, skipped: 0, openPrsByPeople: 0, coverageMeasured: true },
    ]);
    expect(requests.map((request) => [request.model, request.files.map((item) => item.fileId)])).toEqual([
      ['claude-haiku-5-5', ['a-src-big']],
      ['claude-other', ['b-lib-mid']],
    ]);

    expect(readPlan(planPath).files.map((item) => item.fileId)).toEqual(['a-src-big', 'b-lib-mid']);
    const markdown = readFileSync(join(runDir, 'plan.md'), 'utf8');
    expect(markdown).toContain("# Tonight's plan (dry run: no pull requests)");
    expect(markdown).toContain('| 1 | o/a: src/big.ts | 2 (typescript:S3776 ×2) | 40% | 50 | 30 | Why src/big.ts matters. |');
    expect(markdown).toContain('**github.com/o/a** (SonarQube `proj-a`, a.yml): 6 open issues, 1 file tonight, 4 issues left out\n');
    expect(markdown).toContain('## Waiting for review (1 pull request from earlier runs; watch mode checks them every 15 min)\n\n- #6 o/a: src/small.ts (graveyard/a-src-small)');
    expect(markdown).toContain('## Left out (4 issues)');
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain("src/small.ts (github.com/o/a): waiting for review in #6 (graveyard/a-src-small, the crew's own pull request from an earlier run): not planned again; watch mode checks it every 15 min");
    expect(text).toContain('github.com/o/a: 6 open issues in SonarQube (proj-a), measures for 2 files, 1 open pull request by people; 1 file kept');
    expect(text).toContain('github.com/o/a: claude-haiku-5-5 wrote 1 of 1 reason lines');
    expect(text).toContain('plan: 2 files from 2 repos, 4 issues left out (plan.md)');
    expect(text).toContain('#1 src/big.ts (o/a): 2 issues, 40% covered, cognitive complexity 50, risk 30 — Why src/big.ts matters.');
    expect(text).toContain('left out A5 in src/big.ts: has a SECURITY impact: a person handles it');
  });

  it("leaves a repo out when SonarQube or gh fails, and writes the lines itself when the model fails", async () => {
    const runDir = fresh();
    const log = new NightLog({ dir: runDir });
    const { sources } = fakeSources({
      openPullRequests: (repo) => (repo.endsWith('/b') ? Promise.reject(new Error('gh: not logged in')) : Promise.resolve([])),
      writeReasons: () => Promise.reject(new Error('Model provider failed: 529 overloaded')),
    });
    const { plan } = await scout({ targets: targets(), sources, runDir, log, dryRun: false });
    expect(plan.files.map((item) => [item.fileId, item.reasonBy])).toEqual([
      ['a-src-big', 'code'],
      ['a-src-small', 'code'],
      ['a-src-taken', 'code'],
    ]);
    expect(plan.repos[1]).toMatchObject({ repo: 'github.com/o/b', files: 0, error: 'gh: not logged in' });
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('github.com/o/b: left out tonight: gh: not logged in');
    expect(text).toContain('github.com/o/a: claude-haiku-5-5 wrote no reason lines (Model provider failed: 529 overloaded); the code writes them');
    expect(readEvents(log.eventsPath).map((event) => event.type)).toContain('scout.reasons_failed');
    expect(readFileSync(join(runDir, 'plan.md'), 'utf8')).toContain("# Tonight's plan\n");
  });

  it('skips a file whose mutants wait in the approval inbox, as it skips one with an open crew pull request', async () => {
    const runDir = fresh();
    const log = new NightLog({ dir: runDir });
    const asked: string[] = [];
    const { sources } = fakeSources({
      pendingApprovals: (repo) => {
        asked.push(repo);
        return Promise.resolve(new Map(repo.endsWith('/a') ? [['src/big.ts', 4]] : []));
      },
    });
    const { plan } = await scout({ targets: targets(), sources, runDir, log, dryRun: false });
    expect(asked).toEqual(['github.com/o/a', 'github.com/o/b']);
    expect(plan.files.map((item) => item.fileId)).toEqual(['b-lib-mid']);
    expect(plan.skipped.filter((skip) => skip.why.startsWith('waiting for you')).map((skip) => [skip.key, skip.why])).toEqual([
      ['A1', 'waiting for you: approve 4 mutants (npm run approve)'],
      ['A2', 'waiting for you: approve 4 mutants (npm run approve)'],
    ]);
    expect(readFileSync(log.logPath, 'utf8')).toContain('src/big.ts (github.com/o/a): waiting for you: approve 4 mutants (npm run approve): not planned again until a person decides');
    expect(readEvents(log.eventsPath).find((event) => event.type === 'scout.waiting_approval')?.data).toEqual({ repo: 'github.com/o/a', file: 'src/big.ts', mutants: 4 });
  });

  it("leaves out the issues in files that changed since SonarQube's newest analysis of main, when it is older than main (Run 4)", async () => {
    const runDir = fresh();
    const log = new NightLog({ dir: runDir });
    const asked: string[] = [];
    const analysed = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
    const head = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
    const { sources } = fakeSources({
      analysisLag: (target) => {
        asked.push(target.config.repo);
        // Repo a: three merges SonarQube has not analysed yet, one of them in src/big.ts. Repo b: up to date.
        return Promise.resolve(target.config.repo.endsWith('/a') ? { analysedCommit: analysed, headCommit: head, changedFiles: ['src/big.ts', 'src/other.ts', 'README.md'] } : undefined);
      },
    });
    const { plan } = await scout({ targets: targets(), sources, runDir, log, dryRun: false });
    expect(asked).toEqual(['github.com/o/a', 'github.com/o/b']);
    expect(plan.files.map((item) => item.fileId)).toEqual(['b-lib-mid']);
    // cron-parser's base branch is master.
    const why = "changed since SonarQube's newest analysis of master (a1a1a1a; master is at b2b2b2b): its issues may be fixed already";
    expect(plan.skipped.filter((skip) => skip.why === why).map((skip) => skip.key)).toEqual(['A1', 'A2']);
    expect(plan.repos[0]?.analysisLag).toEqual({ branch: 'master', analysedCommit: analysed, headCommit: head, changedFiles: 3, files: ['src/big.ts'], issues: 2 });
    expect(plan.repos[1]).not.toHaveProperty('analysisLag');
    // Said in the log, and in the plan and the morning report.
    expect(readFileSync(log.logPath, 'utf8')).toContain(
      "github.com/o/a: SonarQube's newest analysis of master is of a1a1a1a, older than its head b2b2b2b (3 files changed between them): left out 2 issues in 1 file that changed (src/big.ts), until SonarQube analyses master again",
    );
    expect(readEvents(log.eventsPath).find((event) => event.type === 'scout.analysis_lag')?.data).toMatchObject({ repo: 'github.com/o/a', files: ['src/big.ts'], issues: 2 });
    expect(readFileSync(join(runDir, 'plan.md'), 'utf8')).toContain(
      "  - SonarQube's newest analysis of master is of a1a1a1a, older than its head b2b2b2b (3 files changed between them): 2 issues in 1 file that changed are left out tonight, as they may be fixed already",
    );

    // A comparison that fails (a commit the clone lacks) is said, and the issues are planned as SonarQube shows them.
    const again = fresh();
    const failing = fakeSources({ analysisLag: () => Promise.reject(new Error('git diff failed')) });
    const { plan: kept } = await scout({ targets: targets(), sources: failing.sources, runDir: again, log: new NightLog({ dir: again }), dryRun: false });
    expect(kept.files.map((item) => item.fileId)).toContain('a-src-big');
    expect(readFileSync(join(again, 'night.log'), 'utf8')).toContain("could not compare SonarQube's newest analysis of master with its head (git diff failed)");
  });

  it('writes an empty plan when there is nothing to do, and says when SonarQube has no coverage', async () => {
    const runDir = fresh();
    const log = new NightLog({ dir: runDir });
    const { sources, requests } = fakeSources({ openIssues: () => Promise.resolve([]), fileMeasures: () => Promise.resolve(new Map()) });
    const { plan } = await scout({ targets: targets(), sources, runDir, log, dryRun: true });
    expect(plan.files).toEqual([]);
    expect(requests).toEqual([]);
    expect(plan.repos.map((repo) => repo.coverageMeasured)).toEqual([false, false]);
    expect(readFileSync(log.logPath, 'utf8')).toContain(`github.com/o/b: 0 open issues in SonarQube (proj-b), measures for 0 files (${NO_COVERAGE}), 0 open pull requests by people; 0 files kept`);
    expect(readFileSync(join(runDir, 'plan.md'), 'utf8')).toContain(`0 issues left out; ${NO_COVERAGE}`);
    expect(ruleCounts([issue('1', 'a'), issue('2', 'a', 'MAINTAINABILITY', { rule: 'ts:S1' }), issue('3', 'a')])).toBe('typescript:S3776 ×2, ts:S1 ×1');
    expect(renderPlan(plan, 'T')).toContain('| — | nothing to do tonight | | | | | |');
    expect(renderPlan({ ...plan, repos: [{ ...plan.repos[0], error: 'x' } as never] }, 'T')).toContain('left out: x');
  });
});
