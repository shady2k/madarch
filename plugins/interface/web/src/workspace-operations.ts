import { useEffect, useMemo, useState } from "react";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { createDescriptorsLoader } from "./operations-client.ts";
import { t } from "./messages.ts";

export function useWorkspaceOperations(reloadTick: number) {
  const [loadDescriptors] = useState(createDescriptorsLoader);
  const [state, setState] = useState<{
    readonly operations: readonly OperationDescriptor[];
    readonly loaded: boolean;
    readonly tick?: number;
    readonly signal: AbortSignal;
    readonly error?: string;
  }>(() => ({ operations: [], loaded: false, signal: new AbortController().signal }));
  useEffect(() => {
    const controller = new AbortController();
    void loadDescriptors({ force: reloadTick > 0 })
      .then((operations) => {
        if (!controller.signal.aborted)
          setState({ operations, loaded: true, tick: reloadTick, signal: controller.signal });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            operations: [],
            loaded: false,
            signal: controller.signal,
            error: err instanceof Error ? err.message : t("failed"),
          });
        }
      });
    return () => {
      controller.abort();
    };
  }, [loadDescriptors, reloadTick]);
  return useMemo(() => ({ ...state, current: state.tick === reloadTick }), [state, reloadTick]);
}
