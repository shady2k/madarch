import { pairingResolved, tokensChanged } from "@madarch/contract-auth";
import { useCallback, useEffect, useMemo, useState } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { loadPairingClients, pairingErrorMessage, type PairingClient } from "./pairing-model.ts";
import { hasPairingClients } from "./pairing-ops.ts";

type ClientRequest = Pick<UiComponentContext, "operations" | "invoke" | "signal">;
function pullClients(
  context: ClientRequest,
  onClients: (clients: readonly PairingClient[]) => void,
  onError: (message: string) => void,
  active: () => boolean = () => true,
) {
  void loadPairingClients(context).then(
    (next) => {
      if (active()) onClients(next);
    },
    (error: unknown) => {
      if (active() && !context.signal.aborted) onError(pairingErrorMessage(error));
    },
  );
}

export function usePairingClients(context: UiComponentContext) {
  const [clients, setClients] = useState<readonly PairingClient[]>([]);
  const request = useMemo<ClientRequest>(
    () => ({ operations: context.operations, invoke: context.invoke, signal: context.signal }),
    [context.operations, context.invoke, context.signal],
  );
  const notifyError = useCallback((message: string) => {
    showToast({ variant: "alert", message });
  }, []);
  const { subscribeEvent } = context;
  useEffect(() => {
    if (!hasPairingClients(request)) return undefined;
    let active = true;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      pullClients(request, setClients, notifyError, () => active && current === generation);
    };
    const offTokens = subscribeEvent?.(tokensChanged.id, tokensChanged.eventVersion, refresh, (source) => {
      if (source === "stream") refresh();
    });
    const offResolved = subscribeEvent?.(pairingResolved.id, pairingResolved.eventVersion, refresh);
    refresh();
    return () => {
      active = false;
      offTokens?.();
      offResolved?.();
    };
  }, [request, notifyError, subscribeEvent]);
  return {
    clients,
    reload: () => {
      pullClients(request, setClients, notifyError);
    },
    remove: (id: string) => {
      setClients((current) => current.filter((entry) => entry.id !== id));
    },
    notifyError,
  };
}
