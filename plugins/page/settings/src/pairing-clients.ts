import { useEffect, useState } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { loadPairingClients, pairingErrorMessage, type PairingClient } from "./pairing-model.ts";

export function usePairingClients(context: UiComponentContext) {
  const [clients, setClients] = useState<readonly PairingClient[]>([]);
  const notifyError = (error: unknown) => {
    showToast({ variant: "alert", message: pairingErrorMessage(error) });
  };
  const load = (active: () => boolean = () => true) => {
    void loadPairingClients(context).then(
      (next) => {
        if (active()) setClients(next);
      },
      (error: unknown) => {
        if (active()) notifyError(error);
      },
    );
  };
  useEffect(() => {
    let active = true;
    void loadPairingClients(context).then(
      (next) => {
        if (active) setClients(next);
      },
      (error: unknown) => {
        if (active) notifyError(error);
      },
    );
    return () => {
      active = false;
    };
  }, [context]);
  return {
    clients,
    reload: () => {
      load();
    },
    remove: (id: string) => {
      setClients((current) => current.filter((entry) => entry.id !== id));
    },
    notifyError,
  };
}
