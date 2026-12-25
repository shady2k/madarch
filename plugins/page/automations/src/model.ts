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
    set((prev) => {
      if (!prev || prev.context !== context || !prev.data) return prev;
      return {
        context,
        data: {
          ...prev.data,
          rules: prev.data.rules.map((row) => (row[idKey] === nextId ? updated : row)),
        },
      };
    });
  };
  return {
    data: result?.context === context ? result.data : undefined,
    patchRule,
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

type InvokeParams = {
  readonly context: UiComponentContext;
  readonly bindings: Bindings | undefined;
  readonly lists: ReturnType<typeof useLists>;
  readonly action: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly refreshOnError: boolean;
  readonly onError: (reason: string | undefined) => void;
};

function applyCommittedUpdate(p: InvokeParams, response: unknown) {
  checkWrite(response);
  const updated = p.action === p.bindings?.operations?.rule?.update ? committedRule(response) : undefined;
  if (updated) p.lists.patchRule(updated);
  p.lists.refresh();
}

type InvokeResult = { readonly ok: boolean; readonly response?: unknown };
async function runInvoke(p: InvokeParams): Promise<InvokeResult> {
  try {
    const response = await p.context.invoke(p.action, p.input, p.context.signal);
    if (!p.context.signal.aborted) applyCommittedUpdate(p, response);
    return { ok: true, response };
  } catch (err) {
    if (p.context.signal.aborted) return { ok: false };
    p.onError(readErrorReason(err));
    if (p.refreshOnError) p.lists.refresh();
    return { ok: false };
  }
}

const workspaceZone = (reply: unknown) => {
  const workspace = record(record(reply)?.workspace ?? reply);
  const value = workspace?.timeZone;
  return typeof value === "string" && value.trim() ? value : undefined;
};
function useWorkspaceZone(context: UiComponentContext) {
  const [zone, setZone] = useState<string>();
  useEffect(() => {
    if (!available(context, "workspace.current")) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context.invoke("workspace.current", {}, signal).then(
      (reply) => {
        const value = workspaceZone(reply);
        if (!signal.aborted && value) setZone(value);
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [context]);
  return zone;
}
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function useWorkspaceTimeZone(context: UiComponentContext) {
  return useWorkspaceZone(context) ?? browserTimeZone();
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

function useWriter(context: UiComponentContext, bindings: Bindings | undefined, lists: ReturnType<typeof useLists>) {
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ failed: boolean; reason?: string }>({ failed: false });
  const dismissError = () => {
    setError({ failed: false });
  };
  async function invokeResult(
    action: string | undefined,
    input: Readonly<Record<string, unknown>>,
    refreshOnError = false,
  ): Promise<InvokeResult> {
    if (writing.current || !available(context, action)) return { ok: false };
    writing.current = true;
    setPending(true);
    dismissError();
    const onError = (reason: string | undefined) => {
      setError({ failed: true, ...(reason ? { reason } : {}) });
    };
    try {
      return await runInvoke({ context, bindings, lists, action, input, refreshOnError, onError });
    } finally {
      writing.current = false;
      setPending(false);
    }
  }
  const invoke = async (action: string | undefined, input: Readonly<Record<string, unknown>>, refreshOnError = false) =>
    (await invokeResult(action, input, refreshOnError)).ok;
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
  const filters = usePageFilters();
  const [editor, edit] = useState<Row>();
  const writer = useWriter(context, bindings, lists);
  return { ...lists, ...filters, editor, edit, ...writer };
}
export type Page = ReturnType<typeof usePage>;
