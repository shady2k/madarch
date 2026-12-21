import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitSource, worktreeSource } from "../packages/contracts/source/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGitSource } from "../plugins/source/git/src/index.ts";
import { createWorktreeSource } from "../plugins/source/worktree/src/index.ts";

function git(directory: string, ...args: string[]) {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

void test("git reads the selected commit while worktree previews local changes without commit provenance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "madarch-source-"));
  const file = join(dir, "README.md");
  const kernel = createKernel({
    plugins: [createGitSource(dir), createWorktreeSource(dir)],
    grants: {
      [gitSource.name]: { read: [], provide: [gitSource.name] },
      [worktreeSource.name]: { read: [], provide: [worktreeSource.name] },
    },
  });
  try {
    git(dir, "init");
    writeFileSync(file, "committed");
    symlinkSync("README.md", join(dir, "link"));
    git(dir, "add", ".");
    git(dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture");
    const commit = git(dir, "rev-parse", "HEAD").trim();
    writeFileSync(file, "preview");
    await kernel.start();
    const signal = new AbortController().signal;
    const snapshot = await kernel.use(gitSource, (source) => source.snapshot({}, signal));
    const preview = await kernel.use(worktreeSource, (source) => source.snapshot({}, signal));
    assert.equal(snapshot.commitSha, commit);
    assert.equal(preview.commitSha, null);
    assert.deepEqual(
      snapshot.files.map(({ path, content }) => [path, content]),
      [["README.md", "committed"]],
    );
    assert.deepEqual(
      preview.files.map(({ path, content }) => [path, content]),
      [["README.md", "preview"]],
    );
    await assert.rejects(async () =>
      kernel.use(gitSource, (source) => source.snapshot({ revision: "--help" }, signal)),
    );
  } finally {
    await kernel.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
