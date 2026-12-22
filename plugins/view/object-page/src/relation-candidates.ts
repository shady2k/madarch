import { useEffect, useState } from "react";
import { record, text, type UiComponentContext } from "@madarch/contract-ui";
import { linkAbort } from "./link-abort.ts";

export interface CandidateOption {
  readonly id: string;
  readonly title: string;
  readonly label: string;
}

interface TargetCandidatesState {
  readonly items: readonly CandidateOption[];
  readonly loading: boolean;
  readonly truncated: boolean;
}

const SEARCH_LIMIT = 200;
const LIST_PAGE_LIMIT = 500;
const MAX_LIST_PAGES = 10;

function candidateFields(context: UiComponentContext, listOp: string) {
  const col = context.operations.find(({ name }) => name === listOp)?.collection;
  if (!col) return { idField: "id", titleField: undefined };
  const detail = col.detail;
  return { idField: detail?.idField ?? "id", titleField: detail?.titleField ?? col.titleField ?? col.columns[0] };
}

function parseCandidates(context: UiComponentContext, listOp: string, rows: readonly unknown[]): CandidateOption[] {
  const { idField, titleField } = candidateFields(context, listOp);
  const raw = rows.flatMap((item) => {
    const row = record(item);
    const id = row?.[idField];
    if (typeof id !== "string") return [];
    const title = text((titleField ? row?.[titleField] : undefined) ?? id);
    return [{ id, title }];
  });
  const counts = new Map<string, number>();
  for (const item of raw) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
  return raw.map((item) => ({
    ...item,
    label: (counts.get(item.title) ?? 0) > 1 ? `${item.title} (${item.id})` : item.title,
  }));
}

function searchOpFor(context: UiComponentContext, listOp: string): string | undefined {
  if (!listOp.endsWith(".list")) return undefined;
  const candidate = `${listOp.slice(0, -5)}.search`;
  return context.operations.some((op) => op.name === candidate) ? candidate : undefined;
}

function extractRows(res: unknown): { readonly rows: readonly unknown[]; readonly total?: number } {
  const obj = record(res);
  const rawRows = obj?.items ?? res;
  const rows: readonly unknown[] = Array.isArray(rawRows) ? rawRows : [];
  const total = typeof obj?.total === "number" ? obj.total : undefined;
  return total === undefined ? { rows } : { rows, total };
}

const isPageDone = (batchLen: number, loadedLen: number, total?: number): boolean =>
  !batchLen || batchLen < LIST_PAGE_LIMIT || (total !== undefined && loadedLen >= total);

async function fetchPaginatedList(context: UiComponentContext, listOp: string, needle: string, signal: AbortSignal) {
  const rows: unknown[] = [];
  let truncated = false;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const offset = page * LIST_PAGE_LIMIT;
    const { rows: batch, total } = extractRows(
      await context.invoke(listOp, { offset, limit: LIST_PAGE_LIMIT }, signal),
    );
    rows.push(...batch);
    if (isPageDone(batch.length, rows.length, total)) break;
    truncated = page === MAX_LIST_PAGES - 1;
  }
  const lower = needle.toLowerCase();
  const items = parseCandidates(context, listOp, rows).filter(
    (c) => c.title.toLowerCase().includes(lower) || c.id.toLowerCase().includes(lower),
  );
  return { items, truncated };
}

async function fetchBySearch(
  context: UiComponentContext,
  searchOp: string,
  listOp: string,
  needle: string,
  signal: AbortSignal,
) {
  const { rows, total } = extractRows(await context.invoke(searchOp, { query: needle, limit: SEARCH_LIMIT }, signal));
  return { items: parseCandidates(context, listOp, rows), truncated: total !== undefined && total > rows.length };
}

async function fetchCandidates(context: UiComponentContext, listOp: string, needle: string, signal: AbortSignal) {
  if (!needle) {
    const { rows } = extractRows(await context.invoke(listOp, {}, signal));
    return { items: parseCandidates(context, listOp, rows), truncated: false };
  }
  const searchOp = searchOpFor(context, listOp);
  return searchOp
    ? fetchBySearch(context, searchOp, listOp, needle, signal)
    : fetchPaginatedList(context, listOp, needle, signal);
}

export function useTargetCandidates(context: UiComponentContext, listOp: string, query = ""): TargetCandidatesState {
  const needle = query.trim();
  const requestKey = listOp ? `${listOp}\0${needle}` : "";
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly items: readonly CandidateOption[];
    readonly truncated: boolean;
  }>({ key: "", items: [], truncated: false });
  useEffect(() => {
    if (!requestKey) return;
    const linked = linkAbort(context.signal);
    void fetchCandidates(context, listOp, needle, linked.controller.signal)
      .then((res) => {
        if (!linked.controller.signal.aborted) setLoaded({ key: requestKey, ...res });
      })
      .catch(() => {
        if (!linked.controller.signal.aborted) setLoaded({ key: requestKey, items: [], truncated: false });
      });
    return linked.cleanup;
  }, [context, listOp, needle, requestKey]);
  if (!requestKey) return { items: [], loading: false, truncated: false };
  if (loaded.key !== requestKey) return { items: [], loading: true, truncated: false };
  return { items: loaded.items, loading: false, truncated: loaded.truncated };
}
