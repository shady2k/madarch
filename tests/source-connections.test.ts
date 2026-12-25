import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { test } from "node:test";
import { callApp, withAppServer } from "../test-support/app-server.ts";

async function checkDeniedConnection(origin: string, location: string) {
  const denied = await fetch(`${origin}/api/operations/invoke?name=connections.connect`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify({ type: "source.worktree", location }),
  });
  assert.equal(denied.status, 422);
  assert.deepEqual(await denied.json(), {
    error: "Operation failed. Check the input and current access.",
    code: "source_root_not_allowed",
  });
}

type Invoke = (name: string, data?: unknown) => Promise<{ status: number; output: unknown }>;

async function checkUnrestrictedFolderListing(invoke: Invoke, folder: string) {
  const home = realpathSync(homedir());
  const initial = await invoke("connections.folders", {});
  assert.equal(initial.status, 0, JSON.stringify(initial.output));
  assert.equal((initial.output as { path: string }).path, home);
  assert.equal(
    (initial.output as { parent: string | null }).parent,
    home === parse(home).root ? null : dirname(home),
  );
  assert.deepEqual((initial.output as { roots: string[] }).roots, []);
  const canonicalFolder = realpathSync(folder);
  const listed = await invoke("connections.folders", { path: folder });
  assert.equal(listed.status, 0, JSON.stringify(listed.output));
  assert.equal((listed.output as { path: string }).path, canonicalFolder);
  assert.equal((listed.output as { parent: string | null }).parent, dirname(canonicalFolder));
  assert.deepEqual(
    (listed.output as { items: { name: string; path: string }[] }).items.map((item) => item.name),
    ["nested"],
  );
  const root = parse(canonicalFolder).root;
  const rootListing = await invoke("connections.folders", { path: root });
  assert.equal(rootListing.status, 0, JSON.stringify(rootListing.output));
  assert.equal((rootListing.output as { path: string }).path, root);
  assert.equal((rootListing.output as { parent: string | null }).parent, null);
  const missing = await invoke("connections.folders", { path: join(folder, "missing") });
  assert.equal(missing.status, 1);
  assert.equal((missing.output as { code: string }).code, "source_location_unavailable");
  const relative = await invoke("connections.folders", { path: "relative/path" });
  assert.equal(relative.status, 1);
  assert.equal((relative.output as { code: string }).code, "source_absolute_path_required");
}

async function checkFolderListing(invoke: Invoke, root: string) {
  const listed = await invoke("connections.folders", { path: root });
  assert.equal(listed.status, 0, JSON.stringify(listed.output));
  assert.equal((listed.output as { path: string }).path, realpathSync(root));
  assert.deepEqual(
    (listed.output as { items: { name: string; path: string }[] }).items.map((item) => item.name),
    ["repo"],
  );
  const denied = await invoke("connections.folders", { path: join(root, "outside") });
  assert.equal(denied.status, 1);
  assert.equal((denied.output as { code: string }).code, "source_root_not_allowed");
}

async function checkConnections(origin: string, root: string, repo: string, sha: string) {
  const invoke = (name: string, data: unknown = {}) => callApp(origin, ["invoke", name, JSON.stringify(data)]);
  assert.deepEqual((await invoke("connections.list")).output, { items: [] });
  assert.equal((await invoke("fill.run", { source: { revision: "HEAD" } })).status, 1);
  const types = (await invoke("connections.types")).output as { items: { id: string }[] };
  assert.deepEqual(types.items.map((item) => item.id).sort(), ["source.git", "source.worktree"]);
  symlinkSync(tmpdir(), join(root, "outside"));
  await checkDeniedConnection(origin, join(root, "outside"));
  await checkFolderListing(invoke, root);
  const folder = await invoke("connections.connect", { type: "source.worktree", location: root });
  assert.equal(folder.status, 0, JSON.stringify(folder.output));
  assert.deepEqual((folder.output as { value: { alternatives: string[] } }).value.alternatives, ["repo"]);
  assert.equal((folder.output as { value: { supportsRevision: boolean } }).value.supportsRevision, false);
  const connected = await invoke("connections.connect", { type: "source.worktree", location: repo });
  assert.equal(connected.status, 0, JSON.stringify(connected.output));
  const { value: source } = connected.output as {
    value: { id: string; connectorId: string; branch: string; commit: string; supportsRevision: boolean };
  };
  assert.equal(source.connectorId, "source.git");
  assert.equal(source.branch, "sample");
  assert.equal(source.commit, sha);
  assert.equal(source.supportsRevision, true);
  const listed = (await invoke("connections.list")).output as { items: { id: string; supportsRevision: boolean }[] };
  assert.equal(listed.items.find((item) => item.id === source.id)?.supportsRevision, true);
  const payload = { source: { id: source.id } };
  const run = await invoke("fill.run", payload);
  assert.equal(run.status, 0, JSON.stringify(run.output));
  assert.equal((run.output as { value: { commitSha: string } }).value.commitSha, sha);
  renameSync(repo, join(root, "moved"));
  assert.equal((await invoke("fill.run", payload)).status, 1);
  assert.equal((await invoke("connections.remove", { id: source.id })).status, 0);
  assert.equal((await invoke("fill.run", payload)).status, 1);
}

void test(
  "real server lists folders without configured roots and keeps configured roots strict",
  { timeout: 90_000 },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "madarch-folders-unrestricted-"));
    mkdirSync(join(folder, "nested"));
    try {
      const id = "source-folders-unrestricted";
      const access = JSON.stringify({
        principal: { id: "fixture" },
        workspaceId: id,
        revision: "1",
        permissions: ["workspace.read", "workspace.write"],
      });
      await withAppServer(
        {
          MADARCH_GRAPH: "memory",
          MADARCH_HOST_ACCESS: access,
          MADARCH_SOURCE_LOCAL_ROOTS: "",
          MADARCH_FILL_DISABLED: "agent",
        },
        async ({ origin }) => {
          const invoke = (name: string, data: unknown = {}) => callApp(origin, ["invoke", name, JSON.stringify(data)]);
          await checkUnrestrictedFolderListing(invoke, folder);
        },
        { compiled: process.env.MADARCH_SOURCE_TEST_COMPILED === "1", workspace: { id, plugins: ["graph"] } },
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

void test(
  "real server requires a workspace source, detects Git, and checks access again for fill",
  { timeout: 90_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "madarch-sources-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    try {
      git("init", "-b", "sample");
      writeFileSync(join(repo, "README.md"), "# Example\n");
      git("add", ".");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
      const sha = git("rev-parse", "HEAD");
      const id = "source-test";
      const access = JSON.stringify({
        principal: { id: "fixture" },
        workspaceId: id,
        revision: "1",
        permissions: ["workspace.read", "workspace.write", "fill.read", "fill.write"],
      });
      await withAppServer(
        {
          MADARCH_GRAPH: "memory",
          MADARCH_HOST_ACCESS: access,
          MADARCH_SOURCE_LOCAL_ROOTS: root,
          MADARCH_FILL_DISABLED: "agent",
        },
        ({ origin }) => checkConnections(origin, root, repo, sha),
        { compiled: process.env.MADARCH_SOURCE_TEST_COMPILED === "1", workspace: { id, plugins: ["graph"] } },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
