// The Night Board as one HTML page: the short version on top in the morning report's own words (What went wrong never
// folded away), the 4 panels as a real comic strip, the voice note as a player, every pull request as a link with its
// state, then the night itself (the six roles, the file at work, counters, SonarQube's open issues, the log tail, and
// "OFFLINE since …" when the heartbeat stops), and the hours counted the way the morning report counts them.
//
// Two modes. `serve`: the live page of `npm run board`, with a small script that asks for the sections every 5 seconds
// and swaps only the ones that changed, and a slider that replays the night. `save`: night-board.html, saved in the run
// folder at the end of the night: no script, the voice note inside it, so it opens and plays from the repo as it is.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inlineHtml } from '../report/email.ts';
import { DETAILS_BELOW, DETAILS_IN_REPORT, type PullRequestLink, byRepo, pullRequestSections } from '../report/short.ts';
import { dayText, hhmmIn } from '../report/when.ts';
import { VOICE_FILE } from '../tools/voice.ts';
import { escapeHtml as esc, issueChart } from './chart.ts';
import type { NightState } from './night.ts';
import { type Board, BoardReader } from './read.ts';
import type { BoardTop } from './top.ts';

/** The saved copy's name in the run folder. */
export const BOARD_FILE = 'night-board.html';
/** The run folder's files the live page links to and serves, read-only. */
export const SERVED_FILES: readonly string[] = ['night.log', 'morning-report.md', VOICE_FILE];

export type BoardMode = 'serve' | 'save';

export interface RenderOptions {
  readonly mode: BoardMode;
  /** The voice note as a data: address, for the saved copy. */
  readonly audio?: string;
  /** When the saved copy is saved (ms), and who saved it: the night with its report, or `npm run board --save` later. */
  readonly saved?: { readonly at: number; readonly by: 'night' | 'command' };
}

