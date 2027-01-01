import { fillWorkflow } from "@madarch/contract-automation";
import { views } from "./views.ts";
import manifest from "../package.json";
import { graph } from "@madarch/contract-graph";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

interface PresetProviderBinding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
}

export const tracker: ServiceToken<OperationProvider> = { name: "preset.tracker", version: "1.0.0" };

const ENTITY_PLUGIN_PRESET = Object.freeze(
  (["product", "milestone", "task", "defect", "person"] as const).map((kind) =>
    Object.freeze({
      id: `system.entity.${kind}`,
      entityType: kind,
      tokenName: `entity.${kind}`,
      owner: kind,
      prefix: kind,
      readPermission: `${kind}.read`,
      writePermission: `${kind}.write`,
    }),
  ),
);

const entityBindings: readonly PresetProviderBinding[] = ENTITY_PLUGIN_PRESET.map((entry) =>
  Object.freeze({
    token: Object.freeze({ name: entry.tokenName, version: "1.0.0" }),
    owner: entry.owner,
    prefix: entry.prefix,
  }),
);

const readPermissions = Object.freeze([...ENTITY_PLUGIN_PRESET.map((e) => e.readPermission), "tracker.read"]);
const writePermissions = Object.freeze([...ENTITY_PLUGIN_PRESET.map((e) => e.writePermission), "tracker.write"]);

const entityGrants = Object.fromEntries(
  ENTITY_PLUGIN_PRESET.map((e) => [
    e.id,
    Object.freeze({ read: [graph], provide: [{ name: e.tokenName, version: "1.0.0" }] }),
  ]),
);

export const TRACKER_PRESET = Object.freeze({
  id: manifest.madarch.id,
  title: manifest.madarch.title,
  workflows: [fillWorkflow],
  views,
  pluginIds: manifest.madarch.plugins,
  plugins: ENTITY_PLUGIN_PRESET,
  providerBindings: Object.freeze([
    ...entityBindings,
    Object.freeze({ token: tracker, owner: "tracker", prefix: "tracker" }),
  ]),
  readPermissions,
  writePermissions,
  permissions: Object.freeze([...readPermissions, ...writePermissions]),
  grants: Object.freeze({
    ...entityGrants,
    tracker: Object.freeze({ read: [graph], provide: [tracker] }),
  }),
});
