// The Night Board (docs/design.md, step 12): the short version on top in the morning report's own words, the night
// itself worked out from events.jsonl at any moment (live, offline, over), the SonarQube chart, the page in its two
// modes (the live page and the saved night-board.html), the read-only server, and `npm run board`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOARD_USAGE, boardMain, liveRun, newestRun, parseBoardArgs, runFolderInside } from '../../src/board.ts';
import { issueChart, scaleTop, spreadLabels } from '../../src/board/chart.ts';
import { CREW, OFFLINE_AFTER_MS, hasEnded, nightState, withoutPrivate } from '../../src/board/night.ts';
import { BOARD_FILE, lineHtml, renderBoard, saveNightBoard, savedLine, statusLine } from '../../src/board/page.ts';
import { BoardReader } from '../../src/board/read.ts';
import { byteRange, momentOf, startBoardServer } from '../../src/board/server.ts';
import { parseTop, tableCells, topOf } from '../../src/board/top.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { type RunCounter, runCounters } from '../../src/report/counters.ts';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { writeMorningReport } from '../../src/report/morning-report.ts';
import { markdownTop, mergedNote, shortReport, shortRepo } from '../../src/report/short.ts';
import { hhmmIn } from '../../src/report/when.ts';
import { Secrets } from '../../src/env.ts';
import { at, writeRun } from '../helpers/run-fixture.ts';

const RUN3 = 'test/fixtures/run3';
const MINUTE = 60_000;

