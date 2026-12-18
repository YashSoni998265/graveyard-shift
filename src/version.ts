// Which graveyard-shift commit a night runs from, for night.log's first line: the short SHA of HEAD, and whether
// tracked files differ from it (a night run from uncommitted code says so).
import { execFileSync } from 'node:child_process';
import { minimalEnv } from './tools/process.ts';

export interface CrewCommit {
  /** The short SHA, or `unknown` when git cannot say. */
  readonly sha: string;
  /** True when tracked files differ from that commit. */
  readonly dirty: boolean;
}

function gitOut(repoRoot: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', env: minimalEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
}

/** The commit `repoRoot` is at; never throws. */
export function crewCommit(repoRoot: string): CrewCommit {
  try {
    const sha = gitOut(repoRoot, ['rev-parse', '--short=7', 'HEAD']);
    const dirty = gitOut(repoRoot, ['status', '--porcelain', '--untracked-files=no']) !== '';
    return { sha, dirty };
  } catch {
    return { sha: 'unknown', dirty: false };
  }
}

/** `graveyard-shift 1a2b3c4` or `graveyard-shift 1a2b3c4 (with uncommitted changes)`. */
export function describeCommit(commit: CrewCommit): string {
  return `graveyard-shift ${commit.sha}${commit.dirty ? ' (with uncommitted changes)' : ''}`;
}
