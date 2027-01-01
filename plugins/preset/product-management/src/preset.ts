import { graph } from "@madarch/contract-graph";
import { fillWorkflow } from "@madarch/contract-automation";
import { views } from "./views.ts";
import { entitySectionLabel, hasEntitySection, t } from "./messages.ts";
import manifest from "../package.json";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export const productManagement: ServiceToken<OperationProvider> = {
  name: "preset.product-management",
  version: "1.0.0",
};
const pluginIds = Object.freeze(manifest.madarch.plugins);
const ENTITIES = Object.freeze(
  pluginIds.filter(hasEntitySection).map((kind) => entityEntry(kind, entitySectionLabel(kind))),
);

function entityEntry<const Kind extends string>(entityType: Kind, sectionLabel: string) {
  return Object.freeze({
    id: `system.entity.${entityType}`,
    entityType,
    tokenName: `entity.${entityType}`,
    owner: entityType,
    prefix: entityType,
    readPermission: `${entityType}.read`,
    writePermission: `${entityType}.write`,
    sectionLabel,
  });
}

const sections = Object.freeze(ENTITIES.map(sectionOf));
function sectionOf({ entityType, sectionLabel }: (typeof ENTITIES)[number]) {
  return Object.freeze({ id: entityType, label: sectionLabel, listOperation: `${entityType}.list`, entityType });
}
const readPermissions = Object.freeze([...ENTITIES.map((e) => e.readPermission), "template.read"]);
const writePermissions = Object.freeze([...ENTITIES.map((e) => e.writePermission), "template.write"]);
const entityGrants = Object.fromEntries(
  ENTITIES.map((e) => [e.id, Object.freeze({ read: [graph], provide: [{ name: e.tokenName, version: "1.0.0" }] })]),
);
const summary = { title: t("title"), description: t("description") };
export const PRODUCT_MANAGEMENT_PRESET = Object.freeze({
  views,
  id: manifest.madarch.id,
  pluginIds,
  workflows: [fillWorkflow],
  ...summary,
  sections,
  defaultSettings: Object.freeze({
    ...summary,
    visibleSections: Object.freeze(sections.map((section) => section.id)),
  }),
  plugins: ENTITIES,
  readPermissions,
  writePermissions,
  permissions: Object.freeze([...readPermissions, ...writePermissions]),
  grants: Object.freeze({
    ...entityGrants,
    "product-management": Object.freeze({ read: [graph], provide: [productManagement] }),
  }),
});
