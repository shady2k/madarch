import { fillWorkflow } from "./profiles.ts";
import { views } from "./views.ts";
import { t } from "./messages.ts";
import type { OperationProvider } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export const productManagement: ServiceToken<OperationProvider> = {
  name: "preset.product-management",
  version: "1.0.0",
};
const ENTITIES = Object.freeze([
  entityEntry("statement", t("section-statement")),
  entityEntry("task", t("section-task")),
  entityEntry("requirement", t("section-requirement")),
  entityEntry("use-case", t("section-use-case")),
  entityEntry("milestone", t("section-milestone")),
  entityEntry("adr", t("section-adr")),
  entityEntry("open-question", t("section-open-question")),
  entityEntry("rule", t("section-rule")),
  entityEntry("diagram", t("section-diagram")),
  entityEntry("component", t("section-component")),
  entityEntry("glossary-term", t("section-glossary-term")),
  entityEntry("person", t("section-person")),
  entityEntry("environment", t("section-environment")),
  entityEntry("deployment", t("section-deployment")),
  entityEntry("host", t("section-host")),
  entityEntry("software-system", t("section-software-system")),
  entityEntry("crosscutting-concept", t("section-crosscutting-concept")),
  entityEntry("domain", t("section-domain")),
  entityEntry("bounded-context", t("section-bounded-context")),
  entityEntry("contract", t("section-contract")),
  entityEntry("api-operation", t("section-api-operation")),
  entityEntry("state-machine", t("section-state-machine")),
  entityEntry("state", t("section-state")),
  entityEntry("transition", t("section-transition")),
  entityEntry("state-event", t("section-state-event")),
  entityEntry("runtime-scenario", t("section-runtime-scenario")),
  entityEntry("scenario-step", t("section-scenario-step")),
  entityEntry("external-system", t("section-external-system")),
  entityEntry("technology", t("section-technology")),
  entityEntry("acceptance-criterion", t("section-acceptance-criterion")),
  entityEntry("commit", t("section-commit")),
  entityEntry("test-case", t("section-test-case")),
  entityEntry("test-result", t("section-test-result")),
  entityEntry("defect", t("section-defect")),
  entityEntry("release", t("section-release")),
  entityEntry("ci-workflow", t("section-ci-workflow")),
  entityEntry("ci-job", t("section-ci-job")),
  entityEntry("incident", t("section-incident")),
  entityEntry("known-issue", t("section-known-issue")),
]);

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
  ENTITIES.map((e) => [e.id, Object.freeze({ read: ["graph"], provide: [e.tokenName] })]),
);
const summary = { title: t("title"), description: t("description") };
export const PRODUCT_MANAGEMENT_PRESET = Object.freeze({
  views,
  workflows: [fillWorkflow],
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
