// Which graveyard-shift commit a night runs from, for night.log's first line: the short SHA of HEAD, and whether
// tracked files differ from it (a night run from uncommitted code says so).
import { git } from './tools/git.ts';

export interface CrewCommit {
  /** The short SHA, or `unknown` when git cannot say. */
  readonly sha: string;
  /** True when tracked files differ from that commit. */
  readonly dirty: boolean;
}

/** The commit `repoRoot` is at; never throws. */
export async function crewCommit(repoRoot: string): Promise<CrewCommit> {
  try {
    const sha = (await git(repoRoot, ['rev-parse', '--short=7', 'HEAD'], { timeoutMs: 10_000 })).trim();
    const dirty = (await git(repoRoot, ['status', '--porcelain', '--untracked-files=no'], { timeoutMs: 10_000 })).trim() !== '';
    return { sha, dirty };
  } catch {
    return { sha: 'unknown', dirty: false };
  }
}

/** `graveyard-shift 1a2b3c4` or `graveyard-shift 1a2b3c4 (with uncommitted changes)`. */
export function describeCommit(commit: CrewCommit): string {
  return `graveyard-shift ${commit.sha}${commit.dirty ? ' (with uncommitted changes)' : ''}`;
}
