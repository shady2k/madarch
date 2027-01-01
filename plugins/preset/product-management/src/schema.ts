import type { GraphRow, GraphValue } from "@madarch/contract-graph";
import { PRODUCT_MANAGEMENT_PRESET } from "./preset.ts";

export interface TemplateSettings {
  readonly title: string;
  readonly description: string;
  readonly visibleSections: readonly string[];
}

export interface TemplateStateNode {
  readonly id: "sys:workspace-template";
  readonly entityType: "workspace.template";
  readonly templateId: string;
  readonly title: string;
  readonly description: string;
  readonly settings: TemplateSettings;
  readonly appliedAt: string;
  readonly appliedBy: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly version: number;
}

export const STATE_ID = "sys:workspace-template";
const SECTION_IDS = new Set<string>(PRODUCT_MANAGEMENT_PRESET.sections.map((s) => s.id));

const isRow = (value: GraphValue | undefined): value is GraphRow =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function requireText(value: GraphValue | undefined, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

function parseVisibleSections(value: GraphValue | undefined): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !SECTION_IDS.has(item))) {
    throw new Error("visibleSections must be an array of valid section ids");
  }
  return Object.freeze([...new Set(value as string[])]);
}

function parseSettingsPatch(raw: GraphValue | undefined): Partial<TemplateSettings> {
  if (raw === undefined) return {};
  if (!isRow(raw)) throw new Error("settings must be an object");
  const out: { -readonly [Key in keyof TemplateSettings]?: TemplateSettings[Key] } = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "title" || key === "description") out[key] = requireText(value, key);
    else if (key === "visibleSections") out.visibleSections = parseVisibleSections(value);
    else throw new Error(`Unexpected settings field: ${key}`);
  }
  return out;
}

function parseWriteInput(raw: GraphValue | undefined, requireSettings: boolean) {
  if (!isRow(raw)) throw new Error("input must be an object");
  if (Object.keys(raw).some((key) => key !== "requestId" && key !== "settings")) {
    throw new Error("Unexpected input field");
  }
  if (requireSettings && raw["settings"] === undefined) throw new Error("settings is required");
  return { requestId: requireText(raw["requestId"], "requestId"), settings: parseSettingsPatch(raw["settings"]) };
}

export const schemas = {
  apply: { parse: (input: GraphRow) => parseWriteInput(input, false) },
  configure: { parse: (input: GraphRow) => parseWriteInput(input, true) },
};

export function mergeSettings(base: TemplateSettings, patch: Partial<TemplateSettings>): TemplateSettings {
  return Object.freeze({
    title: patch.title ?? base.title,
    description: patch.description ?? base.description,
    visibleSections: patch.visibleSections ?? base.visibleSections,
  });
}
