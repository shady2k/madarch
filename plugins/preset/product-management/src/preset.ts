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
  ["state-machine", t("section-state-machine")],
  ["state", t("section-state")],
  ["transition", t("section-transition")],
  ["state-event", t("section-state-event")],
  ["runtime-scenario", t("section-runtime-scenario")],
  ["scenario-step", t("section-scenario-step")],
  ["external-system", t("section-external-system")],
  ["technology", t("section-technology")],
  ["acceptance-criterion", t("section-acceptance-criterion")],
  ["commit", t("section-commit")],
  ["test-case", t("section-test-case")],
  ["test-result", t("section-test-result")],
  ["defect", t("section-defect")],
  ["release", t("section-release")],
  ["ci-workflow", t("section-ci-workflow")],
  ["ci-job", t("section-ci-job")],
  ["incident", t("section-incident")],
  ["known-issue", t("section-known-issue")],
] as const;
const ENTITIES = Object.freeze(ENTITY_SPECS.map(([kind, label]) => entityEntry(kind, label)));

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
