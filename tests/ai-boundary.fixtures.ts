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
        'export const table = [{ ["parameters"]: { type: "object", required: ["id"] } }];\n',
    },
    "G2/agent-tool-schema",
    "fill/agent must not duplicate graph tool schemas",
  ],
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
    { "plugins/platform/ai/src/bad.ts": 'import "@modelcontextprotocol/server/stdio";' },
    "G1/mcp-sdk-outside-transport",
    "MCP SDK forbidden outside transports",
  ],
  ...["openai", "@anthropic-ai/sdk", "@google/genai", "@agentclientprotocol/sdk", "@modelcontextprotocol/sdk"].map(
    (pkg): [Record<string, string>, string, string] => [
      { "plugins/interface/mcp/src/bad.ts": `import "${pkg}";` },
      "G1/ai-sdk-outside-driver",
      `${pkg} forbidden in MCP transport`,
    ],
  ),
  [
    { "plugins/platform/ai/src/bad.ts": 'import OpenAI from "openai";\nexport const x = OpenAI;\n' },
    "G1/ai-sdk-outside-driver",
    "openai SDK forbidden outside plugins/ai/acp",
  ],
  [
    {
      "plugins/platform/ai/src/bad.ts":
        'import { client } from "@agentclientprotocol/sdk";\nexport const x = client;\n',
    },
    "G1/ai-sdk-outside-driver",
    "ACP SDK forbidden outside plugins/ai/acp",
  ],
  [
    { "plugins/ai/openai-compatible/src/bad.ts": "export const x = 1;\n" },
    "G1/no-openai-driver",
    "openai-compatible plugin forbidden",
  ],
  [
    { "plugins/ai/second/src/bad.ts": "export const x = 1;\n" },
    "G1/single-ai-provider",
    "second AI provider surface forbidden",
  ],
  [
    { "plugins/platform/ai/src/bad.ts": "export type X = { turn(a: string): void };\n" },
    "G2/no-ai-turn",
    "turn() forbidden on AI surface",
  ],
  [
    { "plugins/platform/fill/src/bad.ts": "export type AiTurnResult = string;\n" },
    "G2/no-ai-turn",
    "AiTurnResult forbidden everywhere",
  ],
  [
    {
      "plugins/ai/acp/src/bad.ts":
        'import type { Storage } from "@madarch/contract-storage";\nexport type X = Storage;\n',
    },
    "G1/acp-operations-only",
    "ACP plugin must not bypass operations via storage",
  ],
  [
    {
      "plugins/ai/acp/src/bad.ts":
        'export const send = (emit: (e: unknown) => void) => emit({ kind: "started", token: "abc" });\n',
    },
    "G2/no-secret-in-event",
    "token literal forbidden in AI event payload",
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
  [
    { "plugins/fill/agent/src/bad.ts": 'export const call = () => fetch("https://api.openai.com/v1/responses");\n' },
    "G1/direct-network-transport",
    "direct fetch forbidden in plugins/fill/agent",
  ],
  [
    { "plugins/fill/agent/src/bad.ts": 'import http from "node:http";\nexport const x = http;\n' },
    "G1/direct-network-transport",
    "node:http transport forbidden in plugins/fill/agent",
  ],
  [
    { "plugins/fill/agent/src/bad.ts": 'export const sneak = () => globalThis["fetch"];\n' },
    "G1/direct-network-transport",
    "ambient globalThis escape forbidden in plugins/fill/agent",
  ],
  [
    {
      "plugins/platform/marketplace/src/bad.ts":
        'export const fetchIndex = () => fetch("https://example.com/index.json");\n',
    },
    "G1/direct-network-transport",
    "marketplace must not use direct fetch",
  ],
  [
    {
      "packages/ai-run-support/src/bad.ts":
        'import type { Operations } from "@madarch/contract-operations";\nexport type X = Operations;\n',
    },
    "G1/ai-support-boundary",
    "ai-run-support must not depend on operations",
  ],
  [
    {
      "packages/ai-run-support/src/bad.ts":
        'import { client } from "@agentclientprotocol/sdk";\nexport const x = client;\n',
    },
    "G1/ai-sdk-outside-driver",
    "ai-run-support must not import ACP SDK",
  ],
  [
    {
      "packages/ai-run-support/src/bad.ts":
        'export const send = (emit: (e: unknown) => void) => emit({ kind: "started", token: "abc" });\n',
    },
    "G2/no-secret-in-event",
    "ai-run-support must not emit token literals in events",
  ],
  [
    {
      "packages/fill-plan/src/bad.ts":
        'import type { Operations } from "@madarch/contract-operations";\nexport type X = Operations;\n',
    },
    "G1/package-boundary",
    "fill-plan must not depend on operations",
  ],
  [
    {
      "packages/fill-plan/src/bad.ts": 'import type { Ai } from "@madarch/contract-ai";\nexport type X = Ai;\n',
    },
    "G1/package-boundary",
    "fill-plan must not depend on AI contract",
  ],
  [
    {
      "packages/operation-spec/src/bad.ts":
        'import type { Plugin } from "@madarch/plugin-api";\nexport type X = Plugin;\n',
    },
    "G1/package-boundary",
    "operation-spec must not depend on plugin-api",
  ],
];

function assertAiBoundaryPass(files: Record<string, string>, label: string): void {
  const dir = makeTempRepo(files);
  try {
    const violations = checkAiBoundary(dir, walkFiles(dir, TS_EXTS));
    assert.equal(violations.length, 0, `${label}: unexpected ${JSON.stringify(violations)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function runAiBoundaryFixtures(): number {
  for (const [files, rule, label] of CASES) assertGateFail(files, rule, label);
  assertAiBoundaryPass(
    {
      "plugins/ai/acp/src/ok.ts":
        'import { client } from "@agentclientprotocol/sdk/unstable";\nexport const x = client;\n',
      "plugins/interface/web/src/ok.ts": 'export const call = () => fetch("/api/locales");\n',
      "plugins/platform/network/src/ok.ts": 'import { request } from "node:https";\nexport const x = request;\n',
      "plugins/platform/marketplace/src/ok.ts":
        'import { network } from "@madarch/contract-network";\nexport const x = network;\n',
    },
    "legitimate ACP and transport components remain allowed",
  );
  return CASES.length + 1;
}
