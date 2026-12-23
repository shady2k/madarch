import { type FieldInput, parseRead, parseWrite, type WriteInput } from "./owner-parse.ts";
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
import type { Stored } from "./owner-codec.ts";
function writeFields(input: WriteInput, origin: "ai" | "manual", now: string): Record<string, Stored> {
  return Object.fromEntries(
    Object.entries(input.fields).map(([field, entry]: [string, FieldInput]) => [
      field,
      {
        lang: input.locale,
        value: entry.value,
        sourceVersion: entry.sourceVersion,
        sourceDigest: entry.sourceDigest,
        status: entry.status,
        origin,
        updatedAt: now,
        ...(entry.sourceLang ? { sourceLang: entry.sourceLang } : {}),
      },
    ]),
  );
}
async function write(raw: unknown, context: Ctx, prefix: string, backend: OwnerBackend) {
  const input = parseWrite(raw);
  const schema = await schemaFields(prefix, context);
  checkedFields(schema, input);
  const origin = context.runPrincipal ? "ai" : "manual";
  const f = writeFields(input, origin, new Date().toISOString());
  return backend.apply(scopeOf(context), input.requestId, [], context.signal, {
    id: input.id,
    entityType: prefix,
    overlay: { l: input.locale, s: input.expectedSourceVersion, r: input.expectedOverlayRevision, f },
  });
}
function readSpec(prefix: string, backend: OwnerBackend): OwnerOpSpec {
  return {
    name: `${prefix}.translation.read`,
    description: `Read ${prefix} source fields or the stored translation overlay for a locale`,
    permission: `${prefix}.read`,
    entityKind: prefix,
    mode: "read",
    inputSchema: { parse: parseRead },
    inputDescription: "Object with id and optional locale (BCP 47); source record is returned without locale",
    inputExample: { id: "entity-id", locale: "ru" },
    handler: async (raw, context) => {
      const { id, locale } = parseRead(raw);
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
    name: `${prefix}.translation.write`,
    description: `Write ${prefix} translation fields through the graph owner`,
    permission: `${prefix}.write`,
    entityKind: prefix,
    mode: "write",
    inputSchema: { parse: parseWrite },
    inputDescription: "Object with id, locale, requestId, expectedSourceVersion, expectedOverlayRevision, fields",
    inputExample: {
      id: "entity-id",
      locale: "ru",
      requestId: "translation-1",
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
