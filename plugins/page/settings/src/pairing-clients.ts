import { useEffect, useState } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { loadPairingClients, pairingErrorMessage, type PairingClient } from "./pairing-model.ts";
import { hasPairingClients, hasPairingOperations } from "./pairing-ops.ts";

function pullClients(
  context: UiComponentContext,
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
  const notifyError = (error: unknown) => {
    showToast({ variant: "alert", message: pairingErrorMessage(error) });
  };
  useEffect(() => {
    if (context.operations.length > 0 && !hasPairingOperations(context)) return undefined;
    if (context.operations.length > 0 && !hasPairingClients(context)) return undefined;
    let active = true;
    pullClients(context, setClients, notifyError, () => active);
    return () => {
      active = false;
    };
  }, [context]);
  return {
    clients,
    reload: () => {
      pullClients(context, setClients, notifyError);
    },
    remove: (id: string) => {
      setClients((current) => current.filter((entry) => entry.id !== id));
    },
    notifyError,
  };
}
