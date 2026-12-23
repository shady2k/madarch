import {
  automationRuntime,
  automationStore,
  type AutomationRule,
  type AutomationProgress,
} from "@madarch/contract-automation";
import {
  createAutomationOperations,
  createAutomationRunOperations,
  automationOperations,
} from "@madarch/plugin-automation-operations";
import { createQueuedAutomation } from "@madarch/plugin-automation-runtime";
import { createPostgresAutomationStorage } from "@madarch/plugin-automation-storage";
import { createPgBossQueue } from "@madarch/plugin-pg-boss";
import type { Host } from "./host.ts";

import { scopedOperations, type RuleAuthority, type ScopedOperations } from "@madarch/contract-operations";

// The host has one active access record. Never synthesize access for a queued job's workspace.
export function resolveAutomationHost(host: Host, authority: RuleAuthority): Host | undefined {
  const access = host.current();
  if (access.workspaceId === authority.workspaceId && access.principal.id === authority.principalId) return host;
  return undefined;
}

const RUN_TTL_MS = 60 * 60 * 1000;
const FILL_READS = ["graph.schema", "graph.search", "graph.show", "graph.text"];
function executeWith(entityPrefixes: readonly string[]): Parameters<typeof createQueuedAutomation>[0] {
  const fillReads = [...FILL_READS, ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.resolve`])];
  const fillWrites = entityPrefixes.flatMap((prefix) => [`${prefix}.upsert`, `${prefix}.relation.link`]);
  return async (rule, run, signal, report, scoped) => {
    const { workspaceId, principalId, ruleId } = rule;
    const { runId } = run;
    const isFill = rule.operation === "fill.run";
    const isTranslation = rule.operation === "translation.run";
    const translationReads = [
      "workspace.translation-settings",
      ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.translation.read`]),
    ];
    const translationWrites = entityPrefixes.map((prefix) => `${prefix}.translation.write`);
    const writeOperations = [
      rule.operation,
      ...(isFill ? fillWrites : []),
      ...(isTranslation ? translationWrites : []),
    ];
    const runPrincipal = {
      runId,
      workspaceId,
      principalId,
      automationId: ruleId,
      expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
      allowedOperations: [
        ...writeOperations,
        ...(isFill ? fillReads : []),
        ...(isTranslation ? translationReads : []),
      ],
      writeOperations,
    };
    const authority = { runId, workspaceId, principalId, ruleId, runPrincipal };
    await report({ at: new Date().toISOString(), kind: "progress", value: { phase: "executing" } });
    return invokeRule(scoped, authority, rule, AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]), report);
  };
}

function committedStatus(value?: { status?: unknown }) {
  const status = value?.status;
  return status === "failed" || status === "partial" || status === "cancelled" || status === "skipped"
    ? status
    : "completed";
}

const stopStatus = (revoked: boolean, aborted: boolean) => (revoked ? "revoked" : aborted ? "cancelled" : undefined);
function statusOf(result: unknown, revoked: boolean, aborted: boolean) {
  const stopped = stopStatus(revoked, aborted);
  const receipt = result as { outcome?: unknown; value?: { status?: unknown } } | null | undefined;
  if (receipt?.outcome === "unknown") return "unknown";
  if (stopped) return stopped;
  if (receipt?.outcome === "committed") return committedStatus(receipt.value);
  return receipt?.outcome === "rolled_back" ? "failed" : "completed";
}

async function recordUsage(result: unknown, report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>) {
  const usage = (result as { value?: { usage?: unknown } } | null)?.value?.usage;
  if (usage) await report({ at: new Date().toISOString(), kind: "usage", value: usage });
}

async function invokeRule(
  scoped: ScopedOperations,
  authority: RuleAuthority,
  rule: AutomationRule,
  signal: AbortSignal,
  report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>,
) {
  const revoked = new AbortController();
  try {
    const result = await scoped.invoke(authority, rule.permissions, rule.operation, rule.input, signal, () => {
      revoked.abort();
    });
    if (rule.operation === "fill.run") await recordUsage(result, report);
    return statusOf(result, revoked.signal.aborted, signal.aborted);
  } catch (error) {
    if (revoked.signal.aborted) return "revoked";
    if (signal.aborted) return "cancelled";
    return error instanceof Error && error.message === "Operation not found" ? "denied" : "unknown";
  }
}

type TranslationExecution = Parameters<typeof createQueuedAutomation>[1];
function translateWith(host: Host, entityPrefixes: readonly string[]): TranslationExecution {
  const translationReads = [
    "workspace.translation-settings",
    ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.translation.read`]),
  ];
  const translationWrites = entityPrefixes.map((prefix) => `${prefix}.translation.write`);
  const allowedOperations = ["translation.run", ...translationWrites, ...translationReads];
  return async (event, signal, scoped) => {
    const access = host.current();
    if (!access.workspaceId || access.workspaceId !== event.workspaceId || !access.principal.id) return "skipped";
    const ruleId = "translation";
    const runId = `translation:${event.id}`;
    const runPrincipal = {
      runId,
      workspaceId: access.workspaceId,
      principalId: access.principal.id,
      automationId: ruleId,
      expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
      allowedOperations,
      writeOperations: ["translation.run", ...translationWrites],
    };
    const authority = {
      runId,
      workspaceId: access.workspaceId,
      principalId: access.principal.id,
      ruleId,
      runPrincipal,
    };
    const revoked = new AbortController();
    const combined = AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]);
    try {
      const result = await scoped.invoke(
        authority,
        access.permissions,
        "translation.run",
        event.payload,
        combined,
        () => revoked.abort(),
      );
      return statusOf(result, revoked.signal.aborted, signal.aborted);
    } catch (error) {
      if (revoked.signal.aborted) return "revoked";
      if (signal.aborted) return "cancelled";
      return error instanceof Error && error.message === "Operation not found" ? "denied" : "unknown";
    }
  };
}

export function automationWiring(host: Host, enabled: boolean, worker: boolean, fillPrefixes: readonly string[]) {
  if (!enabled) return { plugins: [], providers: [], grants: {}, opReads: [] as string[] };
  return {
    plugins: [
      createPostgresAutomationStorage(),
      createPgBossQueue(worker),
      createAutomationOperations((context) => {
        const access = host.current();
        if (
          access.principal.id !== context.principal.id ||
          access.workspaceId !== context.workspaceId ||
          access.revision !== context.revision
        )
          throw new Error("Automation authority changed");
        return access.permissions;
      }),
      createQueuedAutomation(
        worker ? executeWith(fillPrefixes) : undefined,
        worker ? translateWith(host, fillPrefixes) : undefined,
      ),
      createAutomationRunOperations(),
    ],
    providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
    grants: {
      "automation-storage-postgres": { read: ["storage"], provide: [automationStore.name] },
      "automation-operations": { read: [automationStore.name], provide: [automationOperations.name] },
      "pg-boss": { read: ["storage"], provide: ["queue"] },
      "automation-runtime": {
        read: [automationStore.name, "queue", ...(worker ? [scopedOperations.name] : [])],
        provide: [automationRuntime.name],
      },
      "automation-run-operations": {
        read: ["operations.registry", automationStore.name, automationRuntime.name],
        provide: [],
      },
    },
    opReads: [automationOperations.name],
  };
}
