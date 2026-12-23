import {
  normalizeTranslationLanguages,
  parseOptionalContentLanguage,
  parseOptionalTimeZone,
} from "./language.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function parseEmpty(input: unknown): Record<string, never> {
  if (input === undefined || (isRecord(input) && Object.keys(input).length === 0)) return {};
  throw new Error("Expected empty object");
}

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

export function parseCreate(input: unknown) {
  if (!isRecord(input)) throw new Error("Invalid name");
  const name = optStr(input.name);
  if (!name) throw new Error("Invalid name");
  const id = optStr(input.id);
  const template = optStr(input.template);
  const contentLanguage = parseOptionalContentLanguage(input.contentLanguage);
  const timeZone = parseOptionalTimeZone(input.timeZone);
  const plugins = parseStringList(input.plugins, "plugins");
  const translationLanguages = parseStringList(input.translationLanguages, "translationLanguages");
  return {
    name,
    ...(id ? { id } : {}),
    ...(template ? { template } : {}),
    ...(contentLanguage ? { contentLanguage } : {}),
    ...(timeZone ? { timeZone } : {}),
    ...(plugins ? { plugins } : {}),
    ...(translationLanguages ? { translationLanguages } : {}),
  };
}

export function parseOpen(input: unknown): { readonly workspaceId: string } {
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

export function parseUpdateSettings(input: unknown) {
  if (!isRecord(input)) throw new Error("Expected object");
  const allowed = ["contentLanguage", "translationLanguages", "timeZone"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error("Unexpected settings field");
  const contentLanguage = parseOptionalContentLanguage(input.contentLanguage);
  const timeZone = parseOptionalTimeZone(input.timeZone);
  const raw = parseStringList(input.translationLanguages, "translationLanguages");
  if (contentLanguage === undefined && raw === undefined && timeZone === undefined)
    throw new Error("Expected at least one setting");
  return {
    ...(contentLanguage === undefined ? {} : { contentLanguage }),
    ...(timeZone === undefined ? {} : { timeZone }),
    ...(raw === undefined ? {} : { translationLanguages: normalizeTranslationLanguages(raw, "") }),
  };
}
