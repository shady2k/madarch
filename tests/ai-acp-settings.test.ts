import { expect, test } from "bun:test";
import { discoverAcpProfiles } from "../plugins/ai/acp/src/discovery.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import { probeAcpProfile } from "../plugins/ai/acp/src/probe.ts";
import { aiStore } from "../packages/contracts/ai/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/memory.ts";
import { aiSettingsOperations } from "../plugins/platform/ai/src/settings-operations.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";

test("discovers categorized ACP options without prompting and reaps the probe", async () => {
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")), {
    configOptions: [
      {
        id: "backend",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "m",
        options: [{ group: "g", name: "Group", options: [{ value: "m", name: "Model M" }] }],
      },
      {
        id: "depth",
        name: "Effort",
        type: "select",
        category: "thought_level",
        currentValue: "high",
        options: [{ value: "high", name: "High" }],
      },
    ],
  });
  const result = await probeAcpProfile({ id: "p", command: "mock" }, AbortSignal.timeout(2000), mock.spawn);
  expect(result).toEqual({
    profileId: "p",
    model: [{ value: "m", label: "Model M" }],
    thoughtLevel: [{ value: "high", label: "High" }],
  });
  expect(mock.seenPrompts).toEqual([]);
  expect(mock.children[0]?.exited()).toBe(true);
});

test("discoverAcpProfiles merges env profiles and auto-discovered providers with statuses", () => {
  const env = [{ id: "codex", command: "/opt/custom/codex-acp" }];
  const found = discoverAcpProfiles(env, (cmd) => {
    if (cmd === "/opt/custom/codex-acp") return cmd;
    if (cmd === "opencode") return "/usr/local/bin/opencode";
    return undefined;
  });
  expect(found.profiles.find((p) => p.id === "codex")).toMatchObject({
    id: "codex",
    command: "codex-acp",
    status: "connected",
    source: "env",
  });
  expect(found.profiles.find((p) => p.id === "opencode")).toMatchObject({
    id: "opencode",
    label: "OpenCode",
    status: "connected",
    source: "auto",
  });
  expect(found.profiles.find((p) => p.id === "claude")).toMatchObject({
    id: "claude",
    status: "not_installed",
    source: "auto",
  });
  expect(found.profiles.find((p) => p.id === "gemini")).toMatchObject({
    id: "gemini",
    status: "not_installed",
    source: "auto",
  });
  expect(found.runtime.get("opencode")).toEqual({
    id: "opencode",
    command: "/usr/local/bin/opencode",
    args: ["acp"],
  });
});

test("ai.settings operations support preset CRUD and policy presetId with memory store", async () => {
  let storeRef: any;
  const mem = createMemoryAiStorage();
  await mem.setup({
    signal: AbortSignal.timeout(2000),
    provide: (token: any, value: any) => {
      if (token.name === aiStore.name) storeRef = value;
    },
    get: () => undefined,
    effect: () => {},
  } as any);

  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")));
  const acpPlugin = createAcpProvider({
    profiles: [{ id: "custom", command: "/usr/bin/mock" }],
    autoDiscover: false,
    spawn: mock.spawn,
    resolveBinary: (cmd) => cmd,
  });
  let providerRef: any;
  await acpPlugin.setup({
    signal: AbortSignal.timeout(2000),
    provide: (_token: any, value: any) => {
      providerRef = value;
    },
    get: () => undefined,
    effect: () => {},
  } as any);

  const ops = aiSettingsOperations(storeRef, new Map([["acp", providerRef]]), []).operations;
  const call = (name: string, input: Record<string, unknown> = {}) => {
    const op = ops.find((o) => o.name === name);
    if (!op) throw new Error(`Missing op: ${name}`);
    return op.handler(input, { workspaceId: "ws-1", signal: AbortSignal.timeout(2000) } as any);
  };

  const created = (await call("ai.settings.presets.create", {
    name: "Быстрый черновик",
    profileId: "custom",
    model: "m1",
    thoughtLevel: "low",
    timeoutMs: 300000,
    maxTurns: 25,
  })) as { id: string; name: string };
  expect(created.name).toBe("Быстрый черновик");

  const listed = (await call("ai.settings.presets.list")) as Array<{ id: string; name: string }>;
  expect(listed).toHaveLength(1);

  const updated = (await call("ai.settings.presets.update", {
    id: created.id,
    name: "Глубокий разбор",
    profileId: "custom",
    model: "m2",
    thoughtLevel: "high",
    timeoutMs: 900000,
    maxTurns: 100,
  })) as { id: string; name: string };
  expect(updated.name).toBe("Глубокий разбор");

  await call("ai.settings.policy.update", {
    profileId: "custom",
    presetId: created.id,
    model: "m2",
    thoughtLevel: "high",
    enabled: true,
    timeoutMs: 900000,
    maxTurns: 100,
  });
  const policy = (await call("ai.settings.policy.get")) as { presetId?: string; model?: string; enabled: boolean };
  expect(policy.presetId).toBe(created.id);
  expect(policy.model).toBe("m2");
  expect(policy.enabled).toBe(true);

  await call("ai.settings.presets.delete", { id: created.id });
  const afterDelete = (await call("ai.settings.presets.list")) as unknown[];
  expect(afterDelete).toHaveLength(0);
  expect(typeof createAiPlatform).toBe("function");
});
