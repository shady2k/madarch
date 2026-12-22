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
  setWorkspace(workspaceId: string, notifyIfUnchanged?: boolean): void;
}

const LOCAL_PERMISSIONS = Object.freeze([
  "workspace.read",
  "workspace.write",
  "marketplace.read",
  "marketplace.write",
  "graph.read",
  "graph.apply",
  "statement.read",
  "statement.write",
  "task.read",
  "task.write",
  "adr.read",
  "adr.write",
  "open-question.read",
  "open-question.write",
  "rule.read",
  "rule.write",
  "diagram.read",
  "diagram.write",
  "component.read",
  "component.write",
  "requirement.read",
  "requirement.write",
  "use-case.read",
  "use-case.write",
  "milestone.read",
  "milestone.write",
  "glossary-term.read",
  "glossary-term.write",
  "person.read",
  "person.write",
  "document.read",
  "document.write",
  "environment.read",
  "environment.write",
  "deployment.read",
  "deployment.write",
  "host.read",
  "host.write",
  ...["software-system", "crosscutting-concept", "domain", "bounded-context", "contract", "api-operation"].flatMap(
    (p) => [`${p}.read`, `${p}.write`],
  ),
  "service.read",
  "service.write",
  "repository.read",
  "repository.write",
  "directory.read",
  "directory.write",
  "file.read",
  "file.write",
  "module.read",
  "module.write",
  "symbol.read",
  "symbol.write",
  "database.read",
  "database.write",
  "table.read",
  "table.write",
  "automation.read",
  "automation.write",
  "fill.read",
  "fill.write",
  "template.read",
  "template.write",
  "dev.read",
  "dev.write",
]);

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
    permissions: LOCAL_PERMISSIONS,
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
  return {
    current: () => current,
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
