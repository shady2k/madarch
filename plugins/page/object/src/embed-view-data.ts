import { useCallback, useEffect, useState } from "react";
import {
  record,
  type ObjectRef,
  type RowsResult,
  type UiComponentContext,
  type UiIntentKind,
  type ViewSpec,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface SavedViewItem {
  readonly ref: ObjectRef;
  readonly title: string;
  readonly settings: ViewSpec;
}

interface EmbedQueryState {
  readonly search: string;
  readonly offset: number;
  readonly settings?: ViewSpec;
  readonly active?: ObjectRef;
  readonly tick: number;
}

interface RawSavedView {
  readonly ref?: unknown;
  readonly title?: unknown;
  readonly settings?: unknown;
}

function parseViewsResponse(raw: unknown): readonly SavedViewItem[] {
  const list = record(raw)?.views;
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => {
      const obj = record(entry) as RawSavedView | undefined;
      const refObj = record(obj?.ref);
      if (!obj || !refObj || typeof refObj.entityKind !== "string" || typeof refObj.id !== "string") return undefined;
      return {
        ref: { entityKind: refObj.entityKind, id: refObj.id },
        title: typeof obj.title === "string" ? obj.title : refObj.id,
        settings: (record(obj.settings) as ViewSpec | undefined) ?? {},
      };
    })
    .filter((item): item is SavedViewItem => item !== undefined);
}

const isRowsResult = (raw: unknown): raw is RowsResult => {
  const obj = record(raw);
  return obj?.format === "row-set" && obj.version === "1.0.0" && Array.isArray(obj.rows);
};

export function findRoleOps(context: UiComponentContext, sourceKind: string) {
  return {
    rowsOp: context.operations.find((op) => op.entityKind === sourceKind && op.objectRole === "rows"),
    viewsOp: context.operations.find((op) => op.objectRole === "views"),
    saveOp: context.operations.find((op) => op.objectRole === "save-view"),
  };
}

const BASE_INTENTS = new Set<UiIntentKind>(["open", "search", "page", "preview", "about"]);

export const buildAllowed = (hasViews: boolean, hasSave: boolean): readonly UiIntentKind[] => [
  ...BASE_INTENTS,
  ...(hasViews ? (["select-view"] as const) : []),
  ...(hasSave ? (["save-as"] as const) : []),
];

interface EmbedDataArgs {
  readonly context: UiComponentContext;
  readonly source: ObjectRef;
  readonly contextRef?: ObjectRef;
  readonly initialView?: ObjectRef;
  readonly initialSearch?: string;
  readonly rowsOpName: string;
  readonly viewsOpName?: string;
}

export function initialSearchFromHash(rawHash?: string): string {
  const hash = rawHash ?? (typeof location === "undefined" ? "" : location.hash);
  const qIdx = hash.indexOf("?");
  if (qIdx === -1) return "";
  return new URLSearchParams(hash.slice(qIdx + 1)).get("q") ?? "";
}

interface LoadResult {
  readonly views: readonly SavedViewItem[];
  readonly data: RowsResult | null;
  readonly error: string | null;
}

function fetchEmbedCycle(
  p: EmbedDataArgs,
  q: EmbedQueryState,
  limit: number,
  signal: AbortSignal,
): Promise<LoadResult> {
  const loadViews = p.viewsOpName
    ? p.context.invoke(p.viewsOpName, { source: p.source }, signal).then(parseViewsResponse, () => [])
    : Promise.resolve<readonly SavedViewItem[]>([]);
  const rowsInput = {
    id: p.source.id,
    search: q.search,
    offset: q.offset,
    limit,
    ...(q.settings ? { settings: q.settings } : {}),
    ...(p.contextRef ? { contextRef: p.contextRef } : {}),
  };
  return Promise.all([loadViews, p.context.invoke(p.rowsOpName, rowsInput, signal)]).then(
    ([views, raw]) => ({
      views,
      data: isRowsResult(raw) ? raw : null,
      error: isRowsResult(raw) ? null : t("embed-unavailable"),
    }),
    () => ({ views: [], data: null, error: t("embed-unavailable") }),
  );
}

export function useEmbedData(p: EmbedDataArgs) {
  const [query, setQuery] = useState<EmbedQueryState>(() => ({
    search: p.initialSearch ?? "",
    offset: 0,
    ...(p.initialView ? { active: p.initialView } : {}),
    tick: 0,
  }));
  const [res, setRes] = useState<LoadResult>({ views: [], data: null, error: null });
  const [busy, setBusy] = useState(true);
  const limit = 25;

  useEffect(() => {
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.context.signal, ctrl.signal]);
    setBusy(true);
    void fetchEmbedCycle(p, query, limit, signal).then((next) => {
      if (!signal.aborted) {
        setRes(next);
        setBusy(false);
      }
    });
    return () => {
      ctrl.abort();
    };
  }, [p.context, p.source.entityKind, p.source.id, p.contextRef?.id, p.rowsOpName, p.viewsOpName, query]);

  const patch = useCallback((next: Partial<EmbedQueryState>) => {
    setQuery((prev) => ({ ...prev, ...next }));
  }, []);
  const reload = useCallback(() => {
    setQuery((prev) => ({ ...prev, tick: prev.tick + 1 }));
  }, []);
  return { query, patch, reload, ...res, busy, limit };
}
