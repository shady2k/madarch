import type { GraphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { serveTest } from "./cli-timeout.ts";
import { callApp, withAppServer, type AppCommand } from "../test-support/app-server.ts";

const FILL_ENTITIES = [
  "repository",
  "directory",
  "file",
  "module",
  "symbol",
  "account",
  "commit",
  "person",
  "database",
  "table",
  "adr",
  "glossary-term",
];
const FILL_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-fill-e2e",
  revision: "1",
  permissions: ["graph.read", "fill.read", "fill.write", ...FILL_ENTITIES.flatMap((p) => [`${p}.read`, `${p}.write`])],
});

function runApp(args: AppCommand, env: Record<string, string>, compiled = false) {
  const { workspaceId } = JSON.parse(env.MADARCH_HOST_ACCESS ?? "{}") as { workspaceId: string };
  return withAppServer(env, ({ origin }) => callApp(origin, args), {
    compiled,
    workspace: { id: workspaceId, plugins: ["graph", ...FILL_ENTITIES] },
  });
}
async function assertFragmentRun(env: Record<string, string>): Promise<void> {
  const payload = JSON.stringify({
    source: { kind: "git-repo", revision: "HEAD", include: ["plugins/storage/graph"] },
    requestId: "madarch-fragment",
  });
  const ran = await runApp(["invoke", "fill.run", payload], env, true);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number; producers: { producerId: string }[] };
  };
  assert.equal(report.outcome, "committed");
  assert.equal(report.value.status, "completed", JSON.stringify(report.value));
  assert.ok(report.value.nodesWritten > 0 && report.value.edgesWritten > 0);
  assert.ok(report.value.producers.every((p) => p.producerId !== "agent"));
}
function runFillAndCount(env: Record<string, string>, payload: string) {
  const { workspaceId } = JSON.parse(env.MADARCH_HOST_ACCESS ?? "{}") as { workspaceId: string };
  const collections = ["repository.list", "directory.list", "file.list", "symbol.list"];
  return withAppServer(
    env,
    async ({ origin }) => {
      const ran = await callApp(origin, ["invoke", "fill.run", payload]);
      const counted = await callApp(origin, ["invoke", "graph.counts", JSON.stringify({ collections })]);
      return { ran, counts: counted.output as Record<string, number> };
    },
    { workspace: { id: workspaceId, plugins: ["graph", ...FILL_ENTITIES] } },
  );
}
const SUBSET_CASES = [
  {
    tag: "file",
    kinds: ["code.file"],
    present: ["repository.list", "file.list"],
    absent: ["directory.list", "symbol.list"],
  },
  {
    tag: "symbol",
    kinds: ["code.symbol"],
    present: ["repository.list", "file.list", "symbol.list"],
    absent: ["directory.list"],
  },
  {
    tag: "directory",
    kinds: ["code.directory"],
    present: ["repository.list", "directory.list"],
    absent: ["file.list", "symbol.list"],
  },
] as const;
serveTest("ALX-5452: fill.run with kinds=[code.directory, code.file] retains owner repository", async () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: FILL_ACCESS,
    MADARCH_FILL_SOURCE_ROOT: process.cwd(),
  };
  const payload = JSON.stringify({
    source: { kind: "git-repo", revision: "HEAD", include: ["plugins/storage/graph"] },
    kinds: ["code.directory", "code.file"],
    requestId: "alx-5452-kinds-df",
  });
  const { ran, counts } = await runFillAndCount(env, payload);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number; problems: GraphValue[] };
  };
  assert.deepEqual([report.outcome, report.value.status, report.value.problems], ["committed", "completed", []]);
  for (const key of ["repository.list", "directory.list", "file.list"])
    assert.ok((counts[key] ?? 0) > 0, `${key}: ${JSON.stringify(counts)}`);
  assert.equal(counts["symbol.list"] ?? 0, 0, JSON.stringify(counts));
  assert.ok(report.value.edgesWritten > 0);
});
serveTest("ALX-5452: fill.run with subset kinds expands only required owners", async () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: FILL_ACCESS,
    MADARCH_FILL_SOURCE_ROOT: process.cwd(),
  };
  for (const item of SUBSET_CASES) {
    const payload = JSON.stringify({
      source: { kind: "git-repo", revision: "HEAD", include: ["plugins/storage/graph"] },
      kinds: item.kinds,
      requestId: `alx-5452-kinds-${item.tag}`,
    });
    const { ran, counts } = await runFillAndCount(env, payload);
    assert.equal(ran.status, 0);
    const report = ran.output as { outcome: string; value: { status: string; problems: GraphValue[] } };
    assert.deepEqual([report.outcome, report.value.status, report.value.problems], ["committed", "completed", []]);
    for (const key of item.present)
      assert.ok((counts[key] ?? 0) > 0, `${item.tag}: expected ${key} > 0 (${JSON.stringify(counts)})`);
    for (const key of item.absent)
      assert.equal(counts[key] ?? 0, 0, `${item.tag}: expected ${key} === 0 (${JSON.stringify(counts)})`);
  }
});
void test(
  "apps/madarch fills from a real madarch repository fragment and respects MADARCH_FILL_DISABLED",
  { skip: process.platform !== "linux", timeout: 60_000 },
  async () => {
    const env = {
      MADARCH_GRAPH: "memory",
      MADARCH_HOST_ACCESS: FILL_ACCESS,
      MADARCH_FILL_DISABLED: "markdown",
      MADARCH_FILL_SOURCE_ROOT: process.cwd(),
    };
    const listed = await runApp(["list", "--prefix", "fill."], env);
    assert.equal(listed.status, 0);
    for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"])
      assert.ok((listed.output as { operations: string[] }).operations.includes(name), `expected ${name}`);
    const producers = await runApp(["invoke", "fill.producers", "{}"], env);
    assert.equal(producers.status, 0);
    const items = (producers.output as { items: Array<{ id: string; produces: string[] | "*" }> }).items;
    assert.deepEqual(
      items.map((item) => item.id),
      ["agent", "db-schema", "repo"],
    );
    const plan = await runApp(["invoke", "fill.plan", "{}"], env);
    const planProducers = (plan.output as { producers: Array<{ id: string }> }).producers;
    assert.deepEqual(
      planProducers.map((s) => s.id),
      ["db-schema", "repo"],
    );
    await assertFragmentRun(env);
  },
);
serveTest("apps/madarch hides fill operations without fill.read permission", async () => {
  const noFill = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g-no-fill",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(await runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: noFill }), {
    status: 0,
    output: {
      operations: [
        "graph.read",
        "graph.counts",
        "graph.nodes",
        "graph.schema",
        "graph.search",
        "graph.show",
        "graph.text",
        "events.list",
        "events.catalog",
      ].sort(),
    },
  });
});

