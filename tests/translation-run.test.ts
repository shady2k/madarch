import { expect, test } from "bun:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { AiError, type RunPrincipal } from "../packages/contracts/ai/src/index.ts";
import {
  operations as operationsToken,
  scopedOperations,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { sha256Hex } from "../plugins/platform/translation/src/digest.ts";
import { createTranslation, translation } from "../plugins/platform/translation/src/index.ts";
import type { TranslationAiPort } from "../plugins/platform/translation/src/types.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const taskOps: ServiceToken<OperationProvider> = { name: "task.fixture.ops", version: "1.0.0" };
const workspaceOps: ServiceToken<OperationProvider> = { name: "workspace.fixture.ops", version: "1.0.0" };
const parse = (raw: unknown) => raw ?? {};
const schemaOp: OperationSpec = {
  name: "task.schema",
  description: "Task schema",
  permission: "task.read",
  mode: "read",
  inputSchema: { parse },
  handler: () => Promise.resolve({ translatableFields: ["title", "description"] }),
};
const taskPlugin: Plugin = {
  manifest: { id: "task-fixture", requires: [], provides: [taskOps.name] },
  setup: (ctx) => void ctx.provide(taskOps, { owner: "task", prefix: "task", operations: [schemaOp] }),
};
const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const PERMISSIONS = ["task.read", "task.write", "translation.write", "workspace.read", "graph.read"] as const;
const ALLOWED = [
  "translation.run",
  "workspace.translation-settings",
  "task.schema",
  "task.translation.read",
  "task.translation.write",
] as const;
const WRITES = ["translation.run", "task.translation.write"] as const;

function runPrincipal(runId: string): RunPrincipal {
  return {
    runId,
    workspaceId: "ws",
    automationId: "translation",
    principalId: "alice",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: [...ALLOWED],
    writeOperations: [...WRITES],
  };
}

async function fixture(options: {
  readonly enabled?: () => boolean;
  readonly onTranslate?: (request: Parameters<TranslationAiPort["translate"]>[0]) => Promise<void>;
}) {
  const settings = { languages: ["ru"] as string[] };
  const settingsOp: OperationSpec = {
    name: "workspace.translation-settings",
    description: "Workspace settings",
    permission: "workspace.read",
    mode: "read",
    inputSchema: { parse },
    handler: () => Promise.resolve({ contentLanguage: "en", translationLanguages: [...settings.languages] }),
  };
  const workspacePlugin: Plugin = {
    manifest: { id: "workspace-fixture", requires: [], provides: [workspaceOps.name] },
    setup: (ctx) =>
      void ctx.provide(workspaceOps, { owner: "workspace", prefix: "workspace", operations: [settingsOp] }),
  };
  const calls: Parameters<TranslationAiPort["translate"]>[] = [];
  const ai: TranslationAiPort = {
    isEnabled: (principal) => Boolean(principal && (options.enabled?.() ?? true)),
    translate: async (request, signal, principal) => {
      calls.push([request, signal, principal]);
      await options.onTranslate?.(request);
      return {
        translations: Object.fromEntries(Object.entries(request.items).map(([key, value]) => [key, `RU:${value}`])),
      };
    },
  };
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "ws",
      revision: "1",
      permissions: [...PERMISSIONS],
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  const ruleHost = (authority: { workspaceId: string; principalId: string }) =>
    authority.workspaceId === "ws" && authority.principalId === "alice" ? host : undefined;
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {} }),
      taskPlugin,
      workspacePlugin,
      createTranslation({ ai, operations: operationsToken }),
      createGraphOperations({
        resolveScope,
        onAccessChange: () => () => {},
        mode: "events",
        translation,
        ownerPrefixes: ["task"],
      }),
      createOperations({
        host,
        ruleHost,
        providers: [
          { token: graphOperations, owner: "graph-operations", prefix: "graph" },
          { token: taskOps, owner: "task", prefix: "task" },
          { token: workspaceOps, owner: "workspace", prefix: "workspace" },
        ],
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: ["graph.storage"] },
      "system.graph": { read: ["graph.storage"], provide: ["graph"] },
      "graph-operations": { read: ["graph"], provide: [graphOperations.name] },
      "events-operations": { read: ["graph", "operations.registry", translation.name], provide: [] },
      "task-fixture": { read: [], provide: [taskOps.name] },
      "workspace-fixture": { read: [], provide: [workspaceOps.name] },
      translation: { read: [operationsToken.name], provide: [translation.name] },
      operations: {
        read: [graphOperations.name, taskOps.name, workspaceOps.name],
        provide: ["operations", "operations.registry", "operations.scoped"],
      },
    },
  });
  await kernel.start();
  const seed = async (value: Record<string, unknown>, requestId: string) =>
    kernel.use(graph, (g) =>
      g.apply({ graphId: "ws", subject: "alice", revision: "1" }, requestId, [{ kind: "node", value }], AbortSignal.timeout(5_000)),
    );
  const runTranslation = (payload: Record<string, unknown>, signal = new AbortController().signal) => {
    const rp = runPrincipal(`tr-${payload.version ?? 1}`);
    const authority = {
      ruleId: "translation",
      workspaceId: "ws",
      principalId: "alice",
      runId: rp.runId,
      runPrincipal: rp,
    };
    return kernel.use(scopedOperations, (scoped) =>
      scoped.invoke(authority, [...PERMISSIONS], "translation.run", payload, signal, () => undefined),
    );
  };
  const readOverlay = () =>
    kernel.use(operationsToken, (ops: Operations) => ops.invoke("task.translation.read", { id: "t1", locale: "ru" }));
  const translateAsUser = (entityId: string, targetLang: string, langs: string[], signal?: AbortSignal) =>
    kernel.use(translation, (svc) =>
      kernel.use(operationsToken, (ops) =>
        svc.translateRecord(
          { entityId, targetLang },
          signal,
          {
            entityType: "task",
            sourceLang: "en",
            translationLanguages: langs,
            operations: ops,
            invoke: (name, input, sig) => ops.invoke(name, input, sig),
            principal: runPrincipal("manual-translate"),
          },
        ),
      ),
    );
  return { kernel, settings, calls, seed, runTranslation, readOverlay, translateAsUser };
}

