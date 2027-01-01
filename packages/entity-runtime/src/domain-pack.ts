import type { OperationContext, OperationProvider } from "@madarch/contract-operations";
import type { Scope } from "@madarch/contract-graph";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { entityLabelKeys, missingEntityLabels } from "@madarch/contract-i18n";
import { z } from "zod";
import type { IdPrefixOverrides } from "./id-prefix.ts";
import { relationTypes } from "./relation-inputs.ts";
import { validateSchema, type EntitySchema } from "./schema.ts";

export const DOMAIN_PACK_FORMAT = "madarch.domain-pack/v1" as const;

const PACK_ID_RE = /^[a-z][a-z0-9-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;

const SPEC_KEYS = new Set(["format", "id", "version", "description", "requiresPacks", "entities"]);
const ENTRY_KEYS = new Set(["id", "legacyId", "schema"]);
const ARTIFACT_KEYS = new Set(["format", "id", "version", "description", "requiresPacks", "digest", "entities"]);

export interface DomainPackEntityDef {
  readonly id: string;
  readonly legacyId?: string;
  readonly schema: EntitySchema & { readonly deletable?: true; readonly batching?: false };
}

export interface DomainPackSpec {
  readonly format: typeof DOMAIN_PACK_FORMAT;
  readonly id: string;
  readonly version: string;
  readonly description?: string;
  readonly requiresPacks?: readonly string[];
  readonly entities: readonly DomainPackEntityDef[];
}

export interface CompiledDomainPackArtifact {
  readonly format: typeof DOMAIN_PACK_FORMAT;
  readonly id: string;
  readonly version: string;
  readonly description?: string;
  readonly requiresPacks: readonly string[];
  readonly digest: string;
  readonly entities: readonly DomainPackEntityDef[];
}

export interface DomainPackRuntimeOptions {
  readonly resolveScope: (c: OperationContext) => Scope;
  readonly now?: () => string;
  readonly idPrefixes?: IdPrefixOverrides;
}

export interface LoadedDomainPack {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly requiresPacks: readonly string[];
  readonly entities: readonly DomainPackEntityDef[];
  readonly tokens: ReadonlyMap<string, ServiceToken<OperationProvider>>;
  readonly providers: readonly {
    readonly token: ServiceToken<OperationProvider>;
    readonly owner: string;
    readonly prefix: string;
  }[];
  plugins(options: DomainPackRuntimeOptions): readonly Plugin[];
}

type PackValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly PackValue[]
  | { readonly [key: string]: PackValue };
type PackRecord = Record<string, PackValue>;
const isObj = (v: PackValue): v is PackRecord => v !== null && typeof v === "object" && !Array.isArray(v);

function assertAllowedKeys(obj: object, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`Invalid domain pack ${label}: unexpected key "${key}"`);
  }
}

const packId = z.string().regex(PACK_ID_RE);
const packVersion = z.string().regex(SEMVER_RE);
const packDependencies = z.array(packId);
function readPackId(raw: Parameters<typeof packId.safeParse>[0], label: string): string {
  const parsed = packId.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid domain pack ${label}: must match ${PACK_ID_RE.source}`);
  return parsed.data;
}

function readVersion(raw: Parameters<typeof packVersion.safeParse>[0]): string {
  const parsed = packVersion.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid domain pack version: must be semver");
  return parsed.data;
}

function readRequiresPacks(raw: Parameters<typeof packDependencies.safeParse>[0]): readonly string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("Invalid domain pack requiresPacks: expected array");
  const parsed = packDependencies.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid domain pack requiresPacks item: must match ${PACK_ID_RE.source}`);
  if (new Set(parsed.data).size !== parsed.data.length)
    throw new Error("Invalid domain pack requiresPacks: duplicate id");
  return parsed.data.sort();
}

function validatePackEntityLabels(def: EntitySchema): void {
  const keys = entityLabelKeys(
    Object.keys(def.fields),
    Object.values(def.fields).flatMap((field) => field.values ?? []),
    relationTypes(def),
  );
  const missing = missingEntityLabels(keys, def.locales);
  if (missing.length) {
    throw new Error(
      `Domain pack entity ${def.prefix}: missing labels ${missing.map(({ language, key }) => `${language}/${key}`).join(", ")}`,
    );
  }
}

