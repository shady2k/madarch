import { localization } from "@madarch/contract-i18n";
import {
  jsonObject,
  type JsonObject,
  type JsonValue,
  type UiComponentContext,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
  type UiPluginSwitchState,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const categories = ["entities", "fill-and-sources", "interface-and-pages", "platform-and-storage"] as const;
export const pluginWriteOperation = "workspace.update-plugins";
const listPlugins = "workspace.plugins";

type Category = (typeof categories)[number];
/** Validated projection of workspace.plugins; catalog-only fields are not used here. */
interface PluginContractRef {
  readonly name: string;
  readonly version: string;
}

export interface PluginDependentContracts {
  readonly id: string;
  readonly contracts: readonly PluginContractRef[];
}

export interface PluginEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: Category;
  readonly locales?: Readonly<Record<string, JsonValue>>;
  readonly available: boolean;
  readonly enabled: boolean;
  readonly required: boolean;
  readonly requiredReason?: Readonly<{ en: string; ru: string }>;
  readonly enables: readonly string[];
  readonly dependents: readonly string[];
  readonly dependentContracts?: readonly PluginDependentContracts[];
}

type Json = JsonValue | undefined;
const isCategory = (value: Json): value is Category => categories.some((category) => category === value);
const isStringList = (value: Json): value is string[] =>
  Array.isArray(value) && (value as readonly JsonValue[]).every((entry) => typeof entry === "string");

function parseReason(value: Json): PluginEntry["requiredReason"] {
  const reason = jsonObject(value);
  if (!reason) return undefined;
  const { en, ru } = reason;
  return typeof en === "string" && typeof ru === "string" ? { en, ru } : undefined;
}

function parseContracts(value: Json): readonly PluginContractRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const contracts: PluginContractRef[] = [];
  for (const entry of value as readonly JsonValue[]) {
    const contract = jsonObject(entry);
    if (!contract || typeof contract.name !== "string" || typeof contract.version !== "string") return undefined;
    contracts.push({ name: contract.name, version: contract.version });
  }
  return contracts;
}

function parseDependentContracts(value: Json): readonly PluginDependentContracts[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: PluginDependentContracts[] = [];
  for (const entry of value as readonly JsonValue[]) {
    const row = jsonObject(entry);
    const contracts = parseContracts(row?.contracts);
    if (!row || typeof row.id !== "string" || !contracts) return undefined;
    result.push({ id: row.id, contracts });
  }
  return result;
}

function parseIdentity(row: JsonObject) {
  const { id, title, description, category } = row;
  if (typeof id !== "string" || typeof title !== "string" || typeof description !== "string" || !isCategory(category))
    return null;
  const locales = jsonObject(row.locales);
  return { id, title, description, category, ...(locales ? { locales } : {}) };
}

function parseStatus(row: JsonObject) {
  const { available, enabled, required, enables, dependents } = row;
  if (typeof available !== "boolean" || typeof enabled !== "boolean" || typeof required !== "boolean") return null;
  if (!isStringList(enables) || !isStringList(dependents)) return null;
  return { available, enabled, required, enables, dependents };
}

function parseEntry(value: JsonValue): PluginEntry | null {
  const row = jsonObject(value);
  if (!row) return null;
  const identity = parseIdentity(row);
  const status = parseStatus(row);
  if (!identity || !status) return null;
  const requiredReason = parseReason(row.requiredReason);
  const dependentContracts = parseDependentContracts(row.dependentContracts);
  return {
    ...identity,
    ...status,
    ...(requiredReason ? { requiredReason } : {}),
    ...(dependentContracts ? { dependentContracts } : {}),
  };
}

export async function readWorkspacePlugins(context: UiComponentContext): Promise<readonly PluginEntry[] | null> {
  if (!context.operations.some(({ name }) => name === listPlugins)) return null;
  const result = (await context.invoke(listPlugins, {}, context.signal).catch(() => null)) as JsonValue;
  const items = jsonObject(result)?.plugins;
  if (!Array.isArray(items)) return null;
  return (items as readonly JsonValue[]).map(parseEntry).filter((item) => item !== null);
}

