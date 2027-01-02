import { marketplaceListOperation } from "@madarch/contract-marketplace";
import { jsonObject, loadCollectionCounts, type JsonValue, type UiComponentContext } from "@madarch/contract-ui";
import { readWorkspacePlugins, type PluginEntry } from "./plugin-model.ts";
import { t } from "./messages.ts";

export interface WorkspaceInfo {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage: string;
  readonly translationLanguages: readonly string[];
  readonly timeZone: string;
  readonly plugins: readonly string[];
}

export interface TemplateInfo {
  readonly applied: boolean;
  readonly title: string;
  readonly description: string;
  readonly presetId: string;
}

export interface CatalogSource {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}

export interface SpaceData {
  readonly workspace: WorkspaceInfo | null;
  readonly workspaces: readonly WorkspaceInfo[];
  readonly activeWorkspaceId: string | null;
  readonly template: TemplateInfo | null;
}

export interface CatalogSourcesResult {
  readonly ok: boolean;
  readonly sources: readonly CatalogSource[];
}

export interface SettingsData extends SpaceData {
  readonly plugins: readonly PluginEntry[] | null;
  readonly sources: readonly CatalogSource[];
  readonly counts: ReadonlyMap<string, number>;
}

type Json = JsonValue | undefined;
const optStr = (value: Json): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const hasOp = (context: UiComponentContext, op: string) => context.operations.some(({ name }) => name === op);
const pickText = (a: Json, b: Json) => optStr(a) ?? optStr(b) ?? "";

function parseWorkspaceRecord(raw: Json): WorkspaceInfo | null {
  const ws = jsonObject(raw);
  if (!ws || typeof ws.id !== "string") return null;
  const template = optStr(ws.template);
  const strings = (v: Json) =>
    Array.isArray(v) ? (v as readonly JsonValue[]).filter((p): p is string => typeof p === "string") : [];
  return {
    id: ws.id,
    name: optStr(ws.name) ?? ws.id,
    contentLanguage: optStr(ws.contentLanguage) ?? "en",
    translationLanguages: strings(ws.translationLanguages),
    timeZone: optStr(ws.timeZone) ?? "UTC",
    plugins: strings(ws.plugins),
    ...(template ? { template } : {}),
  };
}

function parseWorkspace(raw: Json): WorkspaceInfo | null {
  return parseWorkspaceRecord(jsonObject(raw)?.workspace);
}

function parseWorkspaceList(raw: Json): {
  readonly workspaces: readonly WorkspaceInfo[];
  readonly activeWorkspaceId: string | null;
} {
  const data = jsonObject(raw);
  const items = Array.isArray(data?.workspaces) ? (data.workspaces as readonly JsonValue[]) : [];
  const activeId =
    typeof data?.activeWorkspaceId === "string" && data.activeWorkspaceId ? data.activeWorkspaceId : null;
  return {
    workspaces: items.flatMap((item) => {
      const parsed = parseWorkspaceRecord(item);
      return parsed ? [parsed] : [];
    }),
    activeWorkspaceId: activeId,
  };
}

function parseTemplate(raw: Json): TemplateInfo | null {
  const data = jsonObject(raw);
  if (!data) return null;
  const state = jsonObject(data.state);
  const preset = jsonObject(data.preset);
  return {
    applied: data.applied === true,
    title: pickText(state?.title, preset?.title),
    description: pickText(state?.description, preset?.description),
    presetId: optStr(preset?.id) ?? "",
  };
}

function parseSources(raw: Json): readonly CatalogSource[] {
  const items = jsonObject(raw)?.sources;
  if (!Array.isArray(items)) return [];
  return (items as readonly JsonValue[]).flatMap((item) => {
    const row = jsonObject(item);
    const id = optStr(row?.id);
    const url = optStr(row?.url);
    return id && url ? [{ id, label: optStr(row?.label) ?? id, url }] : [];
  });
}

async function readOp(context: UiComponentContext, op: string, input: object): Promise<Json> {
  if (!hasOp(context, op)) return null;
  return context.invoke(op, input, context.signal).catch(() => null) as Promise<Json>;
}

export async function loadSpaceData(context: UiComponentContext): Promise<SpaceData> {
  const [wsRaw, listRaw, tplRaw] = await Promise.all([
    readOp(context, "workspace.current", {}),
    readOp(context, "workspace.list", {}),
    readOp(context, "template.state", {}),
  ]);
  const list = parseWorkspaceList(listRaw);
  return {
    workspace: parseWorkspace(wsRaw),
    workspaces: list.workspaces,
    activeWorkspaceId: list.activeWorkspaceId,
    template: parseTemplate(tplRaw),
  };
}

export async function loadCatalogSources(context: UiComponentContext): Promise<CatalogSourcesResult> {
  if (!hasOp(context, marketplaceListOperation.name)) return { ok: true, sources: [] };
  try {
    const raw = await marketplaceListOperation.call(
      { invoke: (name, input) => context.invoke(name, input, context.signal) },
      { kind: "plugins" },
    );
    return { ok: true, sources: parseSources(raw) };
  } catch {
    return { ok: false, sources: [] };
  }
}

export async function loadNavigationCounts(context: UiComponentContext): Promise<ReadonlyMap<string, number>> {
  const collections = context.operations
    .filter((operation) => operation.collection !== undefined)
    .map((operation) => operation.name);
  return loadCollectionCounts(context, collections);
}

export async function loadSettingsData(context: UiComponentContext): Promise<SettingsData> {
  const [space, catalogs, plugins, counts] = await Promise.all([
    loadSpaceData(context),
    loadCatalogSources(context),
    readWorkspacePlugins(context),
    loadNavigationCounts(context),
  ]);
  return {
    workspace: space.workspace,
    workspaces: space.workspaces,
    activeWorkspaceId: space.activeWorkspaceId,
    template: space.template,
    plugins,
    sources: catalogs.sources,
    counts,
  };
}

const templateLabels = new Map([
  ["tracker", { defaultTitle: "Tracker", label: () => t("template-tracker") }],
  ["product-management", { defaultTitle: "Product management", label: () => t("template-product-management") }],
]);

function localizedTemplateTitle(id = "", title = ""): string | undefined {
  const localized = templateLabels.get(id);
  if (localized && (!title || title === localized.defaultTitle)) return localized.label();
  return undefined;
}

export function templateDisplayName(templateId: string | undefined, info: TemplateInfo | null): string {
  const title = info?.title;
  const localized = localizedTemplateTitle(templateId ?? info?.presetId, title);
  return localized || title || templateId || "—";
}
