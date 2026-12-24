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
  const ran = await runApp(["invoke", "fill.run", payload], env);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number; problems: unknown[] };
  };
  assert.deepEqual([report.outcome, report.value.status, report.value.problems], ["committed", "completed", []]);
  assert.ok(report.value.nodesWritten > 0 && report.value.edgesWritten > 0);
});
serveTest("ALX-5452: fill.run with subset kinds=[code.file] and [code.symbol] expands required owners", async () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: FILL_ACCESS,
    MADARCH_FILL_SOURCE_ROOT: process.cwd(),
  };
  for (const [tag, kinds] of [
    ["file", ["code.file"]],
    ["symbol", ["code.symbol"]],
  ] as const) {
    const payload = JSON.stringify({
      source: { kind: "git-repo", revision: "HEAD", include: ["plugins/storage/graph"] },
      kinds,
      requestId: `alx-5452-kinds-${tag}`,
    });
    const ran = await runApp(["invoke", "fill.run", payload], env);
    assert.equal(ran.status, 0);
    const report = ran.output as {
      outcome: string;
      value: { status: string; nodesWritten: number; problems: unknown[] };
    };
    assert.deepEqual([report.outcome, report.value.status, report.value.problems], ["committed", "completed", []]);
    assert.ok(report.value.nodesWritten > 0, `expected nodesWritten > 0 for ${tag}`);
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
    const listed = await runApp(["list"], env);
    assert.equal(listed.status, 0);
    for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"])
      assert.ok((listed.output as string[]).includes(name), `expected ${name}`);
    const producers = await runApp(["invoke", "fill.producers", "{}"], env);
    assert.equal(producers.status, 0);
    const items = (producers.output as { items: Array<{ id: string; produces: string[] | "*" }> }).items;
    assert.deepEqual(
      items.map((item) => item.id),
      ["repo", "db-schema", "agent"],
    );
    const plan = await runApp(["invoke", "fill.plan", "{}"], env);
    const steps = (plan.output as { steps: Array<{ id: string }> }).steps;
    assert.deepEqual(
      steps.map((s) => s.id),
      ["repo", "db-schema"],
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
    output: ["graph.read", "graph.counts", "graph.schema", "graph.search", "graph.show", "graph.text", "events.list"],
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
    assert.equal(ran.status, 0);
    const report = ran.output as { value: { status: string; problems: { producerId: string; message: string }[] } };
    assert.equal(report.value.status, "failed");
    assert.match(report.value.problems[0]?.message ?? "", /ai\.use|disabled/i);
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
