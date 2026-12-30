import type {
  BlockRef,
  JsonValue,
  ObjectBodyField,
  ObjectLayout,
  ObjectPresentation,
  ObjectRef,
  RelationSection,
} from "./types.ts";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const OBJECT_REF_KEYS = new Set(["entityKind", "id"]);
const BLOCK_REF_KEYS = new Set(["source", "view"]);
const BODY_FIELD_KEYS = new Set(["field", "format", "participantsField", "formatField", "languageField"]);
const PRESENTATION_KEYS = new Set([
  "version",
  "bodyFields",
  "acceptsBlocks",
  "selfEmbed",
  "navigationSourceField",
  "layout",
  "relationSections",
]);

export function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasOnlyKeys(obj: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(obj).every((key) => !UNSAFE_KEYS.has(key) && allowed.has(key));
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function isJsonPrimitive(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  return typeof value === "number" && Number.isFinite(value);
}

export const MAX_JSON_VALUE_DEPTH = 16;

export function isJsonValue(value: unknown, maxDepth = MAX_JSON_VALUE_DEPTH): value is JsonValue {
  if (maxDepth < 0) return false;
  if (isJsonPrimitive(value)) return true;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, maxDepth - 1));
  if (!isPlainRecord(value)) return false;
  return Object.entries(value).every(([k, v]) => !UNSAFE_KEYS.has(k) && isJsonValue(v, maxDepth - 1));
}

function parseObjectRef(raw: unknown): ObjectRef | undefined {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, OBJECT_REF_KEYS)) return undefined;
  const entityKind = nonEmptyString(raw.entityKind);
  const id = nonEmptyString(raw.id);
  return entityKind && id ? Object.freeze({ entityKind, id }) : undefined;
}

export function parseBlockRef(raw: unknown): BlockRef | undefined {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, BLOCK_REF_KEYS)) return undefined;
  const source = parseObjectRef(raw.source);
  if (!source) return undefined;
  if (raw.view === undefined) return Object.freeze({ source });
  const view = parseObjectRef(raw.view);
  return view ? Object.freeze({ source, view }) : undefined;
}

function withParticipants(body: ObjectBodyField, raw: unknown): ObjectBodyField | undefined {
  if (raw === undefined) return Object.freeze(body);
  const participantsField = nonEmptyString(raw);
  return participantsField && body.format === "step-list" ? Object.freeze({ ...body, participantsField }) : undefined;
}

function optionalBodyField(
  raw: Readonly<Record<string, unknown>>,
  key: "formatField" | "languageField",
): string | false | undefined {
  if (raw[key] === undefined) return undefined;
  return nonEmptyString(raw[key]) ?? false;
}

function optionalBodyExtras(
  raw: Readonly<Record<string, unknown>>,
): { readonly formatField?: string; readonly languageField?: string } | undefined {
  const formatField = optionalBodyField(raw, "formatField");
  const languageField = optionalBodyField(raw, "languageField");
  if (formatField === false || languageField === false) return undefined;
  return {
    ...(formatField ? { formatField } : {}),
    ...(languageField ? { languageField } : {}),
  };
}

function parseBodyField(raw: unknown): ObjectBodyField | undefined {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, BODY_FIELD_KEYS)) return undefined;
  const field = nonEmptyString(raw.field);
  const format = nonEmptyString(raw.format);
  const extras = optionalBodyExtras(raw);
  if (!field || !format || !extras) return undefined;
  return withParticipants({ field, format, ...extras }, raw.participantsField);
}

function parseBodyFields(raw: unknown): readonly ObjectBodyField[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: ObjectBodyField[] = [];
  for (const item of raw) {
    const field = parseBodyField(item);
    if (!field) return undefined;
    parsed.push(field);
  }
  return Object.freeze(parsed);
}

function validPresentationHeader(raw: Readonly<Record<string, unknown>>): boolean {
  if (raw.version !== "1.0.0" || typeof raw.acceptsBlocks !== "boolean") return false;
  return (
    (raw.selfEmbed === undefined || raw.selfEmbed === true) &&
    (raw.navigationSourceField === undefined ||
      (raw.selfEmbed === true && nonEmptyString(raw.navigationSourceField) !== undefined))
  );
}

function embedPresentation(raw: Readonly<Record<string, unknown>>) {
  if (raw.selfEmbed !== true) return {};
  const field = nonEmptyString(raw.navigationSourceField);
  return { selfEmbed: true as const, ...(field ? { navigationSourceField: field } : {}) };
}

function parseRelationSections(raw: unknown): Readonly<Record<string, RelationSection>> {
  if (!isPlainRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      ([key, value]): boolean =>
        (key.startsWith("in:") || key.startsWith("out:")) &&
        (value === "context" || value === "implementation" || value === "backlinks" || value === "mentions"),
    ),
  ) as Readonly<Record<string, RelationSection>>;
}

export function parseObjectPresentation(raw: unknown): ObjectPresentation | undefined {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, PRESENTATION_KEYS) || !validPresentationHeader(raw)) return undefined;
  const bodyFields = raw.bodyFields === undefined ? Object.freeze([]) : parseBodyFields(raw.bodyFields);
  if (!bodyFields) return undefined;
  return Object.freeze({
    version: "1.0.0" as const,
    bodyFields,
    acceptsBlocks: raw.acceptsBlocks as boolean,
    ...embedPresentation(raw),
    ...(raw.relationSections === undefined ? {} : { relationSections: parseRelationSections(raw.relationSections) }),
    ...(raw.layout !== undefined ? { layout: raw.layout as ObjectLayout } : {}),
  });
}
