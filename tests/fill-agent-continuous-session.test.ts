import { graphHandoffStore } from "../apps/madarch/src/fill-handoffs.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graphRow, graphValue, type Query } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { fixtureFillOperations } from "../test-support/fill-test-operations.ts";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillFrontierHandoff, FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import {
  collectAiWave,
  DEFAULT_CONTINUOUS_MAX_TURNS,
  DEFAULT_CONTINUOUS_TIMEOUT_MS,
  evaluateSessionRotation,
  loadFrontierHandoff,
  saveFrontierHandoff,
} from "../plugins/platform/fill/src/handoff.ts";
import { adaptSessionUpdate } from "../plugins/ai/acp/src/events.ts";
import { parseResponse } from "../plugins/fill/agent/src/validate.ts";
import { createFillAgent, fillAgent } from "../plugins/fill/agent/src/index.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

const NOW = () => "2026-12-28T00:00:00.000Z";

const storedCheckpoint = z.object({ id: z.string(), fact: graphRow }).and(graphRow);
type StoredCheckpoint = z.infer<typeof storedCheckpoint>;
const agentContext = z.object({
  frontier: z.array(z.string()).readonly().optional(),
  handoff: z.object({ reason: z.string(), notes: z.string() }).optional(),
});
const atomicBatch = z.object({ writes: graphValue.array() });

function operationCatalog(kinds: readonly string[]) {
  const schemas = new Map<string, string>();
  const resolves = new Map<string, string>();
  const upserts = new Map<string, string>();
  const allowedOperations = [
    graphOperation.schema,
    graphOperation.search,
    graphOperation.show,
    graphOperation.text,
    graphOperation.read,
  ].map(({ name }) => name);
  const writeOperations: string[] = [];
  for (const kind of kinds) {
    const ops = fixtureFillOperations(kind);
    schemas.set(ops.schema.name, kind);
    resolves.set(ops.resolve.name, kind);
    upserts.set(ops.upsert.name, kind);
    allowedOperations.push(ops.schema.name, ops.resolve.name, ops.upsert.name, ops.link.name);
    writeOperations.push(ops.upsert.name, ops.link.name);
  }
  const describe: Operations["describe"] = (name) => {
    const owner = upserts.get(name);
    return owner ? { name, entityKind: owner, owner, description: name } : undefined;
  };
  return { schemas, resolves, upserts, describe, principalOperations: { allowedOperations, writeOperations } };
}

function makeOps(
  schemas: Record<
    string,
    {
      keyEdge?: { target: string; relationType: string; optional: boolean };
      grounding?: { blocks: { field: string; kind: string }[] };
      relations?: { out: string[] };
    }
  >,
) {
  const catalog = operationCatalog(Object.keys(schemas));
  const upserted: Array<{ kind: string; id: string }> = [];
  const appliedFacts: StoredCheckpoint[] = [];
  const ops: Operations = {
    list: () => catalog.principalOperations.allowedOperations,
    describe: catalog.describe,
    invoke: (name) => {
      const schemaKind = catalog.schemas.get(name);
      if (schemaKind) {
        const sc = schemas[schemaKind] ?? {};
        const dag = sc.keyEdge
          ? { root: false, dependencies: [{ targets: [sc.keyEdge.target], requiredForFillOnly: false }] }
          : undefined;
        return Promise.resolve({ kind: schemaKind, prefix: schemaKind, ...sc, ...(dag ? { dag } : {}) });
      }
      const upsertKind = catalog.upserts.get(name);
      if (upsertKind) {
        const id = `${upsertKind}:${String(upserted.length + 1)}`;
        upserted.push({ kind: upsertKind, id });
        return Promise.resolve({ outcome: "committed", value: { entity: { id }, unchanged: false } });
      }
      const resolveKind = catalog.resolves.get(name);
      if (resolveKind) {
        const hit = upserted.find((u) => u.kind === resolveKind);
        return Promise.resolve(hit ? { entity: { id: hit.id } } : {});
      }
      return Promise.resolve({ items: [], types: [] });
    },
  };
  const handoffStore = graphHandoffStore({
    apply: (_scope, _key, changes) => {
      for (const { value } of changes) appliedFacts.push(storedCheckpoint.parse(value));
      return Promise.resolve({ outcome: "committed" });
    },
    read: (_scope, { ids, idPrefix }) =>
      Promise.resolve({
        items: appliedFacts.filter(({ id }) => ids?.includes(id) || (idPrefix && id.startsWith(idPrefix))),
      }),
  });
  return { ops, upserted, appliedFacts, principalOperations: catalog.principalOperations, handoffStore };
}

const makeRunPrincipal = (principalOperations: ReturnType<typeof operationCatalog>["principalOperations"]) => ({
  runId: "run-alx-5606",
  workspaceId: "ws-1",
  principalId: "u-1",
  automationId: "auto-fill",
  expiresAt: "2099-01-01T00:00:00.000Z",
  ...principalOperations,
});

