import { graphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import type { Auth, TokenRejection } from "../packages/contracts/auth/src/index.ts";
import { requestRejected, tokenRejected } from "../packages/contracts/auth/src/index.ts";
import { eventLogAppended } from "../packages/contracts/event-log/src/index.ts";
import type { EventLogEntry } from "../packages/contracts/event-log/src/index.ts";
import { auditUnauthorized, type AuthAudit } from "../plugins/interface/web/src/auth-audit.ts";

const rejection: TokenRejection = {
  reason: "revoked",
  workspaceId: "ws-1",
  clientId: "client-7",
  clientName: "Laptop CLI",
  channel: "cli",
  expiresAt: "2027-01-01T00:00:00.000Z",
};

function request(path: string, credential?: string, method = "GET"): Request {
  return new Request(`https://madarch.example${path}`, {
    method,
    ...(credential ? { headers: { authorization: `Bearer ${credential}` } } : {}),
  });
}

function fakeAudit(onReject: Auth["inspectRejected"], failAppend = false, now?: () => number) {
  const entries: EventLogEntry[] = [];
  const audit: AuthAudit = {
    auth: () => ({ inspectRejected: onReject }) as Auth,
    workspace: () => "ws-1",
    ...(now ? { now } : {}),
    log: {
      append: (items) => {
        if (failAppend) return Promise.reject(new Error("storage down"));
        entries.push(...items);
        return Promise.resolve();
      },
    },
  };
  return { audit, entries };
}

test("known rejected token appends auth.token.rejected without the credential", async () => {
  const seen: string[] = [];
  const { audit, entries } = fakeAudit((credential) => {
    seen.push(credential);
    return Promise.resolve(rejection);
  });
  const token = "client.secret-token-value";
  await auditUnauthorized(request("/api/operations", token), token, audit);
  assert.deepEqual(seen, [token]);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.ok(entry);
  assert.equal(entry.topic, "auth.token.rejected");
  assert.equal(entry.workspaceId, "ws-1");
  assert.equal(entry.entityType, "auth.client");
  assert.equal(entry.entityId, "client-7");
  const payload = graphRow.parse(entry.payload);
  assert.equal(payload.clientId, "client-7");
  assert.equal(payload.clientName, "Laptop CLI");
  assert.equal(payload.reason, "revoked");
  assert.equal(payload.channel, "cli");
  assert.equal(payload.source, "/api/operations");
  assert.equal(payload.expiresAt, rejection.expiresAt);
  assert.doesNotMatch(JSON.stringify(entry), /secret-token-value/);
});

test("anonymous, garbage, expired and failing lookups are audited without leaking or breaking the response", async () => {
  const cases: Array<[Request, string | undefined, Auth["inspectRejected"]]> = [
    [request("/api/operations"), undefined, () => Promise.resolve(rejection)],
    [request("/api/operations", "garbage"), "garbage", () => Promise.resolve(undefined)],
    [
      request("/mcp", "client.expired"),
      "client.expired",
      () => Promise.resolve({ ...rejection, reason: "expired", channel: "mcp" }),
    ],
    [request("/mcp", "client.boom"), "client.boom", () => Promise.reject(new Error("lookup failed"))],
  ];
  const counts: number[] = [];
  for (const [req, credential, inspect] of cases) {
    const { audit, entries } = fakeAudit(inspect);
    await auditUnauthorized(req, credential, audit);
    counts.push(entries.length);
  }
  assert.deepEqual(counts, [1, 1, 1, 0]);
  const { audit: anonymous, entries: unknownEntries } = fakeAudit(() => Promise.resolve(undefined));
  await auditUnauthorized(request("/api/operations", "garbage"), "garbage", anonymous);
  assert.equal(unknownEntries[0]?.topic, requestRejected.id);
  assert.equal(unknownEntries[0].workspaceId, "ws-1");
  assert.doesNotMatch(JSON.stringify(unknownEntries), /garbage/);
  const { audit } = fakeAudit(() => Promise.resolve(rejection), true);
  await auditUnauthorized(request("/api/operations", "client.boom"), "client.boom", audit);
  await auditUnauthorized(request("/api/operations"), undefined, undefined);
});

test("repeated anonymous 401 requests are rate-limited per source and aggregated", async () => {
  let now = 1_000_000;
  const { audit, entries } = fakeAudit(
    () => Promise.resolve(undefined),
    false,
    () => now,
  );
  for (let i = 0; i < 5; i += 1) await auditUnauthorized(request("/api/operations"), undefined, audit);
  assert.equal(entries.length, 1);
  assert.equal(graphRow.parse(entries[0]?.payload).count, 1);
  await auditUnauthorized(request("/api/tokens"), undefined, audit);
  assert.equal(entries.length, 2);
  now += 60_001;
  await auditUnauthorized(request("/api/operations"), undefined, audit);
  assert.equal(entries.length, 3);
  assert.equal(graphRow.parse(entries[2]?.payload).count, 5);
});

test("rejected token and event log append contracts declare English and Russian locales", () => {
  for (const event of [tokenRejected, requestRejected, eventLogAppended]) {
    assert.equal(event.triggerable, false);
    for (const language of ["en", "ru"] as const) {
      assert.ok(event.locales[language].title.length > 0);
      assert.ok(event.locales[language].description.length > 0);
    }
  }
});

test("auth.request.rejected records audit block and HTTP request metadata", async () => {
  const { audit, entries } = fakeAudit(() => Promise.resolve(undefined));
  const trustedAudit: AuthAudit = { ...audit, trustedProxy: true };
  const anonReq = new Request("https://madarch.example/api/operations/invoke?name=graph.apply", {
    method: "POST",
    headers: {
      "x-forwarded-for": "203.0.113.10, 10.0.0.1",
      "user-agent": "madarch-cli/1.0",
    },
  });
  // Direct connection ignores spoofed proxy headers and uses socket remoteAddress.
  await auditUnauthorized(anonReq, undefined, audit, "192.0.2.5");
  const anon = entries[0];
  assert.ok(anon);
  assert.equal(anon.topic, requestRejected.id);
  assert.deepEqual(anon.audit, {
    actor: { kind: "system", id: "anonymous-http", name: "Анонимный HTTP-запрос" },
    via: "web",
    effectivePrincipal: { id: "anonymous-http", revision: "0", scope: { permissions: [] } },
  });
  assert.deepEqual(graphRow.parse(anon.payload), {
    reason: "anonymous",
    source: "POST /api/operations/invoke?name=graph.apply",
    method: "POST",
    path: "/api/operations/invoke",
    operation: "graph.apply",
    ip: "192.0.2.5",
    userAgent: "madarch-cli/1.0",
    count: 1,
  });

  // Trusted proxy honors forwarding headers and sanitizes NUL bytes in ?name=.
  const mcpReq = new Request("https://madarch.example/mcp?name=foo%00bar", {
    method: "POST",
    headers: {
      authorization: "Bearer unknown-secret-token",
      "x-real-ip": "198.51.100.42",
      "user-agent": "mcp-client/2.1",
    },
  });
  await auditUnauthorized(mcpReq, "unknown-secret-token", trustedAudit, "10.0.0.1");
  const unknown = entries[1];
  assert.ok(unknown);
  assert.deepEqual(unknown.audit, {
    actor: { kind: "system", id: "unknown-token", name: "Неизвестный токен" },
    via: "mcp",
    effectivePrincipal: { id: "unknown-token", revision: "0", scope: { permissions: [] } },
  });
  assert.deepEqual(graphRow.parse(unknown.payload), {
    reason: "invalid",
    source: "POST /mcp?name=foo\\u0000bar",
    method: "POST",
    path: "/mcp",
    operation: "foo\\u0000bar",
    ip: "198.51.100.42",
    userAgent: "mcp-client/2.1",
    count: 1,
  });
  assert.ok(!JSON.stringify(unknown).includes("\0"));
  assert.doesNotMatch(JSON.stringify(unknown), /unknown-secret-token/);
});
