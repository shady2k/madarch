import type { UiComponentContext } from "@madarch/contract-ui";

export type PairingOperationKind = "approve" | "reject" | "list" | "revoke" | "hint";

const OPERATIONS: Readonly<Record<PairingOperationKind, readonly [string, string]>> = {
  approve: ["auth.pairing.approve", "pairing.approve"],
  reject: ["auth.pairing.reject", "pairing.reject"],
  list: ["auth.tokens.list", "pairing.clients"],
  revoke: ["auth.tokens.revoke", "pairing.revoke"],
  hint: ["auth.pairing.hint", "pairing.hint"],
};

type OperationSource = Pick<UiComponentContext, "operations">;
export function hasOperation(context: OperationSource, name: string): boolean {
  return context.operations.some((operation) => operation.name === name);
}

export function pairingOperation(context: OperationSource, kind: PairingOperationKind): string {
  const [authName, localName] = OPERATIONS[kind];
  return hasOperation(context, authName) ? authName : localName;
}

export function hasPairingClients(context: OperationSource): boolean {
  return hasOperation(context, "auth.tokens.list") || hasOperation(context, "pairing.clients");
}

export function hasPairingOperations(context: OperationSource): boolean {
  return Object.values(OPERATIONS).some((names) => names.some((name) => hasOperation(context, name)));
}
