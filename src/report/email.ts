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

/** One line of the short version's markdown (links, bold, code) as HTML; everything else escaped. */
export function inlineHtml(line: string): string {
  const token = /\[([^\]]+)\]\(<?(https?:\/\/[^\s<>()]+)>?\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let html = '';
  let at = 0;
  for (const match of line.matchAll(token)) {
    html += escape(line.slice(at, match.index));
    const [whole, label, url, bold, code] = match;
    if (label !== undefined && url !== undefined) html += `<a href="${escape(url)}">${escape(label)}</a>`;
    else if (bold !== undefined) html += `<strong>${escape(bold)}</strong>`;
    else html += `<code>${escape(code ?? '')}</code>`;
    at = match.index + whole.length;
  }
  return html + escape(line.slice(at));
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
