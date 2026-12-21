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

const optText = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strItems = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((i): i is string => typeof i === "string") : [];
const parseSynonyms = (v: unknown): readonly string[] => strItems(v).filter((item) => item.trim().length > 0);

function optionalTermFields(row: Record<string, unknown>) {
  const ctx = optText(row.context);
  const amb = optText(row.ambiguous);
  return { ...(ctx ? { context: ctx } : {}), ...(amb ? { ambiguous: amb } : {}) };
}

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

export async function loadGlossary(context: UiComponentContext): Promise<readonly GlossaryTerm[] | null> {
  if (!context.operations.some(({ name }) => name === "glossary-term.list")) return null;
  const res = await context.invoke("glossary-term.list", { limit: 500, offset: 0 }, context.signal).catch(() => null);
  const items: unknown = record(res)?.items ?? res;
  if (!Array.isArray(items)) return null;
  return items.map(parseTerm).filter((item): item is GlossaryTerm => item !== undefined);
}

function parseSchemaFields(raw: Record<string, unknown>): readonly (readonly [string, string])[] {
  const rules = record(raw.fieldRules) ?? {};
  const list = strItems(raw.fields);
  const names = list.length ? list : Object.keys(rules);
  return names.map((name) => [name, optText(record(rules[name])?.type) ?? "text"] as const);
}

export async function loadGlossarySchema(context: UiComponentContext): Promise<GlossarySchema | null> {
  if (!context.operations.some(({ name }) => name === "glossary-term.schema")) return null;
  const raw = record(await context.invoke("glossary-term.schema", {}, context.signal).catch(() => null));
  if (!raw) return null;
  const rel = record(raw.relations) ?? {};
  const relations = [...new Set([...strItems(rel.out), ...strItems(rel.in)])];
  return { fields: parseSchemaFields(raw), relations };
}

function relationTarget(row: Record<string, unknown>, direction: "out" | "in"): string | undefined {
  return optText(direction === "out" ? row.toId : row.fromId) ?? optText(row.targetId);
}

function toRelation(item: unknown, idx: number, direction: "out" | "in"): GlossaryRelation | undefined {
  const row = record(item);
  const targetId = row ? relationTarget(row, direction) : undefined;
  if (!row || !targetId) return undefined;
  return {
    id: optText(row.id) ?? `${direction}-${String(idx)}`,
    relationType: optText(row.relationType) ?? optText(row.relation) ?? t("relations"),
    targetId,
    label: optText(row.label) ?? targetId,
    direction,
  };
}

function parseEdgeList(raw: unknown, direction: "out" | "in"): readonly GlossaryRelation[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, idx) => toRelation(item, idx, direction)).filter((r): r is GlossaryRelation => Boolean(r));
}

export async function loadTermRelations(context: UiComponentContext, id: string): Promise<readonly GlossaryRelation[]> {
  if (!context.operations.some(({ name }) => name === "glossary-term.get")) return [];
  const res = record(await context.invoke("glossary-term.get", { id }, context.signal).catch(() => null));
  return res ? [...parseEdgeList(res.outgoing, "out"), ...parseEdgeList(res.incoming, "in")] : [];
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
