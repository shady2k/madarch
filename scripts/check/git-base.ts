/**
 * The commit a branch's checked-in list is compared against (madarch-uu83n, from
 * the architecture guard of decision 0033): the merge base of HEAD and
 * `origin/main`, or the revision a command names. Both the list of accepted
 * violations and the SQL budgets read their base the same way, so the rule that a
 * list only shrinks is asked of the same commit in both gates.
 */
import { execFileSync } from 'node:child_process';

/** Runs a git command in the repository and answers its standard output, or throws with what git said. */
export function gitIn(root: string, args: readonly string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const stderr = (error as { stderr?: string | Buffer }).stderr;
    const said = stderr === undefined ? '' : `: ${stderr.toString().trim()}`;
    throw new Error(`git -C ${root} ${args.join(' ')} failed${said}`);
  }
}

/** The commit a branch's list is compared against: the merge base with origin/main, or the one named. */
export function resolveBaseCommit(root: string, base?: string): string {
  if (base !== undefined) return gitIn(root, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  try {
    return gitIn(root, ['merge-base', 'HEAD', 'origin/main']).trim();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n  the guard compares the branch with origin/main and could not find its merge base: fetch origin/main (git fetch origin main) or name the base with --base <commit>`);
  }
}
