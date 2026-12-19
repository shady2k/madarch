import type { Operations } from "@madarch/contract-operations";
import type { PluginManifest } from "@madarch/plugin-api";

interface Health {
  readonly live: boolean;
  readonly ready: boolean;
  readonly reason?: string;
}

export interface WebHost {
  readonly health: () => Health;
  readonly plugins: () => readonly PluginManifest[];
  readonly port: number;
  readonly hostname?: string;
  readonly origin?: string;
}

export interface Assets {
  readonly javascript: Blob;
  readonly html: Blob;
  readonly css: Blob;
}

// Capture native constructors before rendering plugins may register DOM globals.
const NativeResponse = globalThis.Response;
const headers = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (data: unknown, status = 200) => NativeResponse.json(data, { status, headers });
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

export function handler(host: WebHost, assets: Assets, ops: Operations, origin: string) {
  const expectedHost = new URL(origin).host;
  const files = new Map([
    ["/", assets.html],
    ["/web.js", assets.javascript],
    ["/web.css", assets.css],
  ]);
  return (request: Request) => {
    const url = new URL(request.url);
    const source = request.headers.get("origin");
    if (request.headers.get("host") !== expectedHost || (source !== null && source !== origin)) {
      return error("Unexpected origin", 403);
    }
    if (url.pathname === "/api/operations/invoke" && request.method === "POST") return invoke(request, url, ops);
    if (request.method !== "GET") return error("Method not allowed", 405);
    return read(url, host, ops, files);
  };
}

function read(url: URL, host: WebHost, ops: Operations, files: ReadonlyMap<string, Blob>): Response {
  switch (url.pathname) {
    case "/health": {
      const state = host.health();
      return json(state, state.live ? 200 : 503);
    }
    case "/api/plugins":
      return json(publicPlugins(host));
    case "/api/operations":
      return json(ops.list());
    case "/api/operations/describe":
      return describe(url, ops);
    default: {
      const file = files.get(url.pathname);
      return file ? new NativeResponse(file, { headers }) : error("Not found", 404);
    }
  }
}

function describe(url: URL, ops: Operations): Response {
  const descriptor = ops.describe(url.searchParams.get("name") ?? "");
  return descriptor ? json(descriptor) : error("Operation not found", 404);
}