/** The page's parts, each swapped on its own when it changed. */
export const SECTION_IDS = ['top', 'voice', 'prs', 'night', 'hours'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

const LOCAL_LINK = /\[([^[\]]{1,200})\]\(([\w.-]{1,80})\)/g;

/**
 * One line of the report's markdown as HTML: its links, bold and code. A link to a file of the run folder is a link
 * on the live page, which serves it; the saved copy sits in the run folder beside the report and night.log and links to
 * them, and carries the voice note inside itself, so its file name stays plain text there.
 */
export function lineHtml(md: string, mode: BoardMode): string {
  let html = '';
  let at = 0;
  for (const match of md.matchAll(LOCAL_LINK)) {
    const [whole, label = '', file = ''] = match;
    const linked = SERVED_FILES.includes(file) && (mode === 'serve' || file !== VOICE_FILE);
    const link = linked ? `<a href="${esc(file)}">${esc(label)}</a>` : esc(label);
    html += boardInline(md.slice(at, match.index)) + link;
    at = match.index + whole.length;
  }
  return html + boardInline(md.slice(at));
}

/** The email's inline markdown without its inline styles (a light theme's): the board's own dark style applies. */
function boardInline(md: string): string {
  return inlineHtml(md).replaceAll(/ style="[^"]*"/g, '');
}

function time(at: number | string, zone: string): string {
  return hhmmIn(new Date(at), zone);
}

function list(items: readonly string[], mode: BoardMode): string {
  return `<ul>${items.map((item) => `<li>${lineHtml(item, mode)}</li>`).join('')}</ul>`;
}

// ---- the top: the short version ------------------------------------------------------------------------------------

function boardTitle(board: Board): string {
  const day = board.top?.top.title.split(' \u00b7 ').slice(1).join(' \u00b7 ');
  return day === undefined || day === '' ? `Night Board \u00b7 ${board.run}` : `Night Board \u00b7 ${day}`;
}

/**
 * The report's "N more causes in the details below", with those causes below it in a fold, in the report's own words;
 * the note alone when the causes could not be read.
 */
function moreCauses(top: BoardTop, mode: BoardMode): string {
  if (top.wrongMore === undefined) return '';
  const more = top.causes.slice(top.wrong.length);
  if (more.length === 0) return `<p class="note">${lineHtml(top.wrongMore, mode)}</p>`;
  return `<details class="causes"><summary>${lineHtml(top.wrongMore, mode)}</summary>${list(more, mode)}</details>`;
}

function cards(top: BoardTop, mode: BoardMode): string {
  const more = moreCauses(top, mode);
  return [
    '<div class="cards">',
    `<article class="card done"><h2>\u2705 Done</h2>${list(top.done, mode)}</article>`,
    `<article class="card wrong"><h2>\u26a0\ufe0f What went wrong</h2>${list(top.wrong, mode)}${more}</article>`,
    `<article class="card needs"><h2>${esc(top.needsTitle)}</h2>${list(top.needs, mode)}</article>`,
    '</div>',
  ].join('');
}

function squares(top: BoardTop, mode: BoardMode): string {
  const rows = top.hours.map((row) => `<div class="sq-row"><span class="sq">${row.squares}</span> <b>${esc(row.tool)}</b> \u00b7 ${esc(row.count)}</div>`);
  const note = top.hoursNote === undefined ? '' : `<p class="note">${lineHtml(top.hoursNote, mode)}</p>`;
  return `<article class="card"><h2>\ud83d\udd50 Every hour</h2>${rows.join('')}${note}</article>`;
}

function comic(top: BoardTop, mode: BoardMode): string {
  const panels = top.panels.map(
    (panel) =>
      `<div class="panel"><div class="emoji">${esc(panel.emoji)}</div><h3>${esc(panel.label)}</h3>${panel.tag === '' ? '' : `<p class="tag">${esc(panel.tag)}</p>`}<p>${lineHtml(panel.text, mode)}</p></div>`,
  );
  return `<article class="comic"><h2>${esc(top.comicTitle)}</h2><div class="strip">${panels.join('')}</div></article>`;
}

function topHtml(board: Board, mode: BoardMode): string {
  const head = `<p class="kicker">\ud83c\udf19 ${esc(boardTitle(board))}</p>`;
  const source = board.top;
  if (source === undefined) return `${head}<h1>The short version could not be read</h1><p>${esc(board.topWhy ?? 'no morning report and no facts yet')}</p>`;
  const top = source.top;
  const soFar = source.from === 'facts' ? '<p class="note">The night is still running: this is how the morning report reads so far.</p>' : '';
  // The board does not hold every detail (each pull request's proof, the planted bugs waiting): morning-report.md does.
  const footer = top.footer.map((line) => `<p class="note">${lineHtml(line.replace(DETAILS_BELOW, DETAILS_IN_REPORT), mode)}</p>`).join('');
  return [
    head,
    `<h1>\u2600\ufe0f ${esc(top.greeting)}</h1>`,
    `<p class="when">${lineHtml(top.when, mode)}</p>`,
    soFar,
    cards(top, mode),
    squares(top, mode),
    comic(top, mode),
    footer,
  ].join('');
}

// ---- the voice note and the pull requests --------------------------------------------------------------------------

function voiceHtml(board: Board, options: RenderOptions): string {
  const source = options.mode === 'save' ? options.audio : board.voiceBytes === undefined ? undefined : VOICE_FILE;
  const heading = '<h2>\ud83c\udfa7 The voice note</h2>';
  if (source === undefined) {
    const why = board.night.status === 'finished' ? 'This run folder has no voice note (it is made on a Mac, with macOS say).' : 'The voice note comes with the morning report.';
    return `${heading}<p class="note">${why}</p>`;
  }
  const transcript = board.transcript.length === 0 ? '' : `<details class="transcript"><summary>What it says</summary><p>${board.transcript.map(esc).join(' ')}</p></details>`;
  return `${heading}<audio controls preload="metadata" src="${esc(source)}"></audio>${transcript}`;
}

function pill(link: PullRequestLink, state: string): string {
  const label = `#${String(link.number)}`;
  const note = link.note === undefined ? '' : ` <span class="why">${esc(link.note)}</span>`;
  const inner = link.url === undefined ? esc(label) : `<a href="${esc(link.url)}">${esc(label)}</a>`;
  return `<span class="pr ${state}">${inner}${note}</span>`;
}

function prGroup(title: string, state: string, links: readonly PullRequestLink[]): string {
  if (links.length === 0) return '';
  const repos = byRepo(links).map((group) => `<div class="repo"><b>${esc(group.repo)}</b> ${group.links.map((link) => pill(link, state)).join(' ')}</div>`);
  return `<div class="prs ${state}"><h3>${title} \u00b7 ${String(links.length)}</h3>${repos.join('')}</div>`;
}

function prsHtml(board: Board): string {
  const groups = pullRequestSections(board)
    .map((section) => prGroup(section.name, section.state, section.links))
    .join('');
  return `<h2>\ud83d\udd17 Pull requests</h2>${groups === '' ? '<p class="note">No pull requests from this night yet.</p>' : groups}`;
}

// ---- the night itself ----------------------------------------------------------------------------------------------

/** The line over the night: live, replaying a moment, over, or OFFLINE since its last line. */
export function statusLine(board: Board): { kind: string; text: string } {
  const night = board.night;
  const zone = board.zone;
  const name = board.zoneName === '' ? '' : ` ${board.zoneName}`;
  if (night.status === 'offline') {
    const since = night.offlineSince ?? night.lastAt;
    return { kind: 'offline', text: `\ud83d\udd34 OFFLINE since ${time(since, zone)}${name}: no line in night.log since then` };
  }
  if (night.status === 'finished') return { kind: 'finished', text: `\ud83c\udf05 The ${board.runWord} is over${board.span === undefined ? '' : `: ran ${board.span}`}` };
  if (night.status === 'replay') return { kind: 'replay', text: `\u23ea Replay: the ${board.runWord} at ${time(night.moment, zone)}${name}` };
  return { kind: 'live', text: `\ud83d\udfe2 Live \u00b7 last line at ${time(night.lastAt, zone)}${name}` };
}

function rolesHtml(night: NightState, zone: string): string {
  const over = night.status === 'finished' || night.status === 'offline';
  const cells = night.roles.map((role) => {
    const active = role.role === night.active;
    const badge = active ? `<span class="badge">${over ? 'last at work' : 'at work'}</span>` : '';
    const last = role.last === undefined ? '<p class="note">not yet</p>' : `<p class="note log"><time>${time(role.last.at, zone)}</time> ${esc(role.last.message)}</p>`;
    return `<div class="role${active ? ' active' : ''}"><div class="emoji">${role.emoji}</div><h3>${esc(role.name)} ${badge}</h3><p class="job">${esc(role.job)}</p>${last}</div>`;
  });
  return `<div class="roles">${cells.join('')}</div><p class="note">Under each role, its last line in night.log, as written then.</p>`;
}

function currentHtml(night: NightState, zone: string): string {
  const work = night.current;
  if (work === undefined) return `<p class="current">\ud83d\udcc4 ${night.status === 'finished' ? 'No file: the night is over.' : 'Between files.'}</p>`;
  const repo = work.repo === undefined ? '' : ` \u00b7 ${esc(work.repo)}`;
  const lines = work.lines === undefined ? '' : ` lines ${esc(work.lines)}`;
  const what = work.kind === 'fix' ? '\ud83d\udcc4 Fixing' : '\ud83e\uddea Surveying';
  return `<p class="current">${what} <code>${esc(work.file)}</code>${lines}${repo} \u00b7 since ${time(work.since, zone)}</p>`;
}

/** The run's counters: numbers and labels from its facts (src/report/counters.ts), never worded here. */
function countersHtml(board: Board): string {
  if (board.counters.length === 0) return `<p class="note">The counters could not be worked out: ${esc(board.factsWhy ?? 'no facts yet')}.</p>`;
  const cells = board.counters.map(
    (counter) =>
      `<div class="counter" data-counter="${counter.key}"><div class="value">${esc(counter.value)}</div><div class="label">${esc(counter.label)}</div>${counter.note === undefined ? '' : `<div class="note">${esc(counter.note)}</div>`}</div>`,
  );
  return `<div class="counters">${cells.join('')}</div>`;
}

function chartHtml(board: Board): string {
  const night = board.night;
  const to = night.status === 'finished' ? night.lastAt : night.moment;
  const svg = issueChart(night.issues, { from: board.from, to, zone: board.zone });
  const body = svg === '' ? `<p class="note">No SonarQube reading yet this ${board.runWord}.</p>` : svg;
  return `<article class="card"><h2>\ud83d\udcc9 SonarQube open issues</h2>${body}<p class="note">Each repo\u2019s main branch as watch mode read it every 15 min, and the open issues on this ${board.runWord}\u2019s pull requests at each reading (watch mode\u2019s and the Gatekeeper\u2019s).</p></article>`;
}

/** The night's own last lines, headed so no one reads them as today's count: they say what the night wrote then. */
function tailHtml(night: NightState, zone: string, runWord: Board['runWord']): string {
  const lines = night.tail.map((line) => `<li class="log"><time>${time(line.at, zone)}</time> <b>${esc(line.role)}</b> ${esc(line.message)}</li>`);
  return `<article class="card"><h2>\ud83d\udcdc The ${runWord}\u2019s own last log lines, as written then</h2><ol class="tail">${lines.join('')}</ol></article>`;
}

function nightHtml(board: Board): string {
  const status = statusLine(board);
  const night = board.night;
  return [
    '<h2>\ud83c\udf19 The night itself</h2>',
    `<p class="status ${status.kind}">${esc(status.text)}</p>`,
    rolesHtml(night, board.zone),
    currentHtml(night, board.zone),
    countersHtml(board),
    '<div class="pair">',
    chartHtml(board),
    tailHtml(night, board.zone, board.runWord),
    '</div>',
  ].join('');
}

// ---- the hours -----------------------------------------------------------------------------------------------------

function hoursHtml(board: Board): string {
  const heading = '<h2>\ud83d\udd50 Hour by hour: did each tool work?</h2>';
  const hours = board.hours;
  if (hours === undefined) return `${heading}<p class="note">The hours could not be worked out yet.</p>`;
  const head = `<tr><th></th>${hours.labels.map((label) => `<th>${esc(label)}</th>`).join('')}</tr>`;
  const rows = hours.rows.map((row) => {
    const cells = row.perHour.map((value, index) => `<td class="${row.worked[index] === true ? 'yes' : 'no'}">${String(value)}</td>`);
    return `<tr><th>${esc(row.tool)} <span class="note">${esc(row.count)}</span></th>${cells.join('')}</tr>`;
  });
  return `${heading}<div class="scroll"><table class="hours">${head}${rows.join('')}</table></div><p class="note">One cell per clock hour, ${esc(hours.span)}, counted the same way as the morning report: each tool\u2019s count in that hour (Tirion\u2019s runs, SonarQube\u2019s gate reads, or its reads when it read no gate, and the Omega agents\u2019 calls); a grey cell means the tool sat idle that hour.</p>`;
}

// ---- the page ------------------------------------------------------------------------------------------------------

function sectionHtml(id: SectionId, board: Board, options: RenderOptions): string {
  switch (id) {
    case 'top':
      return topHtml(board, options.mode);
    case 'voice':
      return voiceHtml(board, options);
    case 'prs':
      return prsHtml(board);
    case 'night':
      return nightHtml(board);
    case 'hours':
      return hoursHtml(board);
  }
}

function version(html: string): string {
  return createHash('sha256').update(html).digest('hex').slice(0, 16);
}

/** Each part of the page, with a version the live page compares before it swaps one. */
export function boardSections(board: Board, options: RenderOptions): Record<SectionId, { html: string; v: string }> {
  const parts = SECTION_IDS.map((id) => {
    const html = sectionHtml(id, board, options);
    return [id, { html, v: version(html) }] as const;
  });
  return Object.fromEntries(parts) as Record<SectionId, { html: string; v: string }>;
}

/** What the replay's label says: live, a moment, or the end. */
export function momentLabel(board: Board): string {
  if (board.live) return board.night.status === 'finished' ? 'The end' : 'Live';
  return `At ${time(board.night.moment, board.zone)}`;
}

const STYLE = `
:root{--bg:#0d1117;--card:#161b22;--line:#30363d;--text:#e6edf3;--dim:#9da7b3;--green:#3fb950;--amber:#d29922;--red:#f85149;--blue:#58a6ff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif}
main{max-width:1120px;margin:0 auto;padding:16px}
a{color:var(--blue)}
h1{font-size:clamp(22px,4vw,32px);margin:4px 0}
h2{font-size:19px;margin:0 0 8px}
h3{font-size:15px;margin:4px 0}
section{margin:0 0 22px}
ul{margin:0;padding-left:20px}
li{margin:4px 0}
code{background:#2d333b;color:#e6edf3;border:1px solid #444c56;border-radius:4px;padding:1px 5px;font:.9em SFMono-Regular,Consolas,monospace}
.kicker{color:var(--dim);margin:0;font-weight:600;letter-spacing:.02em}
.when,.note{color:var(--dim);font-size:13.5px;margin:6px 0}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:14px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 16px;margin:0 0 12px}
.cards .card{margin:0}
.done{border-left:6px solid var(--green)}.wrong{border-left:6px solid var(--amber)}.needs{border-left:6px solid var(--blue)}
.sq-row{margin:2px 0}.sq{font-size:20px;letter-spacing:1px}
.comic h2{margin:14px 0 8px}
.strip{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;background:#000;border:6px solid #000;border-radius:6px}
.panel{background:#fffbea;color:#1f2328;padding:12px 14px;min-height:190px;border-radius:2px}
.panel .emoji{font-size:52px;line-height:1.1}
.panel h3{text-transform:uppercase;letter-spacing:.04em;font-size:14px}
.panel .tag{display:inline-block;background:#1f2328;color:#fffbea;border-radius:4px;padding:0 6px;font-weight:700;font-size:13px;margin:0 0 4px}
.panel p{margin:4px 0}.panel a{color:#0969da}.panel code{background:#1f2328;color:#fffbea;border-color:#1f2328}
.causes summary{cursor:pointer;color:var(--dim);font-size:13.5px;margin:6px 0}.causes ul{margin-top:6px}
audio{width:100%;margin:6px 0}
.prs{margin:8px 0}.prs h3{margin:6px 0}.repo{margin:4px 0}
.pr{display:inline-block;border-radius:999px;padding:1px 10px;margin:2px;border:1px solid var(--line);font-weight:600}
.pr.ready{border-color:var(--green)}.pr.look{border-color:var(--amber)}.pr.pending{border-color:var(--dim)}.pr.merged{border-color:#a371f7}.pr.closed{border-color:var(--dim)}
.pr .why{color:var(--dim);font-weight:400;font-size:13px}
.status{font-weight:700;border-radius:10px;padding:10px 14px;margin:0 0 12px}
.status.offline{background:var(--red);color:#fff;font-size:20px}
.status.live{background:#12361f}.status.finished{background:#262c36}.status.replay{background:#1c2b44}
.roles{display:grid;grid-template-columns:repeat(6,1fr);gap:8px}
.role{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;opacity:.75}
.role .emoji{font-size:28px}.role .job{color:var(--dim);font-size:13px;margin:0}
.role .note{overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.role.active{opacity:1;border:2px solid var(--green);box-shadow:0 0 14px rgba(63,185,80,.45)}
.badge{background:var(--green);color:#04260f;border-radius:999px;padding:0 7px;font-size:11.5px;vertical-align:middle}
.current{font-size:17px;margin:12px 0}
.counters{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.counter{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 12px}
.counter .value{font-size:24px;font-weight:800}.counter .label{font-weight:600}.counter .note{margin:0}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}
.tail{list-style:none;padding:0;margin:0;font:12.5px/1.45 SFMono-Regular,Consolas,monospace}
.tail li{overflow-wrap:anywhere;border-bottom:1px solid #21262d;padding:3px 0}
time{color:var(--dim)}
.scroll{overflow-x:auto}
table.hours{border-collapse:separate;border-spacing:3px}
.hours th{text-align:left;font-size:13px;white-space:nowrap;padding-right:6px}
.hours td{min-width:38px;height:28px;text-align:center;border-radius:5px;font-weight:600;font-size:13px}
.hours td.yes{background:#1f6f3a;color:#e6ffec}.hours td.no{background:#262c36;color:#6e7681}
.replay{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 10px}
.replay input{flex:1;min-width:160px}
button{background:#21262d;color:var(--text);border:1px solid var(--line);border-radius:8px;padding:4px 12px;font:inherit}
footer{color:var(--dim);font-size:13px;border-top:1px solid var(--line);padding-top:10px}
@media (max-width:900px){.cards{grid-template-columns:1fr}.roles{grid-template-columns:repeat(3,1fr)}.pair{grid-template-columns:1fr}}
@media (max-width:640px){main{padding:10px}.roles{grid-template-columns:repeat(2,1fr)}
.strip{grid-template-columns:repeat(2,1fr)}.panel{min-height:0;padding:10px}.panel .emoji{font-size:40px}}
`;

/** The live page's script: the sections every 5 seconds (only those that changed are swapped), and the replay slider. */
const SCRIPT = `
(() => {
  const slider = document.getElementById('moment');
  const label = document.getElementById('moment-label');
  const playButton = document.getElementById('play');
  let timer;
  const picked = () => new URLSearchParams(location.search).has('at');
  async function refresh() {
    const response = await fetch('sections' + location.search, { cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    for (const [id, part] of Object.entries(data.sections)) {
      const element = document.getElementById(id);
      if (element && element.dataset.v !== part.v) {
        element.innerHTML = part.html;
        element.dataset.v = part.v;
      }
    }
    slider.min = String(data.from);
    slider.max = String(data.to);
    if (!picked()) slider.value = String(data.to);
    label.textContent = data.label;
  }
  function go(at) {
    const url = new URL(location.href);
    if (at === undefined) url.searchParams.delete('at');
    else url.searchParams.set('at', String(at));
    history.replaceState(null, '', url);
    return refresh();
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
    playButton.textContent = '\u25b6 Replay';
  }
  slider.addEventListener('input', () => {
    stop();
    const at = Number(slider.value);
    go(at >= Number(slider.max) ? undefined : at);
  });
  playButton.addEventListener('click', () => {
    if (timer !== undefined) return stop();
    let at = picked() ? Number(slider.value) : Number(slider.min);
    playButton.textContent = '\u23f8 Pause';
    timer = setInterval(() => {
      at += 10 * 60 * 1000;
      if (at >= Number(slider.max)) {
        stop();
        go(undefined);
        return;
      }
      slider.value = String(at);
      go(at);
    }, 700);
  });
  document.getElementById('live').addEventListener('click', () => {
    stop();
    go(undefined);
  });
  setInterval(() => {
    if (!picked() && timer === undefined) refresh();
  }, 5000);
})();
`;

function replayControls(board: Board): string {
  const value = board.live ? board.to : board.night.moment;
  return [
    '<div class="replay">',
    '<button id="play" type="button">\u25b6 Replay</button>',
    `<input id="moment" type="range" aria-label="The moment of the night" min="${String(board.from)}" max="${String(board.to)}" step="60000" value="${String(value)}">`,
    `<span id="moment-label">${esc(momentLabel(board))}</span>`,
    '<button id="live" type="button">Now</button>',
    '</div>',
  ].join('');
}

/** `16:40 on Tue 22 Dec 2026`, in the run's own zone. */
function when(at: number, zone: string): string {
  return `${time(at, zone)} on ${dayText(new Date(at), zone)}`;
}

/**
 * When the saved copy was saved, said the way the report says "Written again at … from the night's records; first sent
 * at …": with the morning report, or later from the records (and when the night first saved one, if it did).
 */
export function savedLine(board: Board, saved: NonNullable<RenderOptions['saved']>): string {
  const zone = board.zone;
  const records = `the ${board.runWord}'s records`;
  const first = board.night.firstSaved;
  if (saved.by === 'night') return `Saved at ${when(saved.at, zone)} with the morning report, from ${records}.`;
  if (first !== undefined) return `Saved again at ${when(saved.at, zone)} from ${records}; first saved at ${when(first, zone)}.`;
  return `Saved at ${when(saved.at, zone)} from ${records}; its last line is from ${when(board.night.lastAt, zone)}.`;
}

function footerHtml(board: Board, options: RenderOptions): string {
  const where = `runs/${board.run}/`;
  const saved = options.saved === undefined ? `Saved from ${where}.` : savedLine(board, options.saved);
  return options.mode === 'save'
    ? `<footer>${esc(saved)} It opens anywhere with no server, and the voice note is inside it (events.jsonl and the files it points to are in ${esc(where)}). The crew never merges.</footer>`
    : `<footer>Read-only: everything here comes from ${esc(where)} (events.jsonl and the files it points to); nothing is written. <code>npm run board -- ${esc(where)} --save</code> saves this page as night-board.html. The crew never merges.</footer>`;
}

/** The whole page. */
export function renderBoard(board: Board, options: RenderOptions): string {
  const sections = boardSections(board, options);
  const section = (id: SectionId): string => `<section id="${id}" data-v="${sections[id].v}">${sections[id].html}</section>`;
  const live = options.mode === 'serve';
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${esc(boardTitle(board))}</title><style>${STYLE}</style></head>`,
    '<body><main>',
    section('top'),
    section('voice'),
    section('prs'),
    live ? replayControls(board) : '',
    section('night'),
    section('hours'),
    footerHtml(board, options),
    '</main>',
    live ? `<script>${SCRIPT}</script>` : '',
    '</body></html>',
    '',
  ].join('\n');
}

/**
 * Saves the board of a finished night as night-board.html in its run folder: the night as it ended, the voice note
 * inside it, no script. Returns where it is.
 */
export function saveNightBoard(runDir: string, options: { readonly now?: () => Date; readonly by?: 'night' | 'command' } = {}): string {
  const reader = new BoardReader(runDir);
  const board = reader.board({ at: reader.end() });
  const voice = join(runDir, VOICE_FILE);
  const audio = existsSync(voice) ? `data:audio/mp4;base64,${readFileSync(voice).toString('base64')}` : undefined;
  const path = join(runDir, BOARD_FILE);
  const saved = { at: (options.now?.() ?? new Date()).getTime(), by: options.by ?? 'command' } as const;
  writeFileSync(path, renderBoard(board, { mode: 'save', saved, ...(audio === undefined ? {} : { audio }) }));
  return path;
}