void test("auto translation marks stale before AI, preserves manual edits, and honors language list", async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const aiStarted = new Promise<void>((resolve) => (started = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let translateNo = 0;
  const fx = await fixture({
    onTranslate: async () => {
      translateNo += 1;
      if (translateNo === 2) {
        started?.();
        await gate;
      }
    },
  });
  try {
    await fx.seed({ id: "t1", entityType: "task", title: "Hello", description: "World", version: 1 }, "seed-1");
    const first = (await fx.runTranslation({
      id: "node:t1",
      entityType: "task",
      kind: "node",
      version: 1,
    })) as { outcome: string; value: { status: string; results: { status: string }[] } };
    expect(first.outcome).toBe("committed");
    expect(first.value.status).toBe("completed");
    expect(first.value.results[0]?.status).toBe("translated");
    expect(fx.calls[0]?.[2]).toMatchObject({ principalId: "alice", workspaceId: "ws", automationId: "translation" });
    const overlay1 = (await fx.readOverlay()) as {
      revision: number;
      fields: Record<string, { status: string; origin: string; sourceDigest: string }>;
    };
    expect(overlay1.fields["title"]?.origin).toBe("ai");
    expect(overlay1.fields["description"]?.origin).toBe("ai");

    // Manual edit protection: save manual title, then change source and run auto translation.
    const manual = (await fx.kernel.use(operationsToken, (ops) =>
      ops.invoke("task.translation.write", {
        id: "t1",
        locale: "ru",
        requestId: "manual-1",
        expectedSourceVersion: 1,
        expectedOverlayRevision: overlay1.revision,
        fields: {
          title: {
            value: "Manual title",
            sourceVersion: 1,
            sourceDigest: await sha256Hex("Hello"),
            status: "fresh",
          },
        },
      }),
    )) as { outcome: string };
    expect(manual.outcome).toBe("committed");
    await fx.seed(
      { id: "t1", entityType: "task", title: "Hello", description: "Changed", version: 2 },
      "seed-2",
    );
    const pending = fx.runTranslation({ id: "node:t1", entityType: "task", kind: "node", version: 2 });
    await aiStarted;
    const staleOverlay = (await fx.readOverlay()) as {
      fields: Record<string, { status: string; origin: string }>;
    };
    expect(staleOverlay.fields["description"]?.status).toBe("stale");
    expect(staleOverlay.fields["title"]?.origin).toBe("manual");
    release?.();
    const second = (await pending) as {
      outcome: string;
      value: { status: string; results: { preservedManualFields: string[]; translatedFields: string[] }[] };
    };
    expect(second.value.results[0]?.preservedManualFields).toEqual(["title"]);
    expect(second.value.results[0]?.translatedFields).toEqual(["description"]);
    expect(fx.calls[1]?.[0].items).toEqual({ description: "Changed" });

    // Language outside configured list returns source without calling AI.
    const before = fx.calls.length;
    const outside = await fx.kernel.use(translation, (svc) =>
      svc.translateRecord(
        { entityId: "t1", targetLang: "de" },
        undefined,
        { entityType: "task", sourceLang: "en", translationLanguages: ["ru"] },
      ),
    );
    expect(outside.status).toBe("skipped_language");
    expect(fx.calls.length).toBe(before);
    // Empty translation list skips run entirely without AI calls.
    fx.settings.languages = [];
    const empty = (await fx.runTranslation({
      id: "node:t1",
      entityType: "task",
      kind: "node",
      version: 2,
    })) as { outcome: string; value: { status: string; reason: string } };
    expect(empty.value).toMatchObject({ status: "skipped", reason: "no_languages" });
    expect(fx.calls.length).toBe(before);
  } finally {
    await fx.kernel.stop();
  }
});

void test("auto translation reports disabled AI and cancellation honestly without writing overlays", async () => {
  let enabled = false;
  const fx = await fixture({ enabled: () => enabled });
  try {
    await fx.seed({ id: "t1", entityType: "task", title: "Hello", description: "World", version: 1 }, "seed-1");
    const disabled = (await fx.runTranslation({
      id: "node:t1",
      entityType: "task",
      kind: "node",
      version: 1,
    })) as { outcome: string; value: { status: string; reason: string } };
    expect(disabled.outcome).toBe("committed");
    expect(disabled.value).toMatchObject({ status: "skipped", reason: "ai_disabled" });
    expect(fx.calls).toHaveLength(0);
    expect(await fx.readOverlay()).toBeNull();
    const source = await fx.kernel.use(translation, (svc) =>
      svc.readRecordForLang("t1", "ru", { entityType: "task", translationLanguages: ["ru"] }),
    );
    expect(source?.fields).toMatchObject({ title: "Hello", description: "World" });
    expect(source?.status).toBe("source");

    enabled = true;
    const ac = new AbortController();
    ac.abort(new AiError("cancelled", "aborted"));
    await expect(fx.translateAsUser("t1", "ru", ["ru"], ac.signal)).rejects.toThrow(/abort|cancel/i);
    expect(fx.calls).toHaveLength(0);
    expect(await fx.readOverlay()).toBeNull();
  } finally {
    await fx.kernel.stop();
  }
});
