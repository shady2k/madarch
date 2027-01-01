import { graphOperation } from "@madarch/contract-graph/operations";
import type { FillPlanEvent } from "@madarch/contract-fill";
import { storageGrant } from "@madarch/plugin-postgres";
import { platformEvents, queue } from "@madarch/contract-queue";
import { eventLog, eventLogAppended } from "@madarch/contract-event-log";
import { createEvents } from "@madarch/plugin-events";
import {
  automationRuntime,
  automationStore,
  fillWorkflow,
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
import { progressiveReadToolSchemas } from "@madarch/plugin-graph-operations";
import { createPgBossQueue } from "@madarch/plugin-pg-boss";
import type { Host } from "./host.ts";
import {
  RUN_TTL_MS,
  createTranslationTrigger,
  translationEligibility,
  failureOutcome,
  statusOf,
  type FillSourceContract,
} from "./automation-trigger.ts";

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

const FILL_READS = [
  graphOperation.types.name,
  ...progressiveReadToolSchemas().map((tool) => tool.name),
  graphOperation.read.name,
];
const FILL_WRITES = [graphOperation.write.name];
export function buildRunAuthority(
  rule: AutomationRule,
  run: Parameters<NonNullable<Parameters<typeof createQueuedAutomation>[0]>>[1],
  entityPrefixes: readonly string[],
): RuleAuthority {
  const { workspaceId, principalId, ruleId } = rule;
  const { runId } = run;
  const isFill = rule.operation === fillWorkflow.operation;
  const writeOperations = [rule.operation, ...(isFill ? FILL_WRITES : [])];
  const runPrincipal = {
    runId,
    workspaceId,
    principalId,
    automationId: ruleId,
    expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
    allowedOperations: [...writeOperations, ...(isFill ? FILL_READS : [])],
    writeOperations,
    ...(isFill && { entityTypes: entityPrefixes }),
  };
  return {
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
}
function executeWith(
  entityPrefixes: readonly string[],
  fillSource?: FillSourceContract,
  fillProgress?: Map<string, (event: FillPlanEvent) => Promise<void>>,
): Parameters<typeof createQueuedAutomation>[0] {
  return async (rule, run, signal, report, scoped) => {
    const authority = buildRunAuthority(rule, run, entityPrefixes);
    await report({ at: new Date().toISOString(), kind: "progress", value: { phase: "executing" } });
    return invokeRule(
      scoped,
      authority,
      rule,
      AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]),
      report,
      fillSource,
      fillProgress,
    );
  };
}

async function recordUsage(
  fill: object | undefined,
  report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>,
) {
  const usage = fill && "usage" in fill ? fill.usage : undefined;
  if (usage) await report({ at: new Date().toISOString(), kind: "usage", value: usage });
}

function operationResult(raw: Awaited<ReturnType<ScopedOperations["invoke"]>>): object | undefined {
  return raw !== null && typeof raw === "object" ? raw : undefined;
}

function fillValue(result: object | undefined): object | undefined {
  if (!result || !("value" in result)) return undefined;
  const { value } = result;
  return value && typeof value === "object" ? value : undefined;
}

function fillCounts(fill: object | undefined) {
  if (!fill || !("nodesWritten" in fill) || !("edgesWritten" in fill)) return undefined;
  const { nodesWritten, edgesWritten } = fill;
  if (typeof nodesWritten !== "number" || typeof edgesWritten !== "number") return undefined;
  const problems = "problems" in fill ? fill.problems : undefined;
  return { records: nodesWritten + edgesWritten, errors: Array.isArray(problems) ? problems.length : 0 };
}

async function summarizeFill(
  status: ReturnType<typeof statusOf>,
  result: object | undefined,
  report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>,
) {
  const fill = fillValue(result);
  try {
    await recordUsage(fill, report);
  } catch {
    // Preserve the confirmed operation outcome when usage persistence fails.
  }
  const summary = fillCounts(fill);
  return summary ? { status, summary } : status;
}

export async function invokeRule(
  scoped: ScopedOperations,
  authority: RuleAuthority,
  rule: AutomationRule,
  signal: AbortSignal,
  report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>,
  fillSource?: FillSourceContract,
  fillProgress?: Map<string, (event: FillPlanEvent) => Promise<void>>,
) {
  const revoked = new AbortController();
  const isFill = rule.operation === fillWorkflow.operation;
  const tracking = isFill ? fillProgress : undefined;
  let result: object | undefined;
  if (tracking)
    tracking.set(authority.runId, (ev) => report({ at: new Date().toISOString(), kind: "progress", value: ev }));
  try {
    const raw = await scoped.invoke(authority, rule.permissions, rule.operation, rule.input, signal, () => {
      revoked.abort();
    });
    result = operationResult(raw);
  } catch (error) {
    tracking?.delete(authority.runId);
    return failureOutcome(error, revoked.signal.aborted, signal.aborted, {
      operation: rule.operation,
      input: rule.input,
      ...(fillSource ? { fillSource } : {}),
    });
  }
  tracking?.delete(authority.runId);
  const outcome = statusOf(result, revoked.signal.aborted, signal.aborted);
  return isFill ? await summarizeFill(outcome, result, report) : outcome;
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
function automationGrants(
  pgStorage: ReturnType<typeof createPostgresAutomationStorage>,
  worker: boolean,
  live: boolean,
) {
  return {
    grants: {
      events: {
        read: [queue, ...(live ? [eventLog] : [])],
        provide: [{ ...platformEvents, extensions: [eventLogAppended] }],
      },
      "automation-storage-postgres": {
        read: [storageGrant, ...(live ? [platformEvents] : [])],
        provide: pgStorage.manifest.provides,
      },
      "automation-operations": { read: [automationStore], provide: [automationOperations] },
      "pg-boss": { read: [storageGrant], provide: [queue] },
      "automation-runtime": {
        read: [automationStore, queue, ...(worker ? [scopedOperations] : [])],
        provide: [automationRuntime],
      },
      "automation-run-operations": { read: [operationRegistry, automationStore, automationRuntime], provide: [] },
    },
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
  fillSource?: FillSourceContract,
  live?: Parameters<typeof createEvents>[0],
  fillProgress?: Map<string, (event: FillPlanEvent) => Promise<void>>,
  translationLanguages?: Parameters<typeof createQueuedAutomation>[4],
) {
  if (!enabled) return { plugins: [], providers: [], grants: {}, opReads: [] };
  const pgStorage = createPostgresAutomationStorage(Boolean(live));
  const eventAvailable = eventCatalog
    ? (topic: string, workspaceId?: string) =>
        eventCatalog(workspaceId).some((item) => item.topic === topic && item.triggerable)
    : undefined;
  return {
    plugins: [
      pgStorage,
      ...(live ? [createEvents(live)] : []),
      createPgBossQueue(worker),
      createAutomationOperations(permissionsFor(host), workflows, eventCatalog),
      createQueuedAutomation(
        worker ? executeWith(fillPrefixes, fillSource, fillProgress) : undefined,
        worker ? createTranslationTrigger(host, fillPrefixes) : undefined,
        pluginEnabled ? (id) => pluginEnabled(id, "automation-runtime") : undefined,
        eventAvailable,
        translationLanguages,
        translationEligibility(host, fillPrefixes),
      ),
      createAutomationRunOperations(),
    ],
    providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
    grants: automationGrants(pgStorage, worker, Boolean(live)).grants,
    opReads: [automationOperations],
  };
}
