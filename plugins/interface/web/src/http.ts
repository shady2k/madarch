import { z } from "zod";
import type { JsonValue } from "@madarch/contract-ui";
import { createHash, timingSafeEqual } from "node:crypto";
import { browserGrant, sessionCookie } from "./oauth-session.ts";
import type { Auth } from "@madarch/contract-auth";
import type { AuthAudit } from "./auth-audit.ts";
import { clientGrant, clientRoute } from "./pairing.ts";
import { pairingStore } from "./pairing-store.ts";
import { localizationAssetPath } from "@madarch/contract-localization";
import type { InputStamp } from "./bundle-store.ts";
import { localeOverlay } from "./locale-overlay.ts";
import type { PrebuiltUiAssets, uiAssets } from "./ui-assets.ts";
import {
  isWriteVersionConflict,
  localizeWriteRefusal,
  operationLocale,
  publicOperationFailure,
  type Operations,
} from "@madarch/contract-operations";
import type { PluginContext, PluginManifest } from "@madarch/plugin-api";
import { contentHash } from "./prebuilt-assets.ts";
import { importMapHash, workspaceBuild, workspaceModule, workspaceReloadModule } from "./shell.ts";
import { createUiEventsResponse } from "./workspace-loader.ts";
import type { McpRoute } from "./mcp-route.ts";
import { routeGateway, type OAuthRoute } from "./oauth-route.ts";
import { subscribeDomain, type DomainHost } from "./domain-events.ts";
import { finalizeHttpResponse, IMMUTABLE_CACHE, REVALIDATE_CACHE } from "./http-cache.ts";
type Health = { readonly live: boolean; readonly ready: boolean; readonly reason?: string };
export interface WebHost extends DomainHost {
  readonly pairingIdentity?: Parameters<typeof pairingStore>[0];
  readonly pairingApproval?: string;
  readonly allowLocalOwnerLogin?: boolean;
  readonly ownerScope?: () => { workspaceId: string; revision: string; ownerId: string } | undefined;
  readonly subscribePlugins?: (listener: () => void) => () => void;
  readonly uiContribution?: (
    module: import("@madarch/contract-ui").UiModule,
  ) => import("@madarch/contract-ui").UiModule;
  readonly isUiSlotEnabled?: (owner: string) => boolean;
  readonly health: () => Health;
  readonly plugins: () => readonly PluginManifest[];
  readonly port: number;
  readonly hostname?: string;
  readonly origin?: string;
  readonly localeOverlay?: string;
  readonly rootComponentId?: string;
  readonly prebuilt?: PrebuiltUiAssets;
  readonly collectPrebuilt?: (assets: PrebuiltUiAssets) => void;
  readonly uiInputStamp?: InputStamp;
  readonly buildSha?: string;
  readonly isMcpEnabled?: () => boolean;
  readonly mcpScope?: () => Readonly<{ workspaceId: string; revision: string; ownerId?: string }> | undefined;
  readonly auditAuthLog?: boolean;
  readonly sandboxScriptHashes?: readonly string[];
}
export interface Assets {
  readonly javascript: Blob;
  readonly html: Blob;
  readonly localizedHtml?: Blob;
  readonly platform: ReadonlyMap<string, Blob>;
}
const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": `default-src 'none'; script-src 'self' 'sha256-${importMapHash}'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
};
const json = (data: object, status = 200) => Response.json(data, { status, headers });
const error = (message: string, status: number) => json({ error: message }, status);
function isJson(request: Request): boolean {
  return request.headers.get("content-type")?.split(";")[0]?.trim() === "application/json";
}
function jsonValue(value: unknown, locale: ReturnType<typeof operationLocale>): Response {
  return json({ value: localizeWriteRefusal(value, locale) ?? null }, isWriteVersionConflict(value) ? 409 : 200);
}
function operationFailure(
  publicFailure: ReturnType<typeof publicOperationFailure>,
  locale: ReturnType<typeof operationLocale>,
): Response {
  if (publicFailure) return json(publicFailure, 422);
  return error(
    locale === "ru"
      ? "Не удалось выполнить операцию. Проверьте ввод и права доступа."
      : "Operation failed. Check the input and current access.",
    422,
  );
}
async function invoke(request: Request, url: URL, operations: Operations): Promise<Response> {
  if (request.headers.get("x-madarch-request") !== "invoke") return error("Request header required", 403);
  if (!isJson(request)) return error("Expected application/json", 415);
  const name = url.searchParams.get("name") ?? "";
  if (!operations.describe(name)) {
    await operations.auditDenied?.(name);
    return error("Operation not found", 404);
  }
  let input: JsonValue;
  try {
    input = z.json().parse(await request.json());
  } catch {
    return error("Invalid JSON", 400);
  }
  const locale = operationLocale(request.headers.get("accept-language"));
  try {
    return jsonValue(await operations.invoke(name, input, request.signal), locale);
  } catch (failure) {
    return operationFailure(publicOperationFailure(failure, locale), locale);
  }
}
function publicPlugins(host: WebHost) {
  const health = host.health();
  return host.plugins().map(({ id, version, requires, optional, provides }) => ({
    id,
    version,
    requires,
    optional,
    provides,
    status: health.ready ? "active" : "configured",
  }));
}
function webGateway(
  host: WebHost,
  request: Request,
  url: URL,
  mcpRoute: McpRoute | undefined,
  oauthRoute: OAuthRoute | undefined,
  hasLocalization: () => boolean,
  remoteAddress?: string,
) {
  const enabled = host.isMcpEnabled?.() ?? true;
  return routeGateway(
    request,
    url,
    enabled ? oauthRoute : undefined,
    enabled ? mcpRoute : undefined,
    headers,
    hasLocalization,
    remoteAddress,
  );
}
const isUiEvents = (url: URL) => url.pathname === "/api/ui/events";
export function handler(
  host: WebHost,
  assets: Assets,
  ops: Operations,
  origin: string,
  ui: ReturnType<typeof uiAssets>,
  hasLocalization: () => boolean = () => false,
  mcpRoute?: McpRoute,
  oauthRoute?: OAuthRoute,
  authService: () => Auth | undefined = () => oauthRoute?.auth(),
  withSpan?: PluginContext["withSpan"],
  audit?: AuthAudit,
) {
  const expectedHost = new URL(origin).host;
  const files = new Map<string, Blob>([["/", assets.html], ["/web.js", assets.javascript], ...assets.platform]);
  const file = (path: string) =>
    path === "/" && hasLocalization() ? (assets.localizedHtml ?? assets.html) : files.get(path);
  const dispatch = async (
    request: Request,
    server?: {
      timeout(request: Request, seconds: number): void;
      requestIP?(request: Request): { address: string } | null;
    },
  ): Promise<Response> => {
    const url = new URL(request.url);
    const remoteAddress = server?.requestIP?.(request)?.address;
    if (!matchesOrigin(request, origin, expectedHost)) return error("Unexpected origin", 403);
    const routed = await webGateway(host, request, url, mcpRoute, oauthRoute, hasLocalization, remoteAddress);
    if (routed) return routed;
    if (url.pathname === "/api/auth/local") return localLogin(request, origin, host, authService());
    pairStreamTimeout(url, request, server);
    const auth = authService();
    const api = await routeOperations(request, url, ops, host, origin, auth, withSpan, audit, remoteAddress);
    if (api instanceof Response) return api;
    if (request.method !== "GET") return error("Method not allowed", 405);
    return isUiEvents(url)
      ? streamEvents(request, ui, host, api, server, auth)
      : read(url, host, api ?? ops, file, ui, hasLocalization);
  };
  return async (
    request: Request,
    server?: {
      timeout(request: Request, seconds: number): void;
      requestIP?(request: Request): { address: string } | null;
    },
  ) => finalizeHttpResponse(request, await dispatch(request, server));
}
async function cliHealth(request: Request, host: WebHost, auth: Auth | undefined) {
  const grant = await clientGrant(request, pairingRoute(request, host, auth));
  const state = host.health();
  return json(
    {
      ...state,
      authenticated: Boolean(grant),
      workspaceId: grant?.workspaceId ?? null,
      buildSha: host.buildSha ?? null,
    },
    state.live ? 200 : 503,
  );
}

