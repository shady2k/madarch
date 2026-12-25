import { messages } from "@madarch/contract-i18n";
import {
  readRoleSet,
  readPresentation,
  record,
  type UiComponentContext,
  type UiPresentation,
  type UiRoleSet,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const GENERIC_SPACES = new Set(["", "entities", "сущности"]);

export type NavGroupKind = "area" | "space";

interface NavGroupTarget {
  readonly key: string;
  readonly kind: NavGroupKind;
  readonly id: string;
  readonly label: string;
}

export interface SidebarConfig {
  readonly order: readonly string[];
  readonly operationAreas: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, string>;
  readonly presentation?: UiPresentation;
  readonly standaloneCollections: ReadonlySet<string>;
  readonly pageCountOps: Readonly<Record<string, string>>;
  readonly roles?: UiRoleSet;
}

interface MutableSidebarConfig {
  order: string[];
  operationAreas: Map<string, string>;
  labels: Map<string, string>;
  presentation?: UiPresentation;
  standaloneCollections: Set<string>;
  pageCountOps: Record<string, string>;
  roles?: UiRoleSet;
}

function addAreaOps(id: string, ops: unknown, operationAreas: Map<string, string>): void {
  if (!Array.isArray(ops)) return;
  for (const op of ops) {
    if (typeof op === "string" && op) operationAreas.set(op, id);
  }
}

const strVal = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function readAreaEntry(raw: unknown, config: MutableSidebarConfig): void {
  const area = record(raw);
  if (!area) return;
  const id = strVal(area.id);
  const sections = record(area.sections);
  if (!id || !sections) return;
  if (!config.order.includes(id)) config.order.push(id);
  const label = strVal(area.label);
  if (label) config.labels.set(id, label);
  for (const ops of Object.values(sections)) addAreaOps(id, ops, config.operationAreas);
}

function readCollectionNav(
  entries: Readonly<Record<string, unknown>>,
  pageIds: ReadonlySet<string>,
  standalone: Set<string>,
  pageCountOps: Record<string, string>,
): void {
  for (const [opName, raw] of Object.entries(entries)) {
    const pageId = record(record(raw)?.navigation)?.pageId;
    if (typeof pageId !== "string" || !pageIds.has(pageId)) continue;
    standalone.add(opName);
    if (!Object.hasOwn(pageCountOps, pageId)) pageCountOps[pageId] = opName;
  }
}

function setCatalogPresentation(raw: unknown, config: MutableSidebarConfig): void {
  const presentation = readPresentation(raw);
  if (presentation && !config.presentation) config.presentation = presentation;
}

function readCatalogAreas(areas: unknown, config: MutableSidebarConfig): void {
  if (!Array.isArray(areas)) return;
  for (const raw of areas) readAreaEntry(raw, config);
}

function applyRoles(props: Readonly<Record<string, unknown>>, config: MutableSidebarConfig): void {
  const roles = readRoleSet(props.roles);
  if (roles && !config.roles) config.roles = roles;
}

function readNodeConfig(
  props: Readonly<Record<string, unknown>> | undefined,
  pageIds: ReadonlySet<string>,
  config: MutableSidebarConfig,
): void {
  if (!props) return;
  applyRoles(props, config);
  const catalog = record(props.catalog);
  setCatalogPresentation(catalog?.presentation, config);
  readCatalogAreas(catalog?.areas, config);
  const collections = record(catalog?.collections ?? props.collections);
  if (collections) readCollectionNav(collections, pageIds, config.standaloneCollections, config.pageCountOps);
}

export function readSidebarConfig(pages: UiComponentContext["pages"] = []): SidebarConfig {
  const config: MutableSidebarConfig = {
    order: [],
    operationAreas: new Map(),
    labels: new Map(),
    standaloneCollections: new Set(),
    pageCountOps: {},
  };
  const pageIds = new Set(pages.map((page) => page.pageId));
  for (const page of pages) for (const node of page.page.nodes) readNodeConfig(node.props, pageIds, config);
  return config;
}

function areaLabel(areaId: string, config: SidebarConfig): string {
  const explicit = config.labels.get(areaId);
  if (explicit) return explicit;
  const key = `catalog-area-${areaId}`;
  const translated = config.presentation && messages(config.presentation.namespace, config.presentation.locales)(key);
  if (translated && translated !== key) return translated;
  return areaId === "other" ? t("area-other") : areaId;
}

export function groupRank(group: Pick<NavGroupTarget, "kind" | "id">, config: SidebarConfig): number {
  if (group.kind !== "area") return config.order.length;
  const index = config.order.indexOf(group.id);
  return index === -1 ? config.order.length : index;
}

export function resolveNavGroup(operationName: string, rawSpace: string, config: SidebarConfig): NavGroupTarget {
  const space = rawSpace.trim();
  if (!GENERIC_SPACES.has(space.toLowerCase())) {
    return { key: `space:${space}`, kind: "space", id: space, label: space };
  }
  const areaId = config.operationAreas.get(operationName) ?? "other";
  return { key: `area:${areaId}`, kind: "area", id: areaId, label: areaLabel(areaId, config) };
}