void test("evaluateSessionRotation warns at 70% without rotating, stops at 80%, and respects 15m/100 defaults", () => {
  assert.equal(DEFAULT_CONTINUOUS_TIMEOUT_MS, 15 * 60 * 1000);
  assert.equal(DEFAULT_CONTINUOUS_MAX_TURNS, 100);

  const base = {
    elapsedMs: 100,
    timeoutMs: DEFAULT_CONTINUOUS_TIMEOUT_MS,
    turnsUsed: 1,
    maxTurns: DEFAULT_CONTINUOUS_MAX_TURNS,
    tokenBudgetExceeded: false,
    hasHandoffNote: false,
    isPartial: false,
    hasRemaining: true,
  };

  assert.equal(evaluateSessionRotation({ ...base, contextWindow: { used: 69, size: 100 } }).warn70, false);
  assert.equal(evaluateSessionRotation({ ...base, contextWindow: { used: 69, size: 100 } }).rotate, false);

  const at70 = evaluateSessionRotation({ ...base, contextWindow: { used: 70, size: 100 } });
  assert.equal(at70.warn70, true);
  assert.equal(at70.stopReason, undefined);
  assert.equal(at70.rotate, false);

  const at79 = evaluateSessionRotation({ ...base, contextWindow: { used: 79, size: 100 } });
  assert.equal(at79.warn70, true);
  assert.equal(at79.stopReason, undefined);
  assert.equal(at79.rotate, false);

  const at80 = evaluateSessionRotation({ ...base, contextWindow: { used: 80, size: 100 } });
  assert.equal(at80.warn70, true);
  assert.equal(at80.stopReason, "context_limit_80");
  assert.equal(at80.rotate, true);

  const withoutContextWindow = evaluateSessionRotation({ ...base, contextWindow: undefined });
  assert.equal(withoutContextWindow.contextRatio, undefined);
  assert.equal(withoutContextWindow.warn70, false);
  assert.equal(withoutContextWindow.rotate, false);

  const atTimeout = evaluateSessionRotation({
    ...base,
    contextWindow: { used: 10, size: 100 },
    elapsedMs: DEFAULT_CONTINUOUS_TIMEOUT_MS,
  });
  assert.equal(atTimeout.stopReason, "timeout");
  assert.equal(atTimeout.rotate, true);

  const atMaxTurns = evaluateSessionRotation({
    ...base,
    contextWindow: { used: 10, size: 100 },
    turnsUsed: DEFAULT_CONTINUOUS_MAX_TURNS,
  });
  assert.equal(atMaxTurns.stopReason, "max_turns");
  assert.equal(atMaxTurns.rotate, true);
});

void test("adaptSessionUpdate extracts ACP contextWindow from usage_update", () => {
  const res = adaptSessionUpdate({
    update: {
      sessionUpdate: "usage_update",
      used: 80000,
      size: 100000,
      _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 500 } },
    },
  });
  assert.deepEqual(res.contextWindow, { used: 80000, size: 100000 });
  assert.equal(res.sample?.totalTokens, 500);

  const invalid = adaptSessionUpdate({
    update: { sessionUpdate: "usage_update", used: 10, size: 0 },
  });
  assert.equal(invalid.contextWindow, undefined);
});

void test("single continuous ACP session covers dependent DAG AI kinds in one ai.open()", async () => {
  const { ops, upserted, principalOperations } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{ frontier?: readonly string[] | undefined; handoff?: z.infer<typeof agentContext>["handoff"] }> =
    [];
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child", "kind.grandchild"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: { instructions: "fill", initialMessage: JSON.stringify({ frontier: sessIn.frontier }) },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: (sessIn.frontier ?? []).map((kind, i) => ({
            intent: "entity" as const,
            ref: `r-${String(i)}`,
            entityKind: kind,
            ...(kind === "kind.child"
              ? { ownerRef: "r-0", ownerKind: "kind.owner", ownerWhere: { name: "kind.owner" } }
              : {}),
            ...(kind === "kind.grandchild"
              ? { ownerRef: "r-1", ownerKind: "kind.child", ownerWhere: { name: "kind.child" } }
              : {}),
            fields: { name: kind },
            validFrom: NOW(),
            evidence: {
              source: "src",
              path: "README.md",
              lineStart: 1,
              lineEnd: 1,
              commitSha: "sha1",
              digest: "a".repeat(64),
              verifiedAt: NOW(),
            },
          })),
        }),
      })),
  };
  const ai: Ai = {
    open: (req) => {
      opened.push({
        ...agentContext.parse(req.context ?? {}),
      });
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 20 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.grandchild"],
      budget: { maxTokens: 200, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "completed");
  assert.equal(opened.length, 1, "All 3 dependent AI kinds must share 1 live ACP session");
  assert.deepEqual(opened[0]?.frontier, ["kind.owner", "kind.child", "kind.grandchild"]);
  assert.deepEqual(
    upserted.map((u) => u.kind),
    ["kind.owner", "kind.child", "kind.grandchild"],
  );
});

void test("fill budget at 80% does not trigger context_limit_80 when ACP contextWindow is low", async () => {
  const { ops, appliedFacts, principalOperations, handoffStore } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
  });
  let openCount = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: { instructions: "fill", initialMessage: JSON.stringify({ frontier: sessIn.frontier }) },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: (sessIn.frontier ?? []).map((kind, i) => ({
            intent: "entity" as const,
            ref: `r-${String(i)}`,
            entityKind: kind,
            ...(kind === "kind.child"
              ? { ownerRef: "r-0", ownerKind: "kind.owner", ownerWhere: { name: "kind.owner" } }
              : {}),
            fields: { name: kind },
            validFrom: NOW(),
            evidence: {
              source: "src",
              path: "README.md",
              lineStart: 1,
              lineEnd: 1,
              commitSha: "sha1",
              digest: "c".repeat(64),
              verifiedAt: NOW(),
            },
          })),
        }),
      })),
  };
  const ai: Ai = {
    open: (req) => {
      openCount += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 80, contextWindow: { used: 80, size: 128000 } },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    handoffStore,
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.child"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "completed");
  assert.equal(openCount, 1, "Must NOT rotate from fill budget when ACP contextWindow is 80/128000");
  assert.equal(appliedFacts.length, 0);
});

