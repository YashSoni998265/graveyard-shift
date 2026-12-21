// The email digest: the short version as a small HTML page, every change a link, and the same text as its plain part.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emailSubject, inlineHtml, renderEmail } from '../../src/report/email.ts';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { renderDiscord } from '../../src/report/render.ts';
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

describe('the email digest', () => {
  it('turns the short version into HTML: every pull request a link, the summary a list, everything else escaped', () => {
    const short = renderDiscord(facts);
    const digest = renderEmail(facts, short);
    for (const url of facts.files.flatMap((file) => (file.prUrl === undefined ? [] : [file.prUrl]))) expect(digest.html).toContain(`<a href="${url}">`);
    expect(digest.html).toContain('<li>Fixed 3 SonarQube issues in 2 pull requests.</li>');
    expect(digest.html).toContain('<p style="margin:6px 0"><strong>The night in 4 panels</strong></p>');
    expect(digest.html).toMatch(/^<!doctype html>\n<html><body [^>]*>\n<h2 [^>]*><strong>Morning report net<\/strong> \u00b7 /);
    expect(digest.html).not.toMatch(/\]\(|\*\*/);
    expect(digest.text.startsWith(`${short}\n\n`)).toBe(true);
    expect(digest.subject).toBe('Morning report net: 3 issues fixed, 4 things for you');
  });

  it('escapes what is not a link, bold or code', () => {
    expect(inlineHtml('a <b> & "c" [#4](<https://x.example/4>) **d** `e<f>`')).toBe(
      'a &lt;b&gt; &amp; &quot;c&quot; <a href="https://x.example/4">#4</a> <strong>d</strong> <code>e&lt;f&gt;</code>',
    );
    expect(inlineHtml('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
    expect(inlineHtml('[[#4](https://x.example/4) **open `a` [b] *')).toBe('[<a href="https://x.example/4">#4</a> **open <code>a</code> [b] *');
    expect(inlineHtml('[a](<https://x.example/a b>) ``')).toBe('[a](&lt;https://x.example/a b&gt;) ``');
    expect(inlineHtml('[ '.repeat(5000)).length).toBe(10_000);
  });

  it('says in the subject what was fixed and what needs you, or only the run when the files are unknown', () => {
    expect(emailSubject({ ...facts, fixedIssues: 1, needsYouItems: 0 })).toBe('Morning report net: 1 issue fixed, nothing needs you');
    expect(emailSubject({ ...facts, unknown: { files: 'boom' } })).toBe('Morning report net');
  });
});