const nonBlankText = z.string().refine((value) => value.trim().length > 0);
const nonBlankTexts = z.array(nonBlankText);
function readNonEmptyString(raw: Parameters<typeof nonBlankText.safeParse>[0], label: string): string {
  const parsed = nonBlankText.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid domain pack ${label}: must be a non-empty string`);
  return parsed.data;
}

function assertNonEmptyStringArray(
  raw: Parameters<typeof nonBlankTexts.safeParse>[0],
  label: string,
  allowEmpty = false,
): void {
  if (!Array.isArray(raw) || (!allowEmpty && raw.length === 0)) {
    throw new Error(`Invalid domain pack ${label}: must be a ${allowEmpty ? "" : "non-empty "}array of strings`);
  }
  if (!nonBlankTexts.safeParse(raw).success) {
    throw new Error(`Invalid domain pack ${label}: items must be non-empty strings`);
  }
}

const fieldFlags = z.object({
  nullable: z.boolean({ error: ".nullable: must be a boolean" }).optional(),
  translatable: z.literal(true, { error: ".translatable: must be true" }).optional(),
  technical: z.literal(true, { error: ".technical: must be true" }).optional(),
});
const fieldStructure = z.looseObject(
  {
    type: z.string({ error: ".type: must be a non-empty string" }).refine((value) => value.trim().length > 0, {
      error: ".type: must be a non-empty string",
    }),
    ...fieldFlags.shape,
  },
  { error: ": must be an object" },
);
function validateFieldStructure(
  fieldName: string,
  raw: Parameters<typeof fieldStructure.safeParse>[0],
  id: string,
): void {
  const label = `entity "${id}" schema.fields.${fieldName}`;
  const field = fieldStructure.safeParse(raw);
  if (!field.success) throw new Error(`Invalid domain pack ${label}${field.error.issues[0]?.message ?? ""}`);
  if (field.data["values"] !== undefined) assertNonEmptyStringArray(field.data["values"], `${label}.values`);
}

const rawSchemaIdentity = z.object({
  prefix: z.unknown().optional(),
  catalogId: z.unknown().optional(),
  kind: z.unknown().optional(),
  title: z.unknown().optional(),
  menu: z.unknown().optional(),
  titleField: z.unknown().optional(),
});

function validateSchemaIdentity(raw: z.output<typeof rawSchemaIdentity>, id: string): void {
  const prefix = readNonEmptyString(raw["prefix"], `entity "${id}" schema.prefix`);
  if (prefix !== id) {
    throw new Error(`Invalid domain pack entity "${id}": schema.prefix "${prefix}" must match id "${id}"`);
  }
  readNonEmptyString(raw["catalogId"], `entity "${id}" schema.catalogId`);
  const kind = readNonEmptyString(raw["kind"], `entity "${id}" schema.kind`);
  if (/\s/.test(kind)) throw new Error(`Invalid domain pack entity "${id}": schema.kind must not contain whitespace`);
  for (const key of ["title", "menu", "titleField"] as const) {
    readNonEmptyString(raw[key], `entity "${id}" schema.${key}`);
  }
}

const entityFlags = z.object({
  dag: z.enum(["root", "dependencies"], { error: '.dag must be "root" or "dependencies"' }).optional(),
  deletable: z.literal(true, { error: ".deletable must be true" }).optional(),
  batching: z.literal(false, { error: ".batching must be false" }).optional(),
});
function validateSchemaFlags(raw: Parameters<typeof entityFlags.safeParse>[0], label: string): void {
  const parsed = entityFlags.safeParse(raw);
  if (!parsed.success) throw new Error(`${label}${parsed.error.issues[0]?.message ?? ""}`);
}

const rawSchemaOptions = z.object({
  summaryField: z.unknown().optional(),
  idPrefix: z.unknown().optional(),
  dag: z.unknown().optional(),
  deletable: z.unknown().optional(),
  batching: z.unknown().optional(),
});

function validateSchemaOptions(raw: z.output<typeof rawSchemaOptions>, id: string): void {
  for (const key of ["summaryField", "idPrefix"] as const) {
    if (raw[key] !== undefined) readNonEmptyString(raw[key], `entity "${id}" schema.${key}`);
  }
  validateSchemaFlags(raw, `Invalid domain pack entity "${id}": schema`);
}

const rawList = z.array(z.unknown());
const rawRelationDirections = z.object({ out: rawList, in: rawList });
const relationDirections = z.object({ out: nonBlankTexts, in: nonBlankTexts });
function validateRelationsObject(raw: Parameters<typeof rawRelationDirections.safeParse>[0], id: string): void {
  const directions = rawRelationDirections.safeParse(raw);
  if (!directions.success) {
    throw new Error(`Invalid domain pack entity "${id}": schema.relations must have "out" and "in" arrays`);
  }
  if (!relationDirections.safeParse(directions.data).success) throw new Error("Invalid relations");
}

const packObject = z.custom<object>((v) => isObj(v as PackValue));
const fieldEntries = z.array(z.tuple([z.string(), z.unknown()])).min(1);
const rawFieldMap = packObject.transform((fields) => Object.entries(fields)).pipe(fieldEntries);

function validateFieldsObject(raw: Parameters<typeof rawFieldMap.safeParse>[0], id: string): void {
  const fields = rawFieldMap.safeParse(raw);
  if (!fields.success) {
    throw new Error(`Invalid domain pack entity "${id}": schema.fields must be a non-empty object`);
  }
  for (const [fieldName, fieldDef] of fields.data) {
    validateFieldStructure(fieldName, fieldDef, id);
  }
}

const rawSchemaStructure = z.object({
  fields: z.unknown().optional(),
  key: z.unknown().optional(),
  listColumns: z.unknown().optional(),
  relations: z.unknown().optional(),
  locales: z.unknown().optional(),
});

type PackEntitySchema = EntitySchema & { readonly deletable?: true; readonly batching?: false };
function validateSchemaStructure(raw: object, id: string): asserts raw is PackEntitySchema {
  validateSchemaIdentity(rawSchemaIdentity.parse(raw), id);
  validateSchemaOptions(rawSchemaOptions.parse(raw), id);
  const shape = rawSchemaStructure.parse(raw);
  validateFieldsObject(shape.fields, id);
  assertNonEmptyStringArray(shape.key, `entity "${id}" schema.key`);
  if (shape.listColumns !== undefined) {
    assertNonEmptyStringArray(shape.listColumns, `entity "${id}" schema.listColumns`, true);
  }
  validateRelationsObject(shape.relations, id);
  if (shape.locales !== undefined && !isObj(shape.locales as PackValue)) {
    throw new Error(`Invalid domain pack entity "${id}": schema.locales must be an object`);
  }
}

const entityEntryFields = z.object({
  id: z.unknown().optional(),
  legacyId: z.unknown().optional(),
  schema: z.unknown().optional(),
});
const entityEntries = z.array(z.unknown()).min(1);
const legacyEntityId = nonBlankText.optional();

function parseEntityEntry(raw: Parameters<typeof packObject.safeParse>[0], index: number): DomainPackEntityDef {
  const entry = packObject.safeParse(raw);
  if (!entry.success) throw new Error(`Invalid domain pack entity at index ${String(index)}: expected object`);
  assertAllowedKeys(entry.data, ENTRY_KEYS, `entity[${String(index)}]`);
  const fields = entityEntryFields.parse(entry.data);
  const id = readPackId(fields.id, `entity[${String(index)}].id`);
  const legacyId = legacyEntityId.safeParse(fields.legacyId);
  if (!legacyId.success) throw new Error(`Invalid domain pack entity "${id}": legacyId must be a non-empty string`);
  const schemaRaw = fields.schema as PackValue;
  if (!isObj(schemaRaw)) throw new Error(`Invalid domain pack entity "${id}": missing schema object`);
  validateSchemaStructure(schemaRaw, id);
  const schema = structuredClone(schemaRaw);
  validateSchema(schema);
  validatePackEntityLabels(schema);
  return {
    id,
    ...(legacyId.data !== undefined ? { legacyId: legacyId.data.trim() } : {}),
    schema,
  };
}

function validateEntities(raw: Parameters<typeof entityEntries.safeParse>[0]): readonly DomainPackEntityDef[] {
  const parsed = entityEntries.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid domain pack entities: expected non-empty array");
  const entries = Array.from(parsed.data, parseEntityEntry);
  const ids = new Set<string>();
  const kinds = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`Invalid domain pack: duplicate entity id "${entry.id}"`);
    if (kinds.has(entry.schema.kind)) {
      throw new Error(`Invalid domain pack: duplicate entity kind "${entry.schema.kind}"`);
    }
    ids.add(entry.id);
    kinds.add(entry.schema.kind);
  }
  return entries;
}

function canonicalize(value: PackValue | object): PackValue {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item as PackValue));
  if (isObj(value as PackValue)) {
    const rec = value as PackRecord;
    const out: PackRecord = {};
    for (const key of Object.keys(rec).sort()) {
      const next = rec[key];
      if (next !== undefined) out[key] = canonicalize(next);
    }
    return out;
  }
  return value as PackValue;
}

function computeDigest(payload: {
  readonly format: typeof DOMAIN_PACK_FORMAT;
  readonly id: string;
  readonly version: string;
  readonly description?: string;
  readonly requiresPacks: readonly string[];
  readonly entities: readonly DomainPackEntityDef[];
}): string {
  const canonical = JSON.stringify(canonicalize(payload));
  return new Bun.CryptoHasher("sha256").update(canonical).digest("hex");
}

const packRootFields = z.object({
  format: z.unknown().optional(),
  id: z.unknown().optional(),
  version: z.unknown().optional(),
  description: z.unknown().optional(),
  requiresPacks: z.unknown().optional(),
  entities: z.unknown().optional(),
});
const packDescription = z.string().optional();
const artifactDigest = z.object({ digest: z.string().regex(DIGEST_RE) });

function validateSpecObject(
  raw: Parameters<typeof packObject.safeParse>[0],
  allowedKeys: ReadonlySet<string>,
): DomainPackSpec {
  const root = packObject.safeParse(raw);
  if (!root.success) throw new Error("Invalid domain pack: expected object");
  assertAllowedKeys(root.data, allowedKeys, "root");
  const fields = packRootFields.parse(root.data);
  if (fields.format !== DOMAIN_PACK_FORMAT) {
    throw new Error(`Invalid domain pack format: expected "${DOMAIN_PACK_FORMAT}"`);
  }
  const id = readPackId(fields.id, "id");
  const version = readVersion(fields.version);
  const description = packDescription.safeParse(fields.description);
  if (!description.success) throw new Error("Invalid domain pack description: expected string");
  const requiresPacks = readRequiresPacks(fields.requiresPacks);
  const entities = validateEntities(fields.entities);
  return {
    format: DOMAIN_PACK_FORMAT,
    id,
    version,
    ...(description.data !== undefined ? { description: description.data } : {}),
    requiresPacks,
    entities,
  };
}

export function decodeDomainPackSpec(raw: Parameters<typeof packObject.safeParse>[0]): DomainPackSpec {
  return validateSpecObject(raw, SPEC_KEYS);
}

export function parseDomainPackYaml(yamlSource: string): DomainPackSpec {
  if (typeof yamlSource !== "string" || !yamlSource.trim()) {
    throw new Error("Invalid domain pack YAML: expected non-empty string");
  }
  return decodeDomainPackSpec(Bun.YAML.parse(yamlSource));
}

export function compileDomainPack(spec: DomainPackSpec): CompiledDomainPackArtifact {
  const normalized = validateSpecObject(spec, SPEC_KEYS);
  const payload = {
    format: normalized.format,
    id: normalized.id,
    version: normalized.version,
    ...(normalized.description !== undefined ? { description: normalized.description } : {}),
    requiresPacks: [...(normalized.requiresPacks ?? [])].sort(),
    entities: normalized.entities,
  };
  const digest = computeDigest(payload);
  return Object.freeze({
    ...payload,
    digest,
  });
}

export function verifyDomainPackArtifact(
  artifact: Parameters<typeof packObject.safeParse>[0],
): CompiledDomainPackArtifact {
  const root = packObject.safeParse(artifact);
  if (!root.success) throw new Error("Invalid domain pack artifact: expected object");
  const parsed = artifactDigest.safeParse(root.data);
  if (!parsed.success) throw new Error("Invalid domain pack artifact: missing or malformed sha256 digest");
  const { digest } = parsed.data;
  const normalized = validateSpecObject(root.data, ARTIFACT_KEYS);
  const payload = {
    format: normalized.format,
    id: normalized.id,
    version: normalized.version,
    ...(normalized.description !== undefined ? { description: normalized.description } : {}),
    requiresPacks: [...(normalized.requiresPacks ?? [])].sort(),
    entities: normalized.entities,
  };
  const expected = computeDigest(payload);
  if (digest !== expected) {
    throw new Error(
      `Domain pack artifact "${normalized.id}" digest mismatch: expected ${expected}, received ${digest}`,
    );
  }
  return Object.freeze({
    ...payload,
    digest,
  });
}

const compiledPack = z.unknown().transform(verifyDomainPackArtifact);

export function parseDomainPackArtifactJson(source: string): CompiledDomainPackArtifact {
  return compiledPack.parse(JSON.parse(source) as unknown);
}

export type DefineEntityFn = (schema: EntitySchema & { readonly deletable?: true; readonly batching?: false }) => {
  readonly token: ServiceToken<OperationProvider>;
  readonly kind: string;
  create(options: DomainPackRuntimeOptions): Plugin;
};

export function loadDomainPackWith(artifact: CompiledDomainPackArtifact, define: DefineEntityFn): LoadedDomainPack {
  const verified = verifyDomainPackArtifact(artifact);
  const defs = verified.entities.map((entry) => ({
    entry,
    defined: define(entry.schema),
  }));
  const tokens = new Map(defs.map(({ entry, defined }) => [entry.id, defined.token]));
  const providers = Object.freeze(
    defs.map(({ entry, defined }) =>
      Object.freeze({
        token: defined.token,
        owner: entry.id,
        prefix: entry.id,
      }),
    ),
  );
  return Object.freeze({
    id: verified.id,
    version: verified.version,
    digest: verified.digest,
    requiresPacks: verified.requiresPacks,
    entities: verified.entities,
    tokens,
    providers,
    plugins: (options: DomainPackRuntimeOptions) => Object.freeze(defs.map(({ defined }) => defined.create(options))),
  });
}
