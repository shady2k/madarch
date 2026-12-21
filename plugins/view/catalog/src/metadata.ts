import { t } from "./messages.ts";

type AreaMeta = readonly [areaId: string, sectionKey: () => string, descKey: () => string];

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
  ["task", ["tasks", () => t("section-execution"), () => t("desc-task")]],
  ["milestone", ["tasks", () => t("section-planning"), () => t("desc-milestone")]],
  ["open-question", ["tasks", () => t("section-coordination"), () => t("desc-open-question")]],
  ["requirement", ["requirements", () => t("section-statements"), () => t("desc-requirement")]],
  ["use-case", ["requirements", () => t("section-statements"), () => t("desc-use-case")]],
  ["rule", ["requirements", () => t("section-statements"), () => t("desc-rule")]],
  ["glossary-term", ["requirements", () => t("section-statements"), () => t("desc-glossary-term")]],
  ["statement", ["requirements", () => t("section-statements"), () => t("desc-statement")]],
  ["adr", ["rnd", () => t("section-rnd"), () => t("desc-adr")]],
  ["person", ["organization", () => t("section-people"), () => t("desc-person")]],
  ["document", ["documentation", () => t("section-documents"), () => t("desc-document")]],
  ["diagram", ["architecture", () => t("section-description"), () => t("desc-diagram")]],
  ["component", ["architecture", () => t("section-elements"), () => t("desc-component")]],
  ["service", ["architecture", () => t("section-elements"), () => t("desc-service")]],
  ["repository", ["code", () => t("section-structure"), () => t("desc-repository")]],
  ["module", ["code", () => t("section-structure"), () => t("desc-module")]],
  ["directory", ["code", () => t("section-structure"), () => t("desc-directory")]],
  ["file", ["code", () => t("section-structure"), () => t("desc-file")]],
  ["symbol", ["code", () => t("section-structure"), () => t("desc-symbol")]],
  ["database", ["data", () => t("section-storage"), () => t("desc-database")]],
  ["table", ["data", () => t("section-storage"), () => t("desc-table")]],
  ["environment", ["infrastructure", () => t("section-runtime"), () => t("desc-environment")]],
  ["deployment", ["infrastructure", () => t("section-runtime"), () => t("desc-deployment")]],
  ["host", ["infrastructure", () => t("section-runtime"), () => t("desc-host")]],
]);

export const FIELD_KINDS = new Map<string, () => string>([
  ["text", () => t("kind-text")],
  ["markdown", () => t("kind-text")],
  ["text-list", () => t("kind-list")],
  ["value-set-value", () => t("kind-enum")],
  ["enum", () => t("kind-enum")],
  ["date", () => t("kind-date")],
  ["timestamp", () => t("kind-date")],
  ["integer", () => t("kind-number")],
  ["number", () => t("kind-number")],
  ["boolean", () => t("kind-boolean")],
  ["path", () => t("kind-path")],
  ["json", () => t("kind-json")],
]);

export const AREA_ORDER = [...AREA_LABELS.keys()];

export const FIELD_LABELS = new Map<string, () => string>([
  ["identifier", () => t("field-identifier")],
  ["ambiguous", () => t("field-ambiguous")],
]);

export const RELATION_LABELS = new Map<string, () => string>([["defines", () => t("rel-defines")]]);
