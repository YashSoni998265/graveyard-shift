// SonarQube Cloud's Web API, read-only, with the SONARQUBE_TOKEN from .env (docs/design.md, "How it must use Tirion
// and SonarQube"): a project's open issues with their text ranges and impacts (api/issues/search), and coverage and
// cognitive complexity per file (api/measures/component_tree), and a pull request's quality gate with its conditions
// (api/qualitygates/project_status), which the Gatekeeper reads once the checks on the PR's head commit finished.
// The token is sent as a Bearer header and never appears in an error, a log line or a thrown message.
import { z } from 'zod';
import { type SonarIssue, sonarIssueSchema } from './issues.ts';

export const SONARCLOUD_URL = 'https://sonarcloud.io';
/** The largest page each endpoint allows. */
export const PAGE_SIZE = 500;
/** api/issues/search returns at most 10 000 results (20 pages of 500). */
export const MAX_ISSUE_RESULTS = 10_000;
/** A stop for a component tree that never ends: 100 000 files. */
const MAX_TREE_PAGES = 200;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ERROR_CHARS = 300;

export const MEASURE_METRICS = ['coverage', 'cognitive_complexity'] as const;

/** Thrown for any failed call: the endpoint, the HTTP status when there was one, and SonarQube's own message. */
export class SonarQubeError extends Error {
  readonly endpoint: string;
  readonly status: number | undefined;

  constructor(endpoint: string, message: string, status?: number) {
    super(`SonarQube ${endpoint}${status === undefined ? '' : ` (HTTP ${String(status)})`}: ${message}`);
    this.name = 'SonarQubeError';
    this.endpoint = endpoint;
    this.status = status;
  }
}

/** Which analysis to read: the main branch when neither is given. */
export interface AnalysisScope {
  readonly branch?: string;
  /** SonarQube's pull request key (the GitHub PR number). */
  readonly pullRequest?: string;
}

/** One file's measures; a metric SonarQube has no value for is absent (test files have no coverage). */
export interface FileMeasures {
  /** Relative to the SonarQube project. */
  readonly path: string;
  /** Line and condition coverage, 0-100. */
  readonly coverage?: number;
  readonly cognitiveComplexity?: number;
}

export interface SonarQubeClientOptions {
  readonly token: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly pageSize?: number;
}

const pagingSchema = z.object({ pageIndex: z.number(), pageSize: z.number(), total: z.number() });

const issuesPageSchema = z.object({
  issues: z.array(sonarIssueSchema),
  paging: pagingSchema.optional(),
  total: z.number().optional(),
});

const treePageSchema = z.object({
  paging: pagingSchema,
  components: z.array(
    z.object({
      key: z.string(),
      path: z.string().optional(),
      measures: z.array(z.object({ metric: z.string(), value: z.string().optional() })).default([]),
    }),
  ),
});

const errorBodySchema = z.object({ errors: z.array(z.object({ msg: z.string() })).min(1) });

const branchesSchema = z.object({
  branches: z.array(z.object({ name: z.string(), isMain: z.boolean().optional(), commit: z.object({ sha: z.string() }).optional() })),
});

const gateSchema = z.object({
  projectStatus: z.object({
    status: z.string(),
    conditions: z
      .array(
        z.object({
          status: z.string(),
          metricKey: z.string(),
          comparator: z.string().optional(),
          errorThreshold: z.string().optional(),
          actualValue: z.string().optional(),
        }),
      )
      .default([]),
  }),
});

/** One condition of a quality gate, like `new_coverage` below 80. */
export interface GateCondition {
  /** `OK` or `ERROR`. */
  readonly status: string;
  readonly metricKey: string;
  readonly comparator?: string;
  readonly errorThreshold?: string;
  readonly actualValue?: string;
}

export interface QualityGate {
  /** `OK`, `ERROR`, or `NONE` when the analysis has no gate yet. */
  readonly status: string;
  readonly conditions: readonly GateCondition[];
}

const COMPARATOR_WORDS: Readonly<Record<string, string>> = { LT: 'below', GT: 'above', EQ: 'equal to', NE: 'not equal to' };

/** `new_coverage is 61.5 (fails when below 80)` */
export function describeCondition(condition: GateCondition): string {
  const comparator = condition.comparator === undefined ? 'at' : (COMPARATOR_WORDS[condition.comparator] ?? condition.comparator);
  const rule = condition.errorThreshold === undefined ? '' : ` (fails when ${comparator} ${condition.errorThreshold})`;
  return `${condition.metricKey} is ${condition.actualValue ?? 'unknown'}${rule}`;
}

function scopeParams(scope: AnalysisScope): Record<string, string> {
  if (scope.branch !== undefined && scope.pullRequest !== undefined) {
    throw new TypeError('read either a branch or a pull request, not both');
  }
  if (scope.pullRequest !== undefined) return { pullRequest: scope.pullRequest };
  return scope.branch === undefined ? {} : { branch: scope.branch };
}

