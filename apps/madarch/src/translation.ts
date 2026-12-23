import { aiFor } from "@madarch/contract-ai";
import { operations as operationsToken } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { createQueuedAutomation } from "@madarch/plugin-automation-runtime";
import { createTranslation, translation } from "@madarch/plugin-translation";
import { failureStatus, statusOf } from "./automation.ts";
import type { Host } from "./host.ts";

const TRANSLATION_AI = aiFor("translation");

export function withTranslation(wiring: {
  readonly plugins: readonly Plugin[];
  readonly grants: { readonly telemetry?: { readonly observeLogs: true } };
}) {
  return {
    plugins: [...wiring.plugins, createTranslation({ aiConsumerId: "translation", operations: operationsToken })],
    grants: {
      ...wiring.grants,
      translation: { read: [TRANSLATION_AI.name, operationsToken.name] as const, provide: [translation.name] },
    },
  };
}

const RUN_TTL_MS = 60 * 60 * 1000;
type TranslateFn = NonNullable<Parameters<typeof createQueuedAutomation>[1]>;
type TranslateEvent = Parameters<TranslateFn>[0];
function triggerAccess(host: Host, event: TranslateEvent) {
  const access = host.current();
  if (!access.workspaceId || access.workspaceId !== event.workspaceId || !access.principal.id) return undefined;
  return { workspaceId: access.workspaceId, principalId: access.principal.id, permissions: access.permissions };
}
function translationAuthority(
  workspaceId: string,
  principalId: string,
  eventId: string,
  allowed: string[],
  writes: string[],
) {
  const runId = `translation:${eventId}`;
  return {
    ruleId: "translation",
    workspaceId,
    principalId,
    runId,
    runPrincipal: {
      runId,
      workspaceId,
      principalId,
      automationId: "translation",
      expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
      allowedOperations: allowed,
      writeOperations: ["translation.run", ...writes],
    },
  };
}
export function createTranslationTrigger(host: Host, entityPrefixes: readonly string[]): TranslateFn {
  const reads = [
    "workspace.translation-settings",
    ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.translation.read`]),
  ];
  const writes = entityPrefixes.map((prefix) => `${prefix}.translation.write`);
  const allowed = ["translation.run", ...writes, ...reads];
  return async (event, signal, scoped) => {
    const access = triggerAccess(host, event);
    if (!access) return "skipped";
    const revoked = new AbortController();
    const authority = translationAuthority(access.workspaceId, access.principalId, event.id, allowed, writes);
    const combined = AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]);
    try {
      const result = await scoped.invoke(
        authority,
        access.permissions,
        "translation.run",
        event.payload,
        combined,
        () => {
          revoked.abort();
        },
      );
      return statusOf(result, revoked.signal.aborted, signal.aborted);
    } catch (error) {
      return failureStatus(error, revoked.signal.aborted, signal.aborted);
    }
  };
}
