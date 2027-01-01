import type { ServiceToken } from "@madarch/plugin-api";
import type { OperationRegistry, OperationProvider as Prov } from "@madarch/contract-operations";
import { isLocaleOverlay } from "@madarch/contract-i18n";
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
const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const readLocaleTitle = (dicts: Record<string, unknown>, lang: string): string => {
  const dict = dicts[lang];
  const title = isRecord(dict) && Object.hasOwn(dict, "title") ? dict["title"] : undefined;
  return typeof title === "string" ? title.trim() : "";
};
function assertOperationLocales(name: string, locales: unknown): void {
  if (!isRecord(locales)) throw new Error(`Invalid operation locales for ${name}: missing locales`);
  if (!isLocaleOverlay({ [`operation.${name}:${name}`]: locales }))
    throw new Error(`Invalid operation locales for ${name}: invalid locale dictionary shape`);
  for (const lang of REQUIRED_LOCALES) {
    const title = readLocaleTitle(locales, lang);
    if (!title) throw new Error(`Invalid operation locales for ${name}: missing ${lang}.title`);
    if (title === TITLE_KEY)
      throw new Error(`Invalid operation locales for ${name}: ${lang}.title must not equal message key`);
    if (title === name)
      throw new Error(`Invalid operation locales for ${name}: ${lang}.title must not equal operation name`);
    if (FALLBACK_TITLES.has(title))
      throw new Error(`Invalid operation locales for ${name}: ${lang}.title must not use fallback placeholder`);
  }
}
function addProvider(table: OperationTable, b: OperationBase, p: Prov, compile: Compile): CompiledOperation[] {
  if (p.owner !== b.owner || p.prefix !== b.prefix) throw new Error(`Provider binding mismatch: ${p.owner}`);
  const [added, seen] = [p.operations.map((s) => compileSpec(b, s, compile)), new Set(table.keys())];
  for (const c of added) {
    assertOperationLocales(c.descriptor.name, c.descriptor.locales);
    if (seen.has(c.descriptor.name)) throw new Error(`Duplicate operation: ${c.descriptor.name}`);
    seen.add(c.descriptor.name);
  }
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
export const readOutcome = (r: unknown) => {
  const o = r && typeof r === "object" && Object.hasOwn(r, "outcome") ? (r as { outcome: unknown }).outcome : undefined;
  return o === "committed" || o === "rolled_back" || o === "unknown" ? o : undefined;
};
const committedCount = (out: string, n: unknown) =>
  out === "committed" && typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const abortReceipt = (out: "committed" | "rolled_back", res: unknown) => {
  const v = (res as { value?: unknown }).value as Record<string, unknown> | undefined;
  const n = committedCount(out, v?.["changedCount"]);
  if (n !== undefined) return Object.freeze({ outcome: out, changedCount: n });
  const has = out === "committed" && Boolean(v && Object.hasOwn(v, "unchanged") && typeof v.unchanged === "boolean");
  return Object.freeze(has ? { outcome: out, unchanged: v?.unchanged } : { outcome: out });
};
export function settleWrite(res: unknown, verify: () => void, sig?: AbortSignal): unknown {
  const out = readOutcome(res);
  if (out === "unknown") return Object.freeze({ outcome: out });
  try {
    verify();
  } catch (err) {
    if (out === undefined) throw err;
    return Object.freeze({ outcome: out });
  }
  if (!sig?.aborted) return res;
  if (out === undefined) throw new Error("Aborted");
  return abortReceipt(out, res);
}
