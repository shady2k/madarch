import { entityUiSlots, essentialUiIds, uiPluginIds } from "./web-plugins.ts";

type Mode = "none" | "memory" | "postgres";

function storageIds(mode: Mode): string[] {
  if (mode === "memory") return ["graph-memory"];
  if (mode === "none") return [];
  return [
    "graph-storage-postgres",
    "postgres",
    "pg-boss",
    "events",
    "automation-storage-postgres",
    "operation-receipts-postgres",
    "auth-local",
    "auth-storage-postgres",
  ];
}

function requiredPlugins(mode: Mode, serve: boolean) {
  const required = new Map<string, { en: string; ru: string }>();
  const protect = (ids: readonly string[], en: string, ru: string) => {
    for (const id of ids) required.set(id, { en, ru });
  };
  protect(
    ["operations", "contract-validator"],
    "Required to run workspace operations.",
    "Нужен для выполнения операций пространства.",
  );
  protect(
    ["workspace", "workspace-storage"],
    "Required to manage workspaces.",
    "Нужен для управления рабочими пространствами.",
  );
  protect(
    ["marketplace", "marketplace-storage", "network"],
    "Required to load the plugin catalog.",
    "Нужен для загрузки каталога плагинов.",
  );
  if (serve)
    protect(
      ["web", "i18n", ...essentialUiIds],
      "Required to keep the web interface and settings accessible.",
      "Нужен для доступа к веб-интерфейсу и настройкам.",
    );
  protect(
    storageIds(mode),
    "Required by the active storage and access configuration.",
    "Нужен для текущей конфигурации хранилища и доступа.",
  );
  return required;
}

const webDefaults = () => [...uiPluginIds].flatMap(([slot, id]) => (entityUiSlots.has(slot) ? [] : [id]));
function defaultPlugins(mode: Mode, serve: boolean) {
  const defaults = new Set(serve ? webDefaults() : []);
  if (serve && mode === "postgres") defaults.add("mcp");
  if (process.env.MADARCH_WEBHOOKS?.trim() === "1") defaults.add("webhooks");
  if (mode !== "none")
    ["fill", "translation", "source.git", "source.worktree", "source-excerpt", "file-source"].forEach((id) =>
      defaults.add(id),
    );
  if (mode === "postgres") ["automation-runtime", "automation-operations"].forEach((id) => defaults.add(id));
  return defaults;
}

export function runtimePluginPolicy(mode: Mode, serve: boolean) {
  const required = requiredPlugins(mode, serve);
  const defaults = defaultPlugins(mode, serve);
  for (const id of required.keys()) defaults.delete(id);
  const available = new Set([...required.keys(), ...defaults]);
  const dependencies = new Map<string, readonly string[]>([
    ["translation", ["graph"]],
    ["file-source", ["source.git", "graph"]],
    ["source-excerpt", ["source.git", "graph"]],
    ["automation-operations", ["automation-runtime"]],
  ]);
  return {
    required,
    available,
    defaults,
    dependencies,
    storageReady: (id: string, contract: { readonly name: string }) =>
      id === "postgres" && contract.name === "storage" && mode === "postgres",
  };
}
