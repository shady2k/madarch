import { views } from "./views.ts";
import { t } from "./messages.ts";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

type ProductEntityType =
  | "statement"
  | "task"
  | "requirement"
  | "use-case"
  | "milestone"
  | "adr"
  | "open-question"
  | "rule"
  | "diagram"
  | "component"
  | "glossary-term"
  | "person"
  | "document"
  | "environment"
  | "deployment"
  | "host";

interface ProductEntityEntry {
  readonly id: string;
  readonly entityType: ProductEntityType;
  readonly tokenName: string;
  readonly owner: string;
  readonly prefix: string;
  readonly readPermission: string;
  readonly writePermission: string;
  readonly sectionLabel: string;
}

interface PresetProviderBinding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
}

interface ProductSection {
  readonly id: ProductEntityType;
  readonly label: string;
  readonly listOperation: string;
  readonly entityType: ProductEntityType;
}

export const productManagement: ServiceToken<OperationProvider> = {
  name: "preset.product-management",
  version: "1.0.0",
};

const ENTITY_SPECS: readonly (readonly [ProductEntityType, string])[] = [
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
  ["document", t("section-document")],
  ["environment", t("section-environment")],
  ["deployment", t("section-deployment")],
  ["host", t("section-host")],
];

const ENTITIES: readonly ProductEntityEntry[] = Object.freeze(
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

const sections: readonly ProductSection[] = Object.freeze(
  ENTITIES.map((entry) =>
    Object.freeze({
      id: entry.entityType,
      label: entry.sectionLabel,
      listOperation: `${entry.prefix}.list`,
      entityType: entry.entityType,
    }),
  ),
);

const entityBindings: readonly PresetProviderBinding[] = ENTITIES.map((entry) =>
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

const TITLE = t("title");
const DESCRIPTION = t("description");

export const PRODUCT_MANAGEMENT_PRESET = Object.freeze({
  views,
  id: "product-management",
  title: TITLE,
  description: DESCRIPTION,
  sections,
  defaultSettings: Object.freeze({
    title: TITLE,
    description: DESCRIPTION,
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
