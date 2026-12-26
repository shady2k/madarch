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
    captured: undefined as Record<string, unknown> | undefined,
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
    workspaceId: "ws-a",
    name: "MCP test client",
    revision: "7",
    actions: ["read"],
    types: ["task"],
  });
  expect((state.captured?.live as () => boolean)()).toBe(true);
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
