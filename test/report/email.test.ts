// The email digest: the short version as a real HTML email that looks right in Gmail: a 600 px card, three big
// numbers, What went wrong and Needs you in coloured boxes, every pull request a link grouped by repo, the hours as a
// small table, the 4 panels as a 2 × 2 grid, and tables and inline styles only. Its plain-text part is the Discord text.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailSubject, inlineHtml, renderEmail } from '../../src/report/email.ts';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { discordText, shortReport } from '../../src/report/short.ts';
import { writeNetworkRun } from '../helpers/run-fixture.ts';

let root: string;
let facts: RunFacts;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-email-'));
  facts = computeFacts(writeNetworkRun(join(root, 'net')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const LINK = /<a href="([^"]+)" style="[^"]*">/g;

describe('the email digest', () => {
  it('is a 600 px card of tables and inline styles only: nothing Gmail strips out', () => {
    const short = shortReport(facts);
    const { html } = renderEmail(facts, short, discordText(short));
    expect(html).toMatch(/^<!doctype html>\n/);
    expect(html).toContain('width="600"');
    expect(html).not.toMatch(/<style|class=|display:\s*(flex|grid)|<script|<link /i);
  });

  it('opens with the greeting and three big numbers: issues fixed, pull requests ready, quality gates passed', () => {
    const short = shortReport(facts);
    const { html } = renderEmail(facts, short, discordText(short));
    expect(html).toContain('\u2600\ufe0f Good morning</td>');
    expect(html).toContain('Here is what happened while you were asleep.');
    for (const [number, label] of [
      [String(short.tiles.fixed), 'SonarQube issues fixed'],
      [String(facts.readyPullRequests), 'pull requests ready to merge'],
      [`${String(facts.gatesPassed)} / ${String(facts.openedPullRequests)}`, 'quality gates passed'],
    ]) {
      expect(html).toMatch(new RegExp(`font-size:28px[^>]*>${number ?? ''}</div><div[^>]*>${label ?? ''}</div>`));
    }
  });

  it('puts What went wrong and Needs you in coloured boxes, and links every pull request, grouped by repo', () => {
    const short = shortReport(facts);
    const { html } = renderEmail(facts, short, discordText(short));
    const wrong = html.slice(html.indexOf('What went wrong'), html.indexOf('Needs you'));
    expect(wrong).toContain('background:#fff8e6;border-left:4px solid #e3a008');
    const needs = html.slice(html.indexOf('Needs you'), html.indexOf('Every hour'));
    expect(needs).toContain('background:#eef6ff;border-left:4px solid #2f81f7');
    const linked = new Set([...html.matchAll(LINK)].map((match) => match[1]));
    for (const file of facts.files.filter((item) => item.prUrl !== undefined)) expect(linked).toContain(file.prUrl);
    // Grouped by repo: each repo's name before its pills.
    expect(needs).toMatch(/>actual<\/span><a href="https:\/\/github.com\/o\/actual\/pull\/4"/);
    expect(needs).toMatch(/>hono<\/span><a href="https:\/\/github.com\/o\/hono\/pull\/4"/);
  });

  it('shows the hours as a small table and the 4 panels as a 2 × 2 grid of cards', () => {
    const short = shortReport(facts);
    const { html } = renderEmail(facts, short, discordText(short));
    const hours = html.slice(html.indexOf('Every hour'), html.indexOf(short.comicTitle));
    for (const label of short.hourLabels) expect(hours).toContain(`>${label}</td>`);
    for (const row of short.hours) expect(hours).toContain(`>${row.tool} <span`);
    const grid = html.slice(html.indexOf(short.comicTitle));
    for (const panel of short.panels) expect(grid).toContain(panel.emoji);
    expect(grid.match(/<td width="50%" valign="top"/g)).toHaveLength(4);
    expect(grid.match(/<tr><td width="50%"/g)).toHaveLength(2);
  });

  it('keeps the Discord text as its plain part, and says in the subject what is ready and what needs a look', () => {
    const short = shortReport(facts);
    const text = discordText(short);
    const digest = renderEmail(facts, short, text);
    expect(digest.text).toBe(`${text}\n`);
    expect(digest.subject).toBe(`\u2600\ufe0f Morning report, Sun 20 Dec: ${String(short.readyIssues)} fixes ready, 1 needs a look`);
    expect(emailSubject({ ...facts, unknown: { files: 'boom' } }, short)).toBe('\u2600\ufe0f Morning report, Sun 20 Dec');
  });

  it('escapes what is not a link, bold or code', () => {
    const style = 'color:#0969da;text-decoration:none;font-weight:600';
    expect(inlineHtml('a <b> & "c" [#4](<https://x.example/4>) **d**')).toBe(`a &lt;b&gt; &amp; &quot;c&quot; <a href="https://x.example/4" style="${style}">#4</a> <strong>d</strong>`);
    expect(inlineHtml('`e<f>`')).toMatch(/^<code style="[^"]+">e&lt;f&gt;<\/code>$/);
    expect(inlineHtml('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
    expect(inlineHtml('[a](<https://x.example/a b>) ``')).toBe('[a](&lt;https://x.example/a b&gt;) ``');
    expect(inlineHtml('[ '.repeat(5000)).length).toBe(10_000);
  });
});
