import { enumLabel, messages } from "@madarch/contract-i18n";
import { record, text } from "@madarch/contract-ui";
import type { ResolvedCollection } from "./use-collection.ts";

const PREFETCH_KEY = "madarch.prefetched-object";

export interface DetailRelation {
  readonly id: string;
  readonly relationType: string;
  readonly targetId: string;
  readonly note?: string;
}

export interface LoadedDetail {
  readonly response?: Record<string, unknown>;
  readonly entity: Record<string, unknown>;
  readonly outgoing: readonly DetailRelation[];
  readonly incoming: readonly DetailRelation[];
}

export function stashPrefetchedObject(operation: string, id: string, response: Record<string, unknown>): void {
  try {
    sessionStorage.setItem(PREFETCH_KEY, JSON.stringify({ operation, id, response }));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function parseRelation(item: unknown, side: "toId" | "fromId"): DetailRelation | undefined {
  const r = record(item);
  if (!r || r.active === false) return undefined;
  const relationType = r.relationType;
  const targetId = r[side];
  if (typeof relationType !== "string" || typeof targetId !== "string") return undefined;
  const id = typeof r.id === "string" ? r.id : `${relationType}:${String(r.fromId)}:${String(r.toId)}`;
  return { id, relationType, targetId, ...(typeof r.note === "string" ? { note: r.note } : {}) };
}

function parseRelations(raw: unknown, side: "toId" | "fromId"): readonly DetailRelation[] {
  return Array.isArray(raw)
    ? raw.map((item) => parseRelation(item, side)).filter((rel): rel is DetailRelation => rel !== undefined)
    : [];
}

export function recordId(target: ResolvedCollection, row: Record<string, unknown>): string | undefined {
  const raw = row[target.metadata.detail?.idField ?? "id"];
  return typeof raw === "string" && raw ? raw : undefined;
}

export function recordTitle(target: ResolvedCollection, row: Record<string, unknown>, fallback: string): string {
  const primary = row[target.metadata.detail?.titleField ?? target.metadata.columns[0] ?? "title"];
  return text(primary ?? row.title ?? row.name) || fallback;
}

export function extractLoadedDetail(target: ResolvedCollection, res: unknown): LoadedDetail | null {
  const body = record(res);
  const detail = target.metadata.detail;
  if (!body || !detail) return null;
  const entity = detail.entityField ? record(body[detail.entityField]) : body;
  if (!entity) return null;
  return {
    response: body,
    entity,
    outgoing: parseRelations(body[detail.outgoingField ?? "outgoing"], "toId"),
    incoming: parseRelations(body[detail.incomingField ?? "incoming"], "fromId"),
  };
}

function fieldLabel(target: ResolvedCollection, key: string): string {
  const locales = target.metadata.locales;
  const fieldKey = `field-${key}`;
  return locales?.en?.[fieldKey] ? messages(`entity.${target.prefix}`, locales)(fieldKey) : key;
}

export function orderedFieldItems(target: ResolvedCollection, entity: Record<string, unknown>) {
  const detail = target.metadata.detail;
  const skip = new Set<string>(
    detail && !detail.entityField ? [detail.outgoingField ?? "outgoing", detail.incomingField ?? "incoming"] : [],
  );
  const rank = new Map(target.metadata.columns.map((col, idx) => [col, idx]));
  return Object.entries(entity)
    .filter(([key, value]) => !skip.has(key) && value !== undefined && value !== null && value !== "")
    .sort(([a], [b]) => {
      const ra = rank.get(a);
      const rb = rank.get(b);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.localeCompare(b);
    })
    .map(([key, value]) => ({
      id: key,
      label: fieldLabel(target, key),
      value: typeof value === "string" ? enumLabel(target.prefix, target.metadata.locales, value) : text(value),
    }));
}
