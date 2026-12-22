import { t } from "./messages.ts";

export { RELATION_LABELS } from "./relation-labels.ts";

type AreaMeta = readonly [areaId: string, sectionKey: () => string, descKey?: () => string];

export const AREA_LABELS = new Map<string, () => string>([
  ["tasks", () => t("area-tasks")],
  ["requirements", () => t("area-requirements")],
  ["rnd", () => t("area-rnd")],
  ["organization", () => t("area-organization")],
  ["documentation", () => t("area-documentation")],
  ["architecture", () => t("area-architecture")],
  ["code", () => t("area-code")],
  ["data", () => t("area-data")],
  ["infrastructure", () => t("area-infrastructure")],
  ["other", () => t("area-other")],
]);

export const ENTITY_META = new Map<string, AreaMeta>([
  ["task", ["tasks", () => t("section-execution")]],
  ["milestone", ["tasks", () => t("section-planning")]],
  ["open-question", ["tasks", () => t("section-coordination")]],
  ["requirement", ["requirements", () => t("section-statements")]],
  ["use-case", ["requirements", () => t("section-statements")]],
  ["rule", ["requirements", () => t("section-statements")]],
  ["glossary-term", ["requirements", () => t("section-statements")]],
  ["statement", ["requirements", () => t("section-statements"), () => t("desc-statement")]],
  ["adr", ["rnd", () => t("section-rnd")]],
  ["person", ["organization", () => t("section-people")]],
  ["document", ["documentation", () => t("section-documents")]],
  ["diagram", ["architecture", () => t("section-description")]],
  ["component", ["architecture", () => t("section-elements")]],
  ["service", ["architecture", () => t("section-elements")]],
  ["repository", ["code", () => t("section-structure")]],
  ["module", ["code", () => t("section-structure")]],
  ["directory", ["code", () => t("section-structure")]],
  ["file", ["code", () => t("section-structure")]],
  ["symbol", ["code", () => t("section-structure")]],
  ["database", ["data", () => t("section-storage")]],
  ["table", ["data", () => t("section-storage")]],
  ["environment", ["infrastructure", () => t("section-runtime")]],
  ["deployment", ["infrastructure", () => t("section-runtime")]],
  ["host", ["infrastructure", () => t("section-runtime")]],
]);

export const AREA_ORDER = [...AREA_LABELS.keys()];

export const TYPE_LABELS = new Map<string, () => string>([
  ["bigint", () => t("type-bigint")],
  ["boolean", () => t("type-boolean")],
  ["date", () => t("type-date")],
  ["enum", () => t("type-enum")],
  ["git-remote", () => t("type-git-remote")],
  ["integer", () => t("type-integer")],
  ["json", () => t("type-json")],
  ["markdown", () => t("type-markdown")],
  ["number", () => t("type-number")],
  ["path", () => t("type-path")],
  ["text", () => t("type-text")],
  ["text-list", () => t("type-text-list")],
  ["timestamp", () => t("type-timestamp")],
  ["value-set-value", () => t("type-value-set-value")],
]);
