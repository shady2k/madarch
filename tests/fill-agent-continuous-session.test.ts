import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai } from "../packages/contracts/ai/src/index.ts";
import type { FillFrontierHandoff, FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import {
  DEFAULT_CONTINUOUS_MAX_TURNS,
  DEFAULT_CONTINUOUS_TIMEOUT_MS,
  evaluateSessionRotation,
} from "../plugins/platform/fill/src/handoff.ts";
import { adaptSessionUpdate } from "../plugins/ai/acp/src/events.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

const NOW = () => "2026-12-28T00:00:00.000Z";

function makeOps(schemas: Record<string, { keyEdge?: { target: string; relationType: string; optional: boolean } }>) {
  const kinds = Object.keys(schemas);
  const upserted: Array<{ kind: string; id: string }> = [];
  const appliedFacts: Array<{ id: string; fact: unknown }> = [];
  const opsList = [
    "graph.schema",
    "graph.search",
    "graph.show",
    "graph.text",
    "graph.apply",
    "graph.read",
    ...kinds.flatMap((k) => [`${k}.schema`, `${k}.resolve`, `${k}.upsert`, `${k}.relation.link`]),
  ];
  const ops: Operations = {
    list: () => opsList,
    describe: (name) => {
      const k = kinds.find((kind) => name === `${kind}.upsert`);
      return k ? ({ name, entityKind: k } as ReturnType<Operations["describe"]>) : undefined;
    },
    invoke: (name, input) => {
      if (name.endsWith(".schema")) {
        const k = name.slice(0, -7);
        const sc = schemas[k] ?? {};
        const dag = sc.keyEdge
          ? { root: false, dependencies: [{ targets: [sc.keyEdge.target], requiredForFillOnly: false }] }
          : undefined;
        return Promise.resolve({ kind: k, prefix: k, ...sc, ...(dag ? { dag } : {}) });
      }
      if (name.endsWith(".upsert")) {
        const k = name.slice(0, -7);
        const id = `${k}:${String(upserted.length + 1)}`;
        upserted.push({ kind: k, id });
        return Promise.resolve({ outcome: "committed", value: { entity: { id }, unchanged: false } });
      }
      if (name.endsWith(".resolve")) {
        const k = name.slice(0, -8);
        const hit = upserted.find((u) => u.kind === k);
        return Promise.resolve(hit ? { entity: { id: hit.id } } : {});
      }
      if (name === "graph.apply") {
        const inp = input as { changes: Array<{ kind: string; value: { id: string; fact: unknown } }> };
        for (const ch of inp.changes) appliedFacts.push({ id: ch.value.id, fact: ch.value.fact });
        return Promise.resolve({ outcome: "committed" });
      }
      if (name === "graph.read") {
        return Promise.resolve({ items: appliedFacts.map((f) => ({ id: f.id, fact: f.fact })) });
      }
      return Promise.resolve({ items: [], types: [] });
    },
  };
  return { ops, upserted, appliedFacts, opsList };
}

const makeRunPrincipal = (opsList: readonly string[]) => ({
  runId: "run-alx-5606",
  workspaceId: "ws-1",
  principalId: "u-1",
  automationId: "auto-fill",
  expiresAt: "2099-01-01T00:00:00.000Z",
  allowedOperations: opsList,
  writeOperations: opsList.filter((o) => o.endsWith(".upsert") || o.endsWith(".relation.link") || o === "graph.apply"),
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
  const { ops, upserted, opsList } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{ frontier?: readonly string[] | undefined; handoff?: FillFrontierHandoff | undefined }> = [];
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
        frontier: req.context?.frontier as readonly string[] | undefined,
        handoff: req.context?.handoff as FillFrontierHandoff | undefined,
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
    makeRunPrincipal(opsList),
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
  const { ops, appliedFacts, opsList } = makeOps({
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
    makeRunPrincipal(opsList),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "completed");
  assert.equal(openCount, 1, "Must NOT rotate from fill budget when ACP contextWindow is 80/128000");
  assert.equal(appliedFacts.length, 0);
});

void test("session rotates at 80% context, saves handoff to graph, and resumes remaining kinds in session 2", async () => {
  const { ops, upserted, appliedFacts, opsList } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{ frontier?: readonly string[] | undefined; handoff?: FillFrontierHandoff | undefined }> = [];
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
        frontier: req.context?.frontier as readonly string[] | undefined,
        handoff: req.context?.handoff as FillFrontierHandoff | undefined,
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
    makeRunPrincipal(opsList),
    ops.invoke.bind(ops),
  );

  assert.equal(rep.status, "completed");
  assert.equal(opened.length, 2, "Must rotate into session 2 after 80% context");
  assert.equal(appliedFacts.length, 1, "Handoff must be persisted directly in the graph via graph.apply");
  const persisted = appliedFacts[0]?.fact as FillFrontierHandoff & { type?: string };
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
  const { ops, appliedFacts, opsList } = makeOps({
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
    makeRunPrincipal(opsList),
    ops.invoke.bind(ops),
  );
  assert.equal(rep.status, "completed");
  assert.equal(openCount, 1, "Must NOT rotate from fill budget when ACP contextWindow is 80/128000");
  assert.equal(appliedFacts.length, 0);
});

void test("full-wave batch at >=80% context still rotates, saves handoff, and resumes remaining kinds in session 2", async () => {
  const { ops, upserted, appliedFacts, opsList } = makeOps({
    "kind.owner": {},
    "kind.child": { keyEdge: { target: "kind.owner", relationType: "ownedBy", optional: false } },
    "kind.grandchild": { keyEdge: { target: "kind.child", relationType: "ownedBy", optional: false } },
  });
  const opened: Array<{
    frontier?: readonly string[] | undefined;
    handoff?: FillFrontierHandoff | undefined;
    upsertedBeforeOpen: string[];
  }> = [];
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
        // Always emit intents for every kind in the frontier (no batch.handoff, not partial).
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
              ? {
                  ownerRef: sessionIdx === 1 ? "r-1-1" : "r-2-0",
                  ownerKind: "kind.child",
                  ownerWhere: { name: "kind.child" },
                }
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
      opened.push({
        frontier: req.context?.frontier as readonly string[] | undefined,
        handoff: req.context?.handoff as FillFrontierHandoff | undefined,
        upsertedBeforeOpen: upserted.map((u) => u.kind),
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
    makeRunPrincipal(opsList),
    ops.invoke.bind(ops),
  );

  assert.equal(rep.status, "completed");
  assert.equal(opened.length, 2, "Must rotate into session 2 even when session 1 returned intents for all wave kinds");
  assert.deepEqual(opened[1]?.upsertedBeforeOpen, ["kind.owner"], "Only first node must be committed before rotating");
  assert.deepEqual(opened[1]?.frontier, ["kind.child", "kind.grandchild"]);
  assert.equal(opened[1]?.handoff?.reason, "context_limit_80");
  assert.equal(appliedFacts.length, 1, "Handoff must be persisted directly in the graph via graph.apply");
  const persisted = appliedFacts[0]?.fact as FillFrontierHandoff & { type?: string };
  assert.equal(persisted.type, "fill.handoff");
  assert.equal(persisted.reason, "context_limit_80");
  assert.deepEqual(persisted.completedKinds, ["kind.owner"]);
  assert.deepEqual(persisted.remainingKinds, ["kind.child", "kind.grandchild"]);
  assert.deepEqual(
    upserted.map((u) => u.kind),
    ["kind.owner", "kind.child", "kind.grandchild"],
  );
});
