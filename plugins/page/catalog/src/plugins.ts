import { localization } from "@madarch/contract-i18n";
import { record, type UiComponentContext, type UiPluginSwitchState } from "@madarch/contract-ui";
import { placement, type CatalogBindings } from "./bindings.ts";
import { t } from "./messages.ts";
import type { CatalogEntry } from "./model.ts";

const readOperation = "workspace.plugins";
const writeOperation = "workspace.update-plugins";
const exposes = (context: UiComponentContext, name: string) => context.operations.some((op) => op.name === name);
export const canManagePlugins = (context: UiComponentContext) => exposes(context, writeOperation);

interface PluginInfo {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly entity: boolean;
  readonly catalogService: boolean;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly required: boolean;
  readonly requiredReason?: string;
  readonly enables: readonly string[];
  readonly dependents: readonly string[];
}

const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

function localReason(raw: unknown): unknown {
  const reason = record(raw);
  const language = localization()?.language().split("-")[0] ?? "en";
  return reason?.[language] ?? reason?.en;
}

interface WorkspacePluginText {
  readonly category?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
}

function readPlugin(raw: unknown): PluginInfo | undefined {
  const row: (ReturnType<typeof record> & WorkspacePluginText) | undefined = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.title !== "string" || typeof row.description !== "string")
    return undefined;
  const requiredReason = localReason(row.requiredReason);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    entity: row.category === "entities",
    catalogService: row.catalogService === true,
    enabled: row.enabled === true,
    available: row.available === true,
    required: row.required === true,
    ...(typeof requiredReason === "string" ? { requiredReason } : {}),
    enables: strings(row.enables),
    dependents: strings(row.dependents),
  };
}

export async function loadPlugins(context: UiComponentContext): Promise<ReadonlyMap<string, PluginInfo>> {
  if (!exposes(context, readOperation)) return new Map();
  const raw = record(await context.invoke(readOperation, {}, context.signal))?.plugins;
  if (!Array.isArray(raw)) throw new Error("Invalid workspace plugin catalog");
  const plugins = raw.map(readPlugin).filter((plugin) => plugin !== undefined);
  return new Map(plugins.map((plugin) => [plugin.id, plugin]));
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
        label: plugin.title,
        about: plugin.description,
        ...placement({ name: listOp }, config),
        openLabel: t("open-records"),
        enabled: false,
        fields: [],
        relations: [],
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
  const dependencies = (ids: readonly string[]) => ids.map((id) => ({ id, label: labels.get(id) ?? id }));
  return {
    state,
    retainsRecords: true,
    dependenciesToEnable: dependencies(plugin.enables),
    dependents: { mode: "blocking" as const, plugins: dependencies(plugin.dependents) },
  };
}

export async function updatePlugin(context: UiComponentContext, id: string, enabled: boolean): Promise<void> {
  const result = record(
    await context.invoke(writeOperation, { [enabled ? "enable" : "disable"]: [id] }, context.signal),
  );
  if (result?.outcome !== "committed") throw new Error("Workspace plugin update not confirmed");
}
