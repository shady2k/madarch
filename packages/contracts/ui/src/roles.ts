import { isJsonValue } from "@madarch/contract-object";
import { jsonObject, record, type JsonObject } from "./helpers.ts";
import type { UiComponentNode, UiPageDefinition } from "./page.ts";
import { readPresentation, type UiPresentation } from "./type-presentation.ts";

export interface UiRoleDefinition {
  readonly id: string;
  readonly labelKey: string;
  readonly descriptionKey?: string;
  readonly navGroupOrder?: readonly string[];
  readonly expandSections?: readonly string[];
}

export interface UiRoleSet {
  readonly defaultRole: string;
  readonly roles: readonly UiRoleDefinition[];
  readonly presentation: UiPresentation;
}

export interface UiReaderRoleState {
  readonly role: string | null;
  readonly chosen: boolean;
}

export interface UiReaderRoleRuntime {
  readonly read: () => UiReaderRoleState;
  readonly set: (role: string) => void;
  readonly skip: (defaultRole: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly sync: () => void;
}

type RoleValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RoleValue[]
  | { readonly [key: string]: RoleValue };

const str = (v: RoleValue): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strList = (v: RoleValue): readonly string[] | undefined =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : undefined;

function readRole(raw: RoleValue): UiRoleDefinition | undefined {
  const row = record(raw);
  if (!row) return undefined;
  const [id, labelKey] = [str(row.id as RoleValue), str(row.labelKey as RoleValue)];
  if (!id || !labelKey) return undefined;
  const [descriptionKey, navGroupOrder, expandSections] = [
    str(row.descriptionKey as RoleValue),
    strList(row.navGroupOrder as RoleValue),
    strList(row.expandSections as RoleValue),
  ];
  return {
    id,
    labelKey,
    ...(descriptionKey ? { descriptionKey } : {}),
    ...(navGroupOrder ? { navGroupOrder } : {}),
    ...(expandSections ? { expandSections } : {}),
  };
}

function readRoleList(value: RoleValue): readonly UiRoleDefinition[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const roles = value.flatMap((item) => {
    const role = readRole(item as RoleValue);
    return role ? [role] : [];
  });
  return roles.length ? roles : undefined;
}

function readDefaultRole(roles: readonly UiRoleDefinition[], requested: string | undefined): string | undefined {
  return requested && roles.some((role) => role.id === requested) ? requested : roles[0]?.id;
}

function readRoleSet(raw: RoleValue): UiRoleSet | undefined {
  const row = record(raw);
  const presentation = readPresentation(row?.presentation);
  const roles = readRoleList(row?.roles as RoleValue);
  const defaultRole = roles ? readDefaultRole(roles, str(row?.defaultRole as RoleValue)) : undefined;
  return presentation && roles && defaultRole ? { defaultRole, roles, presentation } : undefined;
}

export interface UiRoleSource {
  readonly operation: string;
  readonly input?: JsonObject;
}

function readRoleSource(raw: RoleValue): UiRoleSource | undefined {
  const row = record(raw);
  const operation = str(row?.operation as RoleValue);
  if (!operation) return undefined;
  const rawInput = row?.input;
  if (rawInput === undefined) return { operation };
  const input = isJsonValue(rawInput) ? jsonObject(rawInput) : undefined;
  return input ? { operation, input } : undefined;
}

export function roleSetFromState(raw: unknown): UiRoleSet | undefined {
  const row = record(raw);
  if (row?.applied !== true) return undefined;
  return readRoleSet(record(record(record(row.preset)?.views)?.roles) as RoleValue);
}

function isNodeList(nodes: readonly UiComponentNode[]): boolean {
  return Array.isArray(nodes);
}

function roleSourceForNode(node: UiComponentNode): UiRoleSource | undefined {
  return readRoleSource(node.props?.roleSource as RoleValue);
}

function scanRoleSource(nodes: readonly UiComponentNode[] | undefined, depth: number): UiRoleSource | undefined {
  if (!nodes || depth > 8 || !isNodeList(nodes)) return undefined;
  for (const node of nodes) {
    if (!record(node)) continue;
    const direct = roleSourceForNode(node);
    if (direct) return direct;
    const nested = scanRoleSource(node.children, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

export function roleSourceFromPages(pages: readonly { readonly page: Pick<UiPageDefinition, "nodes"> }[] | undefined) {
  if (!pages) return undefined;
  for (const entry of pages) {
    const source = scanRoleSource(entry.page.nodes, 0);
    if (source) return source;
  }
  return undefined;
}

export function resolveRole(roleSet: UiRoleSet, selected: string | null | undefined): UiRoleDefinition {
  return (
    roleSet.roles.find((role) => role.id === selected) ??
    roleSet.roles.find((role) => role.id === roleSet.defaultRole) ??
    (roleSet.roles[0] as UiRoleDefinition)
  );
}

export function roleExpands(role: UiRoleDefinition | undefined, sectionKey: string): boolean | undefined {
  if (!role?.expandSections) return undefined;
  return role.expandSections.includes(sectionKey);
}

export function orderByRole<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  role: UiRoleDefinition | undefined,
): readonly T[] {
  const order = role?.navGroupOrder;
  if (!order?.length) return items;
  const ranks = new Map(order.map((id, index) => [id, index] as const));
  return [...items]
    .map((item, index) => ({ item, index, rank: ranks.get(idOf(item)) }))
    .sort((a, b) => {
      if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
      if (a.rank !== undefined) return -1;
      if (b.rank !== undefined) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

const fallbackListeners = new Set<() => void>();
let fallbackState: UiReaderRoleState = { role: null, chosen: true };
const fallbackRuntime: UiReaderRoleRuntime = {
  read: () => fallbackState,
  set: (role) => {
    fallbackState = { role, chosen: true };
    for (const listener of fallbackListeners) listener();
  },
  skip: (defaultRole) => {
    fallbackState = { role: defaultRole, chosen: true };
    for (const listener of fallbackListeners) listener();
  },
  subscribe: (listener) => {
    fallbackListeners.add(listener);
    return () => {
      fallbackListeners.delete(listener);
    };
  },
  sync: () => undefined,
};
let activeRuntime: UiReaderRoleRuntime = fallbackRuntime;

export function installReaderRole(runtime: UiReaderRoleRuntime): void {
  activeRuntime = runtime;
}

export const readerRole: UiReaderRoleRuntime = {
  read: () => activeRuntime.read(),
  set: (role) => {
    activeRuntime.set(role);
  },
  skip: (defaultRole) => {
    activeRuntime.skip(defaultRole);
  },
  subscribe: (listener) => activeRuntime.subscribe(listener),
  sync: () => {
    activeRuntime.sync();
  },
};
