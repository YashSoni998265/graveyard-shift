// The email digest (docs/morning-report.md): the short version, as Discord gets it, in a small HTML page with a link
// to every change, and the same text as its plain-text part. Every word comes from the short version; nothing new is
// worked out here, so the digest and the Discord message never disagree.
import type { RunFacts } from './facts.ts';

export interface EmailDigest {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

function escape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A web address a link may point to: http(s), with no space, bracket or parenthesis in it. */
const WEB_URL = /^https?:\/\/[^\s<>()]+$/;

/** The text between `open` at `at` and the next `close`, and where it ends; undefined when it is not there or empty. */
function between(line: string, at: number, open: string, close: string): { inner: string; end: number } | undefined {
  if (!line.startsWith(open, at)) return undefined;
  const stop = line.indexOf(close, at + open.length);
  return stop <= at + open.length ? undefined : { inner: line.slice(at + open.length, stop), end: stop + close.length };
}

/** `[label](<url>)` or `[label](url)` at `at`, as an HTML link. */
function linkAt(line: string, at: number): { html: string; end: number } | undefined {
  const label = between(line, at, '[', '](');
  if (label === undefined || label.inner.includes('[')) return undefined;
  const target = line.startsWith('<', label.end) ? between(line, label.end, '<', '>)') : between(line, label.end - 1, '(', ')');
  if (target === undefined || !WEB_URL.test(target.inner)) return undefined;
  return { html: `<a href="${escape(target.inner)}">${escape(label.inner)}</a>`, end: target.end };
}

/** The markdown token at `at` (a link, `**bold**` or `` `code` ``) as HTML, or undefined. */
function tokenAt(line: string, at: number): { html: string; end: number } | undefined {
  const link = linkAt(line, at);
  if (link !== undefined) return link;
  const bold = between(line, at, '**', '**');
  if (bold !== undefined) return { html: `<strong>${escape(bold.inner)}</strong>`, end: bold.end };
  const code = between(line, at, '`', '`');
  return code === undefined ? undefined : { html: `<code>${escape(code.inner)}</code>`, end: code.end };
}

/** One line of the short version's markdown (links, bold, code) as HTML; everything else escaped. Read in one pass. */
export function inlineHtml(line: string): string {
  let html = '';
  let plain = 0;
  let at = 0;
  while (at < line.length) {
    const token = '[*`'.includes(line.charAt(at)) ? tokenAt(line, at) : undefined;
    if (token === undefined) {
      at += 1;
      continue;
    }
    html += escape(line.slice(plain, at)) + token.html;
    at = token.end;
    plain = at;
  }
  return html + escape(line.slice(plain));
}

/** The subject: the run, what was fixed and what needs a person, from the facts. */
export function emailSubject(facts: RunFacts): string {
  if (facts.unknown?.files !== undefined) return `Morning report ${facts.run}`;
  const fixed = `${String(facts.fixedIssues)} ${facts.fixedIssues === 1 ? 'issue' : 'issues'} fixed`;
  const needs = facts.needsYouItems === 0 ? 'nothing needs you' : `${String(facts.needsYouItems)} ${facts.needsYouItems === 1 ? 'thing' : 'things'} for you`;
  return `Morning report ${facts.run}: ${fixed}, ${needs}`;
}

/** The short version as a small HTML digest: its title, its lines (the summary as a list) and where the rest is. */
export function renderEmail(facts: RunFacts, short: string): EmailDigest {
  const [title = '', ...lines] = short.split('\n');
  const body: string[] = [];
  let list: string[] = [];
  const flush = (): void => {
    if (list.length > 0) body.push(`<ul style="padding-left:20px">${list.join('')}</ul>`);
    list = [];
  };
  for (const line of lines) {
    if (line.startsWith('\u2022 ')) {
      list.push(`<li>${inlineHtml(line.slice(2))}</li>`);
      continue;
    }
    flush();
    body.push(`<p style="margin:6px 0">${inlineHtml(line)}</p>`);
  }
  flush();
  const footer = `The full report, the voice note and every proof: runs/${facts.run}/ (morning-report.md and morning-report.m4a).`;
  const html = [
    '<!doctype html>',
    `<html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.45;max-width:640px;margin:0 auto;padding:16px;color:#1f2328">`,
    `<h2 style="font-size:18px;margin:0 0 8px">${inlineHtml(title)}</h2>`,
    ...body,
    `<p style="margin-top:16px;color:#57606a;font-size:13px">${escape(footer)}</p>`,
    '</body></html>',
  ].join('\n');
  return { subject: emailSubject(facts), html: `${html}\n`, text: `${short}\n\n${footer}\n` };
}
