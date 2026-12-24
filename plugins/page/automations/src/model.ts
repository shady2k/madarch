import { useEffect, useRef, useState } from "react";
import { localization } from "@madarch/contract-i18n";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { available, type Bindings, type Row } from "./rows.tsx";

export type EventOption = { readonly value: string; readonly label: string };
const nonEmpty = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const localeTitleOf = (locales: Row | undefined, lang: string) => nonEmpty(record(locales?.[lang])?.title);
const localizedEventTitle = (topic: string, rawLocales: unknown): string => {
  const locales = record(rawLocales);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return localeTitleOf(locales, lang) ?? localeTitleOf(locales, "en") ?? topic;
};
const parseCatalog = (raw: unknown): EventOption[] => {
  const items = record(raw)?.items;
  if (!Array.isArray(items)) return [];
  return (items as unknown[]).flatMap((entry) => {
    const row = record(entry);
    const topic = typeof row?.topic === "string" ? row.topic.trim() : "";
    if (!topic || row?.triggerable === false) return [];
    return [{ value: topic, label: localizedEventTitle(topic, row?.locales) }];
  });
};
export function useEventCatalog(context: UiComponentContext): readonly EventOption[] {
  const [result, set] = useState<{ context: UiComponentContext; options: readonly EventOption[] }>();
  useEffect(() => {
    if (!available(context, "events.catalog")) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context.invoke("events.catalog", {}, signal).then(
      (reply) => {
        if (!signal.aborted) set({ context, options: parseCatalog(reply) });
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [context]);
  return result?.context === context ? result.options : [];
}

type Tab = "rules" | "runs";
const parseRows = (result: unknown): Row[] => {
  const items = record(result)?.items;
  if (!Array.isArray(items)) throw new Error("Invalid automation list");
  return (items as unknown[]).map(record).filter((item): item is Row => item !== undefined);
};
const loadList = (ctx: UiComponentContext, op: string | undefined, signal: AbortSignal) =>
  available(ctx, op) ? ctx.invoke(op, {}, signal).then(parseRows) : Promise.resolve([]);

const listOps = (b?: Bindings) => [b?.operations?.rule?.list, b?.operations?.run?.list] as const;
async function fetchLists(ctx: UiComponentContext, b: Bindings | undefined, signal: AbortSignal) {
  const [ruleOp, runOp] = listOps(b);
  if (!available(ctx, ruleOp) && !available(ctx, runOp)) return null;
  return Promise.all([loadList(ctx, ruleOp, signal), loadList(ctx, runOp, signal)]).then(
    ([rules, runs]) => ({ rules, runs }),
    () => null,
  );
}
function applyUpdatedRule(
  prev: { context: UiComponentContext; data: { rules: Row[]; runs: Row[] } | null } | undefined,
  context: UiComponentContext,
  idKey: string,
  nextId: string,
  updated: Row,
) {
  if (!prev || prev.context !== context || !prev.data) return prev;
  return {
    context,
    data: {
      ...prev.data,
      rules: prev.data.rules.map((row) => (row[idKey] === nextId ? updated : row)),
    },
  };
}
function useLists(context: UiComponentContext, bindings?: Bindings) {
  const [result, set] = useState<{ context: UiComponentContext; data: { rules: Row[]; runs: Row[] } | null }>();
  const [version, refresh] = useState(0);
  const seqRef = useRef(0);
  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void fetchLists(context, bindings, signal).then((data) => {
      if (!signal.aborted && seq === seqRef.current) set({ context, data });
    });
    return () => {
      controller.abort();
    };
  }, [context, bindings, version]);
  const patchRule = (updated: Row) => {
    const idKey = bindings?.ruleFields?.id;
    const nextId = idKey ? updated[idKey] : undefined;
    if (!idKey || typeof nextId !== "string" || !nextId) return;
    seqRef.current += 1;
    set((prev) => applyUpdatedRule(prev, context, idKey, nextId, updated));
  };
  const refreshNow = async () => {
    const seq = ++seqRef.current;
    const data = await fetchLists(context, bindings, context.signal);
    if (!context.signal.aborted && seq === seqRef.current) {
      set((prev) => (data === null && prev?.context === context && prev.data ? prev : { context, data }));
    }
    return data;
  };
  return {
    data: result?.context === context ? result.data : undefined,
    patchRule,
    refreshNow,
    refresh: () => {
      refresh((v) => v + 1);
    },
  };
}

function checkWrite(value: unknown) {
  const outcome = record(value)?.outcome;
  if (outcome !== undefined && outcome !== "committed") throw new Error("Automation write failed");
}

function committedRule(response: unknown): Row | undefined {
  const res = record(response);
  return res?.outcome === "committed" ? record(res.value) : undefined;
}

function readErrorReason(err: unknown): string | undefined {
  const message = err instanceof Error ? err.message.trim() : "";
  return message || undefined;
}

type ListsData = { readonly rules: readonly Row[]; readonly runs: readonly Row[] } | null;
type FormatError = (err: unknown, refreshed?: ListsData) => string | undefined;

type InvokeParams = {
  readonly context: UiComponentContext;
  readonly bindings: Bindings | undefined;
  readonly lists: ReturnType<typeof useLists>;
  readonly action: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly refreshOnError: boolean;
  readonly onError: (reason: string | undefined) => void;
  readonly formatError?: FormatError | undefined;
};

function applyCommittedUpdate(p: InvokeParams, response: unknown) {
  checkWrite(response);
  const updated = p.action === p.bindings?.operations?.rule?.update ? committedRule(response) : undefined;
  if (updated) p.lists.patchRule(updated);
  p.lists.refresh();
}

async function runInvoke(p: InvokeParams): Promise<boolean> {
  const { signal } = p.context;
  try {
    const response = await p.context.invoke(p.action, p.input, signal);
    if (!signal.aborted) applyCommittedUpdate(p, response);
    return true;
  } catch (err) {
    if (signal.aborted) return false;
    const refreshed = p.refreshOnError ? await p.lists.refreshNow() : undefined;
    p.onError(p.formatError?.(err, refreshed) ?? readErrorReason(err));
    return false;
  }
}

const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function useWorkspaceTimeZone(context: UiComponentContext) {
  const [zone, setZone] = useState<string>();
  useEffect(() => {
    if (!available(context, "workspace.current")) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context.invoke("workspace.current", {}, signal).then(
      (reply) => {
        const workspace = record(record(reply)?.workspace ?? reply);
        const value = workspace?.timeZone;
        if (!signal.aborted && typeof value === "string" && value.trim()) setZone(value);
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [context]);
  return zone ?? browserTimeZone();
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
  input: Readonly<Record<string, unknown>>,
  refreshOnError?: boolean,
  formatError?: FormatError,
) => Promise<boolean>;

export function usePage(context: UiComponentContext, bindings?: Bindings) {
  const lists = useLists(context, bindings);
  const filters = usePageFilters();
  const [editor, edit] = useState<Row>();
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ failed: boolean; reason?: string }>({ failed: false });
  const dismissError = () => {
    setError({ failed: false });
  };
  const invoke: InvokeFn = async (action, input, refreshOnError = false, formatError) => {
    if (writing.current || !available(context, action)) return false;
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
  return {
    ...lists,
    ...filters,
    editor,
    edit,
    pending,
    failed: error.failed,
    errorReason: error.reason,
    dismissError,
    invoke,
  };
}
export type Page = ReturnType<typeof usePage>;
