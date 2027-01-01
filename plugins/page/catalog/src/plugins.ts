import { localization } from "@madarch/contract-i18n";
import { jsonObject, type JsonValue, type UiComponentContext, type UiPluginSwitchState } from "@madarch/contract-ui";
import { placement, type CatalogBindings } from "./bindings.ts";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";

const readOperation = "workspace.plugins";
const writeOperation = "workspace.update-plugins";
const exposes = (context: UiComponentContext, name: string) => context.operations.some((op) => op.name === name);
export const canManagePlugins = (context: UiComponentContext) => exposes(context, writeOperation);

interface DependentContract {
  readonly id: string;
  readonly contracts: readonly { readonly name: string; readonly version: string }[];
}

interface PluginLocaleText {
  readonly title?: string;
  readonly description?: string;
}

interface PluginInfo {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly locales?: Readonly<Record<string, PluginLocaleText>>;
  readonly entity: boolean;
  readonly catalogService: boolean;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly required: boolean;
  readonly requiredReason?: string;
  readonly enables: readonly string[];
  readonly dependents: readonly string[];
  readonly dependentContracts: readonly DependentContract[];
}

type Json = JsonValue | undefined;

const strings = (value: Json): readonly string[] =>
  Array.isArray(value) ? (value as readonly JsonValue[]).filter((id): id is string => typeof id === "string") : [];

function dependentContracts(value: Json): readonly DependentContract[] {
  if (!Array.isArray(value)) return [];
  return (value as readonly JsonValue[]).flatMap((entry) => {
    const row = jsonObject(entry);
    if (!row || typeof row.id !== "string" || !Array.isArray(row.contracts)) return [];
    const contracts = (row.contracts as readonly JsonValue[]).flatMap((item) => {
      const contract = jsonObject(item);
      return contract && typeof contract.name === "string" && typeof contract.version === "string"
        ? [{ name: contract.name, version: contract.version }]
        : [];
    });
    return contracts.length ? [{ id: row.id, contracts }] : [];
  });
}

function activeLanguage(): string {
  return localization()?.language().split("-")[0] ?? "en";
}

function localReason(raw: Json): Json {
  const reason = jsonObject(raw);
  const language = activeLanguage();
  return reason?.[language] ?? reason?.en;
}

function nonEmptyString(value: Json): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readLocaleEntry(raw: Json): PluginLocaleText | undefined {
  const entry = jsonObject(raw);
  if (!entry) return undefined;
  const title = nonEmptyString(entry.title);
  const description = nonEmptyString(entry.description);
  if (!title && !description) return undefined;
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}

function readLocales(raw: Json): Readonly<Record<string, PluginLocaleText>> | undefined {
  const obj = jsonObject(raw);
  if (!obj) return undefined;
  const entries = Object.entries(obj).flatMap(([lang, value]) => {
    const entry = readLocaleEntry(value);
    return entry ? [[lang, entry] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function localPluginText(plugin: PluginInfo, field: "title" | "description"): string {
  const language = activeLanguage();
  return plugin.locales?.[language]?.[field] ?? plugin.locales?.en?.[field] ?? plugin[field];
}

function readPlugin(raw: Json): PluginInfo | undefined {
  const row = jsonObject(raw);
  if (!row || typeof row.id !== "string" || typeof row.title !== "string" || typeof row.description !== "string")
    return undefined;
  const requiredReason = localReason(row.requiredReason);
  const locales = readLocales(row.locales);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    ...(locales ? { locales } : {}),
    entity: row.category === "entities",
    catalogService: row.catalogService === true,
    enabled: row.enabled === true,
    available: row.available === true,
    required: row.required === true,
    ...(typeof requiredReason === "string" ? { requiredReason } : {}),
    enables: strings(row.enables),
    dependents: strings(row.dependents),
    dependentContracts: dependentContracts(row.dependentContracts),
  };
}

export async function loadPlugins(context: UiComponentContext): Promise<ReadonlyMap<string, PluginInfo>> {
  if (!exposes(context, readOperation)) return new Map();
  const raw = jsonObject((await context.invoke(readOperation, {}, context.signal)) as Json)?.plugins;
  if (!Array.isArray(raw)) throw new Error("Invalid workspace plugin catalog");
  const plugins = (raw as readonly JsonValue[]).map(readPlugin).filter((plugin) => plugin !== undefined);
  return new Map(plugins.map((plugin) => [plugin.id, plugin]));
}

export function pluginTypeLabels(plugins: ReadonlyMap<string, PluginInfo>): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const plugin of plugins.values()) {
    if (!plugin.entity) continue;
    const title = localPluginText(plugin, "title");
    labels.set(plugin.id, title);
    const short = plugin.id.split(".").pop();
    if (short && short !== plugin.id) labels.set(short, title);
  }
  return labels;
}

export function availableEntries(
  plugins: ReadonlyMap<string, PluginInfo>,
  config: CatalogBindings,
): readonly CatalogEntry[] {
  return [...plugins.values()].flatMap((plugin) => {
    if (!plugin.entity || plugin.enabled || !plugin.available) return [];
    const listOp = `${plugin.id}.list`;
    return [
      {
        pluginId: plugin.id,
        listOp,
        prefix: plugin.id,
        label: localPluginText(plugin, "title"),
        about: localPluginText(plugin, "description"),
        ...placement({ name: listOp }, config),
        openLabel: t("open-records"),
        enabled: false,
        fields: [],
        relations: [],
        schemaDiagram: "",
      },
    ];
  });
}

export function switchProps(
  plugin: PluginInfo,
  enabled: boolean,
  pending: boolean,
  labels: ReadonlyMap<string, string>,
) {
  const reason = plugin.required ? (plugin.requiredReason ?? t("required-plugin")) : undefined;
  const state: UiPluginSwitchState = reason
    ? { status: "locked", enabled, reason }
    : pending
      ? { status: "pending", enabled }
      : { status: enabled ? "enabled" : "disabled" };
  const contracts = new Map(
    plugin.dependentContracts.map(({ id, contracts: refs }) => [
      id,
      refs.map(({ name, version }) => `${name}@${version}`),
    ]),
  );
  const dependencies = (ids: readonly string[], withContracts = false) =>
    ids.map((id) => {
      const refs = withContracts ? contracts.get(id) : undefined;
      return { id, label: labels.get(id) ?? id, ...(refs?.length ? { contracts: refs } : {}) };
    });
  return {
    state,
    retainsRecords: true,
    dependenciesToEnable: dependencies(plugin.enables),
    dependents: { mode: "blocking" as const, plugins: dependencies(plugin.dependents, true) },
  };
}

export async function updatePlugin(context: UiComponentContext, id: string, enabled: boolean): Promise<void> {
  const result = jsonObject(
    (await context.invoke(writeOperation, { [enabled ? "enable" : "disable"]: [id] }, context.signal)) as Json,
  );
  if (result?.outcome !== "committed") throw new Error("Workspace plugin update not confirmed");
}
