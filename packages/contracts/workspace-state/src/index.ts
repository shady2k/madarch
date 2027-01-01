import { defineOperation } from "@madarch/contract-operations";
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

/** Read the time zone projection from the workspace response. */
export const workspaceCurrentOperation = defineOperation<Record<string, never>, { readonly timeZone?: string }>(
  "workspace.current",
  (raw) => {
    if (raw === null || typeof raw !== "object") return {};
    const workspace = unwrapWorkspace(raw);
    if (typeof workspace !== "object" || !("timeZone" in workspace)) return {};
    const { timeZone } = workspace;
    return typeof timeZone === "string" && timeZone.trim() ? { timeZone } : {};
  },
);
