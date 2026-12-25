import { useCallback, useEffect, useMemo, useState } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { loadPairingClients, pairingErrorMessage, type PairingClient } from "./pairing-model.ts";
import { hasPairingClients, hasPairingOperations } from "./pairing-ops.ts";

type ClientRequest = Pick<UiComponentContext, "operations" | "invoke" | "signal">;
function pullClients(
  context: ClientRequest,
  onClients: (clients: readonly PairingClient[]) => void,
  onError: (error: unknown) => void,
  active: () => boolean = () => true,
) {
  void loadPairingClients(context).then(
    (next) => {
      if (active()) onClients(next);
    },
    (error: unknown) => {
      if (active()) onError(error);
    },
  );
}

export function usePairingClients(context: UiComponentContext) {
  const [clients, setClients] = useState<readonly PairingClient[]>([]);
  const request = useMemo<ClientRequest>(
    () => ({ operations: context.operations, invoke: context.invoke, signal: context.signal }),
    [context.operations, context.invoke, context.signal],
  );
  const notifyError = useCallback((error: unknown) => {
    showToast({ variant: "alert", message: pairingErrorMessage(error) });
  }, []);
  useEffect(() => {
    if (request.operations.length > 0 && !hasPairingOperations(request)) return undefined;
    if (request.operations.length > 0 && !hasPairingClients(request)) return undefined;
    let active = true;
    pullClients(request, setClients, notifyError, () => active);
    return () => {
      active = false;
    };
  }, [request, notifyError]);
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
