// The run's counters, as the Night Board shows them (src/board/): each number from the facts (src/report/facts.ts),
// each label in the morning report's own words, so the board never words a number itself. "Files worked on" are the
// files that did some work (part-way means started, as the report says); "ready to merge" is the report's word for a
// pull request whose checks passed, whose gate passed and that shows no open issue.
import type { RunFacts } from './facts.ts';
import { costWords, money, plural } from './short.ts';

export interface RunCounter {
  /** What it counts, for tests and the page: `files`, `pullRequests`, … */
  readonly key: 'files' | 'pullRequests' | 'tirion' | 'breaker' | 'survey' | 'watch' | 'cost';
  readonly value: string;
  readonly label: string;
  readonly note?: string;
}

/** The counters of a run, from its facts. */
export function runCounters(facts: RunFacts): RunCounter[] {
  const worked = facts.files.filter((file) => file.started).length;
  const notStarted = facts.files.length - worked;
  const look = facts.needsLook.length;
  const opened = plural(facts.openedPullRequests, 'pull request');
  const tirionRuns = facts.hours.reduce((sum, hour) => sum + hour.tirionRuns, 0);
  const confirmed = facts.confirmed;
  // "Fixed" is SonarQube's word: once it was asked after the night, the board shows what it confirmed.
  const prs: RunCounter =
    confirmed === undefined
      ? {
          key: 'pullRequests',
          value: String(facts.readyPullRequests),
          label: 'pull requests ready to merge',
          note: look === 0 ? `of ${opened} opened` : `of ${opened} opened; ${String(look)} ${look === 1 ? 'needs' : 'need'} a look`,
        }
      : { key: 'pullRequests', value: String(confirmed.fixed), label: 'SonarQube issues fixed', note: `confirmed by SonarQube after the merge; ${String(confirmed.merged)} of ${opened} opened merged` };
  return [
    { key: 'files', value: `${String(worked)} of ${String(facts.files.length)}`, label: 'files worked on', ...(notStarted === 0 ? {} : { note: `${String(notStarted)} not started` }) },
    prs,
    { key: 'tirion', value: String(tirionRuns), label: 'Tirion runs', note: `cost ${money(facts.cost.tirionUsd)}` },
    { key: 'breaker', value: String(facts.breakerRuns), label: 'Breaker runs', note: plural(facts.planted, 'planted bug') },
    { key: 'survey', value: String(facts.surveyParts), label: 'survey parts' },
    { key: 'watch', value: String(facts.watchChecks), label: 'watch checks', note: 'every 15 min, no model calls' },
    // The board's own cost line: estimates are said as the report says them.
    { key: 'cost', value: money(facts.cost.totalUsd), label: 'cost', note: costWords(facts.cost)?.short.replace(/^[,:] /, '') ?? 'Tirion and the Omega agents' },
  ];
}
