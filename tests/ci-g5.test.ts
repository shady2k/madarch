import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BOOTSTRAP_ROOT, checkG5Integrity } from "../gates/g5.ts";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}
function commit(dir: string, text: string): string {
  fs.mkdirSync(path.join(dir, "gates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "gates/g5.ts"), text);
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  return git(dir, "rev-parse", "HEAD");
}
function fixture(): { dir: string; base: string; head: string; log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-g5-"));
  git(dir, "init", "-q");
  const base = commit(dir, "base");
  const head = commit(dir, "head");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "bun"),
    '#!/bin/sh\nif [ "$1" != install ]; then printf "%s\\n" "$(cat "$1")" >> "$LOG"; fi\n',
  );
  fs.chmodSync(path.join(bin, "bun"), 0o755);
  return { dir, base, head, log: path.join(dir, "executed") };
}
function runStep(f: ReturnType<typeof fixture>, base: string): number | null {
  const workflow = fs.readFileSync(".github/workflows/check.yml", "utf8");
  const match = / {8}run: \|\n((?: {10}.*\n)+)/.exec(workflow);
  if (!match?.[1]) throw new Error("G5 workflow step not found");
  const script = match[1].replace(/^ {10}/gm, "");
  return spawnSync("bash", ["-c", script], {
    cwd: f.dir,
    env: {
      ...process.env,
      PATH: `${f.dir}/bin:${process.env.PATH ?? ""}`,
      LOG: f.log,
      EV: "pull_request",
      PR_B: base,
      PR_H: f.head,
    },
    encoding: "utf8",
  }).status;
}

type TriggerConfig = { readonly branches?: readonly unknown[] };
type WorkflowOn = { readonly push?: TriggerConfig; readonly pull_request?: TriggerConfig };
type WorkflowDoc = { readonly on?: WorkflowOn };

function readTriggerBranches(trigger: TriggerConfig | undefined): string[] {
  assert.ok(Array.isArray(trigger?.branches), "expected trigger branches array");
  return trigger.branches
    .map((branch) => {
      assert.equal(typeof branch, "string");
      return branch as string;
    })
    .sort();
}

void test("CI runs only the base gate, and fails closed for invalid or gateless bases", () => {
  const f = fixture();
  try {
    assert.equal(runStep(f, f.base), 0);
    assert.equal(fs.readFileSync(f.log, "utf8"), "base\n");
    fs.unlinkSync(f.log);
    assert.notEqual(runStep(f, "1234567890123456789012345678901234567890"), 0);
    assert.equal(fs.existsSync(f.log), false);
    git(f.dir, "rm", "-q", "gates/g5.ts");
    git(f.dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "gateless");
    assert.notEqual(runStep(f, git(f.dir, "rev-parse", "HEAD")), 0);
    assert.equal(fs.existsSync(f.log), false);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

void test("CI workflow triggers on kernel-v2 and work/kernel-v2-stand for push and pull_request", () => {
  const workflow = fs.readFileSync(".github/workflows/check.yml", "utf8");
  const parsed = Bun.YAML.parse(workflow) as WorkflowDoc;
  const expected = ["kernel-v2", "work/kernel-v2-stand"].sort();
  assert.deepEqual(readTriggerBranches(parsed.on?.push), expected);
  assert.deepEqual(readTriggerBranches(parsed.on?.pull_request), expected);
});

void test("only the bootstrap root is identified as an unattested bootstrap base", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "g5-base-"));
  try {
    assert.ok(
      checkG5Integrity(dir, dir)
        .map((v) => v.rule)
        .includes("G5/untrusted-base"),
    );
    assert.ok(
      checkG5Integrity(dir, dir, "")
        .map((v) => v.rule)
        .includes("G5/untrusted-base"),
    );
    assert.ok(
      checkG5Integrity(dir, dir, "unknown")
        .map((v) => v.rule)
        .includes("G5/untrusted-base"),
    );
    assert.ok(
      checkG5Integrity(dir, dir, BOOTSTRAP_ROOT)
        .map((v) => v.rule)
        .includes("bootstrap/unattested-base"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