async function localLogin(request: Request, origin: string, host: WebHost, auth?: Auth) {
  const enabled = host.pairingApproval !== undefined || host.allowLocalOwnerLogin === true;
  if (request.method === "GET") return loginState(request, enabled, host.pairingApproval !== undefined, auth);
  if (request.method !== "POST") return error("Method not allowed", 405);
  if (request.headers.get("origin") !== origin || !isJson(request)) return error("Unexpected request", 403);
  if (!auth || !enabled) return error("Authorization required", 401);
  return openOwnerSession(request, origin, host.pairingApproval, auth);
}
async function loginState(request: Request, enabled: boolean, requiresSecret: boolean, auth?: Auth) {
  return json({
    configured: Boolean(auth && enabled),
    requiresSecret,
    authenticated: Boolean(auth && (await browserGrant(request, auth))),
  });
}
const ownerSessionBody = z.object({ secret: z.string().max(256).optional().catch(undefined) });

function matchesSecret(secret: string, approval: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(secret), digest(approval));
}
async function openOwnerSession(request: Request, origin: string, approval: string | undefined, auth: Auth) {
  const body = ownerSessionBody.safeParse(await request.json().catch(() => null));
  if (!body.success) return error("Expected JSON object", 400);
  if (approval !== undefined && (body.data.secret === undefined || !matchesSecret(body.data.secret, approval)))
    return error("Authorization required", 401);
  const session = await auth.openLocalSession(request.signal).catch(() => undefined);
  if (!session) return error("Session unavailable", 503);
  return new Response(null, {
    status: 204,
    headers: { ...headers, "set-cookie": sessionCookie(request, session, origin) },
  });
}
function pairStreamTimeout(url: URL, request: Request, server: Parameters<typeof createUiEventsResponse>[3]) {
  if (url.pathname === "/api/pairing/wait") server?.timeout(request, 0);
}
function workspaceReloadEvent(): Response {
  return new Response("event: workspace-reload\ndata: {}\n\n", {
    headers: { ...headers, "content-type": "text/event-stream; charset=utf-8" },
  });
}
function streamEvents(
  request: Request,
  ui: ReturnType<typeof uiAssets>,
  host: WebHost,
  ops: Operations | undefined,
  server: Parameters<typeof createUiEventsResponse>[3],
  auth?: Auth,
) {
  if (isStaleBuild(new URL(request.url), host)) return workspaceReloadEvent();
  const domain = ops && subscribeDomain(host, ops, auth && (() => browserGrant(request, auth).then(Boolean)));
  return createUiEventsResponse(
    request,
    ui,
    headers,
    server,
    domain &&
      ((send, close) => {
        let live = true;
        let pending = Promise.resolve();
        const stop = domain((frame) => {
          pending = pending
            .then(async () => {
              if (!live || request.signal.aborted) return;
              if (auth && !(await browserGrant(request, auth))) {
                live = false;
                close();
              }
              if (live) send(frame);
            })
            .catch(close);
        }, close);
        return () => {
          live = false;
          stop();
        };
      }),
  );
}
function requestInvoker(withSpan?: PluginContext["withSpan"]) {
  if (!withSpan) return invoke;
  return (request: Request, url: URL, selected: Operations) =>
    withSpan("request.operation", () => invoke(request, url, selected), { requestId: crypto.randomUUID() });
}

