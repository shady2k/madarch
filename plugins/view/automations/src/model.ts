import { useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import type { Row } from "./rows.tsx";

type Tab = "rules" | "runs";
function rows(result: unknown): Row[] {
  const items = record(result)?.items;
  if (!Array.isArray(items)) throw new Error("Invalid automation list");
  return (items as unknown[]).map(record).filter((item): item is Row => item !== undefined);
}

function useLists(context: UiComponentContext) {
  const [result, set] = useState<{ context: UiComponentContext; data: { rules: Row[]; runs: Row[] } | null }>();
  const [version, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    const list = (name: string) => context.invoke(name, {}, signal).then(rows);
    void Promise.all([list("automation.rule.list"), list("automation.run.list")]).then(
      ([rules, runs]) => {
        if (!signal.aborted) set({ context, data: { rules, runs } });
      },
      () => {
        if (!signal.aborted) set({ context, data: null });
      },
    );
    return () => {
      controller.abort();
    };
  }, [context, version]);
  return {
    data: result?.context === context ? result.data : undefined,
    refresh: () => {
      refresh((value) => value + 1);
    },
  };
}

export function usePage(context: UiComponentContext) {
  const lists = useLists(context);
  const [tab, setTab] = useState<Tab>("rules");
  const [query, setQuery] = useState("");
  const [editor, edit] = useState<Row>();
  const [filter, setFilter] = useState(false);
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  function select(id: string) {
    setTab(id === "runs" ? "runs" : "rules");
    setQuery("");
    setFilter(false);
  }
  async function invoke(action: string, input: Readonly<Record<string, unknown>>) {
    if (writing.current) return;
    writing.current = true;
    setPending(true);
    setFailed(false);
    try {
      await context.invoke(action, input, context.signal);
      if (!context.signal.aborted) lists.refresh();
    } catch {
      if (!context.signal.aborted) setFailed(true);
    } finally {
      writing.current = false;
      setPending(false);
    }
  }
  return { ...lists, tab, select, query, setQuery, editor, edit, filter, setFilter, pending, failed, invoke };
}

export type Page = ReturnType<typeof usePage>;
