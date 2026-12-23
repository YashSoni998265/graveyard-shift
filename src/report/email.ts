// The email digest (docs/morning-report.md): the short version as a real HTML email that looks right in Gmail: a 600 px
// card with three big numbers at the top (the issues SonarQube confirmed fixed after the merge, the pull requests merged and the quality gates passed; on a fresh morning the pull requests ready to merge, the issues they are for and the gates), What went wrong and
// Needs you in coloured boxes, every pull request as a link grouped by repo, the hours as a small table, the 4 panels
// as a 2 × 2 grid of cards, and a small footer. Tables and inline styles only: Gmail strips <style> blocks, classes,
// flexbox and grid. Every word comes from the short version (src/report/short.ts), so the email and Discord never
// disagree; the plain-text part is the Discord text itself. The voice note goes with it as morning-report.m4a.
import type { RunFacts } from './facts.ts';
import { CONFIRMED_AFTER_MERGE, type PullRequestLink, type ShortItem, type ShortReport, byRepo, plural } from './short.ts';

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
const LINK_STYLE = 'color:#0969da;text-decoration:none;font-weight:600';
const CODE_STYLE = 'background:#f6f8fa;border-radius:4px;padding:1px 5px;font-size:13px;font-family:SFMono-Regular,Consolas,monospace';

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
  return { html: `<a href="${escape(target.inner)}" style="${LINK_STYLE}">${escape(label.inner)}</a>`, end: target.end };
}

