import type { Audit, Via } from "@madarch/contract-audit";
import type { Auth, TokenRejection } from "@madarch/contract-auth";
import type { EventLogEntry } from "@madarch/contract-event-log";

export interface AuthAudit {
  readonly auth?: () => Auth | undefined;
  readonly log?: { append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void> };
  /** Current workspace used for anonymous rejection aggregates. */
  readonly workspace?: () => string | undefined;
  /** Trust proxy forwarding headers (x-forwarded-for / x-real-ip) when running behind a trusted reverse proxy. */
  readonly trustedProxy?: boolean;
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

function rejectedAudit(path: string, reason: "anonymous" | "invalid"): Audit {
  const actorId = reason === "anonymous" ? "anonymous-http" : "unknown-token";
  const actorName = reason === "anonymous" ? "Анонимный HTTP-запрос" : "Неизвестный токен";
  const via: Via = path === "/mcp" ? "mcp" : "web";
  return {
    actor: { kind: "system", id: actorId, name: actorName },
    via,
    effectivePrincipal: { id: actorId, revision: "0", scope: { permissions: [] } },
  };
}

function sanitizeText(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replaceAll("\0", "\\u0000").trim();
  return cleaned || undefined;
}

function resolveClientIp(request: Request, audit: AuthAudit, remoteAddress?: string): string | undefined {
  if (audit.trustedProxy) {
    const forwarded = sanitizeText(request.headers.get("x-forwarded-for")?.split(",")[0]);
    if (forwarded) return forwarded;
    const realIp = sanitizeText(request.headers.get("x-real-ip"));
    if (realIp) return realIp;
  }
  return sanitizeText(remoteAddress);
}

function requestDetails(
  request: Request,
  url: URL,
  audit: AuthAudit,
  remoteAddress?: string,
): Readonly<Record<string, string>> {
  const path = sanitizeText(url.pathname) ?? "/";
  const operation = sanitizeText(url.searchParams.get("name"));
  const ip = resolveClientIp(request, audit, remoteAddress);
  const userAgent = sanitizeText(request.headers.get("user-agent"));
  return {
    method: request.method,
    path,
    ...(operation ? { operation } : {}),
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

function baseEntry(
  url: URL,
  workspaceId: string,
  reason: "anonymous" | "invalid",
  payload: Readonly<Record<string, string | number>>,
) {
  const path = sanitizeText(url.pathname) ?? "/";
  return {
    id: crypto.randomUUID(),
    workspaceId,
    topic: "auth.request.rejected",
    entityType: "auth.request",
    entityId: path,
    audit: rejectedAudit(path, reason),
    payload,
    occurredAt: new Date().toISOString(),
  } satisfies EventLogEntry;
}

async function auditAnonymous(
  request: Request,
  url: URL,
  audit: AuthAudit,
  reason: "anonymous" | "invalid",
  remoteAddress?: string,
): Promise<void> {
  const workspaceId = audit.workspace?.();
  if (!workspaceId) return;
  const path = sanitizeText(url.pathname) ?? "/";
  const now = audit.now?.() ?? Date.now();
  const { allowed, count } = rateLimit(audit, `${workspaceId}:${reason}:${path}`, now);
  if (!allowed) return;
  const details = requestDetails(request, url, audit, remoteAddress);
  const source =
    typeof details.operation === "string"
      ? `${request.method} ${path}?name=${details.operation}`
      : `${request.method} ${path}`;
  const entry = baseEntry(url, workspaceId, reason, { reason, source, ...details, count });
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
  remoteAddress?: string,
): Promise<void> {
  if (!audit?.log) return;
  const url = new URL(request.url);
  if (!credential) return auditAnonymous(request, url, audit, "anonymous", remoteAddress);
  const found = await lookupRejection(audit, credential, request.signal);
  if (!found.ok) return;
  if (!found.rejection) return auditAnonymous(request, url, audit, "invalid", remoteAddress);
  await auditKnownRejection(request, sanitizeText(url.pathname) ?? "/", audit, found.rejection);
}
