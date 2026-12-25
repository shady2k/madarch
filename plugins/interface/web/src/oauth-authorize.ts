import type { Auth, AuthGrant } from "@madarch/contract-auth";
import en from "../locales/en.json";
import { validateAuthorize, type AuthorizeParams } from "./oauth-authorize-params.ts";
import { postAuthorize } from "./oauth-authorize-submit.ts";
import { json, oauthError, queryFields, wantsJson, type OAuthRoute } from "./oauth-params.ts";
import { browserGrant } from "./oauth-session.ts";
import { shell } from "./shell.ts";

const STATE_FIELD: string = "state";

function contextPayload(value: AuthorizeParams, grant: AuthGrant | undefined) {
  return {
    clientId: value.client.id,
    client_id: value.client.id,
    clientName: value.client.name,
    client_name: value.client.name,
    redirectUri: value.redirectUri,
    redirect_uri: value.redirectUri,
    resource: value.resource,
    workspaceId: value.workspaceId,
    workspace_id: value.workspaceId,
    actions: value.actions,
    types: value.types,
    authenticated: Boolean(grant),
    ...(value.requestState !== undefined ? { [STATE_FIELD]: value.requestState } : {}),
    ...(grant ? { principalId: grant.principalId, principal_id: grant.principalId } : {}),
  };
}

async function getAuthorize(
  request: Request,
  url: URL,
  route: OAuthRoute,
  auth: Auth,
  headers: Readonly<Record<string, string>>,
  hasLocalization: () => boolean,
): Promise<Response> {
  const fields = queryFields(url);
  if (!fields) return oauthError("invalid_request", 400);
  const result = await validateAuthorize(fields, route, auth, request.signal);
  if (!result.ok) return oauthError(result.error, result.status);
  const grant = await browserGrant(request, auth);
  if (wantsJson(request)) return json(contextPayload(result.value, grant));
  return new Response(shell(hasLocalization(), en["oauth-consent-page-title"]), {
    status: 200,
    headers: { ...headers, "content-type": "text/html; charset=utf-8" },
  });
}

export async function authorizeRequest(
  request: Request,
  url: URL,
  route: OAuthRoute,
  auth: Auth,
  headers: Readonly<Record<string, string>>,
  hasLocalization: () => boolean,
): Promise<Response> {
  if (request.method === "GET") return getAuthorize(request, url, route, auth, headers, hasLocalization);
  if (request.method === "POST") return postAuthorize(request, url, route, auth);
  return new Response(null, { status: 405, headers: { allow: "GET, POST", "cache-control": "no-store" } });
}