export function pluginText(plugin: PluginEntry, field: "title" | "description"): string {
  const language = localization()?.language().split("-")[0] ?? "en";
  const locales = plugin.locales ?? {};
  return translatedField(locales[language], field) ?? translatedField(locales.en, field) ?? plugin[field];
}

function translatedField(locale: Json, field: "title" | "description"): string | undefined {
  const value = jsonObject(locale)?.[field];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function requiredReason(plugin: PluginEntry): string {
  const lang = localization()?.language().split("-")[0] === "ru" ? "ru" : "en";
  return plugin.requiredReason?.[lang] || t("plugin-required");
}

function lockedReason(plugin: PluginEntry, canWrite: boolean): string | undefined {
  if (plugin.required) return requiredReason(plugin);
  if (!canWrite) return t("plugin-no-write");
  if (!plugin.available && !plugin.enabled) return t("plugin-not-available");
  return undefined;
}

function switchState(plugin: PluginEntry, canWrite: boolean, pending: string | undefined): UiPluginSwitchState {
  const reason = lockedReason(plugin, canWrite);
  if (reason) return { status: "locked", enabled: plugin.enabled, reason };
  if (pending === plugin.id) return { status: "pending", enabled: plugin.enabled };
  if (pending) return { status: "locked", enabled: plugin.enabled, reason: t("plugin-update-in-progress") };
  return { status: plugin.enabled ? "enabled" : "disabled" };
}

function categoryLabel(category: Category): string {
  switch (category) {
    case "entities":
      return t("plugin-category-entities");
    case "fill-and-sources":
      return t("plugin-category-fill-and-sources");
    case "interface-and-pages":
      return t("plugin-category-interface-and-pages");
    case "platform-and-storage":
      return t("plugin-category-platform-and-storage");
  }
}

function dependencyContractLabels(
  plugins: readonly PluginEntry[],
  names: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly string[]> {
  return new Map(
    plugins.flatMap((plugin) => {
      const name = names.get(plugin.id) ?? t("plugin-unknown");
      return (plugin.dependentContracts ?? []).map(({ id, contracts }) => {
        const versions = new Set(contracts.map(({ version }) => version));
        const labels = Array.from(versions, (version) => t("plugin-contract-label", { name, version }));
        return [`${plugin.id}\u0000${id}`, labels] as const;
      });
    }),
  );
}

export function pluginGroups(
  visible: readonly PluginEntry[],
  all: readonly PluginEntry[],
  canWrite: boolean,
  pending: string | undefined,
): UiPluginDirectoryProps["groups"] {
  const names = new Map(all.map((plugin) => [plugin.id, pluginText(plugin, "title")]));
  const lost = dependencyContractLabels(all, names);
  const labels = (ids: readonly string[], owner?: string) =>
    ids.map((id) => {
      const contracts = owner ? lost.get(`${owner}\u0000${id}`) : undefined;
      return { id, label: names.get(id) || t("plugin-unknown"), ...(contracts?.length ? { contracts } : {}) };
    });
  return categories.map((id) => ({
    id,
    title: categoryLabel(id),
    items: visible
      .filter((plugin) => plugin.category === id)
      .map(
        (plugin): UiPluginDirectoryItem => ({
          id: plugin.id,
          label: pluginText(plugin, "title"),
          description: pluginText(plugin, "description"),
          state: switchState(plugin, canWrite, pending),
          dependenciesToEnable: labels(plugin.enables),
          dependents: { mode: "blocking", plugins: labels(plugin.dependents, plugin.id) },
          retainsRecords: true,
          retainedMessage: t("plugin-retained-note"),
        }),
      ),
  }));
}
