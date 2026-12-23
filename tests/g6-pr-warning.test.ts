import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { runG6 } from "../gates/g6.ts";
import { CLI_PROCESS_TIMEOUT_MS, cliTest } from "./cli-timeout.ts";
import * as H from "./harness.ts";

const GATE_SCOPE = {
  ...Object.fromEntries(
    ["preset/dev-workspace", "fill/repo", "fill/markdown", "fill/db-schema"].map((plugin) => [
      `plugins/${plugin}/src/index.ts`,
      "export {};\n",
    ]),
  ),
  "plugins/renderer/mermaid/src/worker-client.ts": [
    "function spawnWorker() {",
    'const entry = new URL("./engine.ts", import.meta.url);',
    'if (entry.pathname.startsWith("/$bunfs/")) entry.pathname = "/$bunfs/root/plugins/renderer/mermaid/src/engine.js";',
    "return new Worker(entry);",
    "}",
  ].join("\n"),
};

const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";

function runGatesCli(dir: string, baseSha: string): { status: number | null; stdout: string; stderr: string } {
  const script = path.join(process.cwd(), "gates/run.ts");
  const res = spawnSync(process.execPath, [script, "--base", baseSha], {
    cwd: dir,
    encoding: "utf8",
    timeout: CLI_PROCESS_TIMEOUT_MS,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function largePrFiles(): Record<string, string> {
  const files: Record<string, string> = {
    "plugins/storage/postgres/src/p1.ts": ml(180),
    "plugins/storage/postgres/src/p2.ts": ml(180),
    "plugins/storage/postgres/src/p3.ts": ml(60),
  };
  for (let i = 0; i < 15; i += 1) files[`tests/extra-${String(i)}.test.ts`] = ml(20);
  return files;
}

cliTest("PR size overruns warn without failing gates/run.ts", () => {
  H.withTempDir(H.copyBase(GATE_SCOPE), (dir) => {
    const base = H.initGitBase(dir, largePrFiles());
    const res = runGatesCli(dir, base);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /\[WARN\] \[G6\/pr-prod-lines\] git-diff:1 420>400/);
    assert.match(res.stderr, /\[WARN\] \[G6\/pr-diff-lines\] git-diff:1 720>650/);
    assert.match(res.stderr, /\[WARN\] \[G6\/pr-diff-files\] git-diff:1 18>16/);
    assert.match(res.stdout, /G1-G6 passed with 0 errors \(3 warning\(s\)\)/);
  });
});

cliTest("file size limit warns without failing gates/run.ts", () => {
  H.withTempDir(H.copyBase(GATE_SCOPE), (dir) => {
    const base = H.initGitBase(dir, { ...largePrFiles(), "plugins/storage/graph/src/too-big.ts": ml(181) });
    const res = runGatesCli(dir, base);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /\[WARN\] \[G6\/pr-prod-lines\]/);
    assert.match(res.stderr, /\[WARN\] \[G6\/file-lines\] plugins\/storage\/graph\/src\/too-big\.ts:181 181>180/);
    assert.match(res.stdout, /G1-G6 passed with 0 errors \(4 warning\(s\)\)/);
  });
});

cliTest("real gate errors still fail even alongside PR size warnings", () => {
  H.withTempDir(H.copyBase(GATE_SCOPE), (dir) => {
    const base = H.initGitBase(dir, {
      ...largePrFiles(),
      "plugins/storage/graph/src/bad.jsx": ml(1),
    });
    const res = runGatesCli(dir, base);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /\[WARN\] \[G6\/pr-prod-lines\]/);
    assert.match(res.stderr, /\[G6\/unsupported-format\] plugins\/storage\/graph\/src\/bad\.jsx:1 \.jsx/);
  });
});

void test("missing base ref remains a hard G6 error", () => {
  H.withTempDir(H.copyBase({}), (dir) => {
    const vs = runG6(dir);
    H.assertRule(vs, "G6/missing-base-ref", "git-diff", 1, "missing base ref must stay error");
  });
});
