// Writes the target's CI (templates/target-ci.yml, filled in, and the Stryker→SonarQube converter) into a checkout of
// the target repo. Commit them there on a branch and open a pull request into the target's base branch.
//
//   npm run target-ci -- --config targets/cron-parser.yml <checkout of the target repo>
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { writeTargetCi } from '../src/tools/target-ci.ts';

const { values, positionals } = parseArgs({ options: { config: { type: 'string' } }, allowPositionals: true });
const [repoDir] = positionals;
if (values.config === undefined || repoDir === undefined || positionals.length !== 1) {
  process.stderr.write('usage: npm run target-ci -- --config <settings.yml> <checkout of the target repo>\n');
  process.exit(2);
}
for (const path of writeTargetCi(loadConfig(values.config), repoDir)) process.stdout.write(`wrote ${path}\n`);
