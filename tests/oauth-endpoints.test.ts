import { graphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createOAuthFixture } from "./oauth-fixture.ts";

const VERIFIER = "v".repeat(48);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "https://ob.example/cb";
const RESOURCE = "https://m.example/mcp";
const fixture = createOAuthFixture();
let origin = "";
let clientId = "";
beforeAll(async () => {
  origin = await fixture.start();
});
afterAll(() => fixture.stop());
const urlFor = (path: string) => `${origin}${path}`;
const jsonGet = (path: string, headers: Record<string, string> = {}) =>
  fetch(urlFor(path), { headers: { accept: "application/json", ...headers } });
const jsonPost = (path: string, body: GraphValue, headers: Record<string, string> = {}) =>
  fetch(urlFor(path), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
const authorizeQuery = (overrides: Record<string, string> = {}) => {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    state: "state-1",
    scope: "read create task adr",
    ...overrides,
  });
  return q.toString();
};
async function registerClient(): Promise<string> {
  const res = await jsonPost("/oauth/register", {
    client_name: "OpenBot",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
  });
  expect(res.status).toBe(201);
  const body = graphRow.parse(await res.json());
  if (typeof body.client_id !== "string") throw new Error("Expected a registered client ID");
  return body.client_id;
}
test("serves protected resource and authorization server metadata", async () => {
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]) {
    const res = await fetch(urlFor(path));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
  }
  const protectedBody = graphRow.parse(await (await fetch(urlFor("/.well-known/oauth-protected-resource"))).json());
  expect(protectedBody).toMatchObject({
    resource: RESOURCE,
    authorization_servers: ["https://m.example"],
    bearer_methods_supported: ["header"],
  });
  const authBody = graphRow.parse(await (await fetch(urlFor("/.well-known/oauth-authorization-server"))).json());
  expect(authBody).toMatchObject({
    issuer: "https://m.example",
    authorization_endpoint: "https://m.example/oauth/authorize",
    token_endpoint: "https://m.example/oauth/token",
    registration_endpoint: "https://m.example/oauth/register",
    revocation_endpoint: "https://m.example/oauth/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
  });
  expect((await fetch(urlFor("/.well-known/oauth-protected-resource"), { method: "POST" })).status).toBe(405);
});
test("dynamic client registration validates redirect URIs and never issues a secret", async () => {
  for (const body of [
    { client_name: "Bad", redirect_uris: ["javascript:alert(1)"] },
    { client_name: "Bad", redirect_uris: [] },
    { client_name: "Bad", redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" },
    { redirect_uris: [REDIRECT] },
  ]) {
    const res = await jsonPost("/oauth/register", body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_client_metadata");
  }
  const res = await jsonPost("/oauth/register", { client_name: "OpenBot", redirect_uris: [REDIRECT] });
  expect(res.status).toBe(201);
  const body = graphRow.parse(await res.json());
  expect(body.client_name).toBe("OpenBot");
  expect(body.redirect_uris).toEqual([REDIRECT]);
  expect(body.token_endpoint_auth_method).toBe("none");
  expect(body.client_secret).toBeUndefined();
  expect(body.grant_types).toEqual(["authorization_code", "refresh_token"]);
  expect(body.response_types).toEqual(["code"]);
});
test("GET /oauth/authorize validates client, exact redirect, resource, PKCE and renders the shell", async () => {
  clientId = await registerClient();
  const res = await fetch(
    urlFor(`/oauth/authorize?${authorizeQuery({ client_id: "00000000-0000-4000-8000-000000000000" })}`),
  );
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toBe("invalid_client");
  const cases: Array<[Record<string, string>, string]> = [
    [{ redirect_uri: "https://ob.example/other" }, "invalid_request"],
    [{ resource: "https://other.example/mcp" }, "invalid_target"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge: "short" }, "invalid_request"],
    [{ scope: "read unknown-type" }, "invalid_request"],
  ];
  for (const [overrides, error] of cases) {
    const bad = await jsonGet(`/oauth/authorize?${authorizeQuery(overrides)}`);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe(error);
  }
  const json = await jsonGet(`/oauth/authorize?${authorizeQuery()}`);
  expect(json.status).toBe(200);
  expect(await json.json()).toMatchObject({
    client_id: clientId,
    client_name: "OpenBot",
    workspace_id: "ws-1",
    resource: RESOURCE,
    actions: ["read", "create"],
    types: ["task", "adr"],
    authenticated: false,
    state: "state-1",
  });
  const html = await fetch(urlFor(`/oauth/authorize?${authorizeQuery()}`), { headers: { accept: "text/html" } });
  expect(html.status).toBe(200);
  expect(html.headers.get("content-type")).toContain("text/html");
  expect(await html.text()).toContain("MCP authorization");
});
async function issueTokens() {
  clientId = await registerClient();
  const login = await fixture.loginCode();
  const loginRes = await jsonPost(`/oauth/authorize?${authorizeQuery()}`, { login_code: login });
  expect(loginRes.status).toBe(200);
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  const ctx = await jsonGet(`/oauth/authorize?${authorizeQuery()}`, { cookie });
  expect(((await ctx.json()) as { authenticated: boolean }).authenticated).toBe(true);
  const approve = await jsonPost(`/oauth/authorize?${authorizeQuery()}`, { decision: "approve" }, { cookie });
  expect(approve.status).toBe(200);
  const redirect = new URL(((await approve.json()) as { redirect: string }).redirect);
  expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
  expect(redirect.searchParams.get("state")).toBe("state-1");
  const code = redirect.searchParams.get("code") ?? "";
  expect(code.startsWith("code.")).toBe(true);
  const base = {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource: RESOURCE,
  };
  const wrong = await jsonPost("/oauth/token", { ...base, code_verifier: "x".repeat(48) });
  expect(wrong.status).toBe(400);
  expect(((await wrong.json()) as { error: string }).error).toBe("invalid_grant");
  const tokenRes = await jsonPost("/oauth/token", { ...base, code_verifier: VERIFIER });
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as Record<string, string>;
  expect(tokens.token_type).toBe("Bearer");
  expect(tokens.access_token?.startsWith("oauth.")).toBe(true);
  expect(tokens.refresh_token?.startsWith("refresh.")).toBe(true);
  const replay = await jsonPost("/oauth/token", { ...base, code_verifier: VERIFIER });
  expect(replay.status).toBe(400);
  return tokens;
}
async function refreshAndRevoke(tokens: Record<string, string>) {
  const baseRefresh = {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: clientId,
    resource: RESOURCE,
  };
  const widened = await jsonPost("/oauth/token", { ...baseRefresh, actions: "delete" });
  expect(widened.status).toBe(400);
  expect(((await widened.json()) as { error: string }).error).toBe("invalid_grant");
  const rotatedRes = await jsonPost("/oauth/token", { ...baseRefresh, scope: "read task" });
  expect(rotatedRes.status).toBe(200);
  const rotated = (await rotatedRes.json()) as Record<string, string>;
  expect(rotated.access_token).not.toBe(tokens.access_token);
  const sig = new AbortController().signal;
  expect(await fixture.svc.authenticate(String(rotated.access_token), "client", sig)).toBeDefined();
  const revoke = await jsonPost("/oauth/revoke", { token: rotated.access_token, client_id: clientId });
  expect(revoke.status).toBe(200);
  expect(revoke.headers.get("cache-control")).toBe("no-store");
  expect(await fixture.svc.authenticate(String(rotated.access_token), "client", sig)).toBeUndefined();
  const second = await jsonPost("/oauth/revoke", { token: rotated.access_token, client_id: clientId });
  expect(second.status).toBe(200);
  expect(second.headers.get("cache-control")).toBe("no-store");
  const oldReplay = await jsonPost("/oauth/token", baseRefresh);
  expect(oldReplay.status).toBe(400);
  expect(await fixture.svc.authenticate(String(tokens.access_token), "client", sig)).toBeUndefined();
}
test("register -> login -> consent -> token -> refresh -> revoke full flow", async () => {
  const tokens = await issueTokens();
  await refreshAndRevoke(tokens);
});
test("denying consent returns access_denied with state and never issues a code", async () => {
  const res = await jsonPost(`/oauth/authorize?${authorizeQuery()}`, { decision: "deny" });
  expect(res.status).toBe(200);
  const redirect = new URL(((await res.json()) as { redirect: string }).redirect);
  expect(redirect.searchParams.get("error")).toBe("access_denied");
  expect(redirect.searchParams.get("state")).toBe("state-1");
  expect(redirect.searchParams.get("code")).toBeNull();
});
