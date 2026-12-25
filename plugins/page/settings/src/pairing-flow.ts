import { useReducer } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { loadPairingHint } from "./pairing-hint.ts";
import { approvePairing, pairingErrorMessage, rejectPairing } from "./pairing-model.ts";
import { INITIAL, pairingReducer, type FlowAction, type PairingFlowState } from "./pairing-reducer.ts";

export type { PairingFlowState };

const fieldSetter =
  (dispatch: (action: FlowAction) => void, key: "code" | "name") =>
  (value: string): void => {
    dispatch({ type: key, value });
  };

async function runApprove(
  context: UiComponentContext,
  code: string,
  name: string,
  dispatch: (action: FlowAction) => void,
  onChanged: () => void,
) {
  dispatch({ type: "busy", busy: true });
  try {
    await approvePairing(context, code, name);
    dispatch({ type: "approved" });
    onChanged();
  } catch (error) {
    dispatch({ type: "failed" });
    showToast({ variant: "alert", message: pairingErrorMessage(error) });
  }
}

async function runReject(
  context: UiComponentContext,
  code: string,
  dispatch: (action: FlowAction) => void,
  onChanged: () => void,
) {
  dispatch({ type: "busy", busy: true });
  try {
    await rejectPairing(context, code);
    dispatch({ type: "rejected" });
    onChanged();
  } catch (error) {
    dispatch({ type: "failed" });
    showToast({ variant: "alert", message: pairingErrorMessage(error) });
  }
}

function liveActions(dispatch: (action: FlowAction) => void) {
  return {
    dismiss() {
      dispatch({ type: "rejected" });
    },
    openCode(code: string) {
      dispatch({ type: "open", code });
    },
    resolve(approved: boolean) {
      dispatch({ type: approved ? "approved" : "rejected" });
    },
  };
}
export function usePairingFlow(context: UiComponentContext, onChanged: () => void) {
  const [flow, dispatch] = useReducer(pairingReducer, INITIAL);
  const open = () => {
    const trimmed = flow.code.trim();
    if (!trimmed) {
      dispatch({ type: "code-error", message: t("pairing-code-required") });
      return;
    }
    dispatch({ type: "open", code: trimmed });
    void loadPairingHint(context, trimmed).then((name) => {
      if (name) dispatch({ type: "hint", code: trimmed, name });
    });
  };
  const approve = () => {
    const name = flow.name.trim();
    if (!name) {
      dispatch({ type: "name-error", message: t("pairing-name-required") });
      return;
    }
    void runApprove(context, flow.code.trim(), name, dispatch, onChanged);
  };
  const reject = () => {
    void runReject(context, flow.code.trim(), dispatch, onChanged);
  };
  const close = () => {
    if (!flow.busy) dispatch({ type: "close" });
  };
  return {
    ...flow,
    open,
    ...liveActions(dispatch),
    approve,
    reject,
    close,
    setCode: fieldSetter(dispatch, "code"),
    setName: fieldSetter(dispatch, "name"),
  };
}

export type PairingFlow = ReturnType<typeof usePairingFlow>;