void test("session rotates at 80% context, saves handoff to graph, and resumes remaining kinds in session 2", async () => {
  const { ops, upserted, appliedFacts, principalOperations, handoffStore } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{ frontier?: readonly string[] | undefined; handoff?: z.infer<typeof agentContext>["handoff"] }> =
    [];
  let sessionIdx = 0;

  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child", "kind.grandchild"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: {
          instructions: "fill",
          initialMessage: JSON.stringify({ frontier: sessIn.frontier, handoff: sessIn.handoff }),
        },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => {
          const isFirst = sessionIdx === 1;
          const kindsToEmit = isFirst ? ["kind.owner"] : (sessIn.frontier ?? []);
          return {
            producerId: "agent",
            commitSha: "sha1",
            ...(isFirst ? { handoff: "Closed kind.owner; remaining child and grandchild" } : {}),
            intents: kindsToEmit.map((kind, i) => ({
              intent: "entity" as const,
              ref: `r-${String(sessionIdx)}-${String(i)}`,
              entityKind: kind,
              ...(kind === "kind.child"
                ? { ownerRef: "r-1-0", ownerKind: "kind.owner", ownerWhere: { name: "kind.owner" } }
                : {}),
              ...(kind === "kind.grandchild"
                ? { ownerRef: "r-2-0", ownerKind: "kind.child", ownerWhere: { name: "kind.child" } }
                : {}),
              fields: { name: kind },
              validFrom: NOW(),
              evidence: {
                source: "src",
                path: "README.md",
                lineStart: 1,
                lineEnd: 1,
                commitSha: "sha1",
                digest: "b".repeat(64),
                verifiedAt: NOW(),
              },
            })),
          };
        },
      })),
  };

  const ai: Ai = {
    open: (req) => {
      sessionIdx += 1;
      opened.push({
        ...agentContext.parse(req.context ?? {}),
      });
      const tokens = sessionIdx === 1 ? 80 : 10;
      const contextWindow = sessionIdx === 1 ? { used: 80, size: 100 } : { used: 10, size: 100 };
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: tokens, contextWindow },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };

  const svc = createFillService({
    handoffStore,
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });

  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.grandchild"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );

  assert.equal(rep.status, "completed");
  assert.equal(opened.length, 2, "Must rotate into session 2 after 80% context");
  assert.equal(appliedFacts.length, 1, "Handoff must be persisted through its dedicated store");
  const persisted = appliedFacts[0]?.fact;
  assert.ok(persisted);
  assert.equal(persisted.type, "fill.handoff");
  assert.equal(persisted.reason, "context_limit_80");
  assert.deepEqual(persisted.completedKinds, ["kind.owner"]);
  assert.deepEqual(persisted.remainingKinds, ["kind.child", "kind.grandchild"]);
  assert.deepEqual(opened[1]?.frontier, ["kind.child", "kind.grandchild"]);
  assert.equal(opened[1]?.handoff?.reason, "context_limit_80");
  assert.match(opened[1]?.handoff?.notes ?? "", /Closed kind\.owner/);
  assert.deepEqual(
    upserted.map((u) => u.kind),
    ["kind.owner", "kind.child", "kind.grandchild"],
  );
});

void test("fill budget at 80% does not trigger context_limit_80 when ACP contextWindow is low", async () => {
  const { ops, appliedFacts, principalOperations, handoffStore } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
  });
  let openCount = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: { instructions: "fill", initialMessage: JSON.stringify({ frontier: sessIn.frontier }) },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: (sessIn.frontier ?? []).map((kind, i) => ({
            intent: "entity" as const,
            ref: `r-${String(i)}`,
            entityKind: kind,
            ...(kind === "kind.child"
              ? { ownerRef: "r-0", ownerKind: "kind.owner", ownerWhere: { name: "kind.owner" } }
              : {}),
            fields: { name: kind },
            validFrom: NOW(),
            evidence: {
              source: "src",
              path: "README.md",
              lineStart: 1,
              lineEnd: 1,
              commitSha: "sha1",
              digest: "c".repeat(64),
              verifiedAt: NOW(),
            },
          })),
        }),
      })),
  };
  const ai: Ai = {
    open: (req) => {
      openCount += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 80, contextWindow: { used: 80, size: 128000 } },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    handoffStore,
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.child"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "completed");
  assert.equal(openCount, 1, "Must NOT rotate from fill budget when ACP contextWindow is 80/128000");
  assert.equal(appliedFacts.length, 0);
});

void test("full-wave batch at >=80% context preserves all valid intents and saves handoff", async () => {
  const { ops, upserted, appliedFacts, principalOperations, handoffStore } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  let sessionIdx = 0;

  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child", "kind.grandchild"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: {
          instructions: "fill",
          initialMessage: JSON.stringify({ frontier: sessIn.frontier, handoff: sessIn.handoff }),
        },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        // Emit valid intents for every kind in the frontier (no batch.handoff, not partial).
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: (sessIn.frontier ?? []).map((kind, i) => ({
            intent: "entity" as const,
            ref: `r-${String(sessionIdx)}-${String(i)}`,
            entityKind: kind,
            ...(kind === "kind.child"
              ? { ownerRef: "r-1-0", ownerKind: "kind.owner", ownerWhere: { name: "kind.owner" } }
              : {}),
            ...(kind === "kind.grandchild"
              ? { ownerRef: "r-1-1", ownerKind: "kind.child", ownerWhere: { name: "kind.child" } }
              : {}),
            fields: { name: kind },
            validFrom: NOW(),
            evidence: {
              source: "src",
              path: "README.md",
              lineStart: 1,
              lineEnd: 1,
              commitSha: "sha1",
              digest: "d".repeat(64),
              verifiedAt: NOW(),
            },
          })),
        }),
      })),
  };

  const ai: Ai = {
    open: (req) => {
      sessionIdx += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 80, contextWindow: { used: 80, size: 100 } },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };

  const svc = createFillService({
    handoffStore,
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });

  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.grandchild"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );

  assert.equal(rep.status, "completed");
  assert.equal(sessionIdx, 1, "All valid intents from session 1 must be committed without dropping facts");
  assert.deepEqual(
    upserted.map((u) => u.kind),
    ["kind.owner", "kind.child", "kind.grandchild"],
  );
  assert.equal(appliedFacts.length, 1, "Handoff must still be persisted to the graph at >=80% context");
  const persisted = appliedFacts[0]?.fact;
  assert.ok(persisted);
  assert.equal(persisted.type, "fill.handoff");
  assert.equal(persisted.reason, "context_limit_80");
  assert.deepEqual(persisted.completedKinds, ["kind.owner", "kind.child", "kind.grandchild"]);
  assert.deepEqual(persisted.remainingKinds, []);
});

