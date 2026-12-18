import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENV_FILE, MissingSecretError, Secrets } from '../src/env.ts';

const FAKE_VALUE = 'sqa_not-a-real-token-0123456789';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-env-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('Secrets', () => {
  it("reads the project's .env by default", () => {
    expect(ENV_FILE).toMatch(/[/\\]\.env$/);
  });

  it('reads a .env file, keeping names with a value', () => {
    const path = join(root, 'one.env');
    writeFileSync(path, `# comment\nSONARQUBE_TOKEN=${FAKE_VALUE}\nANTHROPIC_API_KEY="  sk-fake  "\nEMPTY=\n`);
    const secrets = Secrets.load(path);
    expect(secrets.names()).toEqual(['ANTHROPIC_API_KEY', 'SONARQUBE_TOKEN']);
    expect(secrets.has('EMPTY')).toBe(false);
    expect(secrets.get('ANTHROPIC_API_KEY')).toBe('sk-fake');
    expect(secrets.require('SONARQUBE_TOKEN')).toBe(FAKE_VALUE);
    expect(secrets.source).toBe(path);
  });

  it('never shows a value when printed, logged or turned into JSON', () => {
    const secrets = new Secrets({ SONARQUBE_TOKEN: FAKE_VALUE });
    for (const shown of [String(secrets), JSON.stringify(secrets), inspect(secrets), inspect({ nested: secrets }, { depth: 5 })]) {
      expect(shown).not.toContain(FAKE_VALUE);
      expect(shown).toContain('SONARQUBE_TOKEN');
    }
  });

  it('names a missing secret and where to add it, with no value', () => {
    const secrets = new Secrets({}, '/x/.env');
    expect(() => secrets.require('ANTHROPIC_API_KEY')).toThrow(MissingSecretError);
    expect(() => secrets.require('ANTHROPIC_API_KEY')).toThrow('ANTHROPIC_API_KEY is not set (add it to /x/.env)');
  });

  it('treats a missing file as no secrets, and reports a file it cannot read', () => {
    expect(Secrets.load(join(root, 'nope.env')).names()).toEqual([]);
    expect(() => Secrets.load(root)).toThrow(/cannot be read \(EISDIR\)/);
  });
});
