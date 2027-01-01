import { useReducer, useRef } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { loadPairingHint, lookupPairingHint } from "./pairing-hint.ts";
import { approvePairing, pairingErrorMessage, rejectPairing } from "./pairing-model.ts";
import { INITIAL, pairingReducer, type FlowAction, type PairingFlowState } from "./pairing-reducer.ts";
import type { PairingModelValue } from "./pairing-model.ts";

export type { PairingFlowState };

const PAIRING_TTL_MS = 5 * 60 * 1000;
type OpenDetails = {
  readonly suggestedName?: string;
  readonly expiresAt?: string;
  readonly actions?: readonly string[];
  readonly types?: readonly string[];
};
type OpenAction = Extract<FlowAction, { readonly type: "open" }>;
const fallbackExpiry = () => new Date(Date.now() + PAIRING_TTL_MS).toISOString();
function suggestedNameOf(details?: OpenDetails): string {
  return details?.suggestedName?.trim() ?? "";
}
function openAction(code: string, details?: OpenDetails): OpenAction {
  return {
    type: "open",
    code,
    suggestedName: suggestedNameOf(details),
    expiresAt: details?.expiresAt ?? fallbackExpiry(),
    actions: details?.actions,
    types: details?.types,
  };
}
function openAndHint(
  context: UiComponentContext,
  dispatch: (action: FlowAction) => void,
  code: string,
  details?: OpenDetails,
) {
  const action = openAction(code, details);
  dispatch(action);
  if (action.suggestedName) return;
  void loadPairingHint(context, code).then((name) => {
    if (name) dispatch({ type: "hint", code, name });
  });
}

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
    showToast({ variant: "alert", message: pairingErrorMessage(error as PairingModelValue) });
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
    showToast({ variant: "alert", message: pairingErrorMessage(error as PairingModelValue) });
  }
}

function liveActions(context: UiComponentContext, dispatch: (action: FlowAction) => void) {
  return {
    dismiss() {
      dispatch({ type: "rejected" });
    },
    openCode(code: string, details?: OpenDetails) {
      openAndHint(context, dispatch, code, details);
    },
    resolve(approved: boolean) {
      dispatch({ type: approved ? "approved" : "rejected" });
    },
  };
}
function checkAndOpen(
  context: UiComponentContext,
  dispatch: (action: FlowAction) => void,
  code: string,
  isCurrent: () => boolean,
) {
  void lookupPairingHint(context, code).then((result) => {
    if (!isCurrent()) return;
    if (result.status !== "found") {
      const message = result.status === "missing" ? t("pairing-error-expired") : t("pairing-error-unavailable");
      dispatch({ type: "code-error", message });
      return;
    }
    const details = result.name ? { suggestedName: result.name } : undefined;
    dispatch(openAction(code, details));
  });
}

export function usePairingFlow(context: UiComponentContext, onChanged: () => void) {
  const [flow, dispatch] = useReducer(pairingReducer, INITIAL);
  const checkSeq = useRef(0);
  const open = () => {
    const trimmed = flow.code.trim();
    if (!trimmed) {
      dispatch({ type: "code-error", message: t("pairing-code-required") });
      return;
    }
    const seq = ++checkSeq.current;
    checkAndOpen(context, dispatch, trimmed, () => seq === checkSeq.current);
  };
  const setCode = (value: string) => {
    checkSeq.current += 1;
    fieldSetter(dispatch, "code")(value);
  };
  const approve = () => {
    const name = flow.name.trim();
    if (!name) dispatch({ type: "name-error", message: t("pairing-name-required") });
    else void runApprove(context, flow.code.trim(), name, dispatch, onChanged);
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
    ...liveActions(context, dispatch),
    approve,
    reject,
    close,
    setCode,
    setName: fieldSetter(dispatch, "name"),
  };
}

export type PairingFlow = ReturnType<typeof usePairingFlow>;