function commitFixture(dir: string, add = false): void {
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init");
  if (add) git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
}
serveTest("apps/madarch rejects explicit agent fill when ai.use or workspace profile is absent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-agent-cli-"));
  try {
    commitFixture(dir);
    const env = {
      MADARCH_GRAPH: "memory",
      MADARCH_HOST_ACCESS: FILL_ACCESS,
      MADARCH_FILL_DISABLED: "",
      MADARCH_FILL_SOURCE_ROOT: dir,
    };
    const ran = await runApp(
      ["invoke", "fill.run", JSON.stringify({ producers: ["agent"], source: { revision: "HEAD" } })],
      env,
    );
    const plan = await runApp(
      ["invoke", "fill.plan", JSON.stringify({ producers: ["agent"], source: { revision: "HEAD" } })],
      env,
    );
    assert.equal(plan.status, 0);
    const blocked = (plan.output as { blockedByAi?: { message: string; nodeIds: string[]; actions: string[] } })
      .blockedByAi;
    assert.ok(blocked, "expected blockedByAi in fill.plan");
    assert.match(blocked.message, /AI is not configured/i);
    assert.deepEqual(blocked.actions, ["configure_ai", "external_agent_cli_mcp"]);
    assert.equal(ran.status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("apps/madarch rejects client repository locations and commit provenance", { timeout: 60_000 }, async () => {
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS };
  for (const source of [{ path: "." }, { commitSha: "client" }, { kind: "directory" }]) {
    const result = await runApp(["invoke", "fill.run", JSON.stringify({ source })], env);
    assert.equal(result.status, 1);
  }
});

void test(
  "compiled markdown fill ignores tracked media larger than the old snapshot cap",
  {
    skip: process.platform !== "linux",
    timeout: 60_000,
  },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-large-source-"));
    try {
      const media = path.join(dir, "media.bin");
      fs.writeFileSync(media, "");
      fs.truncateSync(media, 70 * 1024 * 1024);
      fs.writeFileSync(path.join(dir, "README.md"), "# Markdown snapshot\n");
      fs.mkdirSync(path.join(dir, "docs", "adr"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "docs", "adr", "adr-0001.md"),
        "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nLarge media ignored.\n\n## Decision\nStream markdown.\n",
      );
      commitFixture(dir, true);
      const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_SOURCE_ROOT: dir };
      const result = await runApp(
        ["invoke", "fill.run", JSON.stringify({ source: { revision: "HEAD" }, producers: ["repo", "markdown"] })],
        env,
        true,
      );
      const report = result.output as { value: { status: string; nodesWritten: number; commitSha: string } };
      const sha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      assert.equal(result.status, 0);
      assert.equal(report.value.status, "completed", JSON.stringify(report.value));
      assert.equal(report.value.commitSha, sha);
      assert.ok(report.value.nodesWritten > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
