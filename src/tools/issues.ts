// SonarQube issues as `api/issues/search` returns them (practice/issues.json is a saved response): the fields the
// crew reads, each issue's file, and the line ranges the Breaker mutates.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { type LineRange, mergeRanges } from './source.ts';

const line = z.number().int().positive();

export const sonarIssueSchema = z.object({
  key: z.string().min(1),
  rule: z.string().min(1),
  /** `projectKey:path/inside/the/project`. */
  component: z.string().min(1),
  message: z.string(),
  line: line.optional(),
  textRange: z
    .object({
      startLine: line,
      endLine: line,
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().nonnegative(),
    })
    .refine((range) => range.endLine >= range.startLine, 'endLine must not be before startLine')
    .optional(),
  impacts: z
    .array(
      z.object({
        softwareQuality: z.enum(['MAINTAINABILITY', 'RELIABILITY', 'SECURITY']),
        severity: z.string().min(1),
      }),
    )
    .default([]),
  type: z.string().optional(),
  severity: z.string().optional(),
  status: z.string().optional(),
});

export const issuesResponseSchema = z.object({
  issues: z.array(sonarIssueSchema),
});

export type SonarIssue = z.output<typeof sonarIssueSchema>;

/** Validates an `api/issues/search` response; `source` names it in errors. */
export function parseIssues(data: unknown, source = 'issues'): SonarIssue[] {
  const result = issuesResponseSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.') || '(top level)'}: ${issue.message}`);
    throw new TypeError(`${source} is not a SonarQube issues response:\n  - ${problems.join('\n  - ')}`);
  }
  return result.data.issues;
}

/** Reads a saved `api/issues/search` response, like practice/issues.json. */
export function readIssuesFile(path: string): SonarIssue[] {
  return parseIssues(JSON.parse(readFileSync(path, 'utf8')) as unknown, path);
}

/** The issue's file, relative to the SonarQube project: the component key after the project key. */
export function issueFile(issue: SonarIssue): string {
  const colon = issue.component.indexOf(':');
  if (colon < 0 || colon === issue.component.length - 1) {
    throw new TypeError(`issue ${issue.key} is on the project, not a file (${issue.component})`);
  }
  return issue.component.slice(colon + 1);
}

/** The lines an issue points at: its text range, else its line; undefined for a file-level issue. */
export function issueRange(issue: SonarIssue): LineRange | undefined {
  if (issue.textRange !== undefined) {
    return { startLine: issue.textRange.startLine, endLine: issue.textRange.endLine };
  }
  return issue.line === undefined ? undefined : { startLine: issue.line, endLine: issue.line };
}

/** Groups issues by file, keeping the response's order. */
export function issuesByFile(issues: readonly SonarIssue[]): Map<string, SonarIssue[]> {
  const byFile = new Map<string, SonarIssue[]>();
  for (const issue of issues) {
    const file = issueFile(issue);
    const list = byFile.get(file);
    if (list === undefined) {
      byFile.set(file, [issue]);
    } else {
      list.push(issue);
    }
  }
  return byFile;
}

export interface IssueRanges {
  /** The issues' line ranges, merged. */
  readonly ranges: LineRange[];
  /** Keys of the issues with no line at all: there is nothing to mutate for them. */
  readonly fileLevel: string[];
}

/** The ranges the Breaker mutates for one file's issues. */
export function rangesForIssues(issues: readonly SonarIssue[]): IssueRanges {
  const ranges: LineRange[] = [];
  const fileLevel: string[] = [];
  for (const issue of issues) {
    const range = issueRange(issue);
    if (range === undefined) {
      fileLevel.push(issue.key);
    } else {
      ranges.push(range);
    }
  }
  return { ranges: mergeRanges(ranges), fileLevel };
}
