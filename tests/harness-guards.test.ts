import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runParseErrorGuard } from "./g5-g6.fixtures.ts";
import { assertEslint, runBin, withTempDir } from "./harness.ts";

void test("parser guard rejects ESLint operational/configuration failure (exit 2)", () => {
  assert.throws(
    () => runParseErrorGuard({ "eslint.config.js": "export default {;\n" }),
    /Parse error fixture expected exit 1, got 2/,
  );
});

void test("runBin rejects signal-terminated child even when stdout has matching ESLint JSON", () => {
  const rel = "packages/plugin-api/src/f.ts";
  const json = JSON.stringify([{ filePath: `/tmp/${rel}`, messages: [{ ruleId: "complexity", line: 1 }] }]);
  assert.equal(assertEslint({ status: 1, stdout: json, stderr: "" }, rel, "complexity", 1), true);
  withTempDir({}, (dir) => {
    const bin = path.join(dir, "sig-eslint.sh");
    fs.writeFileSync(bin, `#!/bin/sh\nprintf %s ${JSON.stringify(json)}\nkill -TERM $$\n`, { mode: 0o755 });
    assert.throws(() => runBin(bin, [], dir), /exited abnormally \(SIGTERM\/null\)/);
    assert.throws(() => runBin(path.join(dir, "missing-bin"), [], dir), /spawn failed/);
  });
});
