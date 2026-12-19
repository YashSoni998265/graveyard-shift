// Adds the files an earlier run surveyed whole to the survey history (state/survey-history.jsonl), each keyed by the
// file's git blob at the commit it was measured at, so no later run measures it again until the file changes. For runs
// from before the history existed.
//
//   npm run survey-import -- --config targets/actual.yml runs/2026-12-19
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join, posix, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { REPO_ROOT, scoutTargets } from '../src/night.ts';
import { type FileAtCommit, SURVEY_HISTORY_FILE, SurveyHistory, importRunSurvey } from '../src/state/survey-history.ts';
import { defaultWorkRoot } from '../src/state/workdir.ts';
import { SURVEY_JSON_FILE } from '../src/workflow/survey.ts';

const { values, positionals } = parseArgs({ options: { config: { type: 'string', multiple: true } }, allowPositionals: true });
const [runDir] = positionals;
if (values.config === undefined || runDir === undefined || positionals.length !== 1) {
  process.stderr.write('usage: npm run survey-import -- --config <settings.yml>... <run folder>\n');
  process.exit(2);
}
const targets = scoutTargets(values.config.map((path) => ({ config: loadConfig(path), path })));
const history = new SurveyHistory(join(REPO_ROOT, 'state', SURVEY_HISTORY_FILE));

/** The file's line count and git blob hash at the commit, from the target's work folder. */
function fileAt(repo: string, file: string, commit: string): FileAtCommit {
  const target = targets.find((candidate) => candidate.config.repo === repo);
  if (target === undefined) throw new Error(`no --config names ${repo}`);
  const workDir = join(defaultWorkRoot(), target.idPrefix);
  const path = posix.join(target.config.package_path, file);
  const text = execFileSync('git', ['-C', workDir, 'show', `${commit}:${path}`], { encoding: 'utf8', maxBuffer: 50_000_000 });
  const blob = execFileSync('git', ['-C', workDir, 'rev-parse', `${commit}:${path}`], { encoding: 'utf8' }).trim();
  return { lines: Math.max(1, text.split('\n').length), blob };
}

const survey = JSON.parse(readFileSync(join(resolve(runDir), SURVEY_JSON_FILE), 'utf8')) as unknown;
const added = importRunSurvey(history, survey, basename(resolve(runDir)), fileAt);
process.stdout.write(`added ${String(added)} surveyed file(s) from ${runDir} to ${history.path}\n`);
