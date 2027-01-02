import { defineOperation, type Operations } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export interface WorkspaceNavigationView {
  readonly operation: string;
  readonly view: string;
}

/** Ordered pages and views included in the shared sidebar. */
export type IdPrefixMap = Readonly<Record<string, string>>;

const entityTypeKey = /^[a-z][a-z0-9-]*$/;
const idPrefixValue = /^[A-Z][A-Z0-9]*$/;

type StateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly StateValue[]
  | { readonly [key: string]: StateValue };
type StateRecord = Readonly<Record<string, StateValue>>;
export function parseIdPrefixes(raw: unknown): IdPrefixMap {
  const config = record(raw as StateValue);
  if (!config) throw new Error("Invalid idPrefixes configuration");
  const out: Record<string, string> = {};
  for (const [type, prefix] of Object.entries(config)) {
    if (!entityTypeKey.test(type) || typeof prefix !== "string" || !idPrefixValue.test(prefix))
      throw new Error(`Invalid idPrefixes entry: ${type}`);
    out[type] = prefix;
  }
  return Object.freeze(out);
}

export interface WorkspaceNavigation {
  readonly pages: readonly string[];
  readonly views: readonly WorkspaceNavigationView[];
}

const record = (value: StateValue): StateRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as StateRecord) : undefined;
const isKey = (value: StateValue): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value;

function unique<T>(items: readonly T[], key: (item: T) => string): readonly T[] {
  if (new Set(items.map(key)).size !== items.length) throw new Error("Duplicate navigation entry");
  return Object.freeze([...items]);
}

export function parseNavigation(raw: unknown): WorkspaceNavigation {
  const config = record(raw as StateValue);
  if (!config || Object.keys(config).some((key) => key !== "pages" && key !== "views"))
    throw new Error("Invalid navigation configuration");
  const { pages, views } = config;
  if (!Array.isArray(pages) || !pages.every(isKey) || !Array.isArray(views))
    throw new Error("Invalid navigation entries");
  const parsed = views.map((entry: StateValue): WorkspaceNavigationView => {
    const view = record(entry);
    if (!view || Object.keys(view).length !== 2 || !isKey(view.operation) || !isKey(view.view))
      throw new Error("Expected an operation and a view key");
    return Object.freeze({ operation: view.operation, view: view.view });
  });
  return Object.freeze({
    pages: unique(pages, (page) => page),
    views: unique(parsed, ({ operation, view }) => JSON.stringify([operation, view])),
  });
}

export interface RawWorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly timeZone?: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
  readonly navigation?: WorkspaceNavigation;
  readonly idPrefixes?: IdPrefixMap;
  readonly disabledPlugins?: readonly string[];
}

export interface WorkspaceDiskState {
  lastWorkspaceId: string | null;
  workspaces: RawWorkspaceRecord[];
  sources?: Record<string, readonly unknown[]>;
}

export interface WorkspaceStateStore {
  read(file: string): WorkspaceDiskState;
  transact<T>(file: string, change: (state: WorkspaceDiskState) => T): T;
  transactAsync?<T>(file: string, change: (state: WorkspaceDiskState) => T, signal?: AbortSignal): Promise<T>;
}

export const workspaceState: ServiceToken<WorkspaceStateStore> = {
  name: "workspace.state",
  version: "1.0.0",
};

function unwrapWorkspace(raw: object) {
  return "workspace" in raw ? (raw.workspace ?? raw) : raw;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
}

function workspaceName(raw: object): string {
  return "name" in raw && typeof raw.name === "string" ? raw.name : "";
}

function workspaceSummary(raw: object): WorkspaceSummary | undefined {
  if (!("id" in raw) || typeof raw.id !== "string" || !raw.id) return undefined;
  const name = workspaceName(raw);
  const template = "template" in raw && typeof raw.template === "string" ? raw.template : "";
  return { id: raw.id, name: name || raw.id, ...(template ? { template } : {}) };
}

function rowArray(value: object): value is readonly (object | null)[] {
  return Array.isArray(value);
}

function workspaceRows(raw: object): readonly WorkspaceSummary[] {
  if (!("workspaces" in raw) || !raw.workspaces || typeof raw.workspaces !== "object" || !rowArray(raw.workspaces))
    return [];
  return raw.workspaces.flatMap((item) => {
    return item && typeof item === "object" ? (workspaceSummary(item) ?? []) : [];
  });
}

export const workspaceListOperation = defineOperation<
  Record<string, never>,
  { readonly workspaces: readonly WorkspaceSummary[]; readonly activeWorkspaceId?: string }
