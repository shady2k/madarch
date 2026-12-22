import { localizationAssetPath } from "@madarch/contract-localization";
import type { InputStamp } from "./bundle-store.ts";
import { localeOverlay } from "./locale-overlay.ts";
import type { PrebuiltUiAssets, uiAssets } from "./ui-assets.ts";
import type { Operations } from "@madarch/contract-operations";
import type { PluginManifest } from "@madarch/plugin-api";
import { importMapHash } from "./shell.ts";
import { createUiEventsResponse, workspaceLoaderScript } from "./workspace-loader.ts";

type Health = { readonly live: boolean; readonly ready: boolean; readonly reason?: string };

export interface WebHost {
  readonly subscribeAccess?: (listener: () => void) => () => void;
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
  readonly uiWatchIntervalMs?: number;
  readonly uiInputStamp?: InputStamp;
  readonly buildSha?: string;
}

export interface Assets {
  readonly javascript: Blob;
  readonly html: Blob;
  readonly platform: ReadonlyMap<string, Blob>;
}

const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": `default-src 'none'; script-src 'self' 'sha256-${importMapHash}'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const error = (message: string, status: number) => json({ error: message }, status);

function isJson(request: Request): boolean {
  return request.headers.get("content-type")?.split(";")[0]?.trim() === "application/json";
}

async function invoke(request: Request, url: URL, operations: Operations): Promise<Response> {
  if (request.headers.get("x-madarch-request") !== "invoke") return error("Request header required", 403);
  if (!isJson(request)) return error("Expected application/json", 415);
  const name = url.searchParams.get("name") ?? "";
  if (!operations.describe(name)) return error("Operation not found", 404);
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return error("Invalid JSON", 400);
  }
  try {
    return json({ value: await operations.invoke(name, input, request.signal) });
  } catch {
    return error("Operation failed. Check the input and current access.", 422);
  }
}

function publicPlugins(host: WebHost) {
  const health = host.health();
  return host.plugins().map(({ id, description, requires, optional, provides }) => ({
    id,
    description,
    requires,
    optional,
    provides,
    status: health.ready ? "active" : "configured",
  }));
}

export function handler(
  host: WebHost,
  assets: Assets,
  ops: Operations,
  origin: string,
  ui: ReturnType<typeof uiAssets>,
  hasLocalization: () => boolean = () => false,
) {
  const expectedHost = new URL(origin).host;
  const files = new Map<string, Blob>([["/", assets.html], ["/web.js", assets.javascript], ...assets.platform]);
  return (request: Request, server?: { timeout(request: Request, seconds: number): void }) => {
    const url = new URL(request.url);
    const source = request.headers.get("origin");
    if (request.headers.get("host") !== expectedHost || (source !== null && source !== origin)) {
      return error("Unexpected origin", 403);
    }
    if (url.pathname === "/api/operations/invoke" && request.method === "POST") return invoke(request, url, ops);
    if (request.method !== "GET") return error("Method not allowed", 405);
    if (url.pathname === "/api/ui/events") return createUiEventsResponse(request, ui, headers, server);
    if (url.pathname === localizationAssetPath && !hasLocalization()) return error("Not found", 404);
    return read(url, host, ops, files, ui, hasLocalization);
  };
}

function read(
  url: URL,
  host: WebHost,
  ops: Operations,
  files: ReadonlyMap<string, Blob>,
  ui: ReturnType<typeof uiAssets>,
  hasLocalization: () => boolean,
): Response | Promise<Response> {
  if (url.pathname === "/web.css") return themeAsset(ui);
  if (url.pathname.startsWith("/ui/")) return uiAsset(ui, `${url.pathname}${url.search}`);
  if (url.pathname === "/workspace.js") return workspaceModule(ui, host, hasLocalization);
  if (url.pathname === "/api/locales") return localeOverlay(host.localeOverlay, headers);
  if (url.pathname === "/api/ui") return uiList(ui);
  return readStatic(url, host, ops, files);
}

function readStatic(url: URL, host: WebHost, ops: Operations, files: ReadonlyMap<string, Blob>): Response {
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
      const file = files.get(url.pathname);
      return file ? new Response(file, { headers }) : error("Not found", 404);
    }
  }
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

async function themeAsset(ui: ReturnType<typeof uiAssets>): Promise<Response> {
  try {
    return new Response(await ui.css(), { headers });
  } catch {
    return error("Theme CSS unavailable", 503);
  }
}

async function uiAsset(ui: ReturnType<typeof uiAssets>, path: string): Promise<Response> {
  try {
    const asset = await ui.asset(path);
    return asset ? new Response(asset, { headers }) : error("Not found", 404);
  } catch {
    return error("UI module unavailable", 503);
  }
}

async function workspaceModule(
  ui: ReturnType<typeof uiAssets>,
  host: WebHost,
  hasLocalization: () => boolean,
): Promise<Response> {
  let items: ReturnType<typeof ui.list>;
  try {
    items = await ui.workspaceItems();
  } catch (err: unknown) {
    const diagnostic = err instanceof Error ? err.message : "UI registry error";
    const body = `import { boot } from "/web.js";\nboot([], null, ${JSON.stringify(diagnostic)});\n`;
    return new Response(body, { headers: { ...headers, "content-type": "text/javascript; charset=utf-8" } });
  }
  const body = workspaceLoaderScript(items, host.rootComponentId, hasLocalization(), host.buildSha);
  return new Response(body, { headers: { ...headers, "content-type": "text/javascript; charset=utf-8" } });
}
