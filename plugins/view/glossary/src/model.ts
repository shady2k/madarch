import { record, type UiComponentContext } from "@madarch/contract-ui";
import { ownerValueLabel, t, type FieldOwner } from "./messages.ts";

type Rec = Readonly<Record<string, unknown>>;
type ColMeta = { titleField?: string; summaryField?: string };
export type GlossaryBindings = NonNullable<NonNullable<UiComponentContext["props"]>["glossary"]>;
export type FieldRule = Readonly<{ type: string; nullable?: boolean; values?: readonly string[] }>;
export type GlossaryTerm = {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly summary: string;
  readonly facet: string;
  readonly raw: Rec;
};
export type GlossaryRelation = {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly label: string;
  readonly direction: "out" | "in";
};
export type GlossarySchema = {
  readonly fields: readonly (readonly [string, string])[];
  readonly rules: Readonly<Record<string, FieldRule>>;
  readonly keyField?: string;
  readonly titleField?: string;
  readonly summaryField?: string;
  readonly facetField?: string;
  readonly facetValues: readonly string[];
  readonly relations: readonly string[];
};
export type GlossaryPage = { readonly rows: readonly Rec[]; readonly total: number };
export type GlossaryEnv = {
  readonly context: UiComponentContext;
  readonly bindings?: GlossaryBindings | undefined;
  readonly schema: GlossarySchema | null;
  readonly descriptor?: FieldOwner | undefined;
};

const optText = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strItems = (v: unknown) => (Array.isArray(v) ? v.filter((i): i is string => typeof i === "string") : []);
const fText = (row: Rec, f?: string) => (f ? optText(row[f]) : undefined);
const hasOp = (ctx: UiComponentContext, op?: string): op is string =>
  Boolean(op && ctx.operations.some(({ name }) => name === op));
export const glossaryDescriptor = (ctx: UiComponentContext, b?: GlossaryBindings) =>
  b?.operations?.list ? ctx.operations.find(({ name }) => name === b.operations?.list) : undefined;

