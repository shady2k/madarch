import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";

const FILL_ENTITIES = [
  "repository",
  "directory",
  "file",
  "module",
  "symbol",
  "person",
  "database",
  "table",
  "document",
  "adr",
  "glossary-term",
];
const FILL_ACCESS = JSON.stringify({
  principal: { id: "alice" },
  workspaceId: "madarch-fill-e2e",
  revision: "1",
  permissions: ["graph.read", "fill.read", "fill.write", ...FILL_ENTITIES.flatMap((p) => [`${p}.read`, `${p}.write`])],
});
function runApp(args: string[], extra: Record<string, string>, compiled = false) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.MADARCH_PG_URL;
  if (!("MADARCH_FILL_WORKER" in extra)) delete env.MADARCH_FILL_WORKER;
  if (!("MADARCH_FILL_GUARD" in extra)) delete env.MADARCH_FILL_GUARD;
  const binary = compiled ? path.resolve(".tmp/fill-worker/madarch") : process.execPath;
  const argv = compiled ? args : ["apps/madarch/src/main.ts", ...args];
  const res = spawnSync(binary, argv, { env, encoding: "utf8", timeout: CLI_PROCESS_TIMEOUT_MS });
  return { status: res.status, output: JSON.parse(res.stdout.trim()) as unknown };
}
function assertFragmentRun(env: Record<string, string>): void {
  const payload = JSON.stringify({
    source: { kind: "git-repo", include: ["plugins/storage/graph"] },
    requestId: "madarch-fragment",
  });
  const ran = runApp(["invoke", "fill.run", payload], env, true);
  assert.equal(ran.status, 0);
  const report = ran.output as {
    outcome: string;
    value: { status: string; nodesWritten: number; edgesWritten: number };
  };
  assert.equal(report.outcome, "committed");
  assert.equal(report.value.status, "completed");
  assert.ok(report.value.nodesWritten > 0 && report.value.edgesWritten > 0);
}
void test(
  "apps/madarch fills from a real madarch repository fragment and respects MADARCH_FILL_DISABLED",
  { skip: process.platform !== "linux", timeout: 60_000 },
  () => {
    const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_DISABLED: "markdown" };
    const listed = runApp(["list"], env);
    assert.equal(listed.status, 0);
    for (const name of ["fill.producers", "fill.plan", "fill.run", "fill.status"])
      assert.ok((listed.output as string[]).includes(name), `expected ${name}`);
    const producers = runApp(["invoke", "fill.producers", "{}"], env);
    assert.equal(producers.status, 0);
    const items = (producers.output as { items: Array<{ id: string; produces: string[] }> }).items;
    assert.deepEqual(
      items.map((item) => item.id),
      ["repo", "db-schema"],
    );
    assert.ok(items.flatMap((item) => item.produces).every((k) => k.includes(".")));
    assertFragmentRun(env);
  },
);
cliTest("apps/madarch hides fill operations without fill.read permission", () => {
  const noFill = JSON.stringify({
    principal: { id: "alice" },
    workspaceId: "g-no-fill",
    revision: "1",
    permissions: ["graph.read"],
  });
  assert.deepEqual(runApp(["list"], { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: noFill }), {
    status: 0,
    output: ["graph.read", "graph.counts", "graph.schema", "graph.search", "graph.show", "graph.text"],
  });
});

function commitFixture(dir: string, add = false): void {
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init");
  if (add) git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
}
cliTest("apps/madarch runs the configured executable agent through fill.run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-agent-cli-"));
  try {
    commitFixture(dir);
    const runner = path.join(dir, "runner");
    fs.writeFileSync(
      runner,
      `#!/bin/sh
cat >/dev/null
echo '{"tokens":1,"proposals":[],"status":"partial"}'
`,
      { mode: 0o700 },
    );
    const env = {
      MADARCH_GRAPH: "memory",
      MADARCH_HOST_ACCESS: FILL_ACCESS,
      MADARCH_FILL_DISABLED: "",
      MADARCH_FILL_AGENT_RUNNER: runner,
      MADARCH_FILL_SOURCE_ROOT: dir,
    };
    const ran = runApp(
      [
        "invoke",
        "fill.run",
        JSON.stringify({
          producers: ["agent"],
          budget: { timeoutMs: 2000 },
          source: { revision: "HEAD" },
        }),
      ],
      env,
    );
    assert.equal(ran.status, 0);
    const report = ran.output as { value: { status: string; problems: { producerId: string; message: string }[] } };
    assert.equal(report.value.status, "partial", JSON.stringify(report.value.problems));
    assert.deepEqual(report.value.problems, [{ producerId: "agent", message: "Agent reported unresolved gaps" }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("apps/madarch rejects client repository locations and commit provenance", { timeout: 60_000 }, () => {
  const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS };
  for (const source of [{ path: "." }, { commitSha: "client" }, { kind: "directory" }]) {
    const result = runApp(["invoke", "fill.run", JSON.stringify({ source })], env);
    assert.equal(result.status, 1);
  }
});

void test("CLI reports sandbox startup failure with a nonzero status", { timeout: 30_000 }, () => {
  const env = {
    MADARCH_GRAPH: "memory",
    MADARCH_HOST_ACCESS: FILL_ACCESS,
    MADARCH_FILL_WORKER: "/missing/fill-worker",
    MADARCH_FILL_GUARD: "/missing/fill-guard",
  };
  const output = runApp(
    ["invoke", "fill.run", JSON.stringify({ source: { include: ["README.md"] }, producers: ["repo"] })],
    env,
  );
  const report = output.output as { value: { status: string; nodesWritten: number } };
  assert.deepEqual([output.status, report.value.status, report.value.nodesWritten], [1, "failed", 0]);
});

void test(
  "compiled markdown fill ignores tracked media larger than the old snapshot cap",
  {
    skip: process.platform !== "linux",
    timeout: 60_000,
  },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-large-source-"));
    try {
      const media = path.join(dir, "media.bin");
      fs.writeFileSync(media, "");
      fs.truncateSync(media, 70 * 1024 * 1024);
      fs.writeFileSync(path.join(dir, "README.md"), "# Markdown snapshot\n");
      commitFixture(dir, true);
      const env = { MADARCH_GRAPH: "memory", MADARCH_HOST_ACCESS: FILL_ACCESS, MADARCH_FILL_SOURCE_ROOT: dir };
      const result = runApp(["invoke", "fill.run", JSON.stringify({ source: {}, producers: ["markdown"] })], env, true);
      const report = result.output as { value: { status: string; nodesWritten: number; commitSha: string } };
      const sha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      assert.equal(result.status, 0);
      assert.equal(report.value.status, "completed");
      assert.equal(report.value.commitSha, sha);
      assert.ok(report.value.nodesWritten > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
