import type { EventLogEntry } from "../packages/contracts/event-log/src/index.ts";
import { expect, test } from "bun:test";
import type { Auth, AuthGrant } from "../packages/contracts/auth/src/index.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import { handleMcpRequest, type McpRoute } from "../plugins/interface/web/src/mcp-route.ts";

type McpService = NonNullable<ReturnType<McpRoute["services"]["mcp"]>>;

const META = "https://mcp.example/.well-known/oauth-protected-resource";
const baseGrant: AuthGrant = {
  grantId: "grant-1",
  principalId: "cli",
  workspaceId: "ws-a",
  name: "MCP test client",
  actions: ["read"],
  types: ["task"],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const request = (authorization = "Bearer client.good") =>
  new Request("https://mcp.example/mcp", { method: "POST", headers: { authorization } });
const url = new URL("https://mcp.example/mcp");
const auth = (grant: AuthGrant | undefined): Pick<Auth, "authenticate"> => ({
  authenticate: () => Promise.resolve(grant),
});
const baseOps: Operations = {
  list: () => [],
  describe: () => undefined,
  invoke: () => Promise.reject(new Error("unused")),
};
function setup() {
  const scoped: Operations = { ...baseOps };
  const state = {
    seen: undefined as Operations | undefined,
    captured: undefined as Parameters<NonNullable<Operations["forClient"]>>[0] | undefined,
  };
  const ops: Operations = {
    ...baseOps,
    forClient: (grant) => {
      state.captured = grant;
      return scoped;
    },
  };
  const mcp: McpService = {
    http: {
      handle: (_request, passed) => {
        state.seen = passed;
        return Promise.resolve(new Response("ok"));
      },
    },
  };
  return { ops, mcp, scoped, state };
}

test("builds a live client grant and passes scoped operations to MCP", async () => {
  const { ops, mcp, scoped, state } = setup();
  const route: McpRoute = {
    ops,
    services: { auth: () => auth(baseGrant), mcp: () => mcp },
    scope: () => ({ workspaceId: "ws-a", revision: "7" }),
    resource: "https://mcp.example/mcp",
    metadataUrl: META,
  };
  const res = await handleMcpRequest(request(), url, route);
  expect(res?.status).toBe(200);
  expect(await res?.text()).toBe("ok");
  expect(state.seen).toBe(scoped);
  expect(state.captured).toMatchObject({
    grantId: "grant-1",
    principalId: "cli",
    issuedBy: "cli",
    workspaceId: "ws-a",
    name: "MCP test client",
    revision: "7",
    actions: ["read"],
    types: ["task"],
  });
  expect((state.captured?.live as () => boolean)()).toBe(true);
});

test("uses scope.ownerId as principalId, agentId as grantId, and keeps grant.principalId as issuedBy", async () => {
  const { ops, mcp, scoped, state } = setup();
  const grant: AuthGrant = { ...baseGrant, principalId: "owner-uuid-123", agentId: "agent-stable-1" };
  const route: McpRoute = {
    ops,
    services: { auth: () => auth(grant), mcp: () => mcp },
    scope: () => ({ workspaceId: "ws-a", revision: "7", ownerId: "local" }),
    resource: "https://mcp.example/mcp",
    metadataUrl: META,
  };
  const res = await handleMcpRequest(request(), url, route);
  expect(res?.status).toBe(200);
  expect(state.seen).toBe(scoped);
  expect(state.captured).toMatchObject({
    grantId: "agent-stable-1",
    via: "mcp",
    principalId: "local",
    issuedBy: "owner-uuid-123",
    workspaceId: "ws-a",
    revision: "7",
    actions: ["read"],
    types: ["task"],
  });
});

test("expired grants and missing services fail closed before transport", async () => {
  let handled = 0;
  const mcp: McpService = {
    http: {
      handle: () => {
        handled += 1;
        return Promise.resolve(new Response("unexpected"));
      },
    },
  };
  const ops: Operations = {
    ...baseOps,
    forClient: () => {
      throw new Error("must not scope");
    },
  };
  const base: McpRoute = {
    ops,
    services: { auth: () => auth(baseGrant), mcp: () => mcp },
    scope: () => ({ workspaceId: "ws-a", revision: "1" }),
    resource: "https://mcp.example/mcp",
    metadataUrl: META,
  };
  const expired = { ...baseGrant, expiresAt: new Date(Date.now() - 1000).toISOString() };
  const cases: [Request, McpRoute | undefined, number][] = [
    [request(), { ...base, services: { auth: () => auth(expired), mcp: () => mcp } }, 401],
    [request(), { ...base, services: { auth: () => undefined, mcp: () => mcp } }, 401],
    [request(), { ...base, services: { auth: () => auth(baseGrant), mcp: () => undefined } }, 404],
    [request(), { ...base, scope: () => undefined }, 404],
    [request(), undefined, 404],
    [new Request("https://mcp.example/mcp"), undefined, 405],
  ];
  for (const [input, route, status] of cases) {
    const res = await handleMcpRequest(input, url, route);
    expect(res?.status).toBe(status);
    if (status === 401) expect(res?.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${META}"`);
    else if (status === 405) expect(res?.headers.get("allow")).toBe("POST");
  }
  expect(handled).toBe(0);
});

function rejectedTokenAuth(): Auth {
  const rejection = {
    reason: "revoked" as const,
    workspaceId: "ws-a",
    clientId: "client-2",
    clientName: "Laptop CLI",
    channel: "mcp" as const,
  };
  const unsupported = () => Promise.reject(new Error("Unexpected auth call"));
  return {
    authenticate: () => Promise.resolve(undefined as AuthGrant | undefined),
    inspectRejected: (credential: string) => Promise.resolve(credential === "client.revoked" ? rejection : undefined),
    createLoginCode: unsupported,
    openLocalSession: unsupported,
    login: unsupported,
    logout: unsupported,
    issueToken: unsupported,
    listTokens: unsupported,
    revokeToken: unsupported,
    createPairing: unsupported,
    approvePairing: unsupported,
    rejectPairing: unsupported,
    claimPairing: unsupported,
    registerOAuthClient: unsupported,
    getOAuthClient: unsupported,
    issueOAuthCode: unsupported,
    exchangeOAuthCode: unsupported,
    rotateOAuthToken: unsupported,
    revokeOAuthToken: unsupported,
  };
}

test("401 rejections audit known revoked tokens and rate-limit anonymous requests", async () => {
  const entries: EventLogEntry[] = [];
  const auditAuth = rejectedTokenAuth();
  const route: McpRoute = {
    ops: baseOps,
    services: { auth: () => auth(undefined), mcp: () => undefined },
    resource: "https://mcp.example/mcp",
    metadataUrl: META,
    audit: {
      auth: () => auditAuth,
      workspace: () => "ws-a",
      log: {
        append: (items) => {
          entries.push(...items);
          return Promise.resolve();
        },
      },
    },
  };
  const revoked = await handleMcpRequest(request("Bearer client.revoked"), url, route);
  expect(revoked?.status).toBe(401);
  expect(entries).toHaveLength(1);
  expect(entries[0]?.topic).toBe("auth.token.rejected");
  const anonymous = await handleMcpRequest(new Request("https://mcp.example/mcp", { method: "POST" }), url, route);
  expect(anonymous?.status).toBe(401);
  await handleMcpRequest(new Request("https://mcp.example/mcp", { method: "POST" }), url, route);
  expect(entries).toHaveLength(2);
  expect(entries[1]?.topic).toBe("auth.request.rejected");
});
