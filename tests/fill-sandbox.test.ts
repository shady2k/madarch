import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSandbox } from "../plugins/platform/fill-sandbox/src/sandbox.ts";

void test("missing fill sandbox configuration fails closed", async () => {
  await assert.rejects(runSandbox(undefined, {}, new AbortController().signal), /requires a Linux worker/);
});

const guard = process.env.MADARCH_FILL_GUARD;
void test(
  "OS denies host file, network socket and exec and clears environment",
  { skip: !guard, timeout: 30_000 },
  async () => {
    if (!guard) throw new Error("Missing guard");
    const dir = mkdtempSync(join(tmpdir(), "madarch-fill-boundary-"));
    const sentinel = join(dir, "sentinel");
    const executable = join(dir, "probe");
    const old = process.env.MADARCH_FILL_TEST_SENTINEL;
    try {
      writeFileSync(sentinel, "sandbox fixture");
      process.env.MADARCH_FILL_TEST_SENTINEL = "sandbox fixture";
      execFileSync("cc", ["-O2", "tools/fill-sandbox/probe.c", "-o", executable]);
      const result = await runSandbox({ executable, guard }, sentinel, new AbortController().signal);
      assert.deepEqual(result, { fileDenied: 1, socketDenied: 1, envClear: 1, execDenied: 1 });
    } finally {
      if (old === undefined) delete process.env.MADARCH_FILL_TEST_SENTINEL;
      else process.env.MADARCH_FILL_TEST_SENTINEL = old;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
