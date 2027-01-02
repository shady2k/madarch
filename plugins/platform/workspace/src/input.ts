import type { OperationSpec } from "@madarch/contract-operations";
import { parseIdPrefixes, type IdPrefixMap } from "@madarch/contract-workspace-state";
import { normalizeTranslationLanguages, parseOptionalContentLanguage, parseOptionalTimeZone } from "./language.ts";

type RawInput = Parameters<OperationSpec["handler"]>[0];
function isRecord(value: RawInput): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalText(value: RawInput): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function parseStringList(value: RawInput, field: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) throw new Error(`Invalid ${field}`);
    out.push(item.trim());
  }
  return out;
}
function optIdPrefixes(value: RawInput): IdPrefixMap | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") throw new Error("Invalid idPrefixes configuration");
  return parseIdPrefixes(value);
}

const pick = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };

function settingText(value: RawInput, field: "contentLanguage" | "timeZone"): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  throw new Error(`Invalid ${field}`);
}
function contentLanguageOf(input: object) {
  const value = "contentLanguage" in input ? input.contentLanguage : undefined;
  return parseOptionalContentLanguage(settingText(value, "contentLanguage"));
}
function timeZoneOf(input: object) {
  const value = "timeZone" in input ? input.timeZone : undefined;
  return parseOptionalTimeZone(settingText(value, "timeZone"));
}
function translationLanguagesOf(input: object) {
  const value = "translationLanguages" in input ? input.translationLanguages : undefined;
  return parseStringList(value, "translationLanguages");
}
function creationOptions(input: object) {
  return {
    ...pick("id", "id" in input ? optionalText(input.id) : undefined),
    ...pick("template", "template" in input ? optionalText(input.template) : undefined),
    ...pick("contentLanguage", contentLanguageOf(input)),
    ...pick("timeZone", timeZoneOf(input)),
    ...pick("plugins", "plugins" in input ? parseStringList(input.plugins, "plugins") : undefined),
    ...pick("translationLanguages", translationLanguagesOf(input)),
    ...pick("idPrefixes", "idPrefixes" in input ? optIdPrefixes(input.idPrefixes) : undefined),
  };
}
export function parseCreate(input: RawInput) {
  if (!isRecord(input)) throw new Error("Invalid name");
  const name = "name" in input ? optionalText(input.name) : undefined;
  if (!name) throw new Error("Invalid name");
  return { name, ...creationOptions(input) };
}

function checkedWorkspaceId(input: object | undefined): string {
  const workspaceId = input && "workspaceId" in input ? optionalText(input.workspaceId) : undefined;
  if (!workspaceId) throw new Error("Invalid workspaceId");
  return workspaceId;
}
export function parseOpen(input: RawInput): { readonly workspaceId: string } {
  return { workspaceId: checkedWorkspaceId(isRecord(input) ? input : undefined) };
}
export function parseRename(input: RawInput): { readonly workspaceId: string; readonly name: string } {
  if (!isRecord(input)) throw new Error("Expected object");
  const workspaceId = checkedWorkspaceId(input);
  const name = "name" in input ? optionalText(input.name) : undefined;
  if (!name) throw new Error("Invalid name");
  return { workspaceId, name };
}
export const parseDelete = parseOpen;

export function parseUpdatePlugins(input: RawInput) {
  if (!isRecord(input)) throw new Error("Expected object");
  const enable = "enable" in input ? parseStringList(input.enable, "enable") : undefined;
  const disable = "disable" in input ? parseStringList(input.disable, "disable") : undefined;
  const template = "template" in input ? optionalText(input.template) : undefined;
  return { ...pick("enable", enable), ...pick("disable", disable), ...pick("template", template) };
}

const SETTING_KEYS = ["contentLanguage", "translationLanguages", "timeZone", "idPrefixes"];
export function parseUpdateSettings(input: RawInput) {
  if (!isRecord(input)) throw new Error("Expected object");
  if (Object.keys(input).some((key) => !SETTING_KEYS.includes(key))) throw new Error("Unexpected settings field");
  const contentLanguage = contentLanguageOf(input);
  const timeZone = timeZoneOf(input);
  const languages = translationLanguagesOf(input);
  const translationLanguages = languages === undefined ? undefined : normalizeTranslationLanguages(languages, "");
  const idPrefixes = "idPrefixes" in input ? optIdPrefixes(input.idPrefixes) : undefined;
  const settings = {
    ...pick("contentLanguage", contentLanguage),
    ...pick("timeZone", timeZone),
    ...pick("translationLanguages", translationLanguages),
    ...pick("idPrefixes", idPrefixes),
  };
  if (Object.keys(settings).length === 0) throw new Error("Expected at least one setting");
  return settings;
}
