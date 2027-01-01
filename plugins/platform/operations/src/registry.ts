import type { ServiceToken } from "@madarch/plugin-api";
import type { OperationRegistry, OperationProvider as Prov, Operations } from "@madarch/contract-operations";
import { isLocaleOverlay, type Dictionaries } from "@madarch/contract-i18n";
import { assertBindingId, compileSpec, type CompiledOperation, type OperationBase } from "@madarch/operation-spec";
export type { CompiledOperation };
export type ProviderBinding = { token: ServiceToken<Prov>; owner: string; prefix: string };
type Compile = Parameters<typeof compileSpec>[2];
export type OperationTable = Map<string, CompiledOperation>;
export function validateBindings(bs: readonly ProviderBinding[]): readonly ProviderBinding[] {
  const seen = new Set<string>();
  for (const b of bs) {
    assertBindingId(b);
    const ks = [`o:${b.owner}`, `p:${b.prefix}`, `t:${b.token.name}`];
    if (!b.token.name.trim() || ks.some((k) => seen.has(k)))
      throw new Error(`Invalid or duplicate provider binding: ${b.owner}`);
    ks.forEach((k) => seen.add(k));
  }
  return Object.freeze(bs.map((b) => Object.freeze({ ...b })));
}
const REQUIRED_LOCALES = ["en", "ru"] as const;
const TITLE_KEY = "title";
const FALLBACK_TITLES = new Set(["Label unavailable", "Название недоступно"]);
const readLocaleTitle = (dicts: Dictionaries, lang: string): string => {
  const dict = dicts[lang];
  return dict && Object.hasOwn(dict, "title") ? (dict["title"] ?? "").trim() : "";
};
function record(value: Awaited<ReturnType<Operations["invoke"]>>): value is object {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function assertLocaleTitle(name: string, lang: string, title: string): void {
  const context = `Invalid operation locales for ${name}:`;
  if (!title) throw new Error(`${context} missing ${lang}.title`);
  if (title === TITLE_KEY) throw new Error(`${context} ${lang}.title must not equal message key`);
  if (title === name) throw new Error(`${context} ${lang}.title must not equal operation name`);
  if (FALLBACK_TITLES.has(title)) throw new Error(`${context} ${lang}.title must not use fallback placeholder`);
}
function assertOperationLocales(name: string, locales: CompiledOperation["descriptor"]["locales"]): void {
  if (!record(locales)) throw new Error(`Invalid operation locales for ${name}: missing locales`);
  if (!isLocaleOverlay({ [`operation.${name}:${name}`]: locales }))
    throw new Error(`Invalid operation locales for ${name}: invalid locale dictionary shape`);
  for (const lang of REQUIRED_LOCALES) assertLocaleTitle(name, lang, readLocaleTitle(locales, lang));
}
function providerEntityType(provider: Prov): string | undefined {
  return "entityType" in provider && typeof provider.entityType === "string" ? provider.entityType : undefined;
}
function hasProviderEntitySchema(provider: Prov): boolean {
  return "entitySchema" in provider && typeof provider.entitySchema === "function";
}
function assertProviderEntitySchemas(provider: Prov, added: readonly CompiledOperation[]): void {
  const declaredType = providerEntityType(provider);
  if (declaredType && !hasProviderEntitySchema(provider))
    throw new Error(`Entity provider ${provider.owner} declares entityType "${declaredType}" without entitySchema`);
  const schemaTypes = new Set(
    added.flatMap((entry) => (entry.entitySchema && entry.descriptor.entityType ? [entry.descriptor.entityType] : [])),
  );
  if (declaredType && !schemaTypes.has(declaredType))
    throw new Error(`Entity provider ${provider.owner} declares entityType "${declaredType}" without entitySchema`);
  const missing = added.find((entry) => entry.descriptor.entityType && !schemaTypes.has(entry.descriptor.entityType));
  if (missing?.descriptor.entityType)
    throw new Error(
      `Operation ${missing.descriptor.name} declares entityType "${missing.descriptor.entityType}" without entitySchema`,
    );
}
function addProvider(table: OperationTable, b: OperationBase, p: Prov, compile: Compile): CompiledOperation[] {
  if (p.owner !== b.owner || p.prefix !== b.prefix) throw new Error(`Provider binding mismatch: ${p.owner}`);
  const [added, seen] = [p.operations.map((s) => compileSpec(b, s, compile)), new Set(table.keys())];
  for (const c of added) {
    assertOperationLocales(c.descriptor.name, c.descriptor.locales);
    if (seen.has(c.descriptor.name)) throw new Error(`Duplicate operation: ${c.descriptor.name}`);
    seen.add(c.descriptor.name);
  }
  assertProviderEntitySchemas(p, added);
  for (const c of added) table.set(c.descriptor.name, c);
  return added;
}
export type EntityRegistry = { writes: OperationTable; schemas: OperationTable; lists: OperationTable };

const entityRegistry = (): EntityRegistry => ({ writes: new Map(), schemas: new Map(), lists: new Map() });

const listType = (entry: CompiledOperation) =>
  entry.internalToWorkspace && entry.descriptor.collection ? entry.descriptor.entityType : undefined;

function indexEntityEntries(added: readonly CompiledOperation[], entities: EntityRegistry) {
  for (const entry of added) {
    const name = entry.descriptor.name;
    if (entry.universalWrite) entities.writes.set(name, entry);
    if (entry.entitySchema) entities.schemas.set(name, entry);
    const type = listType(entry);
    if (type) entities.lists.set(type, entry);
  }
}
export function registryApi(
  table: OperationTable,
  check: () => void,
  compile: Compile,
  entities: EntityRegistry = entityRegistry(),
): OperationRegistry {
  return Object.freeze({
    register(provider: Prov, binding: OperationBase) {
      check();
      assertBindingId(binding);
      const added = addProvider(table, binding, provider, compile);
      indexEntityEntries(added, entities);
      return () => {
        for (const entry of added) {
          const name = entry.descriptor.name;
          if (table.get(name) === entry) table.delete(name);
          if (entities.writes.get(name) === entry) entities.writes.delete(name);
          if (entities.schemas.get(name) === entry) entities.schemas.delete(name);
          const type = listType(entry);
          if (type && entities.lists.get(type) === entry) entities.lists.delete(type);
        }
      };
    },
  });
}
export function buildTable(
  bs: readonly ProviderBinding[],
  resolve: (t: ServiceToken<Prov>) => Prov | undefined,
  compile: Compile,
) {
  const table: OperationTable = new Map();
  const entities = entityRegistry();
  for (const b of bs) {
    const p = resolve(b.token);
    if (!p) throw new Error(`Missing operation provider: ${b.owner}`);
    indexEntityEntries(addProvider(table, b, p, compile), entities);
  }
  return { table, entities };
}
type ProviderResult = Awaited<ReturnType<Operations["invoke"]>>;
const isObject = (value: ProviderResult): value is object => value !== null && typeof value === "object";
export function readOutcome(result: ProviderResult) {
  if (!isObject(result) || !("outcome" in result) || !Object.hasOwn(result, "outcome")) return undefined;
  const { outcome } = result;
  return outcome === "committed" || outcome === "rolled_back" || outcome === "unknown" ? outcome : undefined;
}
function changedCount(value: object): number | undefined {
  const count = "changedCount" in value ? value.changedCount : undefined;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}
function committedCounts(result: ProviderResult): { changedCount: number } | { unchanged: boolean } | undefined {
  if (!isObject(result) || !("value" in result) || !isObject(result.value)) return undefined;
  const { value } = result;
  const count = changedCount(value);
  if (count !== undefined) return { changedCount: count };
  if ("unchanged" in value && Object.hasOwn(value, "unchanged") && typeof value.unchanged === "boolean")
    return { unchanged: value.unchanged };
  return undefined;
}
function abortReceipt(outcome: "committed" | "rolled_back", result: ProviderResult) {
  return Object.freeze({ outcome, ...(outcome === "committed" ? committedCounts(result) : undefined) });
}
export function settleWrite(result: ProviderResult, verify: () => void, sig?: AbortSignal): ProviderResult {
  const out = readOutcome(result);
  if (out === "unknown") return Object.freeze({ outcome: out });
  try {
    verify();
  } catch (err) {
    if (out === undefined) throw err;
    return Object.freeze({ outcome: out });
  }
  if (!sig?.aborted) return result;
  if (out === undefined) throw new Error("Aborted");
  return abortReceipt(out, result);
}
