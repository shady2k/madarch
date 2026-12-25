import type { UiComponentContext } from "@madarch/contract-ui";

export type PairingOperationKind = "approve" | "reject" | "list" | "revoke";

const OPERATIONS: Readonly<Record<PairingOperationKind, readonly [string, string]>> = {
  approve: ["auth.pairing.approve", "pairing.approve"],
  reject: ["auth.pairing.reject", "pairing.reject"],
  list: ["auth.tokens.list", "pairing.clients"],
  revoke: ["auth.tokens.revoke", "pairing.revoke"],
};

export function hasOperation(context: UiComponentContext, name: string): boolean {
  return context.operations.some((operation) => operation.name === name);
}

export function pairingOperation(context: UiComponentContext, kind: PairingOperationKind): string {
  const [authName, localName] = OPERATIONS[kind];
  return hasOperation(context, authName) ? authName : localName;
}

export function hasPairingClients(context: UiComponentContext): boolean {
  return hasOperation(context, "auth.tokens.list") || hasOperation(context, "pairing.clients");
}

export function hasPairingOperations(context: UiComponentContext): boolean {
  return Object.values(OPERATIONS).some((names) => names.some((name) => hasOperation(context, name)));
}
