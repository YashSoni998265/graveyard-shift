import { describe, expect, it } from 'vitest';
import { MAX_ISSUE_RESULTS, SonarQubeClient, SonarQubeError, describeCondition, withoutTrailingSlashes } from '../../src/tools/sonarqube.ts';

const TOKEN = 'sqa_fake_token_for_tests';

interface Call {
  readonly url: URL;
  readonly headers: Record<string, string>;
}

/** A fetch that answers each call with the next response and records what was asked. */
function fakeFetch(responses: readonly (Response | Error)[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  let index = 0;
  const fetchFake = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: new URL(input instanceof Request ? input.url : input), headers: (init?.headers ?? {}) as Record<string, string> });
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (next === undefined) return Promise.reject(new Error('no response'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next.clone());
  };
  return { fetch: fetchFake, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function issue(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    rule: 'typescript:S3776',
    component: 'proj:src/a.ts',
    message: 'Refactor this function',
    line: 4,
    textRange: { startLine: 4, endLine: 9, startOffset: 0, endOffset: 3 },
    impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'HIGH' }],
    flows: [],
    ...extra,
  };
}

function params(call: Call | undefined): Record<string, string> {
  return Object.fromEntries(call?.url.searchParams ?? []);
}

describe('SonarQubeClient.openIssues', () => {
  it('pages through api/issues/search with the token as a Bearer header', async () => {
    const { fetch, calls } = fakeFetch([
      json({ paging: { pageIndex: 1, pageSize: 2, total: 3 }, issues: [issue('A'), issue('B')] }),
      json({ paging: { pageIndex: 2, pageSize: 2, total: 3 }, issues: [issue('C', { textRange: undefined })] }),
    ]);
    const client = new SonarQubeClient({ token: ` ${TOKEN} `, fetch, pageSize: 2, baseUrl: 'https://sonar.example/' });
    const issues = await client.openIssues('proj');
    expect(issues.map((one) => one.key)).toEqual(['A', 'B', 'C']);
    expect(issues[0]?.textRange).toEqual({ startLine: 4, endLine: 9, startOffset: 0, endOffset: 3 });
    expect(issues[0]?.impacts).toEqual([{ softwareQuality: 'MAINTAINABILITY', severity: 'HIGH' }]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url.href.split('?')[0]).toBe('https://sonar.example/api/issues/search');
    expect(params(calls[0])).toEqual({ componentKeys: 'proj', resolved: 'false', ps: '2', p: '1' });
    expect(params(calls[1])).toMatchObject({ p: '2' });
    expect(calls[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('reads the top-level total when there is no paging, and stops at an empty page', async () => {
    const top = fakeFetch([json({ total: 1, issues: [issue('A')] })]);
    expect(await new SonarQubeClient({ token: TOKEN, fetch: top.fetch }).openIssues('proj')).toHaveLength(1);
    const empty = fakeFetch([json({ issues: [issue('A')], total: 5 }), json({ issues: [], total: 5 })]);
    expect(await new SonarQubeClient({ token: TOKEN, fetch: empty.fetch }).openIssues('proj')).toHaveLength(1);
    expect(empty.calls).toHaveLength(2);
  });

  it('stops at the API limit of 10 000 results', async () => {
    const page = Array.from({ length: 500 }, (_, index) => issue(`K${String(index)}`));
    const { fetch, calls } = fakeFetch([json({ total: 50_000, issues: page })]);
    const issues = await new SonarQubeClient({ token: TOKEN, fetch }).openIssues('proj');
    expect(issues).toHaveLength(MAX_ISSUE_RESULTS);
    expect(calls).toHaveLength(20);
  });

  it('reads a branch or a pull request, never both', async () => {
    const { fetch, calls } = fakeFetch([json({ total: 0, issues: [] })]);
    const client = new SonarQubeClient({ token: TOKEN, fetch });
    await client.openIssues('proj', { pullRequest: '7' });
    await client.openIssues('proj', { branch: 'dev' });
    expect(params(calls[0])).toMatchObject({ pullRequest: '7' });
    expect(params(calls[1])).toMatchObject({ branch: 'dev' });
    await expect(client.openIssues('proj', { branch: 'a', pullRequest: '1' })).rejects.toThrow('not both');
  });

  it('says what went wrong without ever showing the token', async () => {
    const cases: [Response | Error, RegExp][] = [
      [new Response('', { status: 401 }), /api\/issues\/search \(HTTP 401\): the token was refused; check SONARQUBE_TOKEN in \.env/],
      [json({ errors: [{ msg: "Component key 'x' not found" }] }, 404), /\(HTTP 404\): Component key 'x' not found/],
      [new Response(`<html>${'x'.repeat(400)}</html>`, { status: 502 }), /\(HTTP 502\): <html>x+…$/],
      [new Response('', { status: 500 }), /\(HTTP 500\): \(empty response\)/],
      [new Response('not json', { status: 200 }), /the answer is not JSON: not json/],
      [json({ nope: true }), /unexpected answer: issues: /],
      [new Error('getaddrinfo ENOTFOUND'), /no answer \(getaddrinfo ENOTFOUND\)/],
    ];
    for (const [response, message] of cases) {
      const { fetch } = fakeFetch([response]);
      const error = await new SonarQubeClient({ token: TOKEN, fetch }).openIssues('proj').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SonarQubeError);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain(TOKEN);
    }
    expect(() => new SonarQubeClient({ token: '  ' })).toThrow('the SonarQube token is empty');
  });
});

describe('SonarQubeClient.mainAnalysisCommit', () => {
  it("reads the commit of main's newest analysis from api/project_branches/list, which can be older than main (Run 4)", async () => {
    const { fetch, calls } = fakeFetch([
      json({
        branches: [
          { name: 'feature', isMain: false, commit: { sha: 'f00' } },
          { name: 'master', isMain: true, analysisDate: '2026-12-22T12:06:30+0000', commit: { sha: 'a1a1a1a' } },
        ],
      }),
      json({ branches: [{ name: 'master', isMain: true }] }),
      json({ branch: 'master' }),
    ]);
    const client = new SonarQubeClient({ token: TOKEN, baseUrl: 'https://sonar.example', fetch });
    expect(await client.mainAnalysisCommit('o_n')).toBe('a1a1a1a');
    expect(calls[0]?.url.href).toBe('https://sonar.example/api/project_branches/list?project=o_n');
    // No commit said: nothing to compare.
    expect(await client.mainAnalysisCommit('o_n')).toBeUndefined();
    await expect(client.mainAnalysisCommit('o_n')).rejects.toThrow('SonarQube api/project_branches/list: unexpected answer');
  });
});

describe('SonarQubeClient.qualityGate', () => {
  it("reads a pull request's gate with each condition from api/qualitygates/project_status", async () => {
    const { fetch, calls } = fakeFetch([
      json({
        projectStatus: {
          status: 'ERROR',
          conditions: [
            { status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '61.5' },
            { status: 'OK', metricKey: 'new_violations', comparator: 'GT', errorThreshold: '0', actualValue: '0' },
          ],
        },
      }),
    ]);
    const client = new SonarQubeClient({ token: TOKEN, baseUrl: 'https://sonar.example', fetch });
    const gate = await client.qualityGate('o_n', { pullRequest: '7' });
    expect(gate.status).toBe('ERROR');
    expect(gate.conditions.map(describeCondition)).toEqual(['new_coverage is 61.5 (fails when below 80)', 'new_violations is 0 (fails when above 0)']);
    expect(calls[0]?.url.href).toBe('https://sonar.example/api/qualitygates/project_status?projectKey=o_n&pullRequest=7');
  });

  it('reads a gate with no conditions, and refuses an unexpected answer', async () => {
    const ok = new SonarQubeClient({ token: TOKEN, fetch: fakeFetch([json({ projectStatus: { status: 'NONE' } })]).fetch });
    expect(await ok.qualityGate('o_n')).toEqual({ status: 'NONE', conditions: [] });
    const odd = new SonarQubeClient({ token: TOKEN, fetch: fakeFetch([json({ status: 'OK' })]).fetch });
    await expect(odd.qualityGate('o_n')).rejects.toThrow('SonarQube api/qualitygates/project_status: unexpected answer: projectStatus');
    expect(describeCondition({ status: 'ERROR', metricKey: 'm' })).toBe('m is unknown');
  });
});

describe('withoutTrailingSlashes', () => {
  it('drops every trailing slash and nothing else', () => {
    expect(withoutTrailingSlashes('https://sonarcloud.io')).toBe('https://sonarcloud.io');
    expect(withoutTrailingSlashes('https://sonar.example///')).toBe('https://sonar.example');
    expect(withoutTrailingSlashes('///')).toBe('');
    expect(withoutTrailingSlashes(`${'/'.repeat(100_000)}x`)).toHaveLength(100_001);
  });
});

describe('SonarQubeClient.fileMeasures', () => {
  it('reads coverage and cognitive complexity per file, page by page', async () => {
    const { fetch, calls } = fakeFetch([
      json({
        paging: { pageIndex: 1, pageSize: 2, total: 3 },
        baseComponent: { key: 'proj' },
        components: [
          { key: 'proj:src/a.ts', path: 'src/a.ts', measures: [{ metric: 'coverage', value: '81.5' }, { metric: 'cognitive_complexity', value: '12' }] },
          { key: 'proj:test/a.test.ts', path: 'test/a.test.ts', measures: [{ metric: 'cognitive_complexity', value: '0' }] },
        ],
      }),
      json({ paging: { pageIndex: 2, pageSize: 2, total: 3 }, components: [{ key: 'proj:src/b.ts', measures: [{ metric: 'coverage', value: 'n/a' }] }] }),
    ]);
    const measures = await new SonarQubeClient({ token: TOKEN, fetch, pageSize: 2 }).fileMeasures('proj', { branch: 'master' });
    expect([...measures.values()]).toEqual([
      { path: 'src/a.ts', coverage: 81.5, cognitiveComplexity: 12 },
      { path: 'test/a.test.ts', cognitiveComplexity: 0 },
      { path: 'src/b.ts' },
    ]);
    expect(params(calls[0])).toEqual({
      component: 'proj',
      metricKeys: 'coverage,cognitive_complexity',
      qualifiers: 'FIL',
      ps: '2',
      p: '1',
      branch: 'master',
    });
    expect(calls[0]?.url.pathname).toBe('/api/measures/component_tree');
  });

  it('stops at an empty page and refuses an unexpected answer', async () => {
    const empty = fakeFetch([json({ paging: { pageIndex: 1, pageSize: 500, total: 9 }, components: [] })]);
    expect((await new SonarQubeClient({ token: TOKEN, fetch: empty.fetch }).fileMeasures('proj')).size).toBe(0);
    const odd = fakeFetch([json({ components: [] })]);
    await expect(new SonarQubeClient({ token: TOKEN, fetch: odd.fetch }).fileMeasures('proj')).rejects.toThrow(/unexpected answer: paging/);
    const plainKey = fakeFetch([json({ paging: { pageIndex: 1, pageSize: 500, total: 1 }, components: [{ key: 'loose', measures: [] }] })]);
    expect([...(await new SonarQubeClient({ token: TOKEN, fetch: plainKey.fetch }).fileMeasures('proj')).keys()]).toEqual(['loose']);
  });
});
