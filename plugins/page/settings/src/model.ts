import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
export interface WorkspaceInfo {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage: string;
  readonly translationLanguages: readonly string[];
  readonly plugins: readonly string[];
}
export interface TemplateInfo {
  readonly applied: boolean;
  readonly title: string;
  readonly description: string;
  readonly presetId: string;
}
export interface PluginEntry {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
}
export interface CatalogSource {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}
export interface SettingsData {
  readonly workspace: WorkspaceInfo | null;
  readonly template: TemplateInfo | null;
  readonly plugins: readonly PluginEntry[];
  readonly sources: readonly CatalogSource[];
  readonly counts: ReadonlyMap<string, number>;
}
const optStr = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const hasOp = (context: UiComponentContext, op: string) => context.operations.some(({ name }) => name === op);
const pickText = (a: unknown, b: unknown) => optStr(a) ?? optStr(b) ?? "";
function parseWorkspace(raw: unknown): WorkspaceInfo | null {
  const ws: Partial<Record<keyof WorkspaceInfo, unknown>> | undefined = record(record(raw)?.workspace);
  if (!ws || typeof ws.id !== "string") return null;
  const template = optStr(ws.template);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
  return {
    id: ws.id,
    name: optStr(ws.name) ?? ws.id,
    contentLanguage: optStr(ws.contentLanguage) ?? "en",
    translationLanguages: strings(ws.translationLanguages),
    plugins: strings(ws.plugins),
    ...(template ? { template } : {}),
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
function addCatalogPlugin(map: Map<string, PluginEntry>, item: unknown): void {
  const row: { readonly id?: unknown; readonly category?: unknown; readonly title?: unknown } | undefined =
    record(item);
  const rawId = optStr(row?.id);
  if (!rawId || row?.category !== "entity") return;
  const id = rawId.replace(/^system\.entity\./, "");
  if (!map.has(id)) map.set(id, { id, label: optStr(row.title) ?? id, enabled: false });
}
function parsePlugins(context: UiComponentContext, rawCatalog: unknown): readonly PluginEntry[] {
  const map = new Map<string, PluginEntry>();
  for (const op of context.operations) {
    if (!op.collection || !op.name.endsWith(".list")) continue;
    const id = op.name.slice(0, -5);
    map.set(id, { id, label: op.collection.label, enabled: true });
  }
  const catalogItems = record(rawCatalog)?.plugins;
  if (Array.isArray(catalogItems)) {
    for (const item of catalogItems) addCatalogPlugin(map, item);
  }
  return [...map.values()];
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
export async function loadSettingsData(context: UiComponentContext): Promise<SettingsData> {
  const collections = context.operations
    .filter((operation) => operation.collection && operation.name.endsWith(".list"))
    .map((operation) => operation.name);
  const [wsRaw, tplRaw, catRaw, countsRaw] = await Promise.all([
    readOp(context, "workspace.current", {}),
    readOp(context, "template.state", {}),
    readOp(context, "marketplace.list", { kind: "plugins" }),
    readOp(context, "graph.counts", { collections }),
  ]);
  return {
    workspace: parseWorkspace(wsRaw),
    template: parseTemplate(tplRaw),
    plugins: parsePlugins(context, catRaw),
    sources: parseSources(catRaw),
    counts: parseCounts(countsRaw),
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
