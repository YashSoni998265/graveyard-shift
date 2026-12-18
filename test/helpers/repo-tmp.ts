import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_ROOT } from '../../src/config.ts';

/** A fresh folder inside the repo (git-ignored .test-tmp/), for settings files loadConfig will accept. */
export function repoTempDir(prefix: string): string {
  const parent = join(CONFIG_ROOT, '.test-tmp');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, prefix));
}
