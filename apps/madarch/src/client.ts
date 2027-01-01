import { runCli } from "@madarch/plugin-cli";
import {
  PublicOperationError,
  isWriteVersionConflict,
  operationLocale,
  readOperationErrorCode,
  readOperationValidationIssues,
  type OperationDescriptor,
} from "@madarch/contract-operations";
import { record } from "@madarch/contract-ui";
import { readProfile, saveProfile, serverOrigin } from "./cli-profile.ts";
import { runMcpApp } from "./mcp.ts";
import { resolveServerUrl } from "./start-flow.ts";

import { buildShaOption } from "./build-info-macro.ts" with { type: "macro" };

const CLI_VERSION = buildShaOption().buildSha ?? "unknown";
type Adapter = "cli" | "mcp";
const originFor = (explicit?: string, saved?: string) =>
  serverOrigin(explicit ?? process.env.MADARCH_API_URL ?? saved ?? resolveServerUrl(process.env));
async function loadProfile(adapter: Adapter, ignoreInvalid: boolean) {
  try {
    return await readProfile(adapter);
  } catch (error) {
    if (!ignoreInvalid) throw error;
    return undefined;
  }
}
async function target(explicit?: string, adapter: Adapter = "cli", ignoreInvalid = false) {
  const profile = await loadProfile(adapter, ignoreInvalid);
  const origin = originFor(explicit, profile?.origin);
  const previousToken = profile?.origin === origin ? profile.token : undefined;
  const token = profile && Date.parse(profile.expiresAt) > Date.now() ? previousToken : undefined;
  return { origin, token, previousToken };
}
function pairBody(previousToken?: string, name?: string) {
  const body: Record<string, string> = {};
  if (previousToken) body.previousToken = previousToken;
  const trimmed = name?.trim();
  if (trimmed) body.name = trimmed;
  return body;
}

const postJson = (body: string) => ({
  method: "POST",
  body,
  headers: { "content-type": "application/json" },
});
async function fetchApi(origin: string, path: string, init?: RequestInit) {
  try {
    return await fetch(origin + path, { ...init, redirect: "error" });
  } catch {
    throw new Error("Cannot reach the madarch server");
  }
}
async function connect(explicit?: string, adapter: Adapter = "cli", name?: string) {
  const { origin, previousToken } = await target(explicit, adapter, true);
  const started = await fetchApi(
    origin,
    adapter === "mcp" ? "/api/pairing/mcp/requests" : "/api/pairing/requests",
    postJson(JSON.stringify(pairBody(previousToken, name))),
  );
  if (!started.ok)
    throw new Error("Pairing unavailable. Ask the server operator to enable pairing and activate a workspace.");
  const { code, claim } = (await started.json()) as { code: string; claim: string };
  console.error(`Open ${origin}/#settings?section=pairing and approve this pairing code: ${code}`);
  const signal = AbortSignal.timeout(300_000);
  const decision = await awaitPairing(origin, claim, signal);
  if (decision === "rejected") throw new Error("Pairing rejected.");
  if (decision !== "approved") throw new Error("Pairing timed out. Run madarch connect again.");
  const response = await fetchApi(origin, "/api/pairing/claim", { ...postJson(JSON.stringify({ claim })), signal });
  if (!response.ok) throw new Error("Pairing claim failed");
  const { token, expiresAt } = (await response.json()) as { token: string; expiresAt: string };
  await saveProfile({ origin, token, expiresAt }, adapter);
  return { connected: true, origin, expiresAt };
}

// The server sends one terminal SSE frame and closes; reconnect once after interruption.
async function awaitPairing(origin: string, claim: string, signal: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetchApi(origin, "/api/pairing/wait", {
      ...postJson(JSON.stringify({ claim })),
      signal,
    }).catch(() => undefined);
    if (!response) continue;
    if (!response.ok) throw new Error(`Pairing decision unavailable (HTTP ${String(response.status)}).`);
    try {
      const frame = await response.text();
      if (frame) return parsePairingFrame(frame);
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === 1) throw error;
    }
  }
  return undefined;
}

function parsePairingFrame(frame: string) {
  if (frame === "data: approved\n\n") return "approved";
  if (frame === "data: rejected\n\n") return "rejected";
  return undefined;
}

const cliLocale = () => operationLocale(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "");

async function readHealth(response: Response) {
  const { live, ready, reason, authenticated, workspaceId, buildSha } =
    record(await response.json().catch(() => undefined)) ?? {};
  if (typeof live !== "boolean" || typeof ready !== "boolean") throw new Error("Invalid health response");
  return { live, ready, reason, authenticated, workspaceId, buildSha };
}

type StatusHealth = Awaited<ReturnType<typeof readHealth>>;
type Connection = Awaited<ReturnType<typeof target>>;

