import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { catalogTitle } from "@madarch/contract-i18n";
import { jsonObject, record, type JsonValue, type UiComponentContext } from "@madarch/contract-ui";
import { useRunEvents } from "./run-events.ts";
import { available, type AutomationInvokeError, type Bindings, type EventOption, type Row } from "./rows.tsx";

type Json = JsonValue | undefined;

const parseCatalog = (raw: unknown): EventOption[] => {
  const items = jsonObject(raw as Json)?.items;
  if (!Array.isArray(items)) return [];
  return (items as JsonValue[]).flatMap((entry) => {
    const row = jsonObject(entry);
    if (!row || typeof row.topic !== "string" || row.triggerable === false) return [];
    const topic = row.topic.trim();
    if (!topic) return [];
    return [
      {
        value: topic,
        label: catalogTitle(topic, row, "page.automations"),
      },
    ];
  });
};
function useReadScope(context: UiComponentContext, operation: string) {
  const { invoke, signal } = context;
  const enabled = available(context, operation);
  return useMemo(() => ({ invoke, signal, enabled }), [invoke, signal, enabled]);
}
export function useEventCatalog(context: UiComponentContext, enabled = true): readonly EventOption[] {
  const scope = useReadScope(context, "events.catalog");
  const [result, set] = useState<{ scope: typeof scope; options: readonly EventOption[] }>();
  useEffect(() => {
    if (!enabled || !scope.enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    void scope.invoke("events.catalog", {}, signal).then(
      (reply) => {
        if (!signal.aborted) set({ scope, options: parseCatalog(reply) });
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [enabled, scope]);
  return enabled && result?.scope === scope ? result.options : [];
}

type Tab = "rules" | "runs";
const parseRows = (result: Json): Row[] => {
  const items = jsonObject(result)?.items;
  if (!Array.isArray(items)) throw new Error("Invalid automation list");
  return (items as JsonValue[]).map(jsonObject).filter((item): item is Row => item !== undefined);
};
const loadList = (invoke: UiComponentContext["invoke"], op: string | undefined, signal: AbortSignal) =>
  op ? invoke(op, {}, signal).then((raw) => parseRows(raw as Json)) : Promise.resolve([]);

function fetchLists(
  invoke: UiComponentContext["invoke"],
  ruleOp: string | undefined,
  runOp: string | undefined,
  signal: AbortSignal,
) {
  if (!ruleOp && !runOp) return Promise.resolve(null);
  return Promise.all([loadList(invoke, ruleOp, signal), loadList(invoke, runOp, signal)]).then(
    ([rules, runs]) => ({ rules, runs }),
    () => null,
  );
}
function useListScope(context: UiComponentContext, bindings?: Bindings) {
  const { invoke, signal } = context;
  const operations = bindings?.operations;
  const ruleList = operations?.rule?.list;
  const runList = operations?.run?.list;
  const ruleOp = available(context, ruleList) ? ruleList : undefined;
  const runOp = available(context, runList) ? runList : undefined;
  return useMemo(() => ({ invoke, signal, ruleOp, runOp }), [invoke, signal, ruleOp, runOp]);
}

type ListScope = ReturnType<typeof useListScope>;

function applyUpdatedRule(
  prev: { scope: ListScope; data: ListsData | null } | undefined,
  scope: ListScope,
  idKey: string,
  nextId: string,
  updated: Row,
) {
  if (!prev || prev.scope !== scope || !prev.data) return prev;
  return {
    scope,
    data: {
      ...prev.data,
      rules: prev.data.rules.map((row) => (row[idKey] === nextId ? updated : row)),
    },
  };
}
function useListResult(scope: ListScope) {
  const [result, set] = useState<{ scope: ListScope; data: ListsData | null }>();
  const store = useCallback(
    (data: ListsData | null) => {
      set((prev) => (data === null && prev?.scope === scope && prev.data ? prev : { scope, data }));
    },
    [scope],
  );
  return { result, set, store };
}
function useLists(context: UiComponentContext, bindings?: Bindings) {
  const scope = useListScope(context, bindings);
  const { result, set, store } = useListResult(scope);
  const [version, refresh] = useState(0);
  const seqRef = useRef(0);
  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    void fetchLists(scope.invoke, scope.ruleOp, scope.runOp, signal).then((data) => {
      if (!signal.aborted && seq === seqRef.current) store(data);
    });
    return () => {
      controller.abort();
    };
  }, [scope, store, version]);
  const patchRule = (updated: Row) => {
    const idKey = bindings?.ruleFields?.id;
    const nextId = idKey ? updated[idKey] : undefined;
    if (!idKey || typeof nextId !== "string" || !nextId) return;
    seqRef.current += 1;
    set((prev) => applyUpdatedRule(prev, scope, idKey, nextId, updated));
  };
  const refreshNow = async () => {
    const seq = ++seqRef.current;
    const data = await fetchLists(scope.invoke, scope.ruleOp, scope.runOp, scope.signal);
    if (!scope.signal.aborted && seq === seqRef.current) store(data);
    return data;
  };
  return {
    data: result?.scope === scope ? result.data : undefined,
    patchRule,
    refreshNow,
    refresh: () => {
      refresh((v) => v + 1);
    },
    invalidate: refresh,
  };
}

function checkWrite(value: Json) {
  const outcome = jsonObject(value)?.outcome;
  if (outcome !== undefined && outcome !== "committed") throw new Error("Automation write failed");
}

function committedRule(response: Json): Row | undefined {
  const res = jsonObject(response);
  return res?.outcome === "committed" ? jsonObject(res.value) : undefined;
}

type ListsData = { readonly rules: readonly Row[]; readonly runs: readonly Row[] } | null;
type FormatError = (err: AutomationInvokeError, refreshed?: ListsData) => string | undefined;

type InvokeParams = {
  readonly context: UiComponentContext;
  readonly bindings: Bindings | undefined;
  readonly lists: ReturnType<typeof useLists>;
  readonly action: string;
  readonly input: Readonly<Record<string, Json>>;
  readonly refreshOnError: boolean;
  readonly onError: (reason: string | undefined) => void;
  readonly formatError?: FormatError | undefined;
};

function applyCommittedUpdate(p: InvokeParams, response: Json) {
  checkWrite(response);
  const updated = p.action === p.bindings?.operations?.rule?.update ? committedRule(response) : undefined;
  if (updated) p.lists.patchRule(updated);
  p.lists.refresh();
}

async function reportInvokeError(p: InvokeParams, error: AutomationInvokeError) {
  const refreshed = p.refreshOnError ? await p.lists.refreshNow() : undefined;
  p.onError(p.formatError?.(error, refreshed) ?? (error.message.trim() || undefined));
}

type InvokeResult = { readonly ok: boolean; readonly response?: Json };
async function runInvoke(p: InvokeParams): Promise<InvokeResult> {
  const { signal } = p.context;
  try {
    const response = await p.context.invoke(p.action, p.input, signal);
    if (signal.aborted) return { ok: false };
    applyCommittedUpdate(p, response as Json);
    return { ok: true, response: response as Json };
  } catch (err) {
    if (signal.aborted) return { ok: false };
    const status = record(err)?.status;
    const error = {
      status: typeof status === "number" ? status : undefined,
      message: err instanceof Error ? err.message : "",
    };
    await reportInvokeError(p, error);
    return { ok: false };
  }
}

const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function useWorkspaceTimeZone(context: UiComponentContext) {
  const scope = useReadScope(context, "workspace.current");
  const [result, set] = useState<{ scope: typeof scope; zone: string }>();
  useEffect(() => {
    if (!scope.enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    void scope.invoke("workspace.current", {}, signal).then(
      (reply) => {
        const workspace = record(record(reply)?.workspace ?? reply);
        const value = workspace?.timeZone;
        if (!signal.aborted && typeof value === "string" && value.trim()) set({ scope, zone: value });
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [scope]);
  return result?.scope === scope ? result.zone : browserTimeZone();
}

function usePageFilters() {
  const [tab, setTab] = useState<Tab>("rules");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(false);
  const select = (id: string) => {
    setTab(id === "runs" ? "runs" : "rules");
    setQuery("");
    setFilter(false);
  };
  return { tab, select, query, setQuery, filter, setFilter };
}

type InvokeFn = (
  action: string | undefined,
  input: Readonly<Record<string, Json>>,
  refreshOnError?: boolean,
  formatError?: FormatError,
) => Promise<boolean>;

function useWriter(context: UiComponentContext, bindings: Bindings | undefined, lists: ReturnType<typeof useLists>) {
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ failed: boolean; reason?: string }>({ failed: false });
  const dismissError = () => {
    setError({ failed: false });
  };
  const invokeResult = async (
    ...[action, input, refreshOnError = false, formatError]: Parameters<InvokeFn>
  ): Promise<InvokeResult> => {
    if (writing.current || !available(context, action)) return { ok: false };
    writing.current = true;
    setPending(true);
    dismissError();
    const onError = (reason: string | undefined) => {
      setError({ failed: true, ...(reason ? { reason } : {}) });
    };
    try {
      return await runInvoke({ context, bindings, lists, action, input, refreshOnError, onError, formatError });
    } finally {
      writing.current = false;
      setPending(false);
    }
  };
  const invoke: InvokeFn = async (...args) => (await invokeResult(...args)).ok;
  return {
    pending,
    failed: error.failed,
    errorReason: error.reason,
    dismissError,
    invoke,
    invokeResult,
  };
}
export function usePage(context: UiComponentContext, bindings?: Bindings) {
  const lists = useLists(context, bindings);
  useRunEvents(
    available(context, bindings?.operations?.run?.list) ? context.subscribeEvent : undefined,
    context.signal,
    lists.invalidate,
  );
  const filters = usePageFilters();
  const eventOptions = useEventCatalog(context, !!bindings && !context.route?.[1] && filters.tab === "rules");
  const [editor, edit] = useState<Row>();
  return { ...lists, ...filters, eventOptions, editor, edit, ...useWriter(context, bindings, lists) };
}
export type Page = ReturnType<typeof usePage>;
