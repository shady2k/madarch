import { views } from "./views.ts";
import { sectionKeys, sectionLabel, t } from "./messages.ts";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export const productManagement: ServiceToken<OperationProvider> = {
  name: "preset.product-management",
  version: "1.0.0",
};

type SectionKey = Extract<(typeof sectionKeys)[number], `section-${string}`>;
type SectionKind = SectionKey extends `section-${infer Kind}` ? Kind : never;
const ENTITIES = Object.freeze(sectionKeys.map((key) => entityEntry(key.slice(8) as SectionKind, sectionLabel(key))));

function entityEntry(entityType: SectionKind, sectionLabel: string) {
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

const sections = Object.freeze(
  ENTITIES.map(({ entityType, sectionLabel }) =>
    Object.freeze({
      id: entityType,
      label: sectionLabel,
      listOperation: `${entityType}.list`,
      entityType,
    }),
  ),
);

const readPermissions = Object.freeze([...ENTITIES.map((e) => e.readPermission), "template.read"]);
const writePermissions = Object.freeze([...ENTITIES.map((e) => e.writePermission), "template.write"]);
const entityGrants = Object.fromEntries(
  ENTITIES.map((e) => [e.id, Object.freeze({ read: ["graph"], provide: [e.tokenName] })]),
);

const summary = { title: t("title"), description: t("description") };

export const PRODUCT_MANAGEMENT_PRESET = Object.freeze({
  views,
  id: "product-management",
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
    "product-management": Object.freeze({ read: ["graph"], provide: [productManagement.name] }),
  }),
});
