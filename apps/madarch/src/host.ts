import { PLATFORM_PERMISSIONS, resolveHostPermissions } from "./composition.ts";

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
  subscribe(listener: (change?: { readonly workspaceId?: string; readonly principalId?: string }) => void): () => void;
  setComposition?(
    resolve: (workspaceId: string) => ReadonlySet<string> | undefined,
    resolvePermissions?: (workspaceId: string) => readonly string[],
  ): void;
  setWorkspace(workspaceId: string, notifyIfUnchanged?: boolean): void;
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

function parseWorkspaceId(value: unknown): string | undefined {
  if (value === undefined || value === "") return "";
  return typeof value === "string" ? value.trim() : undefined;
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
  const workspaceId = parseWorkspaceId(parsed.workspaceId);
  const permissions = parsePermissions(parsed.permissions);
  if (!isNonEmpty(principalId) || workspaceId === undefined || !isNonEmpty(parsed.revision) || !permissions)
    return undefined;
  return Object.freeze({
    principal: Object.freeze({ id: principalId.trim() }),
    workspaceId,
    revision: parsed.revision.trim(),
    permissions,
    opaque: undefined,
    signal,
  });
}

function defaultAccess(interactive: boolean, initialWorkspaceId: string, signal: AbortSignal): HostAccess {
  if (!interactive) {
    return Object.freeze({
      principal: Object.freeze({ id: "" }),
      workspaceId: "",
      revision: "",
      permissions: Object.freeze([]),
      opaque: undefined,
      signal,
    });
  }
  return Object.freeze({
    principal: Object.freeze({ id: "local" }),
    workspaceId: initialWorkspaceId,
    revision: "1",
    permissions: [...PLATFORM_PERMISSIONS, "workspace.owner"],
    opaque: undefined,
    signal,
  });
}

export function readHost(env: NodeJS.ProcessEnv, interactive = false, initialWorkspaceId = ""): Host {
  const signal = new AbortController().signal;
  const raw = env.MADARCH_HOST_ACCESS?.trim();
  const fallback = defaultAccess(interactive, initialWorkspaceId, signal);
  let current = raw ? (parseAccess(raw, signal) ?? defaultAccess(false, "", signal)) : fallback;
  const listeners = new Set<(change?: { readonly workspaceId?: string; readonly principalId?: string }) => void>();
  let composition: ((workspaceId: string) => ReadonlySet<string> | undefined) | undefined;
  let permissionsResolver: ((workspaceId: string) => readonly string[]) | undefined;
  return {
    setComposition(resolve, resolvePermissions) {
      composition = resolve;
      permissionsResolver = resolvePermissions;
    },
    current: () =>
      raw || !interactive
        ? current
        : {
            ...current,
            permissions: [
              ...(permissionsResolver
                ? permissionsResolver(current.workspaceId)
                : resolveHostPermissions(composition?.(current.workspaceId))),
              "workspace.owner",
            ],
          },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setWorkspace(workspaceId, notifyIfUnchanged = false) {
      const prev = current.workspaceId;
      if (prev === workspaceId && !notifyIfUnchanged) return;
      if (prev !== workspaceId) current = Object.freeze({ ...current, workspaceId });
      for (const listener of listeners) listener({ workspaceId: prev });
    },
  };
}
