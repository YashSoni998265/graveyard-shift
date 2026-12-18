// Every test file: Omega's encrypted file stores (the approval inbox) keep their key in a temp Omega home, never in
// the real ~/.omega.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.OMEGA_HOME = mkdtempSync(join(tmpdir(), 'graveyard-omega-home-'));