let root: string;
/** A finished run with its morning report written (facts-only words, a fake voice note). */
let reported: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-board-'));
  reported = writeRun(join(root, 'reported'));
  await writeMorningReport({
    runDir: reported,
    secrets: new Secrets({}),
    model: 'claude-opus-5-5',
    webhookEnv: 'DISCORD_WEBHOOK_URL',
    useModel: false,
    post: false,
    makeVoiceNote: (voice) => {
      const path = join(voice.dir, 'morning-report.m4a');
      writeFileSync(path, 'voice-note-bytes');
      return Promise.resolve({ made: true, path });
    },
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A night still running: the Scout's list, one file at work (the Writer runs on it), and nothing after 00:40. */
function writeLive(dir: string): string {
  let now = at(0, 0);
  const log = new NightLog({ dir, now: () => now });
  const say = (time: Date, role: Parameters<NightLog['say']>[0], message: string, type: string, data?: Record<string, string | number | boolean | string[]>): void => {
    now = time;
    log.say(role, message, { type, ...(data === undefined ? {} : { data }) });
  };
  say(at(0, 0), 'night', 'night started (real night)', 'night.started', { night: true, end: at(6, 55).toISOString() });
  say(at(0, 2), 'scout', 'plan: 2 files', 'scout.plan', { files: ['cron-a', 'cron-b'] });
  say(at(0, 2), 'scout', '#1 src/a.ts', 'scout.file', { fileId: 'cron-a', repo: 'github.com/o/cron', file: 'src/a.ts' });
  say(at(0, 3), 'night', 'src/a.ts: started (1 issues)', 'file.started', { fileId: 'cron-a', file: 'src/a.ts' });
  say(at(0, 4), 'breaker', 'mutants-1: 5 mutants, 4 caught', 'breaker.result', { file: 'src/a.ts', total: 5, caught: 4 });
  say(at(0, 5), 'writer', 'task A run a-1: Tirion on /Users/someone/work/src/a.ts', 'writer.started', { task: 'A', file: 'src/a.ts' });
  say(at(0, 20), 'watch', 'github.com/o/cron main branch in SonarQube: quality gate OK; 16 open issues', 'watch.main', { repo: 'github.com/o/cron' });
  say(at(0, 40), 'night', 'still working: src/a.ts (35 min so far)', 'heartbeat');
  return dir;
}

describe('the top: the short version in the morning report’s own words', () => {
  it('reads morning-report.md’s top back line for line: greeting, Done, What went wrong, Needs you, hours, 4 panels', () => {
    const report = readFileSync(join(reported, 'morning-report.md'), 'utf8');
    const source = topOf(reported, undefined);
    expect(source?.from).toBe('report');
    const top = source?.top;
    // The fixture ran by day (07:03 to 10:05): the report says hello, not good morning.
    expect(top?.greeting).toBe('Hello. Here is what happened during the run.');
    for (const line of [...(top?.done ?? []), ...(top?.wrong ?? []), ...(top?.needs ?? [])]) expect(report).toContain(`- ${line}\n`);
    const short = shortReport(computeFacts(reported));
    expect(top?.done).toEqual(short.done.map((item) => item.md));
    expect(top?.wrong).toEqual(short.wentWrong.map((item) => item.md));
    expect(top?.hours.map((row) => row.tool)).toEqual(['Tirion', 'SonarQube', 'Omega agents']);
    expect(top?.hours[0]?.squares).toMatch(/^[\u{1F7E9}\u2B1C]+$/u);
    expect(top?.panels.map((panel) => `${panel.emoji} ${panel.label}`)).toEqual(['\ud83c\udf19 The start', '\u26c8\ufe0f The hardest moment', '\ud83d\udee0\ufe0f The best fix', '\u2615 The handover']);
    expect(top?.panels.map((panel) => panel.text)).toEqual(short.panels.map((panel) => panel.text));
    expect(top?.footer.join(' ')).toContain('morning-report.m4a');
  });

  it('while the night runs (no report yet) gives the same lines from the facts so far', () => {
    const source = topOf(RUN3, computeFacts(RUN3));
    expect(source?.from).toBe('facts');
    const short = shortReport(computeFacts(RUN3));
    expect(source?.top.wrong).toEqual(short.wentWrong.map((item) => item.md));
    expect(source?.top.panels).toHaveLength(4);
    expect(topOf(join(root, 'nothing'), undefined)).toBeUndefined();
  });

  it('parses the panels’ table with an escaped | and a top with no sections', () => {
    expect(tableCells('| a \\| b | **06:59** c |')).toEqual(['a | b', '**06:59** c']);
    const facts = computeFacts(RUN3);
    const top = parseTop(markdownTop(shortReport(facts), 'Morning report \u00b7 Tue 22 Dec 2026').join('\n'));
    expect(top.title).toBe('Morning report \u00b7 Tue 22 Dec 2026');
    expect(top.panels[0]?.tag).toMatch(/^\d\d:\d\d$/);
    expect(parseTop('# x\n\nhello')).toMatchObject({ greeting: 'hello', done: [], panels: [] });
  });
});

describe('the night itself, at a moment', () => {
  it('follows a live night: the role at work, the file at work, the log tail', () => {
    const dir = writeLive(join(root, 'live'));
    const events = readEvents(join(dir, 'events.jsonl'));
    const state = nightState(events, { moment: at(0, 41).getTime(), live: true });
    expect(state.status).toBe('live');
    expect(state.roles.map((role) => role.name)).toEqual(['Scout', 'Breaker', 'Writer', 'Prover', 'Gatekeeper', 'Reporter']);
    // The last crew line came from the Writer (watch mode and the night are not of the six).
    expect(state.active).toBe('writer');
    expect(state.current).toMatchObject({ kind: 'fix', file: 'src/a.ts', repo: 'cron' });
    // The counters while it runs: the facts so far.
    const board = new BoardReader(dir).board({ now: () => at(0, 41).getTime() });
    expect(board.counters).toEqual(runCounters(computeFacts(dir)));
    expect(board.counters.find((counter) => counter.key === 'tirion')?.value).toBe('1');
    expect(state.tail.at(-1)?.message).toBe('still working: src/a.ts (35 min so far)');
    // No home folder on the board, whoever's machine wrote the line.
    expect(state.roles.find((role) => role.role === 'writer')?.last?.message).toBe('task A run a-1: Tirion on ~/work/src/a.ts');
    expect(state.issues).toEqual([{ name: 'cron main branch', points: [{ at: at(0, 20).getTime(), value: 16 }] }]);
  });

  it('says OFFLINE since the last line once the night is quiet longer than the heartbeat allows', () => {
    const dir = join(root, 'live');
    const events = readEvents(join(dir, 'events.jsonl'));
    const quiet = nightState(events, { moment: at(0, 40).getTime() + OFFLINE_AFTER_MS - MINUTE, live: true });
    expect(quiet.status).toBe('live');
    const gone = nightState(events, { moment: at(1, 30).getTime(), live: true });
    expect(gone).toMatchObject({ status: 'offline', offlineSince: at(0, 40).getTime() });
    const board = new BoardReader(dir).board({ now: () => at(1, 30).getTime() });
    expect(statusLine(board).text).toContain(`OFFLINE since ${hhmmIn(at(0, 40), board.zone)}`);
    expect(statusLine(board).text).toContain('no line in night.log since then');
  });

  it('replays a finished night at any moment, and knows when it is over', () => {
    const events = readEvents(join(reported, 'events.jsonl'));
    expect(hasEnded(events)).toBe(true);
    const middle = nightState(events, { moment: at(7, 10).getTime(), live: false });
    expect(middle).toMatchObject({ status: 'replay', active: 'writer', current: { kind: 'fix', file: 'src/a.ts' } });
    const end = nightState(events, { moment: at(10, 5).getTime(), live: false });
    expect(end.status).toBe('finished');
    expect(end.current).toBeUndefined();
    // The counters of a moment are the facts as they stood then: at 07:10 no pull request was open yet.
    const reader = new BoardReader(reported);
    const then = reader.board({ at: at(7, 10).getTime() });
    expect(then.counters).toEqual(runCounters(computeFacts(reported, { until: at(7, 10).toISOString() })));
    expect(then.counters.find((counter) => counter.key === 'pullRequests')).toMatchObject({ value: '0', note: 'of 0 pull requests opened' });
    const last = reader.board({ at: at(10, 5).getTime() });
    expect(last.counters.find((counter) => counter.key === 'pullRequests')).toMatchObject({ value: '1', label: 'pull requests ready to merge', note: 'of 1 pull request opened' });
  });

  it("charts SonarQube's open issues from watch mode's readings: each repo's main branch and the night's pull requests", () => {
    const events = readEvents(join(RUN3, 'events.jsonl'));
    const end = Date.parse(events.at(-1)?.at ?? '');
    const state = nightState(events, { moment: end, live: false });
    const names = state.issues.map((series) => series.name);
    expect(names).toEqual(expect.arrayContaining(['cron-parser main branch', 'actual main branch', 'hono main branch', 'tonight\u2019s pull requests']));
    expect(state.issues.find((series) => series.name === 'actual main branch')?.points[0]?.value).toBe(103);
    // #14's 2 new issues show on the night's pull requests.
    expect(state.issues.find((series) => series.name === 'tonight\u2019s pull requests')?.points.at(-1)?.value).toBe(2);
  });

  it('keeps home folders out', () => {
    expect(withoutPrivate('saved /Users/ann/x and /home/bob/y', '/nowhere')).toBe('saved ~/x and ~/y');
    expect(CREW).toHaveLength(6);
  });
});

describe('the chart', () => {
  it('rounds its scale and keeps the end labels apart', () => {
    expect([0.5, 1, 3, 7, 16, 103, 150].map(scaleTop)).toEqual([1, 1, 5, 10, 20, 200, 200]);
    const [first = 0, second = 0, third = 0] = spreadLabels([100, 101, 102]);
    expect(second - first).toBeGreaterThanOrEqual(15);
    expect(third - second).toBeGreaterThanOrEqual(15);
  });

  it('draws one SVG with each line named by its newest number, and nothing without a reading', () => {
    expect(issueChart([], { from: 0, to: 1, zone: 'UTC' })).toBe('');
    const svg = issueChart([{ name: 'hono <main>', points: [{ at: 0, value: 33 }, { at: 30 * MINUTE, value: 31 }] }], { from: 0, to: 60 * MINUTE, zone: 'UTC' });
    expect(svg).toMatch(/^<svg viewBox="0 0 640 240"/);
    expect(svg).toContain('hono &lt;main&gt; 31');
    expect(svg).toContain('>00:00</text>');
    expect(svg).toContain('>01:00</text>');
  });
});

describe('the page', () => {
  it('saves night-board.html: no script, the voice note inside, What went wrong never folded, a 4-panel strip', () => {
    const path = saveNightBoard(reported);
    expect(path).toBe(join(reported, BOARD_FILE));
    const html = readFileSync(path, 'utf8');
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<meta name="viewport" content="width=device-width,initial-scale=1">');
    expect(html).not.toMatch(/<script|<link |src="http/);
    expect(html).toContain(`src="data:audio/mp4;base64,${Buffer.from('voice-note-bytes').toString('base64')}"`);
    const wrong = html.indexOf('What went wrong');
    expect(wrong).toBeGreaterThan(0);
    expect(wrong).toBeLessThan(html.indexOf('The voice note</h2>'));
    expect(html.slice(0, wrong)).not.toContain('<details');
    expect(html.match(/<div class="panel">/g)).toHaveLength(4);
    expect(html).toContain('grid-template-columns:repeat(4,1fr)');
    expect(html).toContain('href="https://github.com/o/cron/pull/4"');
    // The fixture ran by day: a run, not a night.
    expect(html).toContain('The run is over');
    expect(html).toContain('Saved at ');
    expect(html).not.toContain(root);
  });

  it('serves a live page with a replay slider; links the run folder’s files, the saved copy all but the voice note it carries', () => {
    const board = new BoardReader(reported).board({ now: () => at(12, 0).getTime() });
    const html = renderBoard(board, { mode: 'serve' });
    expect(html).toContain('<script>');
    expect(html).toContain('id="moment" type="range"');
    expect(html).toContain('<audio controls preload="metadata" src="morning-report.m4a">');
    expect(lineHtml('see [night.log](night.log) and **bold**', 'serve')).toBe('see <a href="night.log">night.log</a> and <strong>bold</strong>');
    // The saved copy sits beside night.log and the report in the run folder; the voice note is inside it.
    expect(lineHtml('see [night.log](night.log)', 'save')).toBe('see <a href="night.log">night.log</a>');
    expect(lineHtml('[morning-report.m4a](morning-report.m4a)', 'save')).toBe('morning-report.m4a');
    expect(lineHtml('[morning-report.m4a](morning-report.m4a)', 'serve')).toBe('<a href="morning-report.m4a">morning-report.m4a</a>');
    expect(lineHtml('[x](secret.txt)', 'serve')).toBe('x');
  });
});

/** The run folder of Run 3 itself, where this checkout has it (its records are not in git; the fixture is a part of them). */
const RUN3_FULL = 'runs/2026-12-22';

/** The claims a line can make about the run; the board may make one only where the facts say exactly that. */
const CLAIMS = /\b(?:done|fixed|ready|green|passed)\b|end of the night/gi;

/**
 * The board's own words: the page without the report's lines (the top), the night's log lines and the voice note's
 * script (the run's own records), and its style and script.
 */
function ownWords(html: string): string {
  return html
    .replaceAll(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, ' ')
    .replace(/<section id="top"[\s\S]*?<\/section>/, ' ')
    .replaceAll(/<(li|p) class="(?:note )?log">[\s\S]*?<\/\1>/g, ' ')
    .replaceAll(/<details class="transcript">[\s\S]*?<\/details>/g, ' ')
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll(/\s+/g, ' ');
}

/** Builds a finished run's board and checks every counter, and every claim the board itself makes, against its facts. */
function checkAgainstFacts(runDir: string): { html: string; facts: RunFacts } {
  const facts = computeFacts(runDir);
  const reader = new BoardReader(runDir);
  const board = reader.board({ at: reader.end() });
  expect(board.counters).toEqual(runCounters(facts));
  const counter = (key: string): RunCounter | undefined => board.counters.find((item) => item.key === key);
  const worked = facts.files.filter((file) => file.started).length;
  const notStarted = facts.files.length - worked;
  expect(counter('files')).toEqual({ key: 'files', value: `${String(worked)} of ${String(facts.files.length)}`, label: 'files worked on', ...(notStarted === 0 ? {} : { note: `${String(notStarted)} not started` }) });
  const confirmed = facts.confirmed;
  if (confirmed === undefined) {
    expect(counter('pullRequests')).toMatchObject({ value: String(facts.readyPullRequests), label: 'pull requests ready to merge' });
    expect(counter('pullRequests')?.note).toContain(`of ${String(facts.openedPullRequests)} pull request`);
    if (facts.needsLook.length > 0) expect(counter('pullRequests')?.note).toContain(`${String(facts.needsLook.length)} need`);
  } else {
    // "Fixed" only as SonarQube confirmed it after the merge (confirmed.json).
    expect(counter('pullRequests')).toEqual({
      key: 'pullRequests',
      value: String(confirmed.fixed),
      label: 'SonarQube issues fixed',
      note: `confirmed by SonarQube after the merge; ${String(confirmed.merged)} of ${String(facts.openedPullRequests)} pull requests opened merged`,
    });
  }
  expect(counter('tirion')).toMatchObject({ value: String(facts.hours.reduce((sum, hour) => sum + hour.tirionRuns, 0)), label: 'Tirion runs' });
  expect(counter('breaker')).toMatchObject({ value: String(facts.breakerRuns), label: 'Breaker runs' });
  expect(counter('survey')).toMatchObject({ value: String(facts.surveyParts), label: 'survey parts' });
  expect(counter('watch')).toMatchObject({ value: String(facts.watchChecks), label: 'watch checks' });
  expect(counter('cost')).toMatchObject({ value: `$${facts.cost.totalUsd.toFixed(2)}`, label: 'cost' });
  const html = renderBoard(board, { mode: 'save', saved: { at: Date.parse('2026-12-22T11:10:00.000Z'), by: 'command' } });
  for (const item of board.counters) expect(html).toContain(`<div class="value">${item.value}</div><div class="label">${item.label}</div>`);
  // The board's own claims: "Ready to merge" over the ready pull requests, the counter of them, and beside each merged
  // pull request what SonarQube confirmed after the merge. Nothing else.
  const own = ownWords(html);
  const ready = board.ready.length > 0 ? ['Ready'] : [];
  for (const file of facts.files.filter((item) => item.afterMerge?.state === 'MERGED')) {
    const note = board.merged.find((link) => link.number === file.prNumber && link.repo === shortRepo(file.repo))?.note;
    expect(note).toBe(mergedNote(file));
    if ((file.afterMerge?.fixed ?? 0) > 0) expect(note).toContain(`${String(file.afterMerge?.fixed ?? 0)} issue`);
  }
  const mergedFixed = board.merged.filter((link) => /\bfixed\b/.test(link.note ?? '')).map(() => 'fixed');
  expect([...(own.match(CLAIMS) ?? [])].sort()).toEqual([...ready, ...mergedFixed, confirmed === undefined ? 'ready' : 'fixed'].sort());
  if (ready.length > 0) expect(own).toContain(`\u2705 Ready to merge \u00b7 ${String(facts.readyPullRequests)}`);
  expect(own).toContain(confirmed === undefined ? ` ${String(facts.readyPullRequests)} pull requests ready to merge ` : ` ${String(confirmed.fixed)} SonarQube issues fixed `);
  return { html, facts };
}

describe("Run 3's board: no line says more than the run did", () => {
  it("counts what the run did, each counter and its label from the facts (Run 3's own records)", () => {
    const { html, facts } = checkAgainstFacts(RUN3);
    expect(facts.readyPullRequests).toBe(0);
    expect(html).toContain('<div class="value">0</div><div class="label">pull requests ready to merge</div><div class="note">of 2 pull requests opened; 2 need a look</div>');
  });

  it.skipIf(!existsSync(join(RUN3_FULL, 'events.jsonl')))('on the whole of Run 3: 22 of 31 files worked on, 9 not started, 16 issues SonarQube confirmed fixed after the merge of 12', () => {
    const { html } = checkAgainstFacts(RUN3_FULL);
    const cells = [...html.matchAll(/<div class="value">([^<]*)<\/div><div class="label">([^<]*)<\/div>(?:<div class="note">([^<]*)<\/div>)?/g)].map((match) => match.slice(1).join(' | '));
    expect(cells).toEqual([
      '22 of 31 | files worked on | 9 not started',
      // npm run confirm read SonarQube and GitHub the morning after (runs/2026-12-22/confirmed.json).
      '16 | SonarQube issues fixed | confirmed by SonarQube after the merge; 12 of 14 pull requests opened merged',
      '43 | Tirion runs | cost $5.29',
      '96 | Breaker runs | 4844 planted bugs',
      '158 | survey parts | ',
      '27 | watch checks | every 15 min, no model calls',
      '$6.25 | cost | Tirion and the Omega agents',
    ]);
    // The 8 more causes are in a fold under the note, in the report's own words (hono #10 still open on main, and the
    // Tirion runs that stopped early, among them).
    const fold = /<details class="causes"><summary>8 more causes in the details below\.<\/summary><ul>([\s\S]*?)<\/ul><\/details>/.exec(html);
    expect(fold?.[1]?.match(/<li>/g)).toHaveLength(8);
    expect(fold?.[1]).toContain('5 of 43 Tirion runs stopped early; 4 of them had left a command running in the background.');
    expect(fold?.[1]).toContain('The tests could not catch 6 planted bugs in 3 files. Cost: 3 pull requests ($0.71 spent); they wait for you.');
  });

  it('lists the "more causes" in a fold under the note, as many as it counts, in the report\'s words', () => {
    const facts = computeFacts(RUN3);
    const html = renderBoard(new BoardReader(RUN3).board({ at: Date.parse(facts.endedAt) }), { mode: 'save' });
    const more = facts.causes.length - 3;
    if (more <= 0) return;
    const fold = /<details class="causes"><summary>(\d+) more causes? in the details below\.<\/summary><ul>([\s\S]*?)<\/ul><\/details>/.exec(html);
    expect(Number(fold?.[1])).toBe(more);
    expect(fold?.[2]?.match(/<li>/g)).toHaveLength(more);
  });

  it('says when the board was really saved: with the morning report, later from the records, or again', () => {
    const facts = computeFacts(RUN3);
    const board = new BoardReader(RUN3).board({ at: Date.parse(facts.endedAt) });
    // 16:40 in India, long after the night's last line at 06:59.
    expect(savedLine(board, { at: Date.parse('2026-12-22T11:10:00.000Z'), by: 'command' })).toBe(
      "Saved at 16:40 on Tue 22 Dec 2026 from the night's records; its last line is from 06:59 on Tue 22 Dec 2026.",
    );
    expect(savedLine(board, { at: Date.parse(facts.endedAt), by: 'night' })).toBe("Saved at 06:59 on Tue 22 Dec 2026 with the morning report, from the night's records.");
    const dir = writeRun(join(root, 'again'));
    new NightLog({ dir, now: () => at(10, 6) }).say('reporter', 'night board saved', { type: 'board.saved' });
    const html = readFileSync(saveNightBoard(dir, { now: () => at(12, 0) }), 'utf8');
    expect(html).toContain("Saved again at 12:00 on Sat 19 Dec 2026 from the run's records; first saved at 10:06 on Sat 19 Dec 2026.");
    expect(html).not.toMatch(/end of the night/i);
  });

  it('points to morning-report.md for every detail (the board does not hold them); the report keeps "below"', () => {
    const report = readFileSync(join(reported, 'morning-report.md'), 'utf8');
    expect(report).toContain('\ud83d\udcc4 Every detail is below');
    for (const mode of ['save', 'serve'] as const) {
      const html = renderBoard(new BoardReader(reported).board({ at: at(10, 5).getTime() }), { mode });
      expect(html).toContain('\ud83d\udcc4 Every detail: <a href="morning-report.md">morning-report.md</a>');
      expect(html).not.toContain('Every detail is below');
    }
  });

  it("heads the log tail as the night's own lines, as written then, so no one reads them as today's count", () => {
    const facts = computeFacts(RUN3);
    const html = renderBoard(new BoardReader(RUN3).board({ at: Date.parse(facts.endedAt) }), { mode: 'save' });
    expect(html).toContain('<h2>\ud83d\udcdc The night\u2019s own last log lines, as written then</h2>');
    expect(html).toContain('Under each role, its last line in night.log, as written then.');
    expect(html).not.toContain('The log\u2019s last lines');
    // A run by day says run.
    expect(renderBoard(new BoardReader(reported).board({ at: at(10, 5).getTime() }), { mode: 'save' })).toContain('The run\u2019s own last log lines, as written then');
  });

  it('gives inline code a dark style, and shows the 4 panels as a 2 × 2 grid on a phone', () => {
    const html = readFileSync(saveNightBoard(reported), 'utf8');
    expect(html).toContain('<code>npm run approve</code>');
    expect(html).not.toMatch(/<(?:code|a) [^>]*style=/);
    expect(html).toContain('code{background:#2d333b;color:#e6edf3;');
    expect(html).toContain('.panel code{background:#1f2328;color:#fffbea;');
    expect(html).toMatch(/@media \(max-width:640px\)\{[^@]*\.strip\{grid-template-columns:repeat\(2,1fr\)\}/);
  });
});

describe('the server: read-only, on this machine only', () => {
  it('serves the page, its sections at a moment, the run’s files in ranges, and nothing else', async () => {
    const before = readdirSync(reported).sort();
    const server = await startBoardServer({ runDir: reported, port: 0, now: () => at(12, 0).getTime() });
    try {
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const page = await fetch(server.url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('Hello. Here is what happened during the run.');
      const sections = (await (await fetch(`${server.url}sections?at=${String(at(7, 10).getTime())}`)).json()) as { sections: Record<string, { html: string }>; label: string };
      expect(sections.label).toMatch(/^At \d\d:\d\d$/);
      expect(sections.sections.night?.html).toContain('Replay: the run at');
      const log = await fetch(`${server.url}night.log`);
      expect(await log.text()).toContain('night started');
      const part = await fetch(`${server.url}morning-report.m4a`, { headers: { Range: 'bytes=0-4' } });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe('bytes 0-4/16');
      expect(await part.text()).toBe('voice');
      expect((await fetch(`${server.url}events.jsonl`)).status).toBe(404);
      expect((await fetch(`${server.url}..%2F..%2Fpackage.json`)).status).toBe(404);
      expect((await fetch(server.url, { method: 'POST' })).status).toBe(405);
    } finally {
      await server.close();
    }
    expect(readdirSync(reported).sort()).toEqual(before);
  });

  it('reads ranges and moments', () => {
    expect(byteRange('bytes=0-1', 10)).toEqual({ start: 0, end: 1 });
    expect(byteRange('bytes=5-', 10)).toEqual({ start: 5, end: 9 });
    expect(byteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(byteRange('bytes=20-30', 10)).toBeUndefined();
    expect(byteRange('bytes=-', 10)).toBeUndefined();
    expect(byteRange('lines=1-2', 10)).toBeUndefined();
    expect(momentOf(new URLSearchParams('at=1000'))).toEqual({ at: 1000 });
    expect(momentOf(new URLSearchParams('at=soon'))).toEqual({});
  });
});

describe('npm run board', () => {
  it('reads its arguments', () => {
    expect(parseBoardArgs([])).toEqual({ ok: true, port: 4646, save: false });
    expect(parseBoardArgs(['runs/x', '--port', '0', '--save'])).toEqual({ ok: true, runDir: 'runs/x', port: 0, save: true });
    expect(parseBoardArgs(['--port', 'abc'])).toMatchObject({ ok: false });
    expect(parseBoardArgs(['a', 'b'])).toEqual({ ok: false, message: BOARD_USAGE });
    expect(parseBoardArgs(['--nope'])).toMatchObject({ ok: false });
  });

  it('follows the live night (state/current-night.json), else the newest run', () => {
    const repo = join(root, 'repo');
    const older = writeRun(join(repo, 'runs', 'older'));
    expect(newestRun(join(repo, 'runs'))).toBe(older);
    expect(newestRun(join(repo, 'none'))).toBeUndefined();
    const live = writeLive(join(repo, 'runs', 'tonight'));
    // The older run is the newest by file time, so only current-night.json can lead liveRun to tonight's run.
    utimesSync(join(live, 'events.jsonl'), at(1, 0), at(1, 0));
    utimesSync(join(older, 'events.jsonl'), at(2, 0), at(2, 0));
    expect(newestRun(join(repo, 'runs'))).toBe(older);
    mkdirSync(join(repo, 'state'), { recursive: true });
    writeFileSync(join(repo, 'state', 'current-night.json'), JSON.stringify({ threadId: 'night-2026-12-22-real-ab12cd34', startedAt: at(0, 0).toISOString(), mode: 'real', runDir: 'runs/tonight' }));
    expect(liveRun(repo)).toBe(live);
    writeFileSync(join(repo, 'state', 'current-night.json'), '{broken');
    expect(liveRun(repo)).toBe(older);
  });

  it('--save writes only night-board.html; serving writes nothing; a folder without events is refused', async () => {
    const dir = writeRun(join(root, 'cli'));
    const out: string[] = [];
    const err: string[] = [];
    // The temp folder stands in for the repository: only run folders inside it are accepted.
    const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line), root };
    const before = readdirSync(dir);
    expect((await boardMain([dir, '--save'], io)).code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual([...before, BOARD_FILE].sort());
    expect(out[0]).toMatch(/^night board saved: .*night-board\.html$/);
    const served = await boardMain([dir, '--port', '0'], io);
    try {
      expect(served.code).toBe(0);
      expect(out[1]).toMatch(/^Night Board: http:\/\/127\.0\.0\.1:\d+\/ \(.*; read-only, nothing written; Ctrl-C stops it\)$/);
    } finally {
      await served.server?.close();
    }
    expect((await boardMain([join(root, 'empty')], io)).code).toBe(2);
    expect(err[0]).toMatch(/has no events\.jsonl: name a run folder/);
    expect((await boardMain(['--port', 'x'], io)).code).toBe(2);
    expect(existsSync(join(root, 'empty'))).toBe(false);
  });

  it('accepts only a run folder inside the repository (SonarQube S8707), whatever its path says', async () => {
    const repo = join(root, 'inside');
    const outside = writeRun(join(root, 'outside-run'));
    const run = writeRun(join(repo, 'runs', 'r'));
    expect(runFolderInside(join(repo, 'runs', '..', 'runs', 'r'), repo)).toBe(realpathSync(run));
    expect(() => runFolderInside(outside, repo)).toThrow(/is outside the repository/);
    expect(() => runFolderInside(join(repo, '..', 'outside-run'), repo)).toThrow(/is outside the repository/);
    mkdirSync(join(repo, 'runs', 'bare'), { recursive: true });
    expect(() => runFolderInside(join(repo, 'runs', 'bare'), repo)).toThrow(/has no events\.jsonl/);
    const err: string[] = [];
    const before = readdirSync(outside);
    expect((await boardMain([outside, '--save'], { out: () => undefined, err: (line) => err.push(line), root: repo })).code).toBe(2);
    expect(err[0]).toMatch(/is outside the repository/);
    expect(readdirSync(outside)).toEqual(before);
  });
});
