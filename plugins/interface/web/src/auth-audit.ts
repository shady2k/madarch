import type { Auth, TokenRejection } from "@madarch/contract-auth";
import type { EventLogEntry } from "@madarch/contract-event-log";

export interface AuthAudit {
  readonly auth?: () => Auth | undefined;
  readonly log?: { append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void> };
}

export async function auditUnauthorized(
  request: Request,
  credential: string | undefined,
  audit: AuthAudit | undefined,
): Promise<void> {
  if (!credential || !audit?.log) return;
  const auth = audit.auth?.();
  if (!auth?.inspectRejected) return;
  let rejection: TokenRejection | undefined;
  try {
    rejection = await auth.inspectRejected(credential, "client", request.signal);
  } catch {
    return;
  }
  if (!rejection) return;
  const path = new URL(request.url).pathname;
  const entry: EventLogEntry = {
    id: crypto.randomUUID(),
    workspaceId: rejection.workspaceId,
    topic: "auth.token.rejected",
    entityType: "auth.client",
    entityId: rejection.clientId,
    summary: `${rejection.channel} token ${rejection.reason}: ${rejection.clientName} (${path})`,
    payload: {
      clientId: rejection.clientId,
      clientName: rejection.clientName,
      reason: rejection.reason,
      channel: rejection.channel,
      source: path,
      ...(rejection.expiresAt ? { expiresAt: rejection.expiresAt } : {}),
    },
    occurredAt: new Date().toISOString(),
  };
  try {
    await audit.log.append([entry], request.signal);
  } catch {
    // Auditing must not replace the authorization response.
  }
}
