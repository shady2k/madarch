import { fillConnectionStore } from "../apps/madarch/src/graph-wiring.ts";
import { createConnections } from "../plugins/platform/fill/src/connections.ts";
import { storedSourceConnection } from "../packages/contracts/source/src/index.ts";
import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation, type TypedOperation } from "../packages/contracts/operations/src/index.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { test } from "node:test";
import { callApp, withAppServer } from "../test-support/app-server.ts";

void test("stored source connections reject invalid records and preserve connector fields", () => {
  const item = {
    id: "source-1",
    type: "source.git",
    location: "repo",
    inspection: { title: "Repository", branch: null, connectorMetadata: { revision: "main" } },
  };
  assert.deepEqual(storedSourceConnection.parse(item), item);
  assert.equal(storedSourceConnection.safeParse({ ...item, inspection: { title: 42 } }).success, false);
});

function testConnector(removed: string[]) {
  const unexpected = () => Promise.reject(new Error("Unexpected snapshot"));
  return {
    type: { title: {}, field: {} },
    inspect: () => Promise.resolve({ title: "New" }),
    snapshot: unexpected,
    snapshotAt: unexpected,
    remove(cache: string) {
      removed.push(cache);
      return Promise.resolve();
    },
  };
}

void test("connection operations work with a mixed stored list and can remove a damaged record", async () => {
  const broken = { id: "broken", type: "source.git" };
  const valid = { id: "valid", type: "source.git", location: "repo", inspection: { title: "Valid" } };
  let items: ReturnType<Parameters<typeof fillConnectionStore>[0]["list"]> = [broken, valid];
  const store = fillConnectionStore({
    list: () => items,
    update(_workspace, change) {
      items = change(items);
      return Promise.resolve();
    },
  });
  const removed: string[] = [];
  const { provider } = createConnections(
    { store, enabled: () => true, cachePath: (_workspace, id) => id },
    new Map([["source.git", testConnector(removed)]]),
  );
  const context = {
    workspaceId: "ws",
    revision: "1",
    principal: { id: "owner" },
    signal: new AbortController().signal,
  };
  const invoke = (name: string, input: GraphRow) => {
    const operation = provider.operations.find((entry) => entry.name === name);
    assert.ok(operation);
    return operation.handler(input, context);
  };
  assert.deepEqual(
    sourceList.parse(await invoke(list.name, {})).items.map(({ id }) => id),
    ["valid"],
  );
  await invoke(connect.name, { type: "source.git", location: "new" });
  assert.equal(items[0], broken);
  await invoke(remove.name, { id: "broken" });
  assert.deepEqual(removed, ["broken"]);
  assert.equal(items.length, 2);
  assert.equal(items[0], valid);
});

const folderListing = z.object({
  path: z.string().nullable(),
  parent: z.string().nullable(),
  roots: z.array(z.string()),
  items: z.array(z.object({ name: z.string(), path: z.string() })),
});
const sourceDetails = z.object({
  id: z.string(),
  connectorId: z.string(),
  branch: z.string().nullish(),
  commit: z.string().nullish(),
  supportsRevision: z.boolean(),
  alternatives: z.array(z.string()).optional(),
});
const connectedSource = z.object({ value: sourceDetails });
const sourceList = graphRow.and(
  z.object({ items: z.array(z.object({ id: z.string(), supportsRevision: z.boolean() })) }),
);
const sourceTypes = z.object({ items: z.array(z.object({ id: z.string() })) });
const folders = defineOperation<GraphRow, z.infer<typeof folderListing>>("connections.folders", (raw) =>
  folderListing.parse(raw),
);
const connect = defineOperation<GraphRow, z.infer<typeof connectedSource>>("connections.connect", (raw) =>
  connectedSource.parse(raw),
);
const list = defineOperation<GraphRow, z.infer<typeof sourceList>>("connections.list", (raw) => sourceList.parse(raw));
const types = defineOperation<GraphRow, z.infer<typeof sourceTypes>>("connections.types", (raw) =>
  sourceTypes.parse(raw),
);
const remove = defineOperation<GraphRow, GraphRow>("connections.remove", (raw) => graphRow.parse(raw));

