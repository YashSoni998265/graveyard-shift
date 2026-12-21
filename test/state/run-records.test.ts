// What earlier runs' records say the Scout should not plan again (Run 2: 6 files no test reaches gave up in seconds,
// 3 were refused because an issue's line has no mutants), and the repos taking turns (Run 2: Hono's first file was #25,
// cron-parser's #39).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { type RankedFile, type ScoutSources, type ScoutTarget, scout, takeTurns } from '../../src/roles/scout.ts';
import { readRunRecords } from '../../src/state/run-records.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-records-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const ACTUAL = 'github.com/YashSoni998265/actual';
const HONO = 'github.com/YashSoni998265/hono';
const CRON = 'github.com/YashSoni998265/cron-parser';

/** A run folder like Run 2's: its plan, its events and a refused file's start-fix decision. */
function writeRun(runsRoot: string, name: string): void {
  const run = join(runsRoot, name);
  mkdirSync(join(run, 'files', 'actual-src-server-main'), { recursive: true });
  const plan = {
    files: [
      { fileId: 'actual-src-platform-server-sqlite-wasm', repo: ACTUAL, file: 'src/platform/server/sqlite/wasm.ts' },
      { fileId: 'actual-src-server-main', repo: ACTUAL, file: 'src/server/main.ts' },
      { fileId: 'actual-src-shared-rules', repo: ACTUAL, file: 'src/shared/rules.ts' },
    ],
  };
  writeFileSync(join(run, 'plan.json'), JSON.stringify(plan));
  const events = [
    {
      at: '2026-12-20T23:22:00.000Z',
      role: 'night',
      type: 'file.finished',
      message:
        'src/platform/server/sqlite/wasm.ts: gave_up: unexpected error: Stryker failed on src/platform/server/sqlite/wasm.ts:59-59 (exit 1) 04:52:45 (56164) WARN VitestTestRunner Vitest failed to find test files related to mutated files. Either',
      data: { fileId: 'actual-src-platform-server-sqlite-wasm', file: 'src/platform/server/sqlite/wasm.ts', status: 'gave_up', error: true },
    },
    { at: '2026-12-20T21:33:00.000Z', role: 'night', type: 'file.finished', message: 'src/shared/rules.ts: gave_up: task B not proven', data: { fileId: 'actual-src-shared-rules', status: 'gave_up' } },
  ];
  writeFileSync(join(run, 'events.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'));
  const decision = {
    allowed: false,
    reason: 'nothing_to_prove',
    ranges: [
      { startLine: 53, endLine: 53 },
      { startLine: 104, endLine: 104 },
    ],
    emptyRanges: [{ startLine: 53, endLine: 53 }],
    message: 'refused src/server/main.ts: nothing to prove on line 53 (no mutants, outside every function)',
  };
  writeFileSync(join(run, 'files', 'actual-src-server-main', 'startfix-mutants-1.json'), JSON.stringify(decision));
}

describe("earlier runs' records", () => {
  it('finds the files no test reaches and the lines no mutant reaches, in run folders and the survey history', () => {
    const runsRoot = join(root, 'runs-a');
    writeRun(runsRoot, '2026-12-20-2245');
    // Tonight's own folder says nothing about earlier runs.
    writeRun(runsRoot, '2026-12-21-2245');
    const historyPath = join(root, 'survey-history.jsonl');
    writeFileSync(
      historyPath,
      `${JSON.stringify({ event: 'no_tests', repo: ACTUAL, file: 'src/platform/server/fs/fs.legacy.ts', run: '2026-12-20-2245', detail: "no tests reach it with this target's test command" })}\nnot json\n`,
    );
    const records = readRunRecords({ runsRoot, historyPath, exclude: join(runsRoot, '2026-12-21-2245') });
    expect(records.noTests.map((item) => [item.file, item.run, item.detail])).toEqual([
      ['src/platform/server/fs/fs.legacy.ts', '2026-12-20-2245', "the survey: no tests reach it with this target's test command"],
      ['src/platform/server/sqlite/wasm.ts', '2026-12-20-2245', 'Stryker: \u201cfailed to find test files related to mutated files\u201d'],
    ]);
    expect(records.noMutants).toEqual([{ repo: ACTUAL, file: 'src/server/main.ts', range: { startLine: 53, endLine: 53 }, run: '2026-12-20-2245', detail: 'no mutants, outside every function' }]);
    expect(readRunRecords({ runsRoot: join(root, 'none') })).toEqual({ noTests: [], noMutants: [] });
  });
});