void test("AI wave submits one graph.write batch when configured", async () => {
  const { ops, principalOperations } = makeOps({
    "kind.owner": { grounding: { blocks: [{ field: "name", kind: "field" }] }, relations: { out: ["has-statement"] } },
  });
  let atomicCalls = 0;
  let groundCalls = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async () => ({
        task: { instructions: "fill", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: [
            {
              intent: "entity" as const,
              ref: "r-0",
              entityKind: "kind.owner",
              fields: { name: "kind.owner" },
              validFrom: NOW(),
              evidence: {
                sourceId: "src-1",
                source: "src",
                path: "README.md",
                lineStart: 1,
                lineEnd: 1,
                commitSha: "sha1",
                digest: "e".repeat(64),
                verifiedAt: NOW(),
              },
            },
          ],
        }),
      })),
  };
  const ai: Ai = {
    open: (req) =>
      Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
    prepareStatement: (_fact, label) => {
      groundCalls += 1;
      return Promise.resolve({ ref: `@local:${label}:statement`, writes: [] });
    },
  });
  const invoke: Operations["invoke"] = (name, input, signal) => {
    if (name !== graphOperation.write.name) return ops.invoke(name, input, signal);
    atomicCalls += 1;
    const { writes } = atomicBatch.parse(input);
    return Promise.resolve({
      outcome: "committed",
      results: writes.map(() => ({ id: "entity-1", status: "created" })),
    });
  };
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.owner"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    invoke,
  );
  assert.equal(rep.status, "completed");
  assert.equal(atomicCalls, 1, "AI wave must commit through atomic transaction");
  assert.equal(groundCalls, 1, "AI wave must ground evidence statements");
  assert.equal(rep.nodesWritten, 1);
});

void test("live usage event at >=70% warns and >=80% aborts session cleanly, saves handoff, and resumes in session 2", async () => {
  const { ops, appliedFacts, upserted, principalOperations, handoffStore } = makeOps({
    "kind.owner": {},
  });
  const events: string[] = [];
  const opened: Array<{ handoff?: z.infer<typeof agentContext>["handoff"]; frontier?: readonly string[] | undefined }> =
    [];
  let abortedDuringRun = false;
  let sessionIdx = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: { instructions: "fill", initialMessage: JSON.stringify({ handoff: sessIn.handoff }) },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: [
            {
              intent: "entity" as const,
              ref: "r-owner",
              entityKind: "kind.owner",
              fields: { name: "kind.owner" },
              validFrom: NOW(),
              evidence: {
                source: "src",
                path: "README.md",
                lineStart: 1,
                lineEnd: 1,
                commitSha: "sha1",
                digest: "f".repeat(64),
                verifiedAt: NOW(),
              },
            },
          ],
        }),
      })),
  };
  const notifiedMessages: string[] = [];
  const ai: Ai = {
    open: (req) => {
      sessionIdx += 1;
      opened.push({
        ...agentContext.parse(req.context ?? {}),
      });
      const current = sessionIdx;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        notify: (msg) => {
          notifiedMessages.push(msg);
          return Promise.resolve();
        },
        run: async (obs, sig) => {
          if (current === 1) {
            await obs.onEvent({
              runId: req.runId,
              sequence: 1,
              kind: "usage",
              timestamp: NOW(),
              usage: { scope: "run", sequence: 1, source: "acp", mode: "cumulative", totalTokens: 40 },
              contextWindow: { used: 72, size: 100 },
            });
            await obs.onEvent({
              runId: req.runId,
              sequence: 2,
              kind: "usage",
              timestamp: NOW(),
              contextWindow: { used: 81, size: 100 },
            });
            abortedDuringRun = sig.aborted;
            if (sig.aborted) {
              return {
                runId: req.runId,
                finalSequence: 2,
                outcome: "cancelled",
                reason: "context_limit_80",
                usage: { status: "complete", totalTokens: 40, contextWindow: { used: 81, size: 100 } },
              };
            }
          }
          return {
            runId: req.runId,
            finalSequence: 2,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 20, contextWindow: { used: 15, size: 100 } },
          };
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    handoffStore,
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
    onProgress: (_runId, ev) => {
      if (ev.type === "log") events.push(ev.entry.message);
      return Promise.resolve();
    },
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.owner"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(abortedDuringRun, true, "Session signal must abort live when usage event hits 80%");
  assert.ok(
    notifiedMessages.some((m) => m.includes("context_warn_70")),
    "Must deliver context_warn_70 notification to active session before 80% stop",
  );
  assert.ok(
    events.some((m) => m.includes("context_warn_70")),
    "Must emit live context_warn_70 log",
  );
  assert.equal(appliedFacts.length, 1, "Must save handoff checkpoint when aborted at 80%");
  assert.equal(appliedFacts[0]?.fact.reason, "context_limit_80");
  assert.equal(opened.length, 2, "Must open session 2 after live 80% abort when budget allows");
  assert.deepEqual(opened[1]?.frontier, ["kind.owner"]);
  assert.equal(opened[1]?.handoff?.reason, "context_limit_80");
  assert.equal(upserted.length, 1);
  assert.equal(rep.status, "completed");
});

