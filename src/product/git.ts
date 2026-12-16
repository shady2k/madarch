/**
 * The git runs madarch's lifecycle commands make, in the product folder or a
 * checkout under it (decision 0021: the lifecycle commands are madarch's own
 * code). Two things are this module's alone: the loader variables (`GIT_DIR`
 * and its companions) never reach a git call here, so a command run inside
 * another repository's worktree never writes into it, and the folder a step
 * means to answer for is compared with the repository git itself resolves —
 * a folder reached through a symlink, a working tree the folder merely
 * stands inside — so a command never answers for someone else's history.
 */
import { withSpanSync } from '../obs/trace.js';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The subset of the environment git must not inherit from a caller: the
 * variables git itself calls its local environment vars — the ones that
 * point a git process at a caller's repository instead of the folder it is
 * run in (`git rev-parse --local-env-vars` names them; the list here is the
 * repository-targeting set of that). A command run inside another
 * checkout's run script, with GIT_COMMON_DIR or its companions set, would
 * otherwise make every git call here answer that checkout instead.
 */
export const GIT_LEAKS = [
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_SHALLOW_FILE',
  'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
];

/** How one git run ended: its whole output, whatever stream that came on. */
export type GitResult = { ok: true; output: string } | { ok: false; output: string; interrupted?: true };

/** Extra environment for one git invocation, merged over the process's — how a test seals an identity. */
export type GitEnv = Readonly<Record<string, string>>;

/**
 * One git invocation in a folder. The caller's loader variables (`GIT_DIR`
 * and its companions) are stripped, so a git call here never reaches into
 * another repository's worktree, and `extra` is merged over what is left,
 * which is how a test seals an identity.
 */
export function runGit(folder: string, args: readonly string[], extra?: GitEnv): GitResult {
  return gitResult(gitProcess(folder, args, extra), false);
}

/** Read a Git value from stdout alone, keeping diagnostics on failure. */
export function runGitOutput(folder: string, args: readonly string[], extra?: GitEnv): GitResult {
  return gitResult(gitProcess(folder, args, extra), true);
}

function gitProcess(folder: string, args: readonly string[], extra?: GitEnv) {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !GIT_LEAKS.includes(name)) env[name] = value;
  }
  Object.assign(env, extra ?? {});
  return withSpanSync('process.run', { 'process.command': 'git', 'process.args': [...args], 'process.cwd': folder }, (span) => {
    const result = spawnSync('git', args, { cwd: folder, encoding: 'utf8', env });
    if (result.status !== null) span.setAttribute('process.exit_code', result.status);
    span.setAttribute('process.stdout.bytes', Buffer.byteLength(result.stdout ?? ''));
    span.setAttribute('process.stderr.bytes', Buffer.byteLength(result.stderr ?? ''));
    return result;
  });
}

function gitResult(run: ReturnType<typeof gitProcess>, stdoutOnly: boolean): GitResult {
  const output = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim();
  if (run.error !== undefined) {
    const { code, message } = run.error as NodeJS.ErrnoException;
    const reason = code === undefined || message.includes(code) ? message : `${code}: ${message}`;
    return { ok: false, interrupted: true, output: output === '' ? reason : `${output}; ${reason}` };
  }
  if (run.signal) return { ok: false, interrupted: true, output: [`terminated by ${run.signal}`, output].filter(Boolean).join(': ') };
  if (run.status !== 0) return { ok: false, output };
  return { ok: true, output: stdoutOnly ? (run.stdout ?? '').trim() : output };
}

/**
 * `git status --porcelain`'s answer, read from standard output alone: git may
 * warn on standard error about a config file or attributes it cannot read (a
 * shared machine's git config, a sandbox's), and a warning is not a change in
 * the worktree. A run that failed still answers the whole output, so the cause
 * is named.
 */
export function porcelainStatus(folder: string, extra?: GitEnv): GitResult {
  return runGitOutput(folder, ['status', '--porcelain'], extra);
}

/**
 * Whether two paths name the same folder. `git` answers with the path its own
 * working directory resolved to, which is the real one: a folder reached
 * through a symlink would otherwise be taken for another folder, and a
 * product reached through a link would answer for nothing at all. A path that
 * cannot be resolved — one of them removed mid-command — falls back to the
 * spelling itself.
 */
export function sameFolder(one: string, other: string): boolean {
  try {
    return realpathSync(one) === realpathSync(other);
  } catch {
    return resolve(one) === resolve(other);
  }
}

/**
 * Whether a folder is a git repository of its own, rather than a folder
 * standing inside one: `git` run in a folder with no repository of its own
 * answers for the repository above it, so a command that wrote there would
 * write to someone else's product.
 */
export function ownRepository(folder: string, gitEnv?: GitEnv): boolean {
  const top = runGit(folder, ['rev-parse', '--show-toplevel'], gitEnv);
  return top.ok && sameFolder(top.output, folder);
}
