import { views } from "./views.ts";
import { t } from "./messages.ts";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export const productManagement: ServiceToken<OperationProvider> = {
  name: "preset.product-management",
  version: "1.0.0",
};

const ENTITY_SPECS = [
  ["statement", t("section-statement")],
  ["task", t("section-task")],
  ["requirement", t("section-requirement")],
  ["use-case", t("section-use-case")],
  ["milestone", t("section-milestone")],
  ["adr", t("section-adr")],
  ["open-question", t("section-open-question")],
  ["rule", t("section-rule")],
  ["diagram", t("section-diagram")],
  ["component", t("section-component")],
  ["glossary-term", t("section-glossary-term")],
  ["person", t("section-person")],
  ["environment", t("section-environment")],
  ["deployment", t("section-deployment")],
  ["host", t("section-host")],
  ["software-system", t("section-software-system")],
  ["crosscutting-concept", t("section-crosscutting-concept")],
  ["domain", t("section-domain")],
  ["bounded-context", t("section-bounded-context")],
  ["contract", t("section-contract")],
  ["api-operation", t("section-api-operation")],
] as const;

const ENTITIES = Object.freeze(
  ENTITY_SPECS.map(([entityType, sectionLabel]) =>
    Object.freeze({
      id: `system.entity.${entityType}`,
      entityType,
      tokenName: `entity.${entityType}`,
      owner: entityType,
      prefix: entityType,
      readPermission: `${entityType}.read`,
      writePermission: `${entityType}.write`,
      sectionLabel,
    }),
  ),
);

const sections = Object.freeze(
  ENTITIES.map((entry) =>
    Object.freeze({
      id: entry.entityType,
      label: entry.sectionLabel,
      listOperation: `${entry.prefix}.list`,
      entityType: entry.entityType,
    }),
  ),
);

const entityBindings = ENTITIES.map((entry) =>
  Object.freeze({
    token: Object.freeze({ name: entry.tokenName, version: "1.0.0" }),
    owner: entry.owner,
    prefix: entry.prefix,
  }),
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
  providerBindings: Object.freeze([
    ...entityBindings,
    Object.freeze({ token: productManagement, owner: "product-management", prefix: "template" }),
  ]),
  readPermissions,
  writePermissions,
  permissions: Object.freeze([...readPermissions, ...writePermissions]),
  grants: Object.freeze({
    ...entityGrants,
    "product-management": Object.freeze({ read: ["graph"], provide: [productManagement.name] }),
  }),
});
