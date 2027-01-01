import { graphRow, type GraphRow } from "@madarch/contract-graph";
import { type FieldInput, parseRead, parseWrite, validateWrite, type WriteInput } from "./owner-parse.ts";
import { translationReadSchema, translationWriteSchema } from "./translation.operation-schemas.ts";
import {
  checkedFields,
  type Ctx,
  findOverlay,
  findSource,
  type OwnerBackend,
  type OwnerOpSpec,
  overlayRecord,
  readValues,
  schemaFields,
  scopeOf,
  sourceRecord,
} from "./owner-record.ts";
import { isObj } from "./owner-codec.ts";
import type { FieldTranslation } from "./record-types.ts";
const ORIGIN_KEYS = ["value", "sourceVersion", "sourceDigest", "sourceLang"] as const;
function keptOrigin(previous: GraphRow, field: string, entry: FieldInput): "ai" | "manual" | undefined {
  if (!isObj(previous)) return undefined;
  const prior = previous[field];
  if (!isObj(prior)) return undefined;
  const origin = prior["origin"];
  if (origin !== "ai" && origin !== "manual") return undefined;
  return ORIGIN_KEYS.every((key) => prior[key] === entry[key]) ? origin : undefined;
}
function writeFields(
  input: WriteInput,
  origin: "ai" | "manual",
  now: string,
  previous: GraphRow,
): Record<string, FieldTranslation> {
  return Object.fromEntries(
    Object.entries(input.fields).map(([field, entry]): [string, FieldTranslation] => [
      field,
      {
        lang: input.locale,
        value: entry.value,
        sourceVersion: entry.sourceVersion,
        sourceDigest: entry.sourceDigest,
        status: entry.status,
        origin: keptOrigin(previous, field, entry) ?? origin,
        updatedAt: now,
        ...(entry.sourceLang ? { sourceLang: entry.sourceLang } : {}),
      },
    ]),
  );
}
async function write(raw: unknown, context: Ctx, prefix: string, backend: OwnerBackend) {
  const input = parseWrite(graphRow.parse(raw));
  const schema = await schemaFields(prefix, context);
  checkedFields(schema, input);
  const scope = scopeOf(context);
  const values = await readValues(backend, context, [`overlay:${input.id}:${input.locale}`]);
  const prior = findOverlay(values, input.id, input.locale);
  const previous = isObj(prior) && isObj(prior["fields"]) ? prior["fields"] : {};
  const f = writeFields(input, context.runPrincipal ? "ai" : "manual", new Date().toISOString(), previous);
  return backend.apply(scope, input.requestId, [], context.signal, {
    id: input.id,
    entityType: prefix,
    overlay: { l: input.locale, s: input.expectedSourceVersion, r: input.expectedOverlayRevision, f },
  });
}
function baseSpec(prefix: string, mode: "read" | "write", description: string) {
  const locales =
    mode === "read"
      ? { en: { title: `Read ${prefix} translation` }, ru: { title: `Чтение перевода (${prefix})` } }
      : { en: { title: `Write ${prefix} translation` }, ru: { title: `Запись перевода (${prefix})` } };
  return {
    name: `${prefix}.translation.${mode}`,
    description,
    locales,
    permission: `${prefix}.${mode}`,
    entityKind: prefix,
    mode,
  };
}
function readSpec(prefix: string, backend: OwnerBackend): OwnerOpSpec {
  return {
    ...baseSpec(prefix, "read", `Read ${prefix} source fields or overlay for a locale`),
    inputSchema: translationReadSchema,
    validate: (raw) => {
      parseRead(graphRow.parse(raw));
      return true;
    },
    inputDescription: "Object with id and optional locale (BCP 47); source record is returned without locale",
    inputExample: { id: "entity-id", locale: "ru" },
    handler: async (raw, context) => {
      const { id, locale } = parseRead(graphRow.parse(raw));
      const schema = await schemaFields(prefix, context);
      const ids = locale ? [`node:${id}`, `overlay:${id}:${locale}`] : [`node:${id}`];
      const values = await readValues(backend, context, ids);
      const node = findSource(values, prefix, id);
      const source = sourceRecord(prefix, id, node, schema);
      if (!locale) return source ?? null;
      if (!node || !source) return null;
      return overlayRecord(id, locale, findOverlay(values, id, locale)) ?? null;
    },
  };
}
function writeSpec(prefix: string, backend: OwnerBackend): OwnerOpSpec {
  return {
    ...baseSpec(prefix, "write", `Write ${prefix} translation fields through the graph owner`),
    inputSchema: translationWriteSchema,
    validate: (raw) => validateWrite(graphRow.parse(raw)),
    inputDescription: "Object with id, locale, requestId, expectedSourceVersion, expectedOverlayRevision, fields",
    inputExample: {
      id: "e",
      locale: "ru",
      requestId: "r",
      expectedSourceVersion: 1,
      expectedOverlayRevision: 0,
      fields: {},
    },
    handler: (raw, context) => write(raw, context, prefix, backend),
  };
}
export function createOwnerTranslationOps(prefix: string, backend: OwnerBackend): readonly OwnerOpSpec[] {
  return [readSpec(prefix, backend), writeSpec(prefix, backend)];
}
