import { z } from "zod";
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

const nonEmptyString = z.string().trim().min(1);
const accessSchema = z.object({
  principal: z.object({ id: nonEmptyString }),
  workspaceId: z.string().trim().optional().default(""),
  revision: nonEmptyString,
  permissions: z.array(nonEmptyString),
});

function parseAccess(raw: string, signal: AbortSignal): HostAccess | undefined {
  try {
    const parsed = accessSchema.safeParse(JSON.parse(raw) as unknown);
    if (!parsed.success) return undefined;
    return Object.freeze({
      principal: Object.freeze({ id: parsed.data.principal.id }),
      workspaceId: parsed.data.workspaceId,
      revision: parsed.data.revision,
      permissions: Object.freeze(parsed.data.permissions),
      opaque: undefined,
      signal,
    });
  } catch {
    return undefined;
  }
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
                : resolveHostPermissions(composition?.(current.workspaceId) ?? new Set())),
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
