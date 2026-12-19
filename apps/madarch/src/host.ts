export interface HostAccess {
  readonly principal: { readonly id: string };
  readonly workspaceId: string;
  readonly revision: string;
  readonly permissions: readonly string[];
  readonly opaque: unknown;
  readonly signal: AbortSignal;
}

export interface Host {
  current(): HostAccess;
  subscribe(listener: () => void): () => void;
}

const isNonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parsePermissions(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (!isNonEmpty(item)) return undefined;
    out.push(item.trim());
  }
  return Object.freeze(out);
}

function parseAccess(raw: string, signal: AbortSignal): HostAccess | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !isRecord(parsed.principal)) return undefined;
  const principalId = parsed.principal.id;
  const permissions = parsePermissions(parsed.permissions);
  if (!isNonEmpty(principalId) || !isNonEmpty(parsed.workspaceId) || !isNonEmpty(parsed.revision) || !permissions)
    return undefined;
  return Object.freeze({
    principal: Object.freeze({ id: principalId.trim() }),
    workspaceId: parsed.workspaceId.trim(),
    revision: parsed.revision.trim(),
    permissions,
    opaque: undefined,
    signal,
  });
}

export function readHost(env: NodeJS.ProcessEnv): Host {
  const signal = new AbortController().signal;
  const empty: HostAccess = Object.freeze({
    principal: Object.freeze({ id: "" }),
    workspaceId: "",
    revision: "",
    permissions: Object.freeze([]),
    opaque: undefined,
    signal,
  });
  const raw = env.MADARCH_HOST_ACCESS?.trim();
  const access = raw ? (parseAccess(raw, signal) ?? empty) : empty;
  return { current: () => access, subscribe: () => () => {} };
}