void test("handoff with zero closed kinds marks unprocessed kinds failed instead of done", async () => {
  const { ops, upserted, principalOperations } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
  });
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async () => ({
        task: { instructions: "fill", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          handoff: "Stuck before producing anything",
          intents: [],
        }),
      })),
  };
  const ai: Ai = {
    open: (req) =>
      Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.child"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(upserted.length, 0);
  assert.equal(rep.status, "failed", "Unprocessed kinds with handoff and no progress must NOT be marked completed");
});

void test("loadFrontierHandoff uses scoped checkpoint lookups and keeps newer sessionNumber", async () => {
  const handoffV2: FillFrontierHandoff = {
    runId: "run-p",
    producerId: "agent",
    sessionNumber: 2,
    completedKinds: ["kind.a"],
    remainingKinds: ["kind.b"],
    frontierKinds: ["kind.b"],
    reason: "context_limit_80",
    notes: "v2",
    commitSha: "sha1",
    updatedAt: NOW(),
    totalTokens: 10,
    turnsUsed: 2,
  };
  const handoffV1: FillFrontierHandoff = { ...handoffV2, sessionNumber: 1, notes: "v1" };
  const queried: Query[] = [];
  const store = graphHandoffStore({
    apply: () => Promise.resolve({ outcome: "rolled_back" }),
    read: (_scope, query) => {
      queried.push(query);
      return Promise.resolve({
        items: query.ids ? [{ id: "fill-handoff:run-p:agent", fact: { type: "fill.handoff", ...handoffV1 } }] : [],
      });
    },
  });
  const runState = { signal: new AbortController().signal };
  const ctx = { store, cache: new Map<string, FillFrontierHandoff>() };
  const scope = { graphId: "ws-1", subject: "u-1", revision: "1" };
  assert.equal(await saveFrontierHandoff(ctx, runState, scope, handoffV2), false);
  const loaded = await loadFrontierHandoff(ctx, runState, scope, "run-p", "agent");
  assert.deepEqual(queried, [
    { ids: ["fill-handoff:run-p:agent"], limit: 1, includeJustifications: true },
    { idPrefix: "fill-handoff:run-p:agent:s", limit: 200, includeJustifications: true },
  ]);
  assert.equal(loaded?.sessionNumber, 2);
  assert.equal(loaded?.notes, "v2");
});

void test("collectAiWave excludes nodes blocked by unsatisfied dependsOnAny", () => {
  const mkNode = (id: string, kind: string, deps: string[], dependsOnAny?: string[][]) => ({
    id,
    kind,
    unit: "default",
    pluginId: "agent",
    pluginName: "agent",
    reason: "gap" as const,
    title: kind,
    status: "waiting" as const,
    requiresAi: true,
    dependsOn: deps,
    ...(dependsOnAny ? { dependsOnAny } : {}),
    counters: { created: 0, updated: 0, deleted: 0, skipped: 0, errors: 0, fresh: 0, needsReview: 0 },
  });
  const nodeMap = new Map([
    ["n1", mkNode("n1", "kind.a", [])],
    ["n2", mkNode("n2", "kind.b", [], [["ext1", "ext2"]])],
  ]);
  const wave = collectAiWave(nodeMap, "agent", (st) => st === "done");
  assert.deepEqual(
    wave.map((n) => n.id),
    ["n1"],
  );
});

void test("partial response keeps incomplete kind in frontier and defers children of deferred parent", async () => {
  const { ops, upserted, principalOperations } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{ frontier?: readonly string[] | undefined }> = [];
  let sessionIdx = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner", "kind.child"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async (sessIn) => ({
        task: { instructions: "fill", initialMessage: JSON.stringify({ frontier: sessIn.frontier }) },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => {
          if (sessionIdx === 1) {
            // Partial batch: emits 1 owner entity + 1 child entity, without marking kind.owner complete.
            return {
              producerId: "agent",
              commitSha: "sha1",
              completedKinds: [],
              problems: [{ producerId: "agent", message: "partial: unresolved gaps" }],
              intents: [
                {
                  intent: "entity" as const,
                  ref: "r-owner-1",
                  entityKind: "kind.owner",
                  fields: { name: "owner-1" },
                  validFrom: NOW(),
                  evidence: {
                    source: "src",
                    path: "a.ts",
                    lineStart: 1,
                    lineEnd: 1,
                    commitSha: "sha1",
                    digest: "1".repeat(64),
                    verifiedAt: NOW(),
                  },
                },
                {
                  intent: "entity" as const,
                  ref: "r-child-1",
                  entityKind: "kind.child",
                  ownerRef: "r-owner-1",
                  ownerKind: "kind.owner",
                  ownerWhere: { name: "owner-1" },
                  fields: { name: "child-1" },
                  validFrom: NOW(),
                  evidence: {
                    source: "src",
                    path: "b.ts",
                    lineStart: 1,
                    lineEnd: 1,
                    commitSha: "sha1",
                    digest: "2".repeat(64),
                    verifiedAt: NOW(),
                  },
                },
              ],
            };
          }
          return {
            producerId: "agent",
            commitSha: "sha1",
            completedKinds: ["kind.owner", "kind.child"],
            intents: [
              {
                intent: "entity" as const,
                ref: "r-owner-2",
                entityKind: "kind.owner",
                fields: { name: "owner-2" },
                validFrom: NOW(),
                evidence: {
                  source: "src",
                  path: "a.ts",
                  lineStart: 2,
                  lineEnd: 2,
                  commitSha: "sha1",
                  digest: "3".repeat(64),
                  verifiedAt: NOW(),
                },
              },
              {
                intent: "entity" as const,
                ref: "r-child-2",
                entityKind: "kind.child",
                ownerRef: "r-owner-2",
                ownerKind: "kind.owner",
                ownerWhere: { name: "owner-2" },
                fields: { name: "child-2" },
                validFrom: NOW(),
                evidence: {
                  source: "src",
                  path: "b.ts",
                  lineStart: 2,
                  lineEnd: 2,
                  commitSha: "sha1",
                  digest: "4".repeat(64),
                  verifiedAt: NOW(),
                },
              },
            ],
          };
        },
      })),
  };
  const ai: Ai = {
    open: (req) => {
      sessionIdx += 1;
      opened.push({ frontier: agentContext.parse(req.context ?? {}).frontier });
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.child"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "partial");
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[1]?.frontier, ["kind.owner", "kind.child"]);
  assert.deepEqual(
    upserted.map((u) => u.kind),
    ["kind.owner", "kind.owner", "kind.child"],
    "Deferred parent must defer child instead of committing child in session 1",
  );
});