/** The markdown token at `at` (a link, `**bold**` or `` `code` ``) as HTML, or undefined. */
function tokenAt(line: string, at: number): { html: string; end: number } | undefined {
  const link = linkAt(line, at);
  if (link !== undefined) return link;
  const bold = between(line, at, '**', '**');
  if (bold !== undefined) return { html: `<strong>${inlineHtml(bold.inner)}</strong>`, end: bold.end };
  const code = between(line, at, '`', '`');
  return code === undefined ? undefined : { html: `<code style="${CODE_STYLE}">${escape(code.inner)}</code>`, end: code.end };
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

/** `☀️ Morning report, Tue 22 Dec: 16 fixes ready, 2 need a look`, from the short version's numbers. */
export function emailSubject(facts: RunFacts, short: ShortReport): string {
  const day = short.when.split(' \u00b7 ')[0]?.replace(/ \d{4}$/, '') ?? facts.run;
  const title = `\u2600\ufe0f Morning report, ${day}`;
  if (facts.unknown?.files !== undefined) return title;
  const confirmed = facts.confirmed;
  let ready = short.ready.length === 0 ? 'nothing ready to merge' : `${plural(short.ready.length, 'pull request')} ready to merge`;
  if (confirmed !== undefined) ready = `${plural(confirmed.fixed, 'SonarQube issue')} fixed, ${CONFIRMED_AFTER_MERGE}`;
  const look = short.look.length === 0 ? '' : `, ${String(short.look.length)} ${short.look.length === 1 ? 'needs' : 'need'} a look`;
  const waiting = short.look.length === 0 && facts.waitingMutants > 0 ? `, ${plural(facts.waitingMutants, 'planted bug')} to decide on` : '';
  return `${title}: ${ready}${look}${waiting}`;
}

const FONT = "font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
const GAP = '<td width="10" style="font-size:0;line-height:0">&nbsp;</td>';

function heading(text: string): string {
  return `<tr><td style="padding:26px 0 8px 0;${FONT};font-size:17px;font-weight:700;color:#1f2328">${escape(text)}</td></tr>`;
}

function list(items: readonly string[]): string {
  return items
    .map(
      (html) =>
        `<tr><td valign="top" width="14" style="padding:4px 0;${FONT};font-size:15px;color:#1f2328">\u2022</td><td style="padding:4px 0;${FONT};font-size:15px;line-height:1.5;color:#1f2328">${html}</td></tr>`,
    )
    .join('');
}

/** A coloured box: a tinted background with a bar on its left. */
function box(color: string, bar: string, items: readonly string[]): string {
  return `<tr><td><table ${TABLE} width="100%"><tr><td bgcolor="${color}" style="background:${color};border-left:4px solid ${bar};border-radius:8px;padding:10px 16px"><table ${TABLE} width="100%">${list(items)}</table></td></tr></table></td></tr>`;
}

function pill(link: PullRequestLink): string {
  const label = `#${String(link.number)}`;
  const style = 'display:inline-block;background:#ffffff;border:1px solid #9ec5fe;color:#0969da;border-radius:999px;padding:0 9px;margin:2px 2px;font-size:13px;font-weight:600;text-decoration:none';
  return link.url === undefined ? `<span style="${style}">${label}</span>` : `<a href="${escape(link.url)}" style="${style}">${label}</a>`;
}

/** Every pull request of a list as a link, grouped by repo. */
function pills(links: readonly PullRequestLink[]): string {
  return byRepo(links)
    .map((group) => `<span style="${FONT};font-size:12.5px;color:#57606a;font-weight:600;margin-right:2px">${escape(group.repo)}</span>${group.links.map(pill).join('')}`)
    .join('<br>');
}

function needsHtml(short: ShortReport, entry: ShortItem): string {
  const html = inlineHtml(entry.md);
  if (/^(Fix|Re-run|Add the test)/.test(entry.md) && short.look.length > 0) return `${html}:<br>${pills(short.look)}`;
  if (!entry.md.startsWith('Review and merge') || short.ready.length + short.pending.length === 0) return html;
  return `${html}:<br>${pills([...short.ready, ...short.pending])}`;
}

function tiles(short: ShortReport): string {
  const tile = (number: string, label: string): string =>
    `<td width="33%" valign="top" bgcolor="#f6f8fa" style="background:#f6f8fa;border-radius:10px;padding:12px 14px"><div style="${FONT};font-size:28px;font-weight:800;line-height:1.1;color:#1f2328">${escape(number)}</div><div style="${FONT};font-size:12.5px;line-height:1.35;color:#57606a;padding-top:4px">${escape(label)}</div></td>`;
  return `<tr><td style="padding:22px 0 8px 0"><table ${TABLE} width="100%"><tr>${short.tiles.map((entry) => tile(entry.value, entry.label)).join(GAP)}</tr></table></td></tr>`;
}

function hoursTable(short: ShortReport): string {
  if (short.hours.length === 0) return `<tr><td style="${FONT};font-size:14px;color:#57606a">The hours could not be worked out.</td></tr>`;
  const th = (text: string): string => `<td align="center" style="${FONT};font-size:12px;color:#57606a;font-weight:600;padding:0 2px 4px 2px">${escape(text)}</td>`;
  const cell = (worked: boolean, value: number): string => {
    const bg = worked ? '#c9f0d3' : '#eaeef2';
    return `<td align="center" width="38" height="26" bgcolor="${bg}" style="background:${bg};color:${worked ? '#116329' : '#8c959f'};${FONT};font-size:12.5px;font-weight:600;border-radius:5px">${String(value)}</td>`;
  };
  const rows = short.hours.map(
    (row) =>
      `<tr><td style="${FONT};font-size:12.5px;font-weight:600;color:#1f2328;padding-right:8px;white-space:nowrap">${escape(row.tool)} <span style="color:#57606a;font-weight:400">${escape(row.count)}</span></td>${row.perHour.map((value, index) => cell(row.worked[index] === true, value)).join('')}</tr>`,
  );
  return `<tr><td><table ${TABLE} style="border-collapse:separate;border-spacing:3px"><tr><td></td>${short.hourLabels.map(th).join('')}</tr>${rows.join('')}</table><div style="${FONT};font-size:12px;color:#57606a;padding-top:4px">One cell per hour, ${escape(short.hoursSpan)}: green when the tool worked, grey when it sat idle.</div></td></tr>`;
}

function panelsGrid(short: ShortReport): string {
  const card = (index: number): string => {
    const panel = short.panels[index];
    if (panel === undefined) return '<td width="50%"></td>';
    const title = panel.tag === '' ? panel.label : `${panel.label} \u00b7 ${panel.tag}`;
    return `<td width="50%" valign="top" style="border:1px solid #d0d7de;border-radius:10px;padding:12px 14px"><div style="font-size:30px;line-height:1">${panel.emoji}</div><div style="${FONT};font-size:14px;font-weight:700;color:#1f2328;padding-top:6px">${escape(title)}</div><div style="${FONT};font-size:14px;line-height:1.45;color:#1f2328;padding-top:2px">${inlineHtml(panel.text)}</div></td>`;
  };
  const row = (first: number): string => `<tr>${card(first)}${GAP}${card(first + 1)}</tr>`;
  return `<tr><td><table ${TABLE} width="100%" style="border-collapse:separate">${row(0)}<tr><td colspan="3" height="10" style="font-size:0;line-height:0">&nbsp;</td></tr>${row(2)}</table></td></tr>`;
}

function footer(short: ShortReport): string {
  const lines = [
    '\ud83c\udfa7 The voice note is attached: morning-report.m4a.',
    `\ud83d\udcc4 Every detail: ${short.footer.where}`,
    `Ran ${short.footer.span} \u00b7 ${short.footer.restarts} \u00b7 cost ${short.footer.cost} \u00b7 the crew never merges`,
    ...(short.footer.rewrite === undefined ? [] : [short.footer.rewrite]),
  ];
  return `<tr><td style="padding-top:24px"><table ${TABLE} width="100%"><tr><td style="border-top:1px solid #eaeef2;padding-top:14px;${FONT};font-size:12.5px;line-height:1.7;color:#57606a">${lines.map(escape).join('<br>')}</td></tr></table></td></tr>`;
}

/** The short version as a Gmail-safe HTML email; the plain-text part is the Discord text. */
export function renderEmail(facts: RunFacts, short: ShortReport, text: string): EmailDigest {
  const wrong = short.wentWrong.map((entry) => inlineHtml(entry.md));
  const more = short.wentWrongMore === 0 ? [] : [`<span style="color:#57606a">${escape(`${plural(short.wentWrongMore, 'more cause')} in the full report.`)}</span>`];
  const card = [
    `<tr><td style="${FONT};font-size:26px;font-weight:700;color:#1f2328">\u2600\ufe0f ${escape(short.hello)}</td></tr>`,
    `<tr><td style="${FONT};font-size:16px;color:#1f2328;padding-top:4px">${escape(short.lead)}</td></tr>`,
    `<tr><td style="${FONT};font-size:13px;color:#57606a;padding-top:2px">${escape(short.when)}</td></tr>`,
    tiles(short),
    ...(short.testsLine === undefined ? [] : [`<tr><td style="${FONT};font-size:14px;color:#1f2328;padding-top:6px">${inlineHtml(short.testsLine)}</td></tr>`]),
    heading('\u2705 Done'),
    `<tr><td><table ${TABLE} width="100%">${list(short.done.map((entry) => inlineHtml(entry.md)))}</table></td></tr>`,
    heading('\u26a0\ufe0f What went wrong'),
    box('#fff8e6', '#e3a008', [...wrong, ...more]),
    heading(`\ud83d\ude4b Needs you${short.needsTime === undefined ? '' : ` \u00b7 ${short.needsTime}`}`),
    box('#eef6ff', '#2f81f7', short.needs.map((entry) => needsHtml(short, entry))),
    heading('\ud83d\udd50 Every hour'),
    hoursTable(short),
    heading(`\ud83c\udf9e\ufe0f ${short.comicTitle}`),
    panelsGrid(short),
    footer(short),
  ];
  const html = [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:0;background:#f6f8fa">',
    `<table ${TABLE} width="100%" bgcolor="#f6f8fa" style="background:#f6f8fa"><tr><td align="center" style="padding:22px 10px">`,
    `<table ${TABLE} width="600" bgcolor="#ffffff" style="width:600px;max-width:600px;background:#ffffff;border-radius:12px;border-top:5px solid #f2b705"><tr><td style="padding:26px 26px 22px 26px">`,
    `<table ${TABLE} width="100%">`,
    ...card,
    '</table>',
    '</td></tr></table>',
    '</td></tr></table>',
    '</body></html>',
  ].join('\n');
  return { subject: emailSubject(facts, short), html: `${html}\n`, text: `${text}\n` };
}