const sf = (row: Rec, f?: string) => fText(row, f) ?? "";
const tf = (row: Rec, s: GlossarySchema, k: string) => fText(row, s.titleField) ?? optText(row.title) ?? k;
export function parseTerm(row: Rec, s: GlossarySchema): GlossaryTerm | undefined {
  if (typeof row.id !== "string") return undefined;
  const key = fText(row, s.keyField) ?? row.id;
  return {
    id: row.id,
    key,
    title: tf(row, s, key),
    summary: sf(row, s.summaryField),
    facet: sf(row, s.facetField),
    raw: row,
  };
}
const mkPage = (rows: readonly Rec[], total?: number): GlossaryPage => ({ rows, total: total ?? rows.length });
async function readPage(ctx: UiComponentContext, op: string, offset: number) {
  const res = await ctx.invoke(op, { limit: 500, offset }, ctx.signal).catch(() => null);
  const rec = record(res);
  const items: unknown = rec?.items ?? res;
  if (!Array.isArray(items)) return null;
  const rows = items.map(record).filter((r): r is Rec => Boolean(r));
  return { count: items.length, rows, total: typeof rec?.total === "number" ? rec.total : undefined };
}
const hasNext = (n: number, off: number, tot?: number) => n > 0 && tot !== undefined && off < tot;
async function readAll(ctx: UiComponentContext, op: string): Promise<GlossaryPage | null> {
  const rows: Rec[] = [];
  let [off, total]: [number, number | undefined] = [0, undefined];
  while (off <= 100000) {
    const p = await readPage(ctx, op, off);
    if (!p) return off === 0 ? null : mkPage(rows, total);
    rows.push(...p.rows);
    [off, total] = [off + p.count, p.total ?? total];
    if (!hasNext(p.count, off, total)) break;
  }
  return mkPage(rows, total);
}
export const loadGlossary = (ctx: UiComponentContext, b?: GlossaryBindings) => {
  const op = b?.operations?.list;
  return hasOp(ctx, op) ? readAll(ctx, op) : Promise.resolve(null);
};
const parseRule = (raw: unknown): FieldRule => {
  const [rec, values] = [record(raw), strItems(record(raw)?.values)];
  return {
    type: optText(rec?.type) ?? "text",
    ...(rec?.nullable === true && { nullable: true }),
    ...(values.length ? { values } : {}),
  };
};
const optFields = (raw: Rec, col?: ColMeta) => {
  const [keyField, titleField, summaryField] = [
    strItems(raw.key)[0],
    optText(col?.titleField) ?? optText(raw.titleField),
    optText(col?.summaryField) ?? optText(raw.summaryField),
  ];
  return {
    ...(keyField ? { keyField } : {}),
    ...(titleField ? { titleField } : {}),
    ...(summaryField ? { summaryField } : {}),
  };
};
function buildSchema(raw: Rec, col?: ColMeta): GlossarySchema {
  const rawRules = record(raw.fieldRules) ?? {};
  const list = strItems(raw.fields);
  const names = list.length ? list : Object.keys(rawRules);
  const rules = Object.fromEntries(names.map((n) => [n, parseRule(rawRules[n])]));
  const facet = names.find((n) => rules[n]?.values?.length);
  const rel = record(raw.relations) ?? {};
  return {
    fields: names.map((n) => [n, rules[n]?.type ?? "text"] as const),
    rules,
    ...optFields(raw, col),
    ...(facet ? { facetField: facet } : {}),
    facetValues: facet ? (rules[facet]?.values ?? []) : [],
    relations: [...new Set([...strItems(rel.out), ...strItems(rel.in)])],
  };
}
const schemaTarget = (ctx: UiComponentContext, b?: GlossaryBindings) => {
  const desc = glossaryDescriptor(ctx, b);
  return { col: desc?.collection, op: desc?.collection?.schemaOperation ?? b?.operations?.schema };
};
export async function loadGlossarySchema(
  ctx: UiComponentContext,
  b?: GlossaryBindings,
): Promise<GlossarySchema | null> {
  const { col, op } = schemaTarget(ctx, b);
  if (!hasOp(ctx, op)) return null;
  const raw = await ctx.invoke(op, {}, ctx.signal).then(record, () => undefined);
  const schema = raw ? buildSchema(raw, col) : null;
  return schema?.fields.length ? schema : null;
}
const targetOf = (r: Rec, d: "out" | "in") => optText(d === "out" ? r.toId : r.fromId) ?? optText(r.targetId);
const toRel = (item: unknown, i: number, dir: "out" | "in"): GlossaryRelation | undefined => {
  const row = record(item);
  const targetId = row ? targetOf(row, dir) : undefined;
  return row && targetId
    ? {
        id: optText(row.id) ?? `${dir}-${String(i)}`,
        relationType: optText(row.relationType) ?? optText(row.relation) ?? t("relations"),
        targetId,
        label: optText(row.label) ?? targetId,
        direction: dir,
      }
    : undefined;
};
const edgesOf = (raw: unknown, dir: "out" | "in") =>
  Array.isArray(raw) ? raw.map((it, i) => toRel(it, i, dir)).filter((r): r is GlossaryRelation => Boolean(r)) : [];
export async function loadTermRelations(
  ctx: UiComponentContext,
  id: string,
  b?: GlossaryBindings,
): Promise<readonly GlossaryRelation[]> {
  const op = b?.operations?.get;
  if (!hasOp(ctx, op)) return [];
  const res = await ctx.invoke(op, { id }, ctx.signal).then(record, () => undefined);
  return res ? [...edgesOf(res.outgoing, "out"), ...edgesOf(res.incoming, "in")] : [];
}
export const statusLabel = ownerValueLabel;
export const facetValuesOf = (s: GlossarySchema | null, terms: readonly GlossaryTerm[]) =>
  s?.facetValues.length ? s.facetValues : [...new Set(terms.map((x) => x.facet).filter(Boolean))];
const hasMatch = (v: unknown, q: string) =>
  typeof v === "string"
    ? v.toLocaleLowerCase().includes(q)
    : Array.isArray(v) && v.some((x) => typeof x === "string" && x.toLocaleLowerCase().includes(q));
export const matchesTerm = (term: GlossaryTerm, rawQuery: string, facetFilter: string) => {
  if (facetFilter && term.facet !== facetFilter) return false;
  const q = rawQuery.trim().toLocaleLowerCase();
  return !q || Object.entries(term.raw).some(([k, v]) => k !== "id" && hasMatch(v, q));
};
