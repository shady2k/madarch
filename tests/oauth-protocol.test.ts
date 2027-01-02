import type { GraphValue } from "../packages/contracts/graph/src/index.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sessionCookie } from "../plugins/interface/web/src/oauth-session.ts";
import { createOAuthFixture } from "./oauth-fixture.ts";

const VERIFIER = "v".repeat(48);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "https://ob.example/cb";
const RESOURCE = "https://m.example/mcp";
const fixture = createOAuthFixture();
let origin = "";
beforeAll(async () => {
  origin = await fixture.start();
});
afterAll(() => fixture.stop());
const urlFor = (path: string) => `${origin}${path}`;
const jsonGet = (path: string) => fetch(urlFor(path), { headers: { accept: "application/json" } });
const jsonPost = (path: string, body: GraphValue, headers: Record<string, string> = {}) =>
  fetch(urlFor(path), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
const formPost = (path: string, body: Record<string, string>) =>
  rawFormPost(path, new URLSearchParams(body).toString());
const rawFormPost = (path: string, body: string) =>
  fetch(urlFor(path), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });
async function registerClient(): Promise<string> {
  const res = await jsonPost("/oauth/register", { client_name: "Review", redirect_uris: [REDIRECT] });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}
function authorizeQuery(clientId: string, scope?: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    state: "state-1",
  });
  if (scope !== undefined) params.set("scope", scope);
  return params.toString();
}
async function issueCode(clientId: string, scope?: string): Promise<string> {
  const login = await fixture.loginCode();
  const query = authorizeQuery(clientId, scope);
  const loginRes = await jsonPost(`/oauth/authorize?${query}`, { login_code: login });
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  const approve = await jsonPost(`/oauth/authorize?${query}`, { decision: "approve" }, { cookie });
  const body = (await approve.json()) as { redirect: string };
  return new URL(body.redirect).searchParams.get("code") ?? "";
}
const errorOf = async (res: Response): Promise<string | undefined> => ((await res.json()) as { error?: string }).error;

test("registration requires string arrays and preserves commas in redirect URIs", async () => {
  const comma = "https://ob.example/cb?next=a,b";
  const invalid = [
    { client_name: "Bad", redirect_uris: REDIRECT },
    { client_name: "Bad", redirect_uris: [comma, "https://ob.example/cb extra"] },
    { client_name: "Bad", redirect_uris: ["https://ob.example/cb\n"] },
    { client_name: "Bad", redirect_uris: [comma], grant_types: "authorization_code" },
    { client_name: "Bad", redirect_uris: [comma], response_types: "code" },
  ];
  for (const body of invalid) {
    const res = await jsonPost("/oauth/register", body);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("invalid_client_metadata");
  }
  const res = await jsonPost("/oauth/register", { client_name: "Comma", redirect_uris: [comma] });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { redirect_uris: string[] };
  expect(body.redirect_uris).toEqual([comma]);
});

test("duplicate OAuth parameters are rejected with invalid_request", async () => {
  const query = `client_id=a&client_id=b&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code`;
  const authorize = await jsonGet(`/oauth/authorize?${query}`);
  expect(authorize.status).toBe(400);
  expect(await errorOf(authorize)).toBe("invalid_request");
  const token = await rawFormPost(
    "/oauth/token",
    "grant_type=authorization_code&grant_type=refresh_token&client_id=test",
  );
  expect(token.status).toBe(400);
  expect(await errorOf(token)).toBe("invalid_request");
});

test("token and revoke support form encoding, resource/redirect binding, scope and active revocation", async () => {
  const clientId = await registerClient();
  const code = await issueCode(clientId, "read task");
  const base = {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource: RESOURCE,
    code_verifier: VERIFIER,
  };
  const foreign = await formPost("/oauth/token", { ...base, resource: "https://other.example/mcp" });
  expect(foreign.status).toBe(400);
  expect(await errorOf(foreign)).toBe("invalid_target");
  const mismatch = await formPost("/oauth/token", { ...base, redirect_uri: "https://ob.example/other" });
  expect(mismatch.status).toBe(400);
  expect(await errorOf(mismatch)).toBe("invalid_grant");
  const tokenRes = await formPost("/oauth/token", base);
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as Record<string, string>;
  expect(tokens.scope).toBe("read task");
  const sig = new AbortController().signal;
  expect(await fixture.svc.authenticate(String(tokens.access_token), "client", sig)).toBeDefined();
  const revoke = await formPost("/oauth/revoke", { token: String(tokens.access_token), client_id: clientId });
  expect(revoke.status).toBe(200);
  expect(await fixture.svc.authenticate(String(tokens.access_token), "client", sig)).toBeUndefined();
  const second = await formPost("/oauth/revoke", { token: String(tokens.access_token), client_id: clientId });
  expect(second.status).toBe(200);
});

test("session cookie derives Secure from the configured origin with request fallback", async () => {
  const clientId = await registerClient();
  const login = await fixture.loginCode();
  const res = await jsonPost(`/oauth/authorize?${authorizeQuery(clientId)}`, { login_code: login });
  expect(res.headers.get("set-cookie")).toContain("; Secure");
  expect(sessionCookie(new Request("http://m.example/"), "session.value", "https://m.example")).toContain("; Secure");
  expect(sessionCookie(new Request("https://m.example/"), "session.value", "http://m.example")).not.toContain(
    "; Secure",
  );
  expect(sessionCookie(new Request("https://m.example/"), "session.value")).toContain("; Secure");
  expect(sessionCookie(new Request("http://m.example/"), "session.value")).not.toContain("; Secure");
});
