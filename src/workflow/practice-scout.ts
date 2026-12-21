// The Scout in practice mode (decision 12): it reads practice/issues.json, a saved SonarQube response, instead of
// SonarQube. The real Scout (docs/plan.md §5 step 8) ranks files by coverage and complexity; this one keeps the
// response's order. Both drop any issue with a SECURITY impact (decision 10), keep allowed paths only, group the
// issues by file and stop at max_prs_per_night files. The plan goes to plan.json; the step returns only ids.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NightLog } from '../log.ts';
import { repoSlug } from '../tools/github.ts';
import { type SonarIssue, issueFile, issuesByFile, readIssuesFile } from '../tools/issues.ts';
import type { PlanFile } from './file-job.ts';

export const PLAN_FILE = 'plan.json';

export interface NightPlan {
  readonly source: string;
  readonly files: readonly PlanFile[];
  /** Issues left out, with why. */
  readonly skipped: readonly { readonly key: string; readonly file: string; readonly why: string }[];
}

/** `practice-src-pricing` for `src/pricing.ts`: lower case, the extension dropped, anything else joined with "-". */
export function fileIdFor(prefix: string, file: string): string {
  const stem = file.replace(/\.[^./]+$/, '');
  const words = stem.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '');
  return [prefix, ...words].join('-');
}

function repoName(repo: string): string {
  return (repoSlug(repo).split('/')[1] ?? '').toLowerCase();
}

/**
 * A target's file-id prefix: the repo's name, or `owner-name` when another of the night's targets (`repos`) shares the
 * name. The Scout and the survey name their file ids with it; the morning report finds the survey's folders with it.
 */
export function idPrefixFor(repo: string, repos: readonly string[]): string {
  const name = repoName(repo);
  const shared = [...new Set([...repos, repo])].filter((other) => repoName(other) === name).length > 1;
  return (shared ? repoSlug(repo).replace('/', '-') : name).toLowerCase();
}

function hasSecurityImpact(issue: SonarIssue): boolean {
  return issue.impacts.some((impact) => impact.softwareQuality === 'SECURITY');
}

function allowed(file: string, allowedPaths: readonly string[]): boolean {
  return allowedPaths.some((path) => {
    const prefix = path.endsWith('/') ? path : `${path}/`;
    return file === path || file.startsWith(prefix);
  });
}

export interface PlanOptions {
  readonly issues: readonly SonarIssue[];
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
  readonly idPrefix: string;
  readonly source: string;
}

/** Groups the issues into tonight's files. */
export function planFiles(options: PlanOptions): NightPlan {
  const skipped: { key: string; file: string; why: string }[] = [];
  const kept: SonarIssue[] = [];
  for (const issue of options.issues) {
    const file = issueFile(issue);
    if (hasSecurityImpact(issue)) {
      skipped.push({ key: issue.key, file, why: 'has a SECURITY impact: a person handles it' });
    } else if (allowed(file, options.allowedPaths)) {
      kept.push(issue);
    } else {
      skipped.push({ key: issue.key, file, why: 'outside allowed_paths' });
    }
  }
  const files: PlanFile[] = [];
  for (const [file, issues] of issuesByFile(kept)) {
    if (files.length >= options.maxFiles) {
      for (const issue of issues) skipped.push({ key: issue.key, file, why: 'over max_prs_per_night' });
      continue;
    }
    files.push({ fileId: fileIdFor(options.idPrefix, file), file, issues });
  }
  return { source: options.source, files, skipped };
}

export interface PracticeScoutOptions {
  /** The work folder's copy of practice/. */
  readonly workDir: string;
  readonly runDir: string;
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
  readonly log: NightLog;
  /** `--only`: plan this one file. */
  readonly only?: string;
}

/** Writes plan.json from the work folder's issues.json and returns its path and the file ids. */
export function scoutPractice(options: PracticeScoutOptions): { planPath: string; plan: NightPlan } {
  const source = join(options.workDir, 'issues.json');
  const only = options.only?.replace(/^\.\//, '');
  const all = readIssuesFile(source);
  const issues = only === undefined ? all : all.filter((issue) => issueFile(issue) === only);
  if (only !== undefined) {
    options.log.say('scout', `--only ${only}: kept ${String(issues.length)} of ${String(all.length)} issues`, {
      type: 'scout.only',
      data: { only, kept: issues.length, leftOut: all.length - issues.length },
    });
  }
  const plan = planFiles({
    issues,
    allowedPaths: options.allowedPaths,
    maxFiles: options.maxFiles,
    idPrefix: 'practice',
    source: 'practice/issues.json',
  });
  const planPath = join(options.runDir, PLAN_FILE);
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  options.log.say(
    'scout',
    `practice mode: issues from practice/issues.json, not SonarQube; ${String(plan.files.length)} files tonight, ` +
      `${String(plan.skipped.length)} issues left out`,
    { type: 'scout.plan', data: { planPath, files: plan.files.map((item) => item.fileId), skipped: plan.skipped.length } },
  );
  for (const item of plan.files) {
    options.log.say('scout', `${item.file}: ${String(item.issues.length)} issues (${item.issues.map((issue) => issue.key).join(', ')})`, {
      type: 'scout.file',
      data: { fileId: item.fileId, file: item.file, issues: item.issues.map((issue) => issue.key) },
    });
  }
  for (const skip of plan.skipped) {
    options.log.say('scout', `left out ${skip.key} in ${skip.file}: ${skip.why}`, { type: 'scout.skipped', data: { ...skip } });
  }
  return { planPath, plan };
}

/** Reads plan.json back. */
export function readPlan(planPath: string): NightPlan {
  return JSON.parse(readFileSync(planPath, 'utf8')) as NightPlan;
}
