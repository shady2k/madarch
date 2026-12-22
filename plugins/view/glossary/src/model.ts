import { record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export interface GlossaryTerm {
  readonly id: string;
  readonly identifier: string;
  readonly name: string;
  readonly definition: string;
  readonly status: string;
  readonly synonyms: readonly string[];
  readonly context?: string;
  readonly ambiguous?: string;
}
export interface GlossaryRelation {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly label: string;
  readonly direction: "out" | "in";
}
export interface GlossarySchema {
  readonly fields: readonly (readonly [string, string])[];
  readonly relations: readonly string[];
}
export interface GlossaryPage {
  readonly terms: readonly GlossaryTerm[];
  readonly total: number;
}

const GLOSSARY_LIST_OP = "glossary-term.list";
export const glossaryDescriptor = (context: UiComponentContext) =>
  context.operations.find(({ name }) => name === GLOSSARY_LIST_OP);

const optText = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strItems = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((i): i is string => typeof i === "string") : [];
const parseSynonyms = (v: unknown): readonly string[] => strItems(v).filter((item) => item.trim().length > 0);
const optionalTermFields = (row: Record<string, unknown>) => {
  const [ctx, amb] = [optText(row.context), optText(row.ambiguous)];
  return { ...(ctx ? { context: ctx } : {}), ...(amb ? { ambiguous: amb } : {}) };
};

function parseTerm(raw: unknown): GlossaryTerm | undefined {
  const row = record(raw);
  if (!row || typeof row.id !== "string") return undefined;
  const identifier = optText(row.identifier) ?? row.id;
  return {
    id: row.id,
    identifier,
    name: optText(row.name) ?? optText(row.title) ?? identifier,
    definition: optText(row.definition) ?? "",
    status: optText(row.status) ?? "active",
    synonyms: parseSynonyms(row.synonyms),
    ...optionalTermFields(row),
  };
}

const makePage = (terms: readonly GlossaryTerm[], total: number | undefined): GlossaryPage => ({
  terms,
  total: total ?? terms.length,
});
const hasMore = (count: number, offset: number, total: number | undefined): boolean =>
  count > 0 && total !== undefined && offset < total;

async function readGlossaryPage(context: UiComponentContext, offset: number) {
  const res = await context.invoke(GLOSSARY_LIST_OP, { limit: 500, offset }, context.signal).catch(() => null);
  const rec = record(res);
  const items: unknown = rec?.items ?? res;
  if (!Array.isArray(items)) return null;
  return {
    count: items.length,
    terms: items.map(parseTerm).filter((item): item is GlossaryTerm => item !== undefined),
    ...(typeof rec?.total === "number" ? { total: rec.total } : {}),
  };
}

export async function loadGlossary(context: UiComponentContext): Promise<GlossaryPage | null> {
  if (!context.operations.some(({ name }) => name === GLOSSARY_LIST_OP)) return null;
  const terms: GlossaryTerm[] = [];
  let offset = 0;
  let total: number | undefined;
  while (offset <= 100000) {
    const page = await readGlossaryPage(context, offset);
    if (!page) return offset === 0 ? null : makePage(terms, total);
    terms.push(...page.terms);
    offset += page.count;
    total = page.total ?? total;
    if (!hasMore(page.count, offset, total)) break;
  }
  return makePage(terms, total);
}

function parseSchemaFields(raw: Record<string, unknown>): readonly (readonly [string, string])[] {
  const rules = record(raw.fieldRules) ?? {};
  const list = strItems(raw.fields);
  return (list.length ? list : Object.keys(rules)).map(
    (name) => [name, optText(record(rules[name])?.type) ?? "text"] as const,
  );
}

export async function loadGlossarySchema(context: UiComponentContext): Promise<GlossarySchema | null> {
  if (!context.operations.some(({ name }) => name === "glossary-term.schema")) return null;
  const raw = record(await context.invoke("glossary-term.schema", {}, context.signal).catch(() => null));
  if (!raw) return null;
  const rel = record(raw.relations) ?? {};
  return { fields: parseSchemaFields(raw), relations: [...new Set([...strItems(rel.out), ...strItems(rel.in)])] };
}

const targetOf = (row: Record<string, unknown>, dir: "out" | "in") =>
  optText(dir === "out" ? row.toId : row.fromId) ?? optText(row.targetId);
function toRelation(item: unknown, idx: number, direction: "out" | "in"): GlossaryRelation | undefined {
  const row = record(item);
  const targetId = row ? targetOf(row, direction) : undefined;
  if (!row || !targetId) return undefined;
  return {
    id: optText(row.id) ?? `${direction}-${String(idx)}`,
    relationType: optText(row.relationType) ?? optText(row.relation) ?? t("relations"),
    targetId,
    label: optText(row.label) ?? targetId,
    direction,
  };
}
const parseEdges = (raw: unknown, dir: "out" | "in"): readonly GlossaryRelation[] =>
  Array.isArray(raw)
    ? raw.map((item, idx) => toRelation(item, idx, dir)).filter((r): r is GlossaryRelation => Boolean(r))
    : [];

export async function loadTermRelations(context: UiComponentContext, id: string): Promise<readonly GlossaryRelation[]> {
  if (!context.operations.some(({ name }) => name === "glossary-term.get")) return [];
  const res = record(await context.invoke("glossary-term.get", { id }, context.signal).catch(() => null));
  return res ? [...parseEdges(res.outgoing, "out"), ...parseEdges(res.incoming, "in")] : [];
}

export const statusLabel = (s: string): string => (s === "deprecated" ? t("status-deprecated") : t("status-active"));
export function matchesTerm(term: GlossaryTerm, rawQuery: string, statusFilter: string): boolean {
  if (statusFilter && term.status !== statusFilter) return false;
  const q = rawQuery.trim().toLocaleLowerCase();
  if (!q) return true;
  const parts = [
    term.identifier,
    term.name,
    term.definition,
    term.context ?? "",
    term.ambiguous ?? "",
    ...term.synonyms,
  ];
  return parts.some((part) => part.toLocaleLowerCase().includes(q));
}
