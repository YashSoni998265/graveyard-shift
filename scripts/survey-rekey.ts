// Keys the survey history's older entries (state/survey-history.jsonl) by their file's content: each entry without a
// `blob` gets the file's git blob hash at the commit it was measured at, read from the target's work folder. After this,
// a commit that does not change a file (a CI pull request, a morning merge) keeps the file's parts; a change to the file
// measures it again. Entries whose commit the work folder lacks are left as they were, and said so.
//
//   npm run survey-rekey -- --config targets/actual.yml
import { execFileSync } from 'node:child_process';
import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { REPO_ROOT, scoutTargets } from '../src/night.ts';
import { SURVEY_HISTORY_FILE, SurveyHistory } from '../src/state/survey-history.ts';
import { defaultWorkRoot } from '../src/state/workdir.ts';

const { values, positionals } = parseArgs({ options: { config: { type: 'string', multiple: true } }, allowPositionals: true });
if (values.config === undefined || positionals.length !== 0) {
  process.stderr.write('usage: npm run survey-rekey -- --config <settings.yml>...\n');
  process.exit(2);
}
const targets = scoutTargets(values.config.map((path) => ({ config: loadConfig(path), path })));
const history = new SurveyHistory(join(REPO_ROOT, 'state', SURVEY_HISTORY_FILE));
const missing: string[] = [];

/** `git rev-parse <commit>:<path>` in the target's work folder: the file's blob at that commit. */
function blobOf(entry: { readonly repo: string; readonly file: string; readonly commit: string }): string | undefined {
  const target = targets.find((candidate) => candidate.config.repo === entry.repo);
  if (target === undefined) return undefined;
  const workDir = join(defaultWorkRoot(), target.idPrefix);
  const path = posix.join(target.config.package_path, entry.file);
  try {
    return execFileSync('git', ['-C', workDir, 'rev-parse', '--verify', '--quiet', `${entry.commit}:${path}`], { encoding: 'utf8' }).trim();
  } catch {
    missing.push(`${entry.repo} ${entry.file} at ${entry.commit.slice(0, 7)}`);
    return undefined;
  }
}

const keyed = history.rekey(blobOf);
process.stdout.write(`keyed ${String(keyed)} survey entr${keyed === 1 ? 'y' : 'ies'} by their file's blob in ${history.path}\n`);
for (const line of missing) process.stdout.write(`not keyed (the work folder lacks it): ${line}\n`);
