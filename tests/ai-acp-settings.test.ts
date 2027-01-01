import { z } from "zod";
import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { OPS } from "../plugins/page/settings/src/ai-agent-state.ts";
import { expect, test } from "bun:test";
import { discoverAcpProfiles } from "../plugins/ai/acp/src/discovery.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import type { AcpProcessSpawner, AcpProfile } from "../plugins/ai/acp/src/process.ts";
import { probeAcpProfile } from "../plugins/ai/acp/src/probe.ts";
import { aiStore, type AiProvider, type AiStore } from "../packages/contracts/ai/src/index.ts";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import type { Plugin, PluginContext } from "../packages/plugin-api/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/memory.ts";
import { aiSettingsOperations } from "../plugins/platform/ai/src/settings-operations.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";

async function setupPlugin<T extends object>(plugin: Plugin, match?: (name: string) => boolean): Promise<T> {
  let captured: object | undefined;
  const ctx: PluginContext = {
    signal: AbortSignal.timeout(2000),
    provide: (token, value) => {
      if ((!match || match(token.name)) && value !== null && typeof value === "object") captured = value;
      return () => {};
    },
    get: () => undefined,
    effect: () => () => {},
    log: { log: () => {} },
    withSpan: async (_name, work) => work(),
  };
  await plugin.setup(ctx);
  if (captured === undefined) throw new Error(`Plugin did not provide expected service: ${plugin.manifest.id}`);
  return captured as T;
}

async function createSettingsHarness(
  profiles: readonly AcpProfile[],
  spawn: AcpProcessSpawner,
  resolveBinary: (cmd: string) => string | undefined,
) {
  const storeRef = await setupPlugin<AiStore>(createMemoryAiStorage(), (name) => name === aiStore.name);
  const providerRef = await setupPlugin<AiProvider>(
    createAcpProvider({ profiles, autoDiscover: false, spawn, resolveBinary }),
  );
  const ops = aiSettingsOperations(storeRef, new Map([["acp", providerRef]]), []).operations;
  const call = (name: string, input: GraphRow = {}) => {
    const op = ops.find((o) => o.name === name);
    if (!op) throw new Error(`Missing op: ${name}`);
    const ctx: OperationContext = {
      workspaceId: "ws-1",
      principal: { id: "settings-test" },
      revision: "1",
      opaque: null,
      signal: AbortSignal.timeout(2000),
    };
    return op.handler(input, ctx);
  };
  return { call };
}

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
    status: "unavailable",
    source: "env",
  });
  expect(found.profiles.find((p) => p.id === "opencode")).toMatchObject({
    id: "opencode",
    label: "OpenCode",
    status: "unavailable",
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
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")));
  const { call } = await createSettingsHarness([{ id: "custom", command: "/usr/bin/mock" }], mock.spawn, (c) => c);
  const created = (await call(OPS.presetsCreate, {
    name: "Быстрый черновик",
    profileId: "custom",
    model: "m1",
    thoughtLevel: "low",
    timeoutMs: 300000,
    maxTurns: 25,
  })) as { id: string; name: string };
  expect(created.name).toBe("Быстрый черновик");
  expect(z.array(z.object({ id: z.string() })).parse(await call(OPS.presetsList))).toHaveLength(1);
  const updated = (await call(OPS.presetsUpdate, {
    id: created.id,
    name: "Глубокий разбор",
    profileId: "custom",
    model: "m2",
    thoughtLevel: "high",
    timeoutMs: 900000,
    maxTurns: 100,
  })) as { id: string; name: string };
  expect(updated.name).toBe("Глубокий разбор");
  await call(OPS.write, {
    profileId: "custom",
    presetId: created.id,
    model: "m2",
    thoughtLevel: "high",
    enabled: true,
    timeoutMs: 900000,
    maxTurns: 100,
  });
  const policy = (await call(OPS.read)) as { presetId?: string; model?: string; enabled: boolean };
  expect(policy).toMatchObject({ presetId: created.id, model: "m2", enabled: true });
  await call(OPS.presetsDelete, { id: created.id });
  expect(z.array(z.object({ id: z.string() })).parse(await call(OPS.presetsList))).toHaveLength(0);
  expect(typeof createAiPlatform).toBe("function");
});

test("first listProfiles reports unavailable when binary exists but ACP handshake fails", async () => {
  const failingSpawn: AcpProcessSpawner = () => {
    throw new Error("spawn handshake failed");
  };
  const providerRef = await setupPlugin<AiProvider>(
    createAcpProvider({
      profiles: [{ id: "broken", command: "/usr/bin/broken-acp" }],
      autoDiscover: false,
      spawn: failingSpawn,
      resolveBinary: (cmd) => cmd,
    }),
  );
  const profiles = await providerRef.listProfiles?.(AbortSignal.timeout(2000), false);
  expect(profiles).toEqual([
    { id: "broken", label: "broken", command: "broken-acp", status: "unavailable", source: "env" },
  ]);
});

