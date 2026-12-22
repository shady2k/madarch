import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

interface EntityPluginPresetEntry {
  readonly id: string;
  readonly entityType: "task" | "adr" | "diagram" | "component";
  readonly tokenName: string;
  readonly owner: string;
  readonly prefix: string;
  readonly readPermission: string;
  readonly writePermission: string;
}

interface PresetProviderBinding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
}

export const devWorkspace: ServiceToken<OperationProvider> = { name: "dev.workspace", version: "1.0.0" };

const ENTITY_PLUGIN_PRESET: readonly EntityPluginPresetEntry[] = Object.freeze([
  Object.freeze({
    id: "system.entity.task",
    entityType: "task",
    tokenName: "entity.task",
    owner: "task",
    prefix: "task",
    readPermission: "task.read",
    writePermission: "task.write",
  }),
  Object.freeze({
    id: "system.entity.adr",
    entityType: "adr",
    tokenName: "entity.adr",
    owner: "adr",
    prefix: "adr",
    readPermission: "adr.read",
    writePermission: "adr.write",
  }),
  Object.freeze({
    id: "system.entity.diagram",
    entityType: "diagram",
    tokenName: "entity.diagram",
    owner: "diagram",
    prefix: "diagram",
    readPermission: "diagram.read",
    writePermission: "diagram.write",
  }),
  Object.freeze({
    id: "system.entity.component",
    entityType: "component",
    tokenName: "entity.component",
    owner: "component",
    prefix: "component",
    readPermission: "component.read",
    writePermission: "component.write",
  }),
]);

const entityBindings: readonly PresetProviderBinding[] = ENTITY_PLUGIN_PRESET.map((entry) =>
  Object.freeze({
    token: Object.freeze({ name: entry.tokenName, version: "1.0.0" }),
    owner: entry.owner,
    prefix: entry.prefix,
  }),
);

const readPermissions = Object.freeze([
  ...ENTITY_PLUGIN_PRESET.map((e) => e.readPermission),
  "service.read",
  "dev.read",
]);
const writePermissions = Object.freeze([
  ...ENTITY_PLUGIN_PRESET.map((e) => e.writePermission),
  "service.write",
  "dev.write",
]);

const entityGrants = Object.fromEntries(
  ENTITY_PLUGIN_PRESET.map((e) => [e.id, Object.freeze({ read: ["graph"], provide: [e.tokenName] })]),
);

export const DEV_WORKSPACE_PRESET = Object.freeze({
  id: "dev-workspace",
  plugins: ENTITY_PLUGIN_PRESET,
  providerBindings: Object.freeze([
    ...entityBindings,
    Object.freeze({ token: devWorkspace, owner: "dev-workspace", prefix: "dev" }),
  ]),
  readPermissions,
  writePermissions,
  permissions: Object.freeze([...readPermissions, ...writePermissions]),
  grants: Object.freeze({
    ...entityGrants,
    "dev-workspace": Object.freeze({ read: ["graph"], provide: [devWorkspace.name] }),
  }),
});
