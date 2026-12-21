import type { ScopedOperations } from "@madarch/contract-operations";
import type { PlatformEvent } from "@madarch/contract-queue";
import type { AutomationRule, AutomationRun } from "./types.ts";

type Status = AutomationRun["status"];
function statusOf(value: unknown, revoked: boolean): Status {
  const outcome = typeof value === "object" && value !== null && "outcome" in value ? value.outcome : undefined;
  if (outcome === "committed") return "completed";
  if (outcome === "unknown") return "unknown";
  if (revoked) return "revoked";
  if (outcome === "rolled_back") throw new Error("Automation operation rolled back");
  return "completed";
}

export async function executeRule(
  operations: ScopedOperations,
  rule: AutomationRule,
  event: PlatformEvent,
  signal: AbortSignal,
  attempt: number,
  remember: (run: AutomationRun) => void,
): Promise<void> {
  const { workspaceId, ruleId } = rule.authority;
  const record = (status: Status) => {
    remember({ workspaceId, ruleId, eventId: event.id, attempt, status });
  };
  const revocation = new AbortController();
  try {
    signal.throwIfAborted();
    if (rule.condition && !rule.condition(event)) {
      record("skipped");
      return;
    }
    const input = rule.input === undefined ? event.payload : rule.input;
    const result = await operations.invoke(rule.authority, rule.permissions, rule.operation, input, signal, () => {
      revocation.abort();
    });
    record(statusOf(result, revocation.signal.aborted));
  } catch (error) {
    if (revocation.signal.aborted) record("revoked");
    else if (error instanceof Error && error.message === "Operation not found") record("denied");
    else {
      record("failed");
      throw error;
    }
  }
}