test("policy.update rejects selecting a preset whose provider is not_installed without mutating policy", async () => {
  const installed = new Set<string>(["/usr/bin/mock-a", "/usr/bin/mock-b"]);
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")));
  const { call } = await createSettingsHarness(
    [
      { id: "a", command: "/usr/bin/mock-a" },
      { id: "b", command: "/usr/bin/mock-b" },
    ],
    mock.spawn,
    (cmd) => (installed.has(cmd) ? cmd : undefined),
  );
  const preset = (await call(OPS.presetsCreate, {
    name: "Preset B",
    profileId: "b",
    timeoutMs: 300000,
    maxTurns: 10,
  })) as { id: string };
  await call(OPS.write, { profileId: "a", enabled: true, timeoutMs: 900000, maxTurns: 50 });
  installed.delete("/usr/bin/mock-b");
  const refreshed = (await call(OPS.refresh)) as Array<{ id: string; status: string }>;
  expect(refreshed.find((p) => p.id === "b")?.status).toBe("not_installed");
  const bad = () =>
    call(OPS.write, {
      profileId: "b",
      presetId: preset.id,
      enabled: true,
      timeoutMs: 300000,
      maxTurns: 10,
    });
  expect(bad()).rejects.toThrow("ACP profile unavailable");
  const policy = await call(OPS.read);
  expect(policy).toMatchObject({ profileId: "a", timeoutMs: 900000, maxTurns: 50 });
  expect((policy as { presetId?: string }).presetId).toBeUndefined();
});

test("policy.update rejects selecting a preset whose provider is unavailable without mutating policy", async () => {
  let failB = false;
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")));
  const spawn: AcpProcessSpawner = (cmd, args, opts) => {
    if (failB && cmd === "/usr/bin/mock-b") throw new Error("handshake failed");
    return mock.spawn(cmd, args, opts);
  };
  const { call } = await createSettingsHarness(
    [
      { id: "a", command: "/usr/bin/mock-a" },
      { id: "b", command: "/usr/bin/mock-b" },
    ],
    spawn,
    (cmd) => cmd,
  );
  const preset = (await call(OPS.presetsCreate, {
    name: "Preset B",
    profileId: "b",
    timeoutMs: 300000,
    maxTurns: 10,
  })) as { id: string };
  await call(OPS.write, { profileId: "a", enabled: true, timeoutMs: 900000, maxTurns: 50 });
  failB = true;
  const refreshed = (await call(OPS.refresh)) as Array<{ id: string; status: string }>;
  expect(refreshed.find((p) => p.id === "b")?.status).toBe("unavailable");
  const bad = () =>
    call(OPS.write, {
      profileId: "b",
      presetId: preset.id,
      enabled: true,
      timeoutMs: 300000,
      maxTurns: 10,
    });
  expect(bad()).rejects.toThrow("ACP profile unavailable");
  const policy = await call(OPS.read);
  expect(policy).toMatchObject({ profileId: "a", timeoutMs: 900000, maxTurns: 50 });
  expect((policy as { presetId?: string }).presetId).toBeUndefined();
});

async function createFlakyProvider(now: () => number, getFail: () => boolean, onSpawn: () => void) {
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")));
  const spawn: AcpProcessSpawner = (cmd, args, opts) => {
    onSpawn();
    if (getFail()) throw new Error("transient handshake timeout");
    return mock.spawn(cmd, args, opts);
  };
  return setupPlugin<AiProvider>(
    createAcpProvider({
      profiles: [{ id: "flaky", command: "/usr/bin/flaky-acp" }],
      autoDiscover: false,
      spawn,
      resolveBinary: (cmd) => cmd,
      unavailableTtlMs: 10_000,
      now,
    }),
  );
}

const firstStatus = async (provider: AiProvider) =>
  (await provider.listProfiles?.(AbortSignal.timeout(2000), false))?.[0]?.status;

test("unavailable status expires after TTL and recovers on next listProfiles", async () => {
  let clock = 1_000;
  let shouldFail = true;
  let spawns = 0;
  const provider = await createFlakyProvider(
    () => clock,
    () => shouldFail,
    () => {
      spawns += 1;
    },
  );
  expect(await firstStatus(provider)).toBe("unavailable");
  expect(spawns).toBe(1);
  clock = 5_000;
  expect(await firstStatus(provider)).toBe("unavailable");
  expect(spawns).toBe(1);
  shouldFail = false;
  clock = 11_000;
  expect(await firstStatus(provider)).toBe("connected");
  expect(spawns).toBe(2);
  clock = 100_000;
  expect(await firstStatus(provider)).toBe("connected");
  expect(spawns).toBe(2);
});