void test("maxTurns=1 allows tool-call inside turn 1 and stops turn 2", async () => {
  const { ops, principalOperations } = makeOps({ "kind.owner": {} });
  let abortedAfterTools = false;
  let abortedOnTurn2 = false;
  let abortReason = "";
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner"],
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async () => ({
        task: { instructions: "fill", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          intents: [],
        }),
      })),
  };
  const ai: Ai = {
    open: (req) =>
      Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: async (obs, sig) => {
          await obs.onEvent({
            runId: req.runId,
            sequence: 1,
            kind: "tool-call",
            timestamp: NOW(),
            callId: "c1",
            tool: "graph.search",
          });
          await obs.onEvent({
            runId: req.runId,
            sequence: 2,
            kind: "tool-update",
            timestamp: NOW(),
            callId: "c1",
            status: "completed",
          });
          abortedAfterTools = sig.aborted;
          await obs.onEvent({
            runId: req.runId,
            sequence: 3,
            kind: "message",
            timestamp: NOW(),
            text: "{}",
          });
          abortedOnTurn2 = sig.aborted;
          abortReason = sig.reason instanceof Error ? sig.reason.message : String(sig.reason ?? "");
          if (sig.aborted) throw sig.reason;
          return {
            runId: req.runId,
            finalSequence: 3,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          };
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.owner"],
      budget: { maxTokens: 100, maxTurns: 1 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(abortedAfterTools, false, "tool-call inside turn 1 must NOT abort maxTurns=1 session");
  assert.equal(abortedOnTurn2, true, "second model turn after tool result MUST abort maxTurns=1 session");
  assert.equal(abortReason, "max_turns");
  assert.equal(rep.status, "failed");
});

void test("parseResponse validates completedKinds and createFillAgent propagates completedKinds to batch", async () => {
  const valid = parseResponse(
    JSON.stringify({ status: "partial", proposals: [], completedKinds: ["kind.owner"], handoff: "owner done" }),
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.completedKinds, ["kind.owner"]);
    assert.equal(valid.handoff, "owner done");
  }
  const invalid = parseResponse(JSON.stringify({ status: "partial", proposals: [], completedKinds: [123] }));
  assert.equal(invalid.ok, false);

  let registered: FillProducer | undefined;
  createFillAgent().setup({
    provide: (token, value) => {
      assert.equal(token.name, fillAgent.name);
      registered = value as FillProducer;
      return () => {};
    },
    get: () => undefined,
    effect: () => {
      throw new Error("Unexpected setup effect");
    },
    log: { log: () => {} },
    withSpan: async (_name, work) => work(),
    signal: new AbortController().signal,
  });
  assert.ok(registered);

  const batch = await registered.run(
    { source: { kind: "git-repo", path: ".", commitSha: "sha1" } },
    {
      signal: new AbortController().signal,
      now: NOW,
      availableKinds: new Set(["kind.owner", "kind.child"]),
      runAgentSession: async (create) => {
        const sess = await create({
          input: { source: { kind: "git-repo", path: ".", commitSha: "sha1" } },
          allowedKinds: new Set(["kind.owner", "kind.child"]),
          schemas: [],
          contentLanguage: "en",
          now: NOW,
          signal: new AbortController().signal,
          readTool: () => Promise.resolve({ types: [] }),
        });
        await sess.handlers.onText(
          JSON.stringify({
            status: "partial",
            proposals: [],
            completedKinds: ["kind.owner"],
            handoff: "owner completed",
          }),
          new AbortController().signal,
        );
        return sess.finish();
      },
    },
  );
  assert.deepEqual(batch.completedKinds, ["kind.owner"]);
  assert.equal(batch.handoff, "owner completed");
});