async function probeStatus({ origin, token }: Connection): Promise<StatusHealth | undefined> {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  try {
    const response = await fetchApi(origin, "/health?details=cli", { headers, signal: AbortSignal.timeout(5_000) });
    if (response.ok || response.status === 503) return await readHealth(response);
  } catch {
    // The status command should still report its local target and build when offline.
  }
  return undefined;
}

function authorizationState({ token, previousToken }: Connection, health?: StatusHealth) {
  if (!token) return previousToken ? "expired" : "not_connected";
  if (health?.authenticated === true) return "authenticated";
  if (health?.authenticated === false) return "rejected";
  return "unknown";
}

function statusAdvice(authorization: ReturnType<typeof authorizationState>, health?: StatusHealth) {
  if (!health) return { nextAction: "Check the server URL or start a local server with madarch serve." };
  if (["not_connected", "expired", "rejected"].includes(authorization)) return { nextAction: "Run madarch connect." };
  return {};
}

const stringOrNull = (value: unknown) => (typeof value === "string" ? value : null);

function serverStatus(health?: StatusHealth) {
  return {
    serverBuildSha: stringOrNull(health?.buildSha),
    live: health?.live ?? false,
    ready: health?.ready ?? false,
    ...(typeof health?.reason === "string" && { reason: health.reason }),
  };
}

async function cliStatus(explicit?: string) {
  const connection = await target(explicit, "cli", true);
  const health = await probeStatus(connection);
  const authorization = authorizationState(connection, health);
  return {
    origin: connection.origin,
    version: CLI_VERSION,
    ...serverStatus(health),
    workspaceId: stringOrNull(authorization === "authenticated" ? health?.workspaceId : null),
    authorization,
    ...statusAdvice(authorization, health),
  };
}

function client(explicit?: string, adapter: Adapter = "cli") {
  let connection: ReturnType<typeof target> | undefined;
  async function request(path: string, init?: RequestInit) {
    const { origin, token } = await (connection ??= target(explicit, adapter));
    const headers = new Headers(init?.headers);
    headers.set("accept-language", cliLocale());
    if (!token)
      throw new Error(
        adapter === "mcp"
          ? "Connection required. Run madarch connect-mcp."
          : "Connection required. Run madarch connect.",
      );
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await fetchApi(origin, path, { ...init, headers });
    return await checked(res, path.startsWith("/api/operations/invoke?"));
  }
  const list = async () =>
    (await (await request("/api/operations?include=descriptors")).json()) as OperationDescriptor[];
  const invoke = async (name: string, input: unknown, signal?: AbortSignal) => {
    const init = postJson(JSON.stringify(input));
    const r = await request(`/api/operations/invoke?name=${encodeURIComponent(name)}`, {
      ...init,
      headers: { ...init.headers, "x-madarch-request": "invoke" },
      signal: signal ?? null,
    });
    const envelope = record(await r.json().catch(() => undefined));
    if (!envelope || !Object.hasOwn(envelope, "value")) throw new Error("Invalid operation response");
    return envelope.value;
  };
  return {
    describeAll: list,
    list: async () => (await (await request("/api/operations")).json()) as string[],
    describe: async (name: string) => (await list()).find((entry) => entry.name === name),
    invoke,
  };
}

export async function runClient(args: readonly string[]) {
  const result = await runCli(args, {
    locale: cliLocale(),
    client,
    status: cliStatus,
    version: CLI_VERSION,
    connect,
    mcp: (url) => runMcpApp(client(url, "mcp")),
  });
  if (result.output !== undefined) {
    const rendered =
      result.format === "text" && typeof result.output === "string" ? result.output : JSON.stringify(result.output);
    if (result.stream === "stderr") console.error(rendered);
    else console.log(rendered);
  }
  process.exitCode = result.exitCode;
}

async function throwResponseError(res: Response): Promise<never> {
  if (res.status !== 404) {
    const body = record(await res.json().catch(() => undefined));
    const code = res.status === 422 ? readOperationErrorCode(body) : undefined;
    const issues = readOperationValidationIssues(body);
    if (code) throw new PublicOperationError(code, undefined, code === "validation" ? issues : undefined);
    if (issues?.length) {
      const summaries = [...new Set(issues.map((issue) => issue.message))].join("; ");
      throw Object.assign(new Error(`Invalid input: ${summaries}`), { issues });
    }
  }
  throw new Error(res.status === 404 ? "Operation not found" : "Operation failed");
}

async function checked(res: Response, invoking: boolean) {
  if (invoking && res.status === 409) {
    const body = record(
      await res
        .clone()
        .json()
        .catch(() => undefined),
    );
    if (isWriteVersionConflict(body?.value)) return res;
  }
  if (res.status === 401) throw new Error("Connection required. Run madarch connect.");
  if (!res.ok) await throwResponseError(res);
  return res;
}
