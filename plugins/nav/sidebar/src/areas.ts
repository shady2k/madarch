import { t } from "./messages.ts";

const AREA_LABELS = new Map<string, () => string>([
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

const ENTITY_AREAS = new Map<string, string>([
  ["task", "tasks"],
  ["milestone", "tasks"],
  ["open-question", "tasks"],
  ["requirement", "requirements"],
  ["use-case", "requirements"],
  ["rule", "requirements"],
  ["statement", "requirements"],
  ["adr", "rnd"],
  ["person", "organization"],
  ["document", "documentation"],
  ["diagram", "architecture"],
  ["component", "architecture"],
  ["service", "architecture"],
  ["repository", "code"],
  ["module", "code"],
  ["directory", "code"],
  ["file", "code"],
  ["symbol", "code"],
  ["database", "data"],
  ["table", "data"],
  ["environment", "infrastructure"],
  ["deployment", "infrastructure"],
  ["host", "infrastructure"],
]);

const AREA_ORDER = [...AREA_LABELS.keys()];

const GENERIC_SPACES = new Set(["", "entities", "сущности"]);

const STANDALONE_COLLECTIONS = new Set(["glossary-term.list"]);

export const PAGE_COUNT_OPS: Readonly<Record<string, string>> = {
  glossary: "glossary-term.list",
};

export function isStandaloneCollection(operationName: string): boolean {
  return STANDALONE_COLLECTIONS.has(operationName);
}

export type NavGroupKind = "area" | "space";

interface NavGroupTarget {
  readonly key: string;
  readonly kind: NavGroupKind;
  readonly id: string;
  readonly label: string;
}

export function groupRank(group: Pick<NavGroupTarget, "kind" | "id">): number {
  if (group.kind !== "area") return AREA_ORDER.length;
  const index = AREA_ORDER.indexOf(group.id);
  return index === -1 ? AREA_ORDER.length : index;
}

export function resolveNavGroup(operationName: string, rawSpace: string): NavGroupTarget {
  const space = rawSpace.trim();
  if (!GENERIC_SPACES.has(space.toLowerCase())) {
    return { key: `space:${space}`, kind: "space", id: space, label: space };
  }
  const prefix = operationName.endsWith(".list") ? operationName.slice(0, -5) : operationName;
  const areaId = ENTITY_AREAS.get(prefix) ?? "other";
  const label = AREA_LABELS.get(areaId)?.() ?? t("area-other");
  return { key: `area:${areaId}`, kind: "area", id: areaId, label };
}