>("workspace.list", (raw) => {
  if (!raw || typeof raw !== "object") return { workspaces: [] };
  const id = "activeWorkspaceId" in raw ? raw.activeWorkspaceId : undefined;
  return { workspaces: workspaceRows(raw), ...(typeof id === "string" ? { activeWorkspaceId: id } : {}) };
});

export const workspaceCurrentOperation = defineOperation<
  Record<string, never>,
  { readonly timeZone?: string; readonly name?: string; readonly workspace?: WorkspaceSummary }
>("workspace.current", (raw) => {
  if (raw === null || typeof raw !== "object") return {};
  const workspace = unwrapWorkspace(raw);
  if (typeof workspace !== "object") return {};
  const timeZone = workspaceTimeZone(workspace);
  return { ...(timeZone ? { timeZone } : {}), ...(workspace === raw ? {} : currentWorkspaceDetails(workspace)) };
});

function currentWorkspaceDetails(workspace: object) {
  const summary = workspaceSummary(workspace);
  const name = workspaceName(workspace);
  return {
    ...(summary ? { workspace: summary } : {}),
    ...(name ? { name } : {}),
  };
}

function workspaceTimeZone(raw: object): string | undefined {
  const value = "timeZone" in raw ? raw.timeZone : undefined;
  return typeof value === "string" && value.trim() ? value : undefined;
}

export type WorkspaceCreateRequest = {
  readonly name: string;
  readonly id?: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly timeZone?: string;
  readonly idPrefixes?: IdPrefixMap;
  readonly plugins?: readonly string[];
};

function workspaceWriteCommitted(raw: Awaited<ReturnType<Operations["invoke"]>>): boolean {
  return Boolean(raw && typeof raw === "object" && "outcome" in raw && raw.outcome === "committed");
}

export const workspaceCreateOperation = defineOperation<WorkspaceCreateRequest, boolean>("workspace.create", (raw) =>
  Boolean(raw && typeof raw === "object" && workspaceWriteCommitted(raw)),
);

export const workspaceOpenOperation = defineOperation<{ readonly workspaceId: string }, boolean>(
  "workspace.open",
  workspaceWriteCommitted,
);

export const workspaceDeleteOperation = defineOperation<{ readonly workspaceId: string }, boolean>(
  "workspace.delete",
  workspaceWriteCommitted,
);

export const workspaceRenameOperation = defineOperation<
  { readonly workspaceId: string; readonly name: string },
  boolean
>("workspace.rename", workspaceWriteCommitted);

export const workspaceUpdateSettingsOperation = defineOperation<
  {
    readonly contentLanguage?: string;
    readonly translationLanguages?: readonly string[];
    readonly timeZone?: string;
    readonly idPrefixes?: IdPrefixMap;
  },
  boolean
>("workspace.update-settings", workspaceWriteCommitted);

export const workspaceUpdateNavigationOperation = defineOperation<WorkspaceNavigation, boolean>(
  "workspace.update-navigation",
  workspaceWriteCommitted,
);

export const templateConfigureOperation = defineOperation<
  {
    readonly requestId: string;
    readonly settings: {
      readonly title?: string;
      readonly description?: string;
      readonly visibleSections?: readonly string[];
    };
  },
  boolean
>("template.configure", workspaceWriteCommitted);

export interface WorkspaceNavigationSnapshot {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly navigation: WorkspaceNavigation | null;
}

function parseOptionalNavigation(value: object | null | undefined): WorkspaceNavigation | null | undefined {
  if (value === null) return null;
  try {
    return parseNavigation(value);
  } catch {
    return undefined;
  }
}

export const workspaceNavigationOperation = defineOperation<
  Record<string, never>,
  WorkspaceNavigationSnapshot | undefined
>("workspace.navigation", (raw) =>
  raw !== null && typeof raw === "object" ? decodeNavigationSnapshot(raw) : undefined,
);

function decodeNavigationSnapshot(raw: object): WorkspaceNavigationSnapshot | undefined {
  const workspaceId = "workspaceId" in raw ? raw.workspaceId : undefined;
  const principalId = "principalId" in raw ? raw.principalId : undefined;
  const navigation = "navigation" in raw ? raw.navigation : undefined;
  if (typeof workspaceId !== "string" || typeof principalId !== "string") return undefined;
  const parsed = parseOptionalNavigation(typeof navigation === "object" ? navigation : undefined);
  return parsed === undefined ? undefined : { workspaceId, principalId, navigation: parsed };
}
