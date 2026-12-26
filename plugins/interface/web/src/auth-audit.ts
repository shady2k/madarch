import type { Auth, TokenRejection } from "@madarch/contract-auth";
import type { EventLogEntry } from "@madarch/contract-event-log";

export interface AuthAudit {
  readonly auth?: () => Auth | undefined;
  readonly log?: { append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void> };
  /** Current workspace used for anonymous rejection aggregates. */
  readonly workspace?: () => string | undefined;
  /** Test seam for the anonymous-request aggregation window. */
  readonly now?: () => number;
}

type RateBucket = { since: number; suppressed: number };
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new WeakMap<AuthAudit, Map<string, RateBucket>>();

function rateLimit(audit: AuthAudit, key: string, now: number): { allowed: boolean; count: number } {
  let buckets = rateBuckets.get(audit);
  if (!buckets) {
    buckets = new Map();
    rateBuckets.set(audit, buckets);
  }
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.since >= RATE_WINDOW_MS) {
    const count = (bucket?.suppressed ?? 0) + 1;
    if (buckets.size >= 256) buckets.clear();
    buckets.set(key, { since: now, suppressed: 0 });
    return { allowed: true, count };
  }
  bucket.suppressed += 1;
  return { allowed: false, count: 0 };
}

async function appendEntry(audit: AuthAudit, request: Request, entry: EventLogEntry): Promise<void> {
  try {
    await audit.log?.append([entry], request.signal);
  } catch {
    // Auditing must not replace the authorization response.
  }
}

function baseEntry(request: Request, workspaceId: string, summary: string, payload: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    workspaceId,
    topic: "auth.request.rejected",
    entityType: "auth.request",
    entityId: new URL(request.url).pathname,
    summary,
    payload,
    occurredAt: new Date().toISOString(),
  } satisfies EventLogEntry;
}

async function auditAnonymous(
  request: Request,
  path: string,
  audit: AuthAudit,
  reason: "anonymous" | "invalid",
): Promise<void> {
  const workspaceId = audit.workspace?.();
  if (!workspaceId) return;
  const now = audit.now?.() ?? Date.now();
  const { allowed, count } = rateLimit(audit, `${workspaceId}:${reason}:${path}`, now);
  if (!allowed) return;
  const entry = baseEntry(request, workspaceId, `unauthorized ${reason} request: ${path} (x${String(count)})`, {
    reason,
    source: path,
    count,
  });
  await appendEntry(audit, request, entry);
}

async function auditKnownRejection(
  request: Request,
  path: string,
  audit: AuthAudit,
  rejection: TokenRejection,
): Promise<void> {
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
  await appendEntry(audit, request, entry);
}

type RejectionLookup = { ok: true; rejection: TokenRejection | undefined } | { ok: false };

async function lookupRejection(audit: AuthAudit, credential: string, signal: AbortSignal): Promise<RejectionLookup> {
  const auth = audit.auth?.();
  if (!auth?.inspectRejected) return { ok: true, rejection: undefined };
  try {
    return { ok: true, rejection: await auth.inspectRejected(credential, "client", signal) };
  } catch {
    return { ok: false };
  }
}

export async function auditUnauthorized(
  request: Request,
  credential: string | undefined,
  audit: AuthAudit | undefined,
): Promise<void> {
  if (!audit?.log) return;
  const path = new URL(request.url).pathname;
  if (!credential) return auditAnonymous(request, path, audit, "anonymous");
  const found = await lookupRejection(audit, credential, request.signal);
  if (!found.ok) return;
  if (!found.rejection) return auditAnonymous(request, path, audit, "invalid");
  await auditKnownRejection(request, path, audit, found.rejection);
}