describe('the Scout with the records', () => {
  function issue(key: string, path: string, line: number): SonarIssue {
    return {
      key,
      rule: 'typescript:S7773',
      component: `p:${path}`,
      message: 'Prefer Number.parseInt',
      line,
      textRange: { startLine: line, endLine: line, startOffset: 0, endOffset: 1 },
      impacts: [{ softwareQuality: 'RELIABILITY', severity: 'MEDIUM' }],
    };
  }

  it('leaves out files no test reaches and issues on lines no mutant reaches, says so in the plan, and lets the repos take turns', async () => {
    const runsRoot = join(root, 'runs-b');
    writeRun(runsRoot, '2026-12-20-2245');
    const records = readRunRecords({ runsRoot });
    const base = loadConfig('targets/cron-parser.yml');
    const target = (repo: string, project: string, prefix: string, packagePath: string): ScoutTarget => ({
      config: { ...base, repo, sonarqube_project: project, package_path: packagePath, allowed_paths: ['src/'], max_prs_per_night: 30 },
      configPath: `${prefix}.yml`,
      idPrefix: prefix,
    });
    const targets = [target(CRON, 'cron', 'cron-parser', '.'), target(ACTUAL, 'actual', 'actual', 'packages/loot-core'), target(HONO, 'hono', 'hono', '.')];
    const issues: Record<string, SonarIssue[]> = {
      actual: [
        issue('W1', 'packages/loot-core/src/platform/server/sqlite/wasm.ts', 59),
        issue('M53', 'packages/loot-core/src/server/main.ts', 53),
        issue('M104', 'packages/loot-core/src/server/main.ts', 104),
        issue('U1', 'packages/loot-core/src/shared/util.ts', 10),
        issue('Y1', 'packages/loot-core/src/server/importers/ynab5.ts', 506),
      ],
      hono: [issue('H1', 'src/jsx/dom/css.ts', 39), issue('H2', 'src/jsx/base.ts', 12)],
      cron: [issue('C1', 'src/CronExpressionParser.ts', 519)],
    };
    // Actual's files are the riskiest, as in Run 2: ranked together, they would all come first.
    const measures: Record<string, Map<string, { path: string; coverage: number; cognitiveComplexity: number }>> = {
      actual: new Map(
        ['src/server/importers/ynab5.ts', 'src/server/main.ts', 'src/shared/util.ts', 'src/platform/server/sqlite/wasm.ts'].map((file, index) => {
          const path = `packages/loot-core/${file}`;
          return [path, { path, coverage: 10, cognitiveComplexity: 300 - index * 10 }];
        }),
      ),
      hono: new Map([
        ['src/jsx/dom/css.ts', { path: 'src/jsx/dom/css.ts', coverage: 78, cognitiveComplexity: 37 }],
        ['src/jsx/base.ts', { path: 'src/jsx/base.ts', coverage: 96, cognitiveComplexity: 125 }],
      ]),
      cron: new Map([['src/CronExpressionParser.ts', { path: 'src/CronExpressionParser.ts', coverage: 100, cognitiveComplexity: 85 }]]),
    };
    const sources: ScoutSources = {
      openIssues: (project) => Promise.resolve(issues[project] ?? []),
      fileMeasures: (project) => Promise.resolve(measures[project] ?? new Map()),
      openPullRequests: () => Promise.resolve([]),
      writeReasons: () => Promise.resolve('{}'),
    };
    const runDir = join(root, 'tonight');
    const log = new NightLog({ dir: runDir });
    const { plan } = await scout({ targets, sources, runDir, log, dryRun: true, records });

    // The repos take turns, the riskiest repo first; each repo's files stay in its own order.
    expect(plan.files.map((item) => item.fileId)).toEqual([
      'actual-src-server-importers-ynab5',
      'hono-src-jsx-dom-css',
      'cron-parser-src-cronexpressionparser',
      'actual-src-server-main',
      'hono-src-jsx-base',
      'actual-src-shared-util',
    ]);
    // main.ts keeps its issue on line 104 only; wasm.ts is not planned.
    expect(plan.files.find((item) => item.fileId === 'actual-src-server-main')?.issues.map((one) => one.key)).toEqual(['M104']);
    expect(plan.skipped.filter((skip) => skip.why.includes('run 2026-12-20-2245')).map((skip) => [skip.key, skip.why])).toEqual([
      ['W1', 'no test reaches it (run 2026-12-20-2245: Stryker: \u201cfailed to find test files related to mutated files\u201d): its file job would give up at once; a person adds a test first'],
      ['M53', 'no mutant reaches line 53 (run 2026-12-20-2245: no mutants, outside every function): there is nothing to prove there'],
    ]);
    const markdown = readFileSync(join(runDir, 'plan.md'), 'utf8');
    expect(markdown).toContain("## Left out from earlier runs' records");
    expect(markdown).toContain("The files take turns between the repos, each repo's files in its own ranking.");
    expect(markdown).toContain('- YashSoni998265/actual: src/platform/server/sqlite/wasm.ts: 1 issue; run 2026-12-20-2245: Stryker: \u201cfailed to find test files related to mutated files\u201d');
    expect(markdown).toContain('- M53 in YashSoni998265/actual: src/server/main.ts line 53; run 2026-12-20-2245: no mutants, outside every function');
    expect(readEvents(log.eventsPath).filter((event) => event.type === 'scout.no_tests' || event.type === 'scout.no_mutants')).toHaveLength(2);
  });

  it('takes turns: the first file of each repo, then the second, each repo in its own ranking', () => {
    const file = (repo: string, id: string, risk: number): RankedFile => ({ repo, fileId: id, file: `${id}.ts`, projectPath: `${id}.ts`, issues: [], coverage: 0, cognitiveComplexity: risk, risk });
    const order = takeTurns([file('a', 'a1', 90), file('a', 'a2', 80), file('a', 'a3', 70), file('b', 'b1', 10), file('c', 'c1', 50), file('c', 'c2', 5)]);
    expect(order.map((item) => item.fileId)).toEqual(['a1', 'c1', 'b1', 'a2', 'c2', 'a3']);
    expect(takeTurns([])).toEqual([]);
  });
});
