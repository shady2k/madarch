import type { JsonValue } from "@madarch/contract-ui";
import type { Auth, AuthGrant } from "@madarch/contract-auth";
import { validateAuthorize, type AuthorizeParams } from "./oauth-authorize-params.ts";
import {
  field,
  json,
  mergeFields,
  oauthError,
  queryFields,
  rawField,
  readFields,
  wantsJson,
  type Fields,
  type OAuthRoute,
} from "./oauth-params.ts";
import { backLocation, browserGrant, browserGrantFor, redirectTarget, sessionCookie } from "./oauth-session.ts";

const DECISIONS = new Map<string, "approve" | "deny">([
  ["approve", "approve"],
  ["approved", "approve"],
  ["allow", "approve"],
  ["deny", "deny"],
  ["denied", "deny"],
  ["reject", "deny"],
]);

function truthy(value: JsonValue | undefined): boolean {
  return value === true || value === "true" || value === "1";
}

function decisionOf(fields: Fields): "approve" | "deny" | undefined {
  const decision = field(fields, "decision", "consent", "action")?.toLowerCase();
  const mapped = decision ? DECISIONS.get(decision) : undefined;
  if (mapped) return mapped;
  if (truthy(rawField(fields, "approve"))) return "approve";
  return truthy(rawField(fields, "deny")) ? "deny" : undefined;
}

function respondRedirect(request: Request, location: string, cookie?: string): Response {
  if (wantsJson(request)) {
    const response = json({ redirect: location });
    if (cookie) response.headers.append("set-cookie", cookie);
    return response;
  }
  const headers: Record<string, string> = { location, "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(null, { status: 303, headers });
}

function loginSuccess(request: Request, url: URL, cookie: string): Response {
  if (wantsJson(request)) {
    const response = json({ ok: true, authenticated: true });
    response.headers.append("set-cookie", cookie);
    return response;
  }
  return new Response(null, {
    status: 303,
    headers: { location: backLocation(url), "cache-control": "no-store", "set-cookie": cookie },
  });
}

interface LoginAccess {
  readonly grant?: AuthGrant;
  readonly cookie?: string;
  readonly error?: Response;
  readonly loginOnly?: Response;
}

async function loginOrExisting(
  request: Request,
  url: URL,
  body: Fields,
  auth: Auth,
  origin: string | undefined,
): Promise<LoginAccess> {
  if (decisionOf(body) === "deny") return {};
  const loginCode = field(body, "login_code", "loginCode", "login");
  if (loginCode === undefined) {
    const grant = await browserGrant(request, auth);
    return grant ? { grant } : {};
  }
  let session: string | undefined;
  try {
    session = await auth.login(loginCode, request.signal);
  } catch {
    session = undefined;
  }
  if (!session) return { error: oauthError("login_failed", 401) };
  const cookie = sessionCookie(request, session, origin);
  if (decisionOf(body) === undefined) return { cookie, loginOnly: loginSuccess(request, url, cookie) };
  const grant = await browserGrantFor(session, auth, request.signal);
  return grant ? { grant, cookie } : { error: oauthError("login_required", 401) };
}

async function issueCode(
  request: Request,
  value: AuthorizeParams,
  grant: AuthGrant,
  cookie: string | undefined,
  auth: Auth,
): Promise<Response> {
  let code: string | undefined;
  try {
    code = await auth.issueOAuthCode(
      {
        clientId: value.client.id,
        principalId: grant.principalId,
        workspaceId: value.workspaceId,
        actions: value.actions,
        types: value.types,
        resource: value.resource,
        redirectUri: value.redirectUri,
        codeChallenge: value.codeChallenge,
      },
      request.signal,
    );
  } catch {
    code = undefined;
  }
  if (!code) return oauthError("server_error", 500);
  return respondRedirect(request, redirectTarget(value.redirectUri, value.requestState, { code }), cookie);
}

function consentDecision(
  request: Request,
  value: AuthorizeParams,
  grant: AuthGrant | undefined,
  cookie: string | undefined,
  decision: "approve" | "deny" | undefined,
  auth: Auth,
): Promise<Response> | Response {
  if (!decision) return oauthError("invalid_request", 400);
  if (decision === "deny")
    return respondRedirect(
      request,
      redirectTarget(value.redirectUri, value.requestState, { error: "access_denied" }),
      cookie,
    );
  if (!grant) return oauthError("login_required", 401);
  return issueCode(request, value, grant, cookie, auth);
}

export async function postAuthorize(request: Request, url: URL, route: OAuthRoute, auth: Auth): Promise<Response> {
  const body = await readFields(request);
  const query = queryFields(url);
  if (!body || !query) return oauthError("invalid_request", 400);
  const fields = mergeFields(query, body);
  if (!fields) return oauthError("invalid_request", 400);
  const result = await validateAuthorize(fields, route, auth, request.signal);
  if (!result.ok) return oauthError(result.error, result.status);
  const access = await loginOrExisting(request, url, body, auth, route.origin);
  if (access.error) return access.error;
  if (access.loginOnly) return access.loginOnly;
  return consentDecision(request, result.value, access.grant, access.cookie, decisionOf(body), auth);
}