function pairingRoute(request: Request, host: WebHost, auth?: Auth) {
  if (!auth || !host.pairingIdentity) return undefined;
  return pairingStore(host.pairingIdentity, auth, request.signal);
}

const isCliHealth = (request: Request, url: URL) =>
  request.method === "GET" && url.pathname === "/health" && url.searchParams.get("details") === "cli";

function routeOperations(
  request: Request,
  url: URL,
  ops: Operations,
  host: WebHost,
  origin: string,
  auth?: Auth,
  withSpan?: PluginContext["withSpan"],
  audit?: AuthAudit,
  remoteAddress?: string,
) {
  if (isCliHealth(request, url)) return cliHealth(request, host, auth);
  const events = url.pathname === "/api/pairing/wait" ? host.eventSource?.() : undefined;
  const pairing = pairingRoute(request, host, auth);
  return clientRoute(request, url, {
    ...(events && { events }),
    origin,
    ...(audit && { audit }),
    ...(remoteAddress && { remoteAddress }),
    pairing,
    ops,
    invoke: requestInvoker(withSpan),
    ...(auth && { session: { auth, scope: host.ownerScope } }),
  });
}
const isPrebuiltHost = (host: WebHost): boolean => Boolean(host.prebuilt && !host.uiInputStamp);

function isStaleBuild(url: URL, host: WebHost): boolean {
  const expected = url.searchParams.get("build");
  return expected !== null && expected !== workspaceBuild(host.buildSha);
}

