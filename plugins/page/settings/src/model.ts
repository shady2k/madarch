import { record, type UiComponentContext } from "@madarch/contract-ui";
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

const optStr = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const hasOp = (context: UiComponentContext, op: string) => context.operations.some(({ name }) => name === op);
const pickText = (a: unknown, b: unknown) => optStr(a) ?? optStr(b) ?? "";

function parseWorkspaceRecord(raw: unknown): WorkspaceInfo | null {
  const ws: Partial<Record<keyof WorkspaceInfo, unknown>> | undefined = record(raw);
  if (!ws || typeof ws.id !== "string") return null;
  const template = optStr(ws.template);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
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

function parseWorkspace(raw: unknown): WorkspaceInfo | null {
  return parseWorkspaceRecord(record(raw)?.workspace);
}

function parseWorkspaceList(raw: unknown): {
  readonly workspaces: readonly WorkspaceInfo[];
  readonly activeWorkspaceId: string | null;
} {
  const data = record(raw);
  const items = Array.isArray(data?.workspaces) ? data.workspaces : [];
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

function parseTemplate(raw: unknown): TemplateInfo | null {
  const data = record(raw);
  if (!data) return null;
  const state = record(data.state);
  const preset = record(data.preset);
  return {
    applied: data.applied === true,
    title: pickText(state?.title, preset?.title),
    description: pickText(state?.description, preset?.description),
    presetId: optStr(preset?.id) ?? "",
  };
}

function parseSources(raw: unknown): readonly CatalogSource[] {
  const items = record(raw)?.sources;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const row = record(item);
    const id = optStr(row?.id);
    const url = optStr(row?.url);
    return id && url ? [{ id, label: optStr(row?.label) ?? id, url }] : [];
  });
}

async function readOp(context: UiComponentContext, op: string, input: object): Promise<unknown> {
  if (!hasOp(context, op)) return null;
  return context.invoke(op, input, context.signal).catch(() => null);
}

function parseCounts(raw: unknown): ReadonlyMap<string, number> {
  const data = record(raw);
  const counts = new Map<string, number>();
  for (const [name, count] of Object.entries(data ?? {})) {
    if (typeof count === "number") counts.set(name, count);
  }
  return counts;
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
  if (!hasOp(context, "marketplace.list")) return { ok: true, sources: [] };
  try {
    const raw = await context.invoke("marketplace.list", { kind: "plugins" }, context.signal);
    return { ok: true, sources: parseSources(raw) };
  } catch {
    return { ok: false, sources: [] };
  }
}

export async function loadNavigationCounts(context: UiComponentContext): Promise<ReadonlyMap<string, number>> {
  const collections = context.operations
    .filter((operation) => operation.collection && operation.name.endsWith(".list"))
    .map((operation) => operation.name);
  const countsRaw = await readOp(context, "graph.counts", { collections });
  return parseCounts(countsRaw);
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
  ["dev-workspace", { defaultTitle: "Developer workspace", label: () => t("template-dev-workspace") }],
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
