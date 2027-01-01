import { localization } from "@madarch/contract-i18n";
import { record, type UiComponentContext, type UiPluginSwitchState } from "@madarch/contract-ui";
import { placement, type CatalogBindings } from "./bindings.ts";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";

type PluginsValue = object | string | number | boolean | bigint | symbol | null | undefined;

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

interface DependentRow {
  readonly id?: PluginsValue;
  readonly contracts?: PluginsValue;
}

interface ContractRow {
  readonly name?: PluginsValue;
  readonly version?: PluginsValue;
}

const strings = (value: PluginsValue): readonly string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

function dependentContracts(value: PluginsValue): readonly DependentContract[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const row = record(entry) as DependentRow | undefined;
    if (!row || typeof row.id !== "string" || !Array.isArray(row.contracts)) return [];
    const contracts = row.contracts.flatMap((item) => {
      const contract = record(item) as ContractRow | undefined;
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

function localReason(raw: PluginsValue): PluginsValue {
  const reason = record(raw);
  const language = activeLanguage();
  return (reason?.[language] ?? reason?.en) as PluginsValue;
}

function nonEmptyString(value: PluginsValue): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readLocaleEntry(raw: PluginsValue): PluginLocaleText | undefined {
  const entry = record(raw);
  if (!entry) return undefined;
  const title = nonEmptyString(entry.title as PluginsValue);
  const description = nonEmptyString(entry.description as PluginsValue);
  if (!title && !description) return undefined;
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}

function readLocales(raw: PluginsValue): Readonly<Record<string, PluginLocaleText>> | undefined {
  const obj = record(raw);
  if (!obj) return undefined;
  const entries = Object.entries(obj).flatMap(([lang, value]) => {
    const entry = readLocaleEntry(value as PluginsValue);
    return entry ? [[lang, entry] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function localPluginText(plugin: PluginInfo, field: "title" | "description"): string {
  const language = activeLanguage();
  return plugin.locales?.[language]?.[field] ?? plugin.locales?.en?.[field] ?? plugin[field];
}

interface WorkspacePluginText {
  readonly category?: PluginsValue;
  readonly title?: PluginsValue;
  readonly description?: PluginsValue;
  readonly locales?: PluginsValue;
}

function readPlugin(raw: PluginsValue): PluginInfo | undefined {
  const row: (ReturnType<typeof record> & WorkspacePluginText) | undefined = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.title !== "string" || typeof row.description !== "string")
    return undefined;
  const requiredReason = localReason(row.requiredReason as PluginsValue);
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
    enables: strings(row.enables as PluginsValue),
    dependents: strings(row.dependents as PluginsValue),
    dependentContracts: dependentContracts(row.dependentContracts as PluginsValue),
  };
}

export async function loadPlugins(context: UiComponentContext): Promise<ReadonlyMap<string, PluginInfo>> {
  if (!exposes(context, readOperation)) return new Map();
  const raw = record(await context.invoke(readOperation, {}, context.signal))?.plugins;
  if (!Array.isArray(raw)) throw new Error("Invalid workspace plugin catalog");
  const plugins = raw.map(readPlugin).filter((plugin) => plugin !== undefined);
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
  const result = record(
    await context.invoke(writeOperation, { [enabled ? "enable" : "disable"]: [id] }, context.signal),
  );
  if (result?.outcome !== "committed") throw new Error("Workspace plugin update not confirmed");
}
