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
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void fetchLists(context, bindings, signal).then((data) => {
      if (!signal.aborted) set({ context, data });
    });
    return () => {
      controller.abort();
    };
  }, [context, bindings, version]);
  return {
    data: result?.context === context ? result.data : undefined,
    refresh: () => {
      refresh((v) => v + 1);
    },
  };
}

function checkWrite(value: unknown) {
  const outcome = record(value)?.outcome;
  if (outcome !== undefined && outcome !== "committed") throw new Error("Automation write failed");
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
export function usePage(context: UiComponentContext, bindings?: Bindings) {
  const lists = useLists(context, bindings);
  const [tab, setTab] = useState<Tab>("rules");
  const [query, setQuery] = useState("");
  const [editor, edit] = useState<Row>();
  const [filter, setFilter] = useState(false);
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const select = (id: string) => {
    setTab(id === "runs" ? "runs" : "rules");
    setQuery("");
    setFilter(false);
  };
  async function invoke(action: string | undefined, input: Readonly<Record<string, unknown>>) {
    if (writing.current || !available(context, action)) return false;
    [writing.current] = [true];
    setPending(true);
    setFailed(false);
    try {
      checkWrite(await context.invoke(action, input, context.signal));
      if (!context.signal.aborted) lists.refresh();
      return true;
    } catch {
      if (!context.signal.aborted) setFailed(true);
      return false;
    } finally {
      writing.current = false;
      setPending(false);
    }
  }
  return { ...lists, tab, select, query, setQuery, editor, edit, filter, setFilter, pending, failed, invoke };
}
export type Page = ReturnType<typeof usePage>;
