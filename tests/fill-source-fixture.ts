import type { FillSource } from "../packages/contracts/fill/src/index.ts";
import { gitSource, worktreeSource } from "../packages/contracts/source/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGitSource } from "../plugins/source/git/src/index.ts";
import { createWorktreeSource } from "../plugins/source/worktree/src/index.ts";

export async function resolveFixtureSource(source: FillSource, signal: AbortSignal) {
  const git = source.kind === "git-repo";
  const token = git ? gitSource : worktreeSource;
  const plugin = git ? createGitSource(source.path) : createWorktreeSource(source.path);
  const kernel = createKernel({ plugins: [plugin], grants: { [token.name]: { read: [], provide: [token.name] } } });
  try {
    await kernel.start();
    const snapshot = await kernel.use(token, (provider) => provider.snapshot(source, signal));
    return { ...snapshot, repository: source.repository ?? snapshot.repository };
  } finally {
    await kernel.stop();
  }
}
