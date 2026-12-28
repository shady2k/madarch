import type { PairingState } from "./pairing-model.ts";

export interface PairingFlowState {
  readonly phase: PairingState;
  readonly code: string;
  readonly codeError: string | undefined;
  readonly name: string;
  readonly nameError: string | undefined;
  readonly suggestedName: string;
  readonly expiresAt: string | undefined;
  readonly actions: readonly string[];
  readonly types: readonly string[];
  readonly busy: boolean;
}

export type FlowAction =
  | { readonly type: "code"; readonly value: string }
  | { readonly type: "name"; readonly value: string }
  | { readonly type: "code-error"; readonly message: string }
  | { readonly type: "name-error"; readonly message: string }
  | {
      readonly type: "open";
      readonly code: string;
      readonly suggestedName?: string;
      readonly expiresAt?: string;
      readonly actions?: readonly string[] | undefined;
      readonly types?: readonly string[] | undefined;
    }
  | { readonly type: "hint"; readonly code: string; readonly name: string }
  | { readonly type: "close" }
  | { readonly type: "busy"; readonly busy: boolean }
  | { readonly type: "approved" }
  | { readonly type: "failed" }
  | { readonly type: "rejected" };

export const INITIAL: PairingFlowState = {
  phase: "default",
  code: "",
  codeError: undefined,
  name: "",
  nameError: undefined,
  suggestedName: "",
  expiresAt: undefined,
  actions: [],
  types: [],
  busy: false,
};

const clearErrors = (state: PairingFlowState, patch: Partial<PairingFlowState>): PairingFlowState => ({
  ...state,
  codeError: undefined,
  nameError: undefined,
  ...patch,
});
type Action<T extends FlowAction["type"]> = Extract<FlowAction, { readonly type: T }>;
type Handlers = {
  readonly [T in FlowAction["type"]]: (state: PairingFlowState, action: Action<T>) => PairingFlowState;
};
const HANDLERS: Handlers = {
  code: (state, action) =>
    clearErrors(state, { code: action.value, ...(state.phase === "error" ? { phase: "default" } : {}) }),
  name: (state, action) => clearErrors(state, { name: action.value }),
  "code-error": (state, action) => ({ ...state, phase: "error", codeError: action.message }),
  "name-error": (state, action) => ({ ...state, nameError: action.message }),
  open: (state, action) => {
    const suggestedName = (action.suggestedName ?? "").trim();
    const name = suggestedName || (action.code === state.code ? state.name : "");
    return clearErrors(state, {
      phase: "confirm",
      code: action.code,
      name,
      suggestedName,
      expiresAt: action.expiresAt,
      actions: action.actions ?? [],
      types: action.types ?? [],
    });
  },
  hint: (state, action) =>
    state.phase === "confirm" && state.code === action.code && !state.name
      ? { ...state, name: action.name, suggestedName: action.name, nameError: undefined }
      : state,
  close: (state) => clearErrors(state, { phase: "default", busy: false }),
  busy: (state, action) => ({ ...state, busy: action.busy }),
  approved: (state) =>
    clearErrors(state, {
      phase: "approved",
      code: "",
      name: "",
      suggestedName: "",
      expiresAt: undefined,
      actions: [],
      types: [],
      busy: false,
    }),
  failed: (state) => ({ ...state, phase: "error", busy: false }),
  rejected: (state) =>
    clearErrors(state, {
      phase: "default",
      code: "",
      name: "",
      suggestedName: "",
      expiresAt: undefined,
      actions: [],
      types: [],
      busy: false,
    }),
};
export function pairingReducer(state: PairingFlowState, action: FlowAction): PairingFlowState {
  const handler = HANDLERS[action.type] as (state: PairingFlowState, action: FlowAction) => PairingFlowState;
  return handler(state, action);
}
