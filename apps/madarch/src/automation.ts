import { storageGrant } from "@madarch/plugin-postgres";
import { queue } from "@madarch/contract-queue";
import type { ServiceToken } from "@madarch/plugin-api";
import {
  automationRuntime,
  automationStore,
  type AutomationRule,
  type AutomationWorkflow,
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
import { RUN_TTL_MS, createTranslationTrigger, failureStatus, statusOf } from "./automation-trigger.ts";

import {
  scopedOperations,
  type RuleAuthority,
  type ScopedOperations,
  operationRegistry,
} from "@madarch/contract-operations";

// The host has one active access record. Never synthesize access for a queued job's workspace.
export function resolveAutomationHost(host: Host, authority: RuleAuthority): Host | undefined {
  const access = host.current();
  if (access.workspaceId === authority.workspaceId && access.principal.id === authority.principalId) return host;
  return undefined;
}

const FILL_READS = ["graph.schema", "graph.search", "graph.show", "graph.text"];
function executeWith(entityPrefixes: readonly string[]): Parameters<typeof createQueuedAutomation>[0] {
  const fillReads = [...FILL_READS, ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.resolve`])];
  const fillWrites = entityPrefixes.flatMap((prefix) => [
    `${prefix}.upsert`,
    `${prefix}.upsert-batch`,
    `${prefix}.relation.link`,
    `${prefix}.relation.link-batch`,
  ]);
  return async (rule, run, signal, report, scoped) => {
    const { workspaceId, principalId, ruleId } = rule;
    const { runId } = run;
    const isFill = rule.operation === "fill.run";
    const writeOperations = [rule.operation, ...(isFill ? fillWrites : [])];
    const runPrincipal = {
      runId,
      workspaceId,
      principalId,
      automationId: ruleId,
      expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
      allowedOperations: [...writeOperations, ...(isFill ? fillReads : [])],
      writeOperations,
    };
    const authority = {
      runId,
      workspaceId,
      principalId,
      ruleId,
      runPrincipal,
      ...(run.audit && {
        audit: {
          actor: run.audit.actor,
          via: run.audit.via,
          ...(run.audit.causedBy && { causedBy: run.audit.causedBy }),
        },
      }),
    };
    await report({ at: new Date().toISOString(), kind: "progress", value: { phase: "executing" } });
    return invokeRule(scoped, authority, rule, AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]), report);
  };
}

async function recordUsage(result: unknown, report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>) {
  const usage = (result as { value?: { usage?: unknown } } | null)?.value?.usage;
  if (usage) await report({ at: new Date().toISOString(), kind: "usage", value: usage });
}

function summarizeFill(status: ReturnType<typeof statusOf>, result: unknown) {
  const fill = (
    result as { value?: { nodesWritten?: number; edgesWritten?: number; problems?: readonly unknown[] } } | null
  )?.value;
  return typeof fill?.nodesWritten === "number" && typeof fill.edgesWritten === "number"
    ? { status, summary: { records: fill.nodesWritten + fill.edgesWritten, errors: fill.problems?.length ?? 0 } }
    : status;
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
    const status = statusOf(result, revoked.signal.aborted, signal.aborted);
    return rule.operation === "fill.run" ? summarizeFill(status, result) : status;
  } catch (error) {
    const status = failureStatus(error, revoked.signal.aborted, signal.aborted);
    if (status !== "unknown") return status;
    throw error;
  }
}
function permissionsFor(host: Host): Parameters<typeof createAutomationOperations>[0] {
  return (context) => {
    const access = host.current();
    if (
      access.principal.id !== context.principal.id ||
      access.workspaceId !== context.workspaceId ||
      access.revision !== context.revision
    )
      throw new Error("Automation authority changed");
    return access.permissions;
  };
}
function automationGrants(pgStorage: ReturnType<typeof createPostgresAutomationStorage>, worker: boolean) {
  return {
    "automation-storage-postgres": { read: [storageGrant], provide: pgStorage.manifest.provides },
    "automation-operations": { read: [automationStore], provide: [automationOperations] },
    "pg-boss": { read: [storageGrant], provide: [queue] },
    "automation-runtime": {
      read: [automationStore, queue, ...(worker ? [scopedOperations] : [])],
      provide: [automationRuntime],
    },
    "automation-run-operations": { read: [operationRegistry, automationStore, automationRuntime], provide: [] },
  };
}
export function automationWiring(
  host: Host,
  enabled: boolean,
  worker: boolean,
  fillPrefixes: readonly string[],
  workflows: (workspace: string) => readonly AutomationWorkflow[] = () => [],
  pluginEnabled?: (workspace: string, id: string) => boolean,
  eventCatalog?: (workspaceId?: string) => readonly { readonly topic: string; readonly triggerable: boolean }[],
) {
  if (!enabled) return { plugins: [], providers: [], grants: {}, opReads: [] as ServiceToken<unknown>[] };
  const pgStorage = createPostgresAutomationStorage();
  const eventAvailable = eventCatalog
    ? (topic: string, workspaceId?: string) =>
        eventCatalog(workspaceId).some((item) => item.topic === topic && item.triggerable)
    : undefined;
  return {
    plugins: [
      pgStorage,
      createPgBossQueue(worker),
      createAutomationOperations(permissionsFor(host), workflows, eventCatalog),
      createQueuedAutomation(
        worker ? executeWith(fillPrefixes) : undefined,
        worker ? createTranslationTrigger(host, fillPrefixes) : undefined,
        pluginEnabled ? (id) => pluginEnabled(id, "automation-runtime") : undefined,
        eventAvailable,
      ),
      createAutomationRunOperations(),
    ],
    providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
    grants: automationGrants(pgStorage, worker),
    opReads: [automationOperations],
  };
}
