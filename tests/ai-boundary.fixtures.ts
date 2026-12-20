import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkAiBoundary } from "../gates/ai-policy.ts";
import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import { TS_EXTS, walkFiles } from "../gates/scan.ts";

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ai-gate-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ESNext", module: "ESNext", moduleResolution: "bundler" } }),
    "utf8",
  );
  return dir;
}

function assertGateFail(files: Record<string, string>, expectedRule: string, label: string): void {
  const dir = makeTempRepo(files);
  try {
    const violations = [...runG1G2(dir), ...checkAiBoundary(dir, walkFiles(dir, TS_EXTS)), ...runG3G4(dir)];
    assert.ok(
      violations.some((v) => v.rule === expectedRule),
      `${label}: expected ${expectedRule}, got ${JSON.stringify(violations)}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const CASES: readonly [Record<string, string>, string, string][] = [
  [
    {
      "plugins/fill/agent/src/bad.ts":
        'import { aiFor } from "@madarch/contract-ai";\nexport const x = aiFor("fill.agent");\n',
    },
    "G2/fill-dependency",
    "fill/agent must not import @madarch/contract-ai",
  ],
  [
    {
      "plugins/fill/agent/src/bad.ts":
        'import { operations } from "@madarch/contract-operations";\nexport const x = operations;\n',
    },
    "G2/fill-dependency",
    "fill/agent must not import @madarch/contract-operations",
  ],
  [
    { "plugins/platform/ai/src/bad.ts": 'import OpenAI from "openai";\nexport const x = OpenAI;\n' },
    "G1/ai-sdk-outside-driver",
    "openai SDK forbidden outside plugins/ai/*",
  ],
  [
    { "plugins/platform/fill/src/bad.ts": 'export const fake = { name: "ai.use.fill.agent", version: "1.0.0" };\n' },
    "G2/no-ai-token-copy",
    "raw AI token copy forbidden outside packages/contracts/ai",
  ],
  [
    { "apps/madarch/src/fill.ts": 'import { execFile } from "node:child_process";\nexport const x = execFile;\n' },
    "G1/external-dep",
    "child_process in apps/madarch allowed only in start-flow.ts",
  ],
  [
    { "plugins/storage/ai/src/index.ts": 'export const q = "SELECT id FROM ai_workspace_policies";\n' },
    "G3/no-sql-literal",
    "SQL literal in plugins/storage/ai allowed only in statements.ts",
  ],
];

export function runAiBoundaryFixtures(): number {
  for (const [files, rule, label] of CASES) assertGateFail(files, rule, label);
  return CASES.length;
}
