// A pull request claims only what it changed (docs/design.md, "The proof"): before the fix is committed, each planned
// SonarQube issue is checked against the fix's diff. An issue whose lines the fix did not change is not fixed, whatever
// the Writer says: it is listed under "Not fixed" with the reason, and left out of the title's count and the fix
// commit's message. (Run 1's pull request #5 claimed 13 issues, but its fix never touched line 519, so two of them
// stayed open after the merge.)
import { type SonarIssue, issueRange } from '../tools/issues.ts';
import { type LineRange, formatRange, mergeRanges } from '../tools/source.ts';

export interface NotFixed {
  readonly issue: SonarIssue;
  readonly reason: string;
}

export interface Claims {
  readonly fixed: readonly SonarIssue[];
  readonly notFixed: readonly NotFixed[];
}

/**
 * The lines of the old file a `git diff --unified=0` removed or replaced, from its hunk headers (`@@ -a,b +c,d @@`).
 * A hunk that only adds lines (b = 0) changes no old line.
 */
export function changedOldLines(diffText: string): LineRange[] {
  const ranges: LineRange[] = [];
  for (const line of diffText.split('\n')) {
    if (!line.startsWith('@@ ')) continue;
    const old = line.split(' ')[1];
    if (old?.startsWith('-') !== true) continue;
    const [start = '0', count = '1'] = old.slice(1).split(',');
    const from = Number(start);
    const lines = Number(count);
    if (!Number.isInteger(from) || !Number.isInteger(lines) || lines === 0 || from < 1) continue;
    ranges.push({ startLine: from, endLine: from + lines - 1 });
  }
  return ranges.length === 0 ? [] : mergeRanges(ranges);
}

function lineWords(range: LineRange): string {
  return range.startLine === range.endLine ? `line ${String(range.startLine)}` : `lines ${formatRange(range)}`;
}

/** Sorts the planned issues into the ones the fix's diff changed and the ones it did not. */
export function checkClaims(issues: readonly SonarIssue[], diffText: string): Claims {
  const changed = changedOldLines(diffText);
  const fixed: SonarIssue[] = [];
  const notFixed: NotFixed[] = [];
  for (const issue of issues) {
    const range = issueRange(issue);
    if (range === undefined) {
      // An issue on the whole file: any change to the file may fix it; SonarQube's gate on the pull request says.
      if (changed.length > 0 || diffText.includes('\n+')) fixed.push(issue);
      else notFixed.push({ issue, reason: 'the fix did not change the file' });
      continue;
    }
    if (changed.some((lines) => lines.startLine <= range.endLine && range.startLine <= lines.endLine)) fixed.push(issue);
    else notFixed.push({ issue, reason: `the fix did not change ${lineWords(range)}` });
  }
  return { fixed, notFixed };
}