function sourceCalls(origin: string) {
  const request = (name: string, input: GraphRow) => callApp(origin, ["invoke", name, JSON.stringify(input)]);
  return {
    call<Result>(operation: Pick<TypedOperation<GraphRow, Result>, "call">, input: GraphRow = {}) {
      return operation.call(
        {
          async invoke(name) {
            const response = await request(name, input);
            assert.equal(response.status, 0, JSON.stringify(response.output));
            return response.output;
          },
        },
        input,
      );
    },
    async expectFailure(operation: { readonly name: string }, input: GraphRow) {
      const response = await request(operation.name, input);
      assert.equal(response.status, 1, JSON.stringify(response.output));
      return graphRow.parse(response.output);
    },
  };
}
type SourceCalls = ReturnType<typeof sourceCalls>;

async function checkDeniedConnection(origin: string, location: string) {
  const denied = await fetch(`${origin}/api/operations/invoke?${new URLSearchParams({ name: connect.name })}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify({ type: "source.worktree", location }),
  });
  assert.equal(denied.status, 422);
  assert.deepEqual(await denied.json(), {
    error: "The source is outside the allowed roots",
    code: "source_root_not_allowed",
  });
}

async function checkUnrestrictedFolderListing(api: SourceCalls, folder: string) {
  const home = realpathSync(homedir());
  const initial = await api.call(folders);
  assert.equal(initial.path, home);
  assert.equal(initial.parent, home === parse(home).root ? null : dirname(home));
  assert.deepEqual(initial.roots, []);
  const canonicalFolder = realpathSync(folder);
  const listed = await api.call(folders, { path: folder });
  assert.equal(listed.path, canonicalFolder);
  assert.equal(listed.parent, dirname(canonicalFolder));
  assert.deepEqual(
    listed.items.map((item) => item.name),
    ["nested"],
  );
  const root = parse(canonicalFolder).root;
  const rootListing = await api.call(folders, { path: root });
  assert.equal(rootListing.path, root);
  assert.equal(rootListing.parent, null);
  const missing = await api.expectFailure(folders, { path: join(folder, "missing") });
  assert.equal(missing.code, "source_location_unavailable");
  const relative = await api.expectFailure(folders, { path: "relative/path" });
  assert.equal(relative.code, "source_absolute_path_required");
}

async function checkFolderListing(api: SourceCalls, root: string) {
  const listed = await api.call(folders, { path: root });
  assert.equal(listed.path, realpathSync(root));
  assert.deepEqual(
    listed.items.map((item) => item.name),
    ["repo"],
  );
  const denied = await api.expectFailure(folders, { path: join(root, "outside") });
  assert.equal(denied.code, "source_root_not_allowed");
}

async function checkConnections(origin: string, root: string, repo: string, sha: string) {
  const api = sourceCalls(origin);
  assert.deepEqual(await api.call(list), { items: [] });
  await api.expectFailure(fillRun, { source: { revision: "HEAD" } });
  const sourceTypes = await api.call(types);
  assert.deepEqual(sourceTypes.items.map((item) => item.id).sort(), ["source.git", "source.worktree"]);
  symlinkSync(tmpdir(), join(root, "outside"));
  await checkDeniedConnection(origin, join(root, "outside"));
  await checkFolderListing(api, root);
  const folder = await api.call(connect, { type: "source.worktree", location: root });
  assert.deepEqual(folder.value.alternatives, ["repo"]);
  assert.equal(folder.value.supportsRevision, false);
  const { value: source } = await api.call(connect, { type: "source.worktree", location: repo });
  assert.equal(source.connectorId, "source.git");
  assert.equal(source.branch, "sample");
  assert.equal(source.commit, sha);
  assert.equal(source.supportsRevision, true);
  const listed = await api.call(list);
  assert.equal(listed.items.find((item) => item.id === source.id)?.supportsRevision, true);
  const payload = { source: { id: source.id } };
  const run = await api.call(fillRun, payload);
  assert.equal(run.value.commitSha, sha);
  renameSync(repo, join(root, "moved"));
  await api.expectFailure(fillRun, payload);
  await api.call(remove, { id: source.id });
  await api.expectFailure(fillRun, payload);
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
        ({ origin }) => checkUnrestrictedFolderListing(sourceCalls(origin), folder),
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