void test("repeated partial batch with unchanged writes stops instead of rotating forever", async () => {
  const kinds = ["kind.owner", "kind.child"];
  const catalog = operationCatalog(kinds);
  const principalOperations = catalog.principalOperations;
  const ops: Operations = {
    list: () => principalOperations.allowedOperations,
    describe: catalog.describe,
    invoke: (name) => {
      if (catalog.schemas.get(name) === "kind.owner")
        return Promise.resolve({ kind: "kind.owner", prefix: "kind.owner" });
      if (catalog.schemas.get(name) === "kind.child") {
        return Promise.resolve({
          kind: "kind.child",
          prefix: "kind.child",
          keyEdge: { target: "kind.owner", relationType: "owns", optional: false },
          dag: { root: false, dependencies: [{ targets: ["kind.owner"], requiredForFillOnly: false }] },
        });
      }
      if (catalog.upserts.has(name)) {
        return Promise.resolve({ outcome: "committed", value: { entity: { id: "same:1" }, unchanged: true } });
      }
      if (name === graphOperation.apply.name) return Promise.resolve({ outcome: "committed" });
      return Promise.resolve({ items: [], types: [] });
    },
  };
  let openedSessions = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: kinds,
    requiresAi: true,
    capabilities: ["ai", "graph.read"],
    run: (_input, ctx) =>
      ctx.runAgentSession!(async () => ({
        task: { instructions: "fill", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => {} },
        finish: () => ({
          producerId: "agent",
          commitSha: "sha1",
          handoff: "still partial",
          problems: [{ producerId: "agent", message: "Agent reported unresolved gaps" }],
          intents: [
            {
              intent: "entity" as const,
              ref: "r-owner",
              entityKind: "kind.owner",
              fields: { name: "owner-1" },
              validFrom: NOW(),
              evidence: {
                source: "src",
                path: "a.ts",
                lineStart: 1,
                lineEnd: 1,
                commitSha: "sha1",
                digest: "1".repeat(64),
                verifiedAt: NOW(),
              },
            },
          ],
        }),
      })),
  };
  const ai: Ai = {
    open: (req) => {
      openedSessions += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: () =>
          Promise.resolve({
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 10 },
          }),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.child"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(openedSessions, 1, "Unchanged partial batch must NOT rotate into a second session");
  assert.equal(rep.status, "failed");
});

function checkpointFixture(rows: Map<string, StoredCheckpoint>) {
  const queries: Query[] = [];
  const store = graphHandoffStore({
    apply: (_scope, _key, changes) => {
      for (const { value } of changes) {
        const row = storedCheckpoint.parse(value);
        assert.ok(!rows.has(row.id), `Duplicate support ID: ${row.id}`);
        rows.set(row.id, row);
      }
      return Promise.resolve({ outcome: "committed" });
    },
    read: (_scope, query) => {
      queries.push(query);
      const { ids, idPrefix, limit = 100, cursor } = query;
      const matching = [...rows.values()].filter(({ id }) => (ids ? ids.includes(id) : id.startsWith(idPrefix ?? "")));
      const offset = Number(cursor ?? 0);
      const items = matching.slice(offset, offset + Math.min(limit, 100));
      const next = offset + items.length;
      return Promise.resolve({ items, ...(next < matching.length && { cursor: String(next) }) });
    },
  });
  return { store, queries, makeState: () => ({ signal: new AbortController().signal }) };
}

void test("saveFrontierHandoff writes unique support IDs and loadFrontierHandoff reads latest with empty cache", async () => {
  const rows = new Map<string, StoredCheckpoint>();
  const { store, makeState } = checkpointFixture(rows);
  const scope = { graphId: "ws-1", subject: "u-1", revision: "1" };
  const h1: FillFrontierHandoff = {
    runId: "run-2",
    producerId: "agent",
    sessionNumber: 1,
    completedKinds: ["kind.a"],
    remainingKinds: ["kind.b", "kind.c"],
    frontierKinds: ["kind.b", "kind.c"],
    reason: "context_limit_80",
    notes: "first rotation",
    commitSha: "sha-1",
    updatedAt: NOW(),
    totalTokens: 40,
    turnsUsed: 5,
  };
  const h2: FillFrontierHandoff = {
    ...h1,
    sessionNumber: 2,
    completedKinds: ["kind.a", "kind.b"],
    remainingKinds: ["kind.c"],
    frontierKinds: ["kind.c"],
    notes: "second rotation",
    totalTokens: 75,
    turnsUsed: 9,
  };
  const writerCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  assert.equal(await saveFrontierHandoff(writerCtx, makeState(), scope, h1), true);
  assert.equal(await saveFrontierHandoff(writerCtx, makeState(), scope, h2), true);
  assert.equal(rows.size, 2, "Both handoffs must be stored as distinct support facts");

  const emptyReaderCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  const loaded = await loadFrontierHandoff(emptyReaderCtx, makeState(), scope, "run-2", "agent");
  assert.equal(loaded?.sessionNumber, 2, "Empty-cache reader must load the newest handoff from graph");
  assert.deepEqual(loaded?.remainingKinds, ["kind.c"]);
  assert.equal(loaded?.notes, "second rotation");
});

