// The Night Board's top: P16's short version as it is, in the same words as the top of morning-report.md (the greeting,
// ✅ Done, ⚠️ What went wrong, 🙋 Needs you, 🕐 Every hour and the night's 4 panels). It is read back from the report
// the night wrote, so the board never words a line differently; while the night still runs there is no report yet,
// and the same lines come from the facts so far (src/report/short.ts's `markdownTop`, which writes that top).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunFacts } from '../report/facts.ts';
import { REPORT_FILE } from '../report/morning-report.ts';
import { causeLine } from '../report/render.ts';
import { markdownTop, shortReport } from '../report/short.ts';

/** One of the 4 panels: its emoji, its title, the time or pull request it is about, and its one line (markdown). */
export interface TopPanel {
  readonly emoji: string;
  readonly label: string;
  readonly tag: string;
  readonly text: string;
}

/** One tool's row of squares: `🟩🟩⬜`, `Tirion`, `43 runs`. */
export interface TopHour {
  readonly squares: string;
  readonly tool: string;
  readonly count: string;
}

/** The short version, line by line, each line in its markdown as morning-report.md has it. */
export interface BoardTop {
  /** `Morning report · Tue 22 Dec 2026`. */
  readonly title: string;
  /** `Good morning. Here is what happened while you were asleep.` */
  readonly greeting: string;
  /** `Tue 22 Dec 2026 · 00:12–06:59 IST · cron-parser, actual and hono · [night.log](night.log)` */
  readonly when: string;
  readonly done: readonly string[];
  readonly wrong: readonly string[];
  /** `6 more causes in the details below.` */
  readonly wrongMore?: string;
  /** `🙋 Needs you · about 2 h 30 min` */
  readonly needsTitle: string;
  readonly needs: readonly string[];
  readonly hours: readonly TopHour[];
  /** `One square per hour, 00:00–06:59; ⬜ means the tool sat idle that hour.` */
  readonly hoursNote?: string;
  /** `🎞️ The night in 4 panels` */
  readonly comicTitle: string;
  readonly panels: readonly TopPanel[];
  /** The report's small lines under the panels: the voice note, restarts and cost; "written again". */
  readonly footer: readonly string[];
  /**
   * Every cause of what went wrong, one line each in the report's own words (its fold "What went wrong, file by file"):
   * the first ones are the lines above, the rest are the "more causes" the note counts.
   */
  readonly causes: readonly string[];
}

/** The fold of the full report that lists the causes. */
const CAUSES_FOLD = '<details><summary>\u26a0\ufe0f What went wrong, file by file</summary>';

/** The causes in the report's fold, one line each: its bullets before "File by file". */
export function parseCauses(markdown: string): string[] {
  const lines = markdown.split('\n');
  const start = lines.indexOf(CAUSES_FOLD);
  if (start < 0) return [];
  const causes: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '</details>' || line.startsWith('**')) break;
    if (line.startsWith('- ')) causes.push(line.slice(2));
  }
  return causes;
}

/** Where the top came from: the report the night wrote, or the facts so far while it still runs. */
export interface TopSource {
  readonly top: BoardTop;
  readonly from: 'report' | 'facts';
}

interface Section {
  readonly heading: string;
  readonly lines: string[];
}

/** The text inside `<sub>…</sub>`, or undefined. */
function subText(line: string): string | undefined {
  return line.startsWith('<sub>') && line.endsWith('</sub>') ? line.slice('<sub>'.length, -'</sub>'.length) : undefined;
}

/** The text inside `**…**` when the whole line is bold, else the line. */
function unbold(line: string): string {
  return line.startsWith('**') && line.endsWith('**') && line.length > 4 ? line.slice(2, -2) : line;
}

function bullets(section: Section | undefined): string[] {
  return (section?.lines ?? []).filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
}

function subs(section: Section | undefined): string[] {
  return (section?.lines ?? []).flatMap((line) => {
    const text = subText(line);
    return text === undefined ? [] : [text];
  });
}