function read(
  url: URL,
  host: WebHost,
  ops: Operations,
  file: (path: string) => Blob | undefined,
  ui: ReturnType<typeof uiAssets>,
  hasLocalization: () => boolean,
): Response | Promise<Response> {
  const production = isPrebuiltHost(host);
  if (url.pathname === "/web.css") return themeAsset(ui, url, production);
  if (url.pathname === "/workspace.js" || url.pathname.startsWith("/ui/"))
    return readUiModule(url, host, ui, hasLocalization);
  if (url.pathname === localizationAssetPath && !hasLocalization()) return error("Not found", 404);
  if (url.pathname === "/api/locales") return localeOverlay(host.localeOverlay, headers);
  if (url.pathname === "/api/ui") return uiList(ui);
  return readStatic(url, host, ops, file, ui);
}
function readUiModule(url: URL, host: WebHost, ui: ReturnType<typeof uiAssets>, hasLocalization: () => boolean) {
  if (isStaleBuild(url, host)) return workspaceReloadModule(headers);
  url.searchParams.delete("build");
  return url.pathname === "/workspace.js"
    ? workspaceModule(ui.workspaceItems, host, hasLocalization, mutableHeaders, url.search)
    : uiAsset(ui, `${url.pathname}${url.search}`);
}
function readStatic(
  url: URL,
  host: WebHost,
  ops: Operations,
  file: (path: string) => Blob | undefined,
  ui: ReturnType<typeof uiAssets>,
): Response | Promise<Response> {
  switch (url.pathname) {
    case "/health": {
      const state = host.health();
      return json(state, state.live ? 200 : 503);
    }
    case "/api/plugins":
      return json(publicPlugins(host));
    case "/api/operations":
      return url.searchParams.get("include") === "descriptors" ? describeAll(ops) : json(ops.list());
    case "/api/operations/describe":
      return describe(url, ops);
    default: {
      return staticAssetResponse(url.pathname, file, host, ui);
    }
  }
}
function staticAssetResponse(
  path: string,
  file: (path: string) => Blob | undefined,
  host: WebHost,
  ui: ReturnType<typeof uiAssets>,
) {
  const asset = file(path);
  if (path !== "/") return staticAsset(asset);
  const shellHeaders = shellCspHeaders(host.sandboxScriptHashes ?? []);
  const build = workspaceBuild(host.buildSha);
  const themeUrl = isPrebuiltHost(host) && asset ? ui.list().find((item) => item.slot === "theme")?.url : undefined;
  return build || themeUrl ? revisionedShell(asset, shellHeaders, build, themeUrl) : staticAsset(asset, shellHeaders);
}
function staticAsset(asset: Blob | undefined, assetHeaders = mutableHeaders): Response {
  return asset ? new Response(asset, { headers: assetHeaders }) : error("Not found", 404);
}
function describeAll(ops: Operations): Response {
  if (ops.describeAll) return json(ops.describeAll());
  const descriptors = ops.list().map((name) => ops.describe(name));
  return json(descriptors.filter((descriptor) => descriptor !== undefined));
}
function describe(url: URL, ops: Operations): Response {
  const descriptor = ops.describe(url.searchParams.get("name") ?? "");
  return descriptor ? json(descriptor) : error("Operation not found", 404);
}
function uiList(ui: ReturnType<typeof uiAssets>): Response {
  try {
    return json(ui.list());
  } catch (err: unknown) {
    return error(err instanceof Error ? err.message : "UI registry error", 500);
  }
}
const mutableHeaders = {
  ...headers,
  "cache-control": REVALIDATE_CACHE,
};
const immutableHeaders = {
  ...headers,
  "cache-control": IMMUTABLE_CACHE,
};
function shellCspHeaders(hashes: readonly string[]): typeof mutableHeaders {
  const sources = hashes
    .filter((hash) => /^[A-Za-z0-9+/]{43}=$/.test(hash))
    .map((hash) => ` 'sha256-${hash}'`)
    .join("");
  return {
    ...mutableHeaders,
    "content-security-policy": headers["content-security-policy"].replace(
      `'sha256-${importMapHash}'`,
      `'sha256-${importMapHash}'${sources}`,
    ),
  };
}
async function revisionedShell(
  html: Blob | undefined,
  shellHeaders: typeof mutableHeaders,
  build: string | undefined,
  themeUrl: string | undefined,
): Promise<Response> {
  if (!html) return error("Not found", 404);
  let source = await html.text();
  if (themeUrl) source = source.replace('href="/web.css"', `href="${themeUrl}"`);
  if (build) source = source.replace('src="/workspace.js"', `src="/workspace.js?build=${build}"`);
  return new Response(source, { headers: { ...shellHeaders, "content-type": html.type } });
}
const cssVersions = new WeakMap<Blob, Promise<string>>();
async function themeAsset(ui: ReturnType<typeof uiAssets>, url: URL, prebuilt: boolean): Promise<Response> {
  try {
    const css = await ui.css();
    if (!prebuilt) return new Response(css, { headers: mutableHeaders });
    let version = cssVersions.get(css);
    if (!version) {
      version = css.text().then(contentHash);
      cssVersions.set(css, version);
    }
    const search = `?v=${await version}`;
    if (url.search !== search)
      return new Response(null, { status: 307, headers: { ...headers, location: `/web.css${search}` } });
    return new Response(css, { headers: immutableHeaders });
  } catch {
    return error("Theme CSS unavailable", 503);
  }
}
async function uiAsset(ui: ReturnType<typeof uiAssets>, path: string): Promise<Response> {
  try {
    const asset = await ui.readAsset(path);
    return asset
      ? new Response(asset.blob, { headers: asset.immutable ? immutableHeaders : mutableHeaders })
      : error("Not found", 404);
  } catch {
    return error("UI module unavailable", 503);
  }
}
function matchesOrigin(request: Request, origin: string, host: string) {
  const source = request.headers.get("origin");
  return request.headers.get("host") === host && (source === null || source === origin);
}