/** SonarQube's `errors[].msg`, else the start of the body. */
function errorMessage(body: string): string {
  try {
    const parsed = errorBodySchema.safeParse(JSON.parse(body));
    if (parsed.success) return parsed.data.errors.map((error) => error.msg).join('; ');
  } catch {
    // Not JSON.
  }
  const text = body.replaceAll(/\s+/g, ' ').trim();
  if (text === '') return '(empty response)';
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

function schemaProblems(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || '(top level)'}: ${issue.message}`).join('; ');
}

/** A metric's value as a number; undefined when absent or not a number. */
function metricValue(measures: readonly { metric: string; value?: string | undefined }[], metric: string): number | undefined {
  const raw = measures.find((measure) => measure.metric === metric)?.value;
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** The file's path inside the project: the component's `path`, else its key after `project:`. */
function componentPath(component: { key: string; path?: string | undefined }): string {
  if (component.path !== undefined) return component.path;
  const colon = component.key.indexOf(':');
  return colon < 0 ? component.key : component.key.slice(colon + 1);
}

/** `url` without its trailing slashes; a loop rather than a regex, so it stays linear (SonarQube S8786). */
export function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

/** A read-only client for one SonarQube Cloud organization's projects. */
export class SonarQubeClient {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly pageSize: number;

  constructor(options: SonarQubeClientOptions) {
    if (options.token.trim() === '') throw new TypeError('the SonarQube token is empty');
    this.#token = options.token.trim();
    this.#fetch = options.fetch ?? fetch;
    this.baseUrl = withoutTrailingSlashes(options.baseUrl ?? SONARCLOUD_URL);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.pageSize = options.pageSize ?? PAGE_SIZE;
  }

  /** GETs `endpoint` with `params` and returns the parsed JSON body; throws SonarQubeError for anything else. */
  async getJson(endpoint: string, params: Readonly<Record<string, string>>): Promise<unknown> {
    const url = new URL(`${this.baseUrl}/${endpoint}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: { Authorization: `Bearer ${this.#token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new SonarQubeError(endpoint, `no answer (${error instanceof Error ? error.message : String(error)})`);
    }
    const body = await response.text();
    if (!response.ok) {
      const hint = response.status === 401 ? 'the token was refused; check SONARQUBE_TOKEN in .env' : errorMessage(body);
      throw new SonarQubeError(endpoint, hint, response.status);
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new SonarQubeError(endpoint, `the answer is not JSON: ${errorMessage(body)}`, response.status);
    }
  }

  /** Every open (unresolved) issue of the project, page by page, in SonarQube's order. */
  async openIssues(projectKey: string, scope: AnalysisScope = {}): Promise<SonarIssue[]> {
    const endpoint = 'api/issues/search';
    const issues: SonarIssue[] = [];
    const maxPages = Math.ceil(MAX_ISSUE_RESULTS / this.pageSize);
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.getJson(endpoint, {
        componentKeys: projectKey,
        resolved: 'false',
        ps: String(this.pageSize),
        p: String(page),
        ...scopeParams(scope),
      });
      const parsed = issuesPageSchema.safeParse(data);
      if (!parsed.success) throw new SonarQubeError(endpoint, `unexpected answer: ${schemaProblems(parsed.error)}`);
      issues.push(...parsed.data.issues);
      const total = parsed.data.paging?.total ?? parsed.data.total ?? issues.length;
      if (parsed.data.issues.length === 0 || issues.length >= Math.min(total, MAX_ISSUE_RESULTS)) break;
    }
    return issues;
  }

  /** The quality gate of the project's main branch, a branch or a pull request, with each condition. */
  async qualityGate(projectKey: string, scope: AnalysisScope = {}): Promise<QualityGate> {
    const endpoint = 'api/qualitygates/project_status';
    const data = await this.getJson(endpoint, { projectKey, ...scopeParams(scope) });
    const parsed = gateSchema.safeParse(data);
    if (!parsed.success) throw new SonarQubeError(endpoint, `unexpected answer: ${schemaProblems(parsed.error)}`);
    const conditions = parsed.data.projectStatus.conditions.map((condition) => ({
      status: condition.status,
      metricKey: condition.metricKey,
      ...(condition.comparator === undefined ? {} : { comparator: condition.comparator }),
      ...(condition.errorThreshold === undefined ? {} : { errorThreshold: condition.errorThreshold }),
      ...(condition.actualValue === undefined ? {} : { actualValue: condition.actualValue }),
    }));
    return { status: parsed.data.projectStatus.status, conditions };
  }

  /**
   * The commit SonarQube's newest analysis of the project's main branch is of (api/project_branches/list); undefined
   * when SonarQube does not say. Analyses can finish in another order than their merges, so it can be older than main.
   */
  async mainAnalysisCommit(projectKey: string): Promise<string | undefined> {
    const endpoint = 'api/project_branches/list';
    const parsed = branchesSchema.safeParse(await this.getJson(endpoint, { project: projectKey }));
    if (!parsed.success) throw new SonarQubeError(endpoint, `unexpected answer: ${schemaProblems(parsed.error)}`);
    return parsed.data.branches.find((branch) => branch.isMain === true)?.commit?.sha;
  }

  /** Coverage and cognitive complexity of every file in the project, by path. */
  async fileMeasures(projectKey: string, scope: AnalysisScope = {}): Promise<Map<string, FileMeasures>> {
    const endpoint = 'api/measures/component_tree';
    const byPath = new Map<string, FileMeasures>();
    for (let page = 1; page <= MAX_TREE_PAGES; page += 1) {
      const data = await this.getJson(endpoint, {
        component: projectKey,
        metricKeys: MEASURE_METRICS.join(','),
        qualifiers: 'FIL',
        ps: String(this.pageSize),
        p: String(page),
        ...scopeParams(scope),
      });
      const parsed = treePageSchema.safeParse(data);
      if (!parsed.success) throw new SonarQubeError(endpoint, `unexpected answer: ${schemaProblems(parsed.error)}`);
      for (const component of parsed.data.components) {
        const path = componentPath(component);
        const coverage = metricValue(component.measures, 'coverage');
        const cognitiveComplexity = metricValue(component.measures, 'cognitive_complexity');
        byPath.set(path, {
          path,
          ...(coverage === undefined ? {} : { coverage }),
          ...(cognitiveComplexity === undefined ? {} : { cognitiveComplexity }),
        });
      }
      const { pageIndex, pageSize, total } = parsed.data.paging;
      if (parsed.data.components.length === 0 || pageIndex * pageSize >= total) break;
    }
    return byPath;
  }
}
