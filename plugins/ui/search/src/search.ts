import { record, text, type UiComponentContext } from "@madarch/contract-ui";

export interface SearchHit {
  readonly kind: "entity" | "glossary";
  readonly id?: string;
  readonly operation?: string;
  readonly title: string;
  readonly snippet: string;
  readonly haystack: string;
}

function asArray(value: unknown): unknown[] {
  const items: unknown = record(value)?.items ?? value;
  return Array.isArray(items) ? items : [];
}

function isGlossary(opName: string | undefined, item: Record<string, unknown>, hint?: string): boolean {
  if (hint && opName === hint) return true;
  if (opName && /glossary/i.test(opName)) return true;
  return item.entityType === "glossary-term" || typeof item.term === "string";
}

function pickStr(item: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function pickHitId(row: Record<string, unknown>, idField?: string): string | undefined {
  if (idField && typeof row[idField] === "string") return row[idField];
  return typeof row.id === "string" ? row.id : undefined;
}

function toHit(raw: unknown, kind: "entity" | "glossary", operation: string | undefined, idField?: string): SearchHit {
  const row = record(raw);
  if (!row) {
    const label = text(raw);
    return { kind, title: label, snippet: "", haystack: label.toLowerCase(), ...(operation ? { operation } : {}) };
  }
  const title = pickStr(row, ["title", "Title", "term", "name", "label", "id"]) || text(row);
  const snippet = pickStr(row, ["definition", "summary", "description", "context"]);
  const id = pickHitId(row, idField);
  return {
    kind,
    title,
    snippet,
    haystack: text(row).toLowerCase(),
    ...(id ? { id } : {}),
    ...(operation ? { operation } : {}),
  };
}

export function hitsFromData(data: unknown, glossaryOp?: string): SearchHit[] {
  const obj = record(data);
  if (obj && (Array.isArray(obj.entities) || Array.isArray(obj.glossary))) {
    const entities = asArray(obj.entities).map((item) => toHit(item, "entity", undefined));
    const terms = asArray(obj.glossary).map((item) => toHit(item, "glossary", glossaryOp));
    return [...entities, ...terms];
  }
  return asArray(data).map((item) => {
    const row = record(item) ?? {};
    const kind = isGlossary(undefined, row, glossaryOp) ? "glossary" : "entity";
    return toHit(item, kind, undefined);
  });
}

function targetOperations(ctx: UiComponentContext): UiComponentContext["operations"] {
  const explicit = ctx.props?.operations;
  if (Array.isArray(explicit)) {
    const allowed = new Set(explicit.filter((item): item is string => typeof item === "string"));
    return ctx.operations.filter((op) => allowed.has(op.name));
  }
  return ctx.operations.filter((op) => Boolean(op.collection) || /glossary/i.test(op.name));
}

export async function loadHitsFromOperations(ctx: UiComponentContext, signal: AbortSignal): Promise<SearchHit[]> {
  const glossaryOp = typeof ctx.props?.glossaryOperation === "string" ? ctx.props.glossaryOperation : undefined;
  const ops = targetOperations(ctx);
  const batches = await Promise.all(
    ops.map(async (op) => {
      try {
        const res = await ctx.invoke(op.name, {}, signal);
        const idField = op.collection?.detail?.idField;
        const metaGlossary = Boolean(
          op.collection && /glossary/i.test(`${op.collection.space} ${op.collection.label}`),
        );
        return asArray(res).map((item) => {
          const row = record(item) ?? {};
          const kind = metaGlossary || isGlossary(op.name, row, glossaryOp) ? "glossary" : "entity";
          return toHit(item, kind, op.name, idField);
        });
      } catch {
        return [];
      }
    }),
  );
  return batches.flat();
}

export function filterHits(hits: readonly SearchHit[], query: string, limit: number): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches = hits.filter((hit) => hit.haystack.includes(needle));
  const entities = matches.filter((hit) => hit.kind === "entity").slice(0, limit);
  const glossary = matches.filter((hit) => hit.kind === "glossary").slice(0, limit);
  return [...entities, ...glossary];
}