/** A table row's cells: split on `|` that is not escaped, each cell trimmed and unescaped. */
export function tableCells(row: string): string[] {
  const inner = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  for (let at = 0; at < inner.length; at += 1) {
    const char = inner.charAt(at);
    if (char === '\\' && inner.charAt(at + 1) === '|') {
      cell += '|';
      at += 1;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

/** `**00:12** I clocked in …` → the tag `00:12` and its words. */
function tagged(cell: string): { tag: string; text: string } {
  if (!cell.startsWith('**')) return { tag: '', text: cell };
  const close = cell.indexOf('** ', 2);
  return close < 0 ? { tag: '', text: cell } : { tag: cell.slice(2, close), text: cell.slice(close + 3) };
}

/** `🌙 The start` → its emoji and its title. */
function headed(cell: string): { emoji: string; label: string } {
  const space = cell.indexOf(' ');
  return space < 0 ? { emoji: '', label: cell } : { emoji: cell.slice(0, space), label: cell.slice(space + 1) };
}

function panelsOf(section: Section | undefined): TopPanel[] {
  const rows = (section?.lines ?? []).filter((line) => line.startsWith('|')).map(tableCells);
  const [heads, , cells] = rows;
  if (heads === undefined || cells === undefined) return [];
  return heads.map((head, index) => ({ ...headed(head), ...tagged(cells[index] ?? '') }));
}

const SQUARES = /^[\u{1F7E9}\u2B1C]+$/u;

function hoursOf(section: Section | undefined): { hours: TopHour[]; notes: string[] } {
  const hours: TopHour[] = [];
  const notes: string[] = [];
  for (const line of section?.lines ?? []) {
    const sub = subText(line);
    const plain = line.replace(/<br>$/, '');
    const space = plain.indexOf(' ');
    const squares = space < 0 ? '' : plain.slice(0, space);
    const [tool, count] = plain.slice(space + 1).split(' \u00b7 ');
    if (sub !== undefined) notes.push(sub);
    else if (SQUARES.test(squares) && tool !== undefined) hours.push({ squares, tool, count: count ?? '' });
    else notes.push(plain);
  }
  return { hours, notes };
}

/** The short version at the top of a morning-report.md (everything above its `---`), line by line. */
export function parseTop(markdown: string): BoardTop {
  const lines = markdown.split('\n');
  const end = lines.indexOf('---');
  const head = { title: '', greeting: '', when: '' };
  const sections: Section[] = [];
  for (const line of end < 0 ? lines : lines.slice(0, end)) {
    const current = sections.at(-1);
    if (line.startsWith('# ')) head.title = line.slice(2).replace(/^\u2600\ufe0f /, '');
    else if (line.startsWith('## ')) sections.push({ heading: line.slice(3), lines: [] });
    else if (line.trim() === '') continue;
    else if (current !== undefined) current.lines.push(line);
    else if (subText(line) !== undefined) head.when = subText(line) ?? '';
    else head.greeting = unbold(line);
  }
  const find = (emoji: string): Section | undefined => sections.find((section) => section.heading.startsWith(emoji));
  const needs = find('\ud83d\ude4b');
  const comic = find('\ud83c\udf9e');
  const hours = hoursOf(find('\ud83d\udd50'));
  const [wrongMore] = subs(find('\u26a0'));
  const [hoursNote] = hours.notes;
  return {
    ...head,
    done: bullets(find('\u2705')),
    wrong: bullets(find('\u26a0')),
    ...(wrongMore === undefined ? {} : { wrongMore }),
    needsTitle: needs?.heading ?? '\ud83d\ude4b Needs you',
    needs: bullets(needs),
    hours: hours.hours,
    ...(hoursNote === undefined ? {} : { hoursNote }),
    comicTitle: comic?.heading ?? '\ud83c\udf9e\ufe0f The night in 4 panels',
    panels: panelsOf(comic),
    footer: subs(comic),
    causes: parseCauses(markdown),
  };
}

/** The causes in the facts, in the words render.ts gives them in the report's fold. */
function factCauses(facts: RunFacts): string[] {
  return facts.causes.map((cause) => causeLine(cause, facts.timeZone).slice(2));
}

/**
 * The top for a run folder: read back from its morning-report.md when the night wrote one; while it still runs, the
 * same lines from the facts so far. Undefined when neither can be had (no report, and no facts).
 */
export function topOf(runDir: string, facts: RunFacts | undefined): TopSource | undefined {
  const path = join(runDir, REPORT_FILE);
  if (existsSync(path)) {
    const top = parseTop(readFileSync(path, 'utf8'));
    // A report from before the fold listed its causes: the same lines from the facts.
    return { top: top.causes.length === 0 && facts !== undefined ? { ...top, causes: factCauses(facts) } : top, from: 'report' };
  }
  if (facts === undefined) return undefined;
  return { top: { ...parseTop(markdownTop(shortReport(facts), 'Morning report').join('\n')), causes: factCauses(facts) }, from: 'facts' };
}