void test("boundary abort without reported usage keeps reservation charged and does not exceed token budget", async () => {
  const { ops, principalOperations } = makeOps({ "kind.owner": {} });
  let openedSessions = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner"],
    requiresAi: true,
    run: (_input, ctx) =>
      ctx.runAgentSession!(() =>
        Promise.resolve({
          task: { instructions: "fill", initialMessage: "go" },
          handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
          finish: () => ({ producerId: "agent", commitSha: "sha1", intents: [], completedKinds: [] }),
        }),
      ),
  };
  const ai: Ai = {
    open: (req) => {
      openedSessions += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: async (obs, sig) => {
          await obs.onEvent({
            runId: req.runId,
            sequence: 1,
            kind: "usage",
            timestamp: NOW(),
            contextWindow: { used: 81, size: 100 },
          });
          if (sig.aborted) throw new Error("aborted without usage");
          return {
            runId: req.runId,
            finalSequence: 1,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 80 },
          };
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.owner"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(openedSessions, 1, "Must NOT open a second session with a fresh budget when session 1 usage is unknown");
  assert.equal(rep.status, "failed");
});

void test("partial streaming usage on boundary abort keeps full reservation charged", async () => {
  const { ops, principalOperations } = makeOps({ "kind.owner": {} });
  let openedSessions = 0;
  const producer: FillProducer = {
    id: "agent",
    name: "agent",
    coverage: "gaps",
    produces: ["kind.owner"],
    requiresAi: true,
    run: (_input, ctx) =>
      ctx.runAgentSession!(() =>
        Promise.resolve({
          task: { instructions: "fill", initialMessage: "go" },
          handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
          finish: () => ({ producerId: "agent", commitSha: "sha1", intents: [], completedKinds: [] }),
        }),
      ),
  };
  const ai: Ai = {
    open: (req) => {
      openedSessions += 1;
      return Promise.resolve({
        runId: req.runId,
        signal: new AbortController().signal,
        run: async (obs, sig) => {
          await obs.onEvent({
            runId: req.runId,
            sequence: 1,
            kind: "usage",
            timestamp: NOW(),
            usage: { scope: "run", sequence: 1, source: "acp", mode: "cumulative", totalTokens: 30 },
            contextWindow: { used: 72, size: 100 },
          });
          await obs.onEvent({
            runId: req.runId,
            sequence: 2,
            kind: "usage",
            timestamp: NOW(),
            contextWindow: { used: 81, size: 100 },
          });
          if (sig.aborted) throw new Error("aborted after partial streaming usage");
          return {
            runId: req.runId,
            finalSequence: 2,
            outcome: "completed",
            usage: { status: "complete", totalTokens: 30 },
          };
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const svc = createFillService({
    ai,
    ops,
    producers: [producer],
    lifecycle: new AbortController().signal,
    readTools: [],
    now: NOW,
  });
  const rep = await svc.runWithPrincipal(
    {
      scope: { graphId: "ws-1", subject: "u-1", revision: "1" },
      source: { kind: "git-repo", path: "." },
      producers: ["agent"],
      kinds: ["kind.owner"],
      budget: { maxTokens: 100, maxTurns: 10 },
    },
    new AbortController().signal,
    makeRunPrincipal(principalOperations),
    ops.invoke.bind(ops),
  );
  assert.equal(openedSessions, 1, "Partial streaming usage must not release unconfirmed reservation");
  assert.equal(rep.status, "failed");
});

void test("loadFrontierHandoff passes explicit limit and follows cursor past 100 records", async () => {
  const rows = new Map<string, StoredCheckpoint>();
  const { store, makeState, queries } = checkpointFixture(rows);
  const scope = { graphId: "ws-1", subject: "u-1", revision: "1" };
  const writerCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  for (let sn = 1; sn <= 101; sn++) {
    const h: FillFrontierHandoff = {
      runId: "run-paginated",
      producerId: "agent",
      sessionNumber: sn,
      completedKinds: ["kind.a"],
      remainingKinds: [`kind.step-${String(sn)}`],
      frontierKinds: [`kind.step-${String(sn)}`],
      reason: "context_limit_80",
      notes: `rotation-${String(sn)}`,
      commitSha: "sha-1",
      updatedAt: NOW(),
      totalTokens: sn * 10,
      turnsUsed: sn,
    };
    assert.equal(await saveFrontierHandoff(writerCtx, makeState(), scope, h), true);
  }
  assert.equal(rows.size, 101);

  const emptyReaderCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  const loaded = await loadFrontierHandoff(emptyReaderCtx, makeState(), scope, "run-paginated", "agent");
  assert.ok(
    queries.filter(({ idPrefix }) => idPrefix).every(({ limit }) => typeof limit === "number" && limit >= 200),
    "graph.read must receive explicit limit >= 200",
  );
  assert.equal(loaded?.sessionNumber, 101, "Cursor pagination must reach record 101");
  assert.equal(loaded?.notes, "rotation-101");
});

void test("loadFrontierHandoff uses targeted idPrefix lookup without full-graph scan and finds s200 when s199 is missing", async () => {
  const rows = new Map<string, StoredCheckpoint>();
  for (let i = 0; i < 50; i++) {
    rows.set(`node:unrelated:${String(i)}`, { id: `node:unrelated:${String(i)}`, fact: { kind: "node" } });
  }
  const { store, makeState, queries } = checkpointFixture(rows);
  const scope = { graphId: "ws-1", subject: "u-1", revision: "1" };
  const writerCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  for (const sn of [1, 198, 200]) {
    const h: FillFrontierHandoff = {
      runId: "run-gap",
      producerId: "agent",
      sessionNumber: sn,
      completedKinds: ["kind.a"],
      remainingKinds: [`kind.step-${String(sn)}`],
      frontierKinds: [`kind.step-${String(sn)}`],
      reason: "context_limit_80",
      notes: `gap-${String(sn)}`,
      commitSha: "sha-1",
      updatedAt: NOW(),
      totalTokens: sn * 10,
      turnsUsed: sn,
    };
    assert.equal(await saveFrontierHandoff(writerCtx, makeState(), scope, h), true);
  }
  const emptyReaderCtx = { cache: new Map<string, FillFrontierHandoff>(), store };
  const loaded = await loadFrontierHandoff(emptyReaderCtx, makeState(), scope, "run-gap", "agent");
  assert.equal(
    queries.filter(({ ids, idPrefix }) => !ids && !idPrefix).length,
    0,
    "loadFrontierHandoff must never issue an unfiltered graph.read",
  );
  assert.equal(loaded?.sessionNumber, 200, "Targeted idPrefix lookup must find s200 despite missing s199");
  assert.equal(loaded?.notes, "gap-200");
});
