import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAiWiring } from "../apps/madarch/src/ai.ts";
import { readHost } from "../apps/madarch/src/host.ts";

const host = readHost({});

void test("AI wiring accepts blank settings and typed ACP profiles and policies", () => {
  assert.deepEqual(
    buildAiWiring(host, undefined, { MADARCH_AI_PROFILES: " " }).plugins.map((plugin) => plugin.manifest.id),
    buildAiWiring(host, undefined, {
      MADARCH_AI_PROFILES: JSON.stringify([{ id: "local", command: "/tmp/example", args: ["--stdio"], termMs: 500 }]),
      MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: "example", enabled: false, maxTokens: 100 }]),
    }).plugins.map((plugin) => plugin.manifest.id),
  );
});

void test("AI wiring rejects malformed config without reporting raw values", () => {
  for (const [key, value] of [
    ["MADARCH_AI_POLICIES", '[{"workspaceId":"example","enabled":"false"}]'],
    ["MADARCH_AI_POLICIES", '{"enabled":true}'],
    ["MADARCH_AI_PROFILES", '[{"id":"local","command":"/tmp/example","args":[42]}]'],
    ["MADARCH_AI_PROFILES", "{invalid-json"],
  ] as const) {
    assert.throws(() => buildAiWiring(host, undefined, { [key]: value }), {
      message: `Invalid ${key} configuration`,
    });
  }
});
