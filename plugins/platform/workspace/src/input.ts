import { parseIdPrefixes, type IdPrefixMap } from "@madarch/contract-workspace-state";
import { normalizeTranslationLanguages, parseOptionalContentLanguage, parseOptionalTimeZone } from "./language.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function parseStringList(value: unknown, field: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) throw new Error(`Invalid ${field}`);
    out.push(item.trim());
  }
  return out;
}
function optIdPrefixes(value: unknown): IdPrefixMap | undefined {
  return value === undefined ? undefined : parseIdPrefixes(value);
}

const pick = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
const createFields = (input: Record<string, unknown>) => ({
  ...pick("id", optStr(input.id)),
  ...pick("template", optStr(input.template)),
  ...pick("contentLanguage", parseOptionalContentLanguage(input.contentLanguage)),
  ...pick("timeZone", parseOptionalTimeZone(input.timeZone)),
  ...pick("plugins", parseStringList(input.plugins, "plugins")),
  ...pick("translationLanguages", parseStringList(input.translationLanguages, "translationLanguages")),
  ...pick("idPrefixes", optIdPrefixes(input.idPrefixes)),
});
export function parseCreate(input: unknown) {
  if (!isRecord(input)) throw new Error("Invalid name");
  const name = optStr(input.name);
  if (!name) throw new Error("Invalid name");
  return { name, ...createFields(input) };
}

export function parseOpen(input: unknown): { readonly workspaceId: string } {
  const workspaceId = isRecord(input) ? optStr(input.workspaceId) : undefined;
  if (!workspaceId) throw new Error("Invalid workspaceId");
  return { workspaceId };
}

export function parseRename(input: unknown): { readonly workspaceId: string; readonly name: string } {
  if (!isRecord(input)) throw new Error("Expected object");
  const workspaceId = optStr(input.workspaceId);
  if (!workspaceId) throw new Error("Invalid workspaceId");
  const name = optStr(input.name);
  if (!name) throw new Error("Invalid name");
  return { workspaceId, name };
}

export function parseDelete(input: unknown): { readonly workspaceId: string } {
  const workspaceId = isRecord(input) ? optStr(input.workspaceId) : undefined;
  if (!workspaceId) throw new Error("Invalid workspaceId");
  return { workspaceId };
}

export function parseUpdatePlugins(input: unknown) {
  if (!isRecord(input)) throw new Error("Expected object");
  const enable = parseStringList(input.enable, "enable");
  const disable = parseStringList(input.disable, "disable");
  const template = optStr(input.template);
  return { ...(enable ? { enable } : {}), ...(disable ? { disable } : {}), ...(template ? { template } : {}) };
}

const SETTING_KEYS = ["contentLanguage", "translationLanguages", "timeZone", "idPrefixes"];
const hasUnknownSetting = (input: Record<string, unknown>) =>
  Object.keys(input).some((key) => !SETTING_KEYS.includes(key));
const normalizeSettingList = (raw: readonly string[] | undefined) =>
  raw === undefined ? undefined : normalizeTranslationLanguages(raw, "");
export function parseUpdateSettings(input: unknown) {
  if (!isRecord(input)) throw new Error("Expected object");
  if (hasUnknownSetting(input)) throw new Error("Unexpected settings field");
  const contentLanguage = parseOptionalContentLanguage(input.contentLanguage);
  const timeZone = parseOptionalTimeZone(input.timeZone);
  const translationLanguages = normalizeSettingList(
    parseStringList(input.translationLanguages, "translationLanguages"),
  );
  const idPrefixes = optIdPrefixes(input.idPrefixes);
  if (
    contentLanguage === undefined &&
    translationLanguages === undefined &&
    timeZone === undefined &&
    idPrefixes === undefined
  )
    throw new Error("Expected at least one setting");
  return {
    ...pick("contentLanguage", contentLanguage),
    ...pick("timeZone", timeZone),
    ...pick("translationLanguages", translationLanguages),
    ...pick("idPrefixes", idPrefixes),
  };
}
