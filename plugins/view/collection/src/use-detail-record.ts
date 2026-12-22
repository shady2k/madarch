import { useEffect, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { extractLoadedDetail, recordId, type LoadedDetail } from "./detail-data.ts";
import type { ResolvedCollection } from "./use-collection.ts";

export interface RecordSelection {
  readonly row: Record<string, unknown>;
  readonly column: string;
  readonly value: unknown;
}

export function useDetailRecord(
  context: UiComponentContext,
  target: ResolvedCollection,
  selection: RecordSelection | null,
): LoadedDetail | null {
  const [loaded, setLoaded] = useState<LoadedDetail | null>(null);
  useEffect(() => {
    setLoaded(null);
    const detail = selection ? target.metadata.detail : undefined;
    const id = selection ? recordId(target, selection.row) : undefined;
    if (!detail || !id) return;
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort(context.signal.reason);
    };
    if (context.signal.aborted) controller.abort(context.signal.reason);
    else context.signal.addEventListener("abort", onAbort, { once: true });
    void context
      .invoke(detail.operation, { [detail.inputField]: id }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const parsed = extractLoadedDetail(target, res);
        if (parsed) setLoaded(parsed);
      })
      .catch(() => {});
    return () => {
      context.signal.removeEventListener("abort", onAbort);
      controller.abort();
    };
  }, [context, target, selection]);
  if (loaded) return loaded;
  return selection ? { entity: selection.row, outgoing: [], incoming: [] } : null;
}
