import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  graphCountTopic,
  graphCountVersion,
  record,
  type ObjectRef,
  type RelationScope,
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
  readonly isDefault: boolean;
}

interface EmbedQueryState {
  readonly search: string;
  readonly offset: number;
  readonly settings?: ViewSpec;
  readonly active?: ObjectRef | undefined;
  readonly tick: number;
}

interface RawSavedView {
  readonly ref?: unknown;
  readonly title?: unknown;
  readonly settings?: unknown;
  readonly isDefault?: unknown;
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
        isDefault: obj.isDefault === true,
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

const BASE_INTENTS: readonly UiIntentKind[] = ["open", "search", "page", "preview"];

export function buildAllowed(hasViews: boolean, hasSave: boolean, hasAbout = true): readonly UiIntentKind[] {
  const intents = new Set<UiIntentKind>(BASE_INTENTS);
  if (hasAbout) intents.add("about");
  if (hasViews) intents.add("select-view");
  if (hasSave) intents.add("save-as");
  return [...intents];
}

interface EmbedDataArgs {
  readonly context: UiComponentContext;
  readonly list?: boolean | undefined;
  readonly source: ObjectRef;
  readonly contextRef?: ObjectRef | undefined;
  readonly initialView?: ObjectRef | undefined;
  readonly relationScope?: RelationScope | undefined;
  readonly initialSettings?: ViewSpec | undefined;
  readonly rowsOpName: string;
  readonly viewsOpName?: string | undefined;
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
    ...(p.relationScope ? { relationScope: p.relationScope } : {}),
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

function initialEmbedQuery(p: EmbedDataArgs, viewKey: string | undefined): EmbedQueryState {
  const saved =
    p.list && p.context.tabState?.collection?.viewKey === viewKey ? p.context.tabState?.collection : undefined;
  return {
    search: "",
    offset: 0,
    tick: 0,
    ...(p.initialView ? { active: p.initialView } : {}),
    ...(p.initialSettings ? { settings: p.initialSettings } : {}),
    ...saved,
  };
}

function useListState(p: EmbedDataArgs, query: EmbedQueryState, viewKey: string | undefined, data: RowsResult | null) {
  const persistKey = JSON.stringify([query.search, query.offset, query.settings, query.active]);
  const lastPersistKey = useRef(persistKey);
  const { setTabState, scroll } = p.context;
  const saved = p.context.tabState?.collection;
  const restoreTop = useRef(p.list && saved?.viewKey === viewKey ? saved?.scrollTop : undefined);
  const remember = (scrollTop?: number) => {
    if (!p.list) return;
    const { search, offset, settings, active } = query;
    setTabState?.({
      collection: {
        search,
        offset,
        ...(scrollTop !== undefined ? { scrollTop } : {}),
        ...(viewKey ? { viewKey } : {}),
        ...(settings ? { settings } : {}),
        ...(active ? { active } : {}),
      },
    });
  };
  const persist = useEffectEvent(() => {
    remember();
  });
  useEffect(() => {
    if (persistKey !== lastPersistKey.current) {
      lastPersistKey.current = persistKey;
      persist();
    }
  }, [persistKey]);
  useLayoutEffect(() => {
    if (!data || restoreTop.current === undefined || !scroll) return;
    scroll.to(restoreTop.current);
    restoreTop.current = undefined;
  }, [data, scroll]);
  return () => {
    remember(scroll?.top());
  };
}

function useEmbedRows(p: EmbedDataArgs, query: EmbedQueryState) {
  const [res, setRes] = useState<LoadResult>({ views: [], data: null, error: null });
  const [busy, setBusy] = useState(true);
  const limit = 25;
  const { invoke, signal: contextSignal } = p.context;
  const relationKey = p.relationScope
    ? JSON.stringify([
        p.relationScope.origin.entityKind,
        p.relationScope.origin.id,
        p.relationScope.key,
        p.relationScope.direction,
      ])
    : "";
  useEffect(() => {
    const ctrl = new AbortController();
    const signal = AbortSignal.any([contextSignal, ctrl.signal]);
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
  }, [invoke, contextSignal, p.source.id, p.contextRef?.id, relationKey, p.rowsOpName, p.viewsOpName, query]);

  return { ...res, busy, limit };
}

const LIVE_DEBOUNCE_MS = 200;

export function useEmbedData(p: EmbedDataArgs) {
  const target = p.context.activeTarget;
  const viewKey = target?.kind === "object" ? target.view : undefined;
  const [query, setQuery] = useState(() => initialEmbedQuery(p, viewKey));
  const rows = useEmbedRows(p, query);
  const rememberPosition = useListState(p, query, viewKey, rows.data);
  const patch = useCallback((next: Partial<EmbedQueryState>) => {
    setQuery((prev) => ({ ...prev, ...next }));
  }, []);
  const reload = useCallback(() => {
    setQuery((prev) => ({ ...prev, tick: prev.tick + 1 }));
  }, []);
  const liveRevision = useRef<string | undefined>(undefined);
  const { subscribeEvent, signal } = p.context;
  useEffect(() => {
    if (!subscribeEvent) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (signal.aborted) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) reload();
      }, LIVE_DEBOUNCE_MS);
    };
    const offCounts = subscribeEvent(graphCountTopic, graphCountVersion, (payload) => {
      const next = record(payload)?.revision;
      if (signal.aborted || typeof next !== "string" || next === liveRevision.current) return;
      const isInitial = liveRevision.current === undefined;
      liveRevision.current = next;
      if (!isInitial) reload();
    });
    const offFill = subscribeEvent("fill.changed", "1.0.0", schedule);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      offFill();
      offCounts();
    };
  }, [subscribeEvent, signal, reload]);
  return { query, patch, reload, rememberPosition, ...rows };
}
