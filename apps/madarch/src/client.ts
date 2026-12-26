import { runCli } from "@madarch/plugin-cli";
import { readOperationValidationIssues, type OperationDescriptor } from "@madarch/contract-operations";
import { readProfile, saveProfile, serverOrigin } from "./cli-profile.ts";
import { runMcpApp } from "./mcp.ts";
import { resolveServerUrl } from "./start-flow.ts";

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

const post = (body: unknown) => ({
  method: "POST",
  body: JSON.stringify(body),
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
    post(pairBody(previousToken, name)),
  );
  if (!started.ok)
    throw new Error("Pairing unavailable. Ask the server operator to enable pairing and activate a workspace.");
  const { code, claim } = (await started.json()) as { code: string; claim: string };
  console.error(`Open ${origin}/#settings?section=pairing and approve this pairing code: ${code}`);
  const end = Date.now() + 5 * 60_000;
  while (Date.now() < end) {
    const response = await fetchApi(origin, "/api/pairing/claim", post({ claim }));
    if (response.ok) {
      const { token, expiresAt } = (await response.json()) as { token: string; expiresAt: string };
      await saveProfile({ origin, token, expiresAt }, adapter);
      return { connected: true, origin, expiresAt };
    }
    if (response.status !== 409) throw new Error("Pairing claim failed");
    await Bun.sleep(1000);
  }
  throw new Error("Pairing timed out. Run madarch connect again.");
}

function client(explicit?: string, adapter: Adapter = "cli") {
  let connection: ReturnType<typeof target> | undefined;
  async function request(path: string, init?: RequestInit) {
    const { origin, token } = await (connection ??= target(explicit, adapter));
    const headers = new Headers(init?.headers);
    if (path !== "/health" && !token)
      throw new Error(
        adapter === "mcp"
          ? "Connection required. Run madarch connect-mcp."
          : "Connection required. Run madarch connect.",
      );
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await fetchApi(origin, path, { ...init, headers });
    return await checked(res);
  }
  const list = async () =>
    (await (await request("/api/operations?include=descriptors")).json()) as OperationDescriptor[];
  const invoke = async (name: string, input: unknown, signal?: AbortSignal) => {
    const init = post(input);
    const r = await request(`/api/operations/invoke?name=${encodeURIComponent(name)}`, {
      ...init,
      headers: { ...init.headers, "x-madarch-request": "invoke" },
      signal: signal ?? null,
    });
    return ((await r.json()) as { value: unknown }).value;
  };
  return {
    list: async () => (await list()).map(({ name }) => name),
    describe: async (name: string) => (await list()).find((entry) => entry.name === name),
    invoke,
    health: async () => (await (await request("/health")).json()) as { live: boolean; ready: boolean },
  };
}

export async function runClient(args: readonly string[]) {
  const result = await runCli(args, { client, connect, mcp: (url) => runMcpApp(client(url, "mcp")) });
  if (result.output !== undefined)
    console.log(result.format === "text" ? result.output : JSON.stringify(result.output));
  process.exitCode = result.exitCode;
}

async function checked(res: Response) {
  if (res.status === 401) throw new Error("Connection required. Run madarch connect.");
  if (!res.ok) {
    if (res.status !== 404) {
      const body: unknown = await res.json().catch(() => null);
      const issues = readOperationValidationIssues(body);
      if (issues?.length) {
        const summaries = [...new Set(issues.map((issue) => issue.message))].join("; ");
        throw Object.assign(new Error(`Invalid input: ${summaries}`), { issues });
      }
    }
    throw new Error(res.status === 404 ? "Operation not found" : "Operation failed");
  }
  return res;
}
