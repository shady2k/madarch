import { auth, authStore, type Auth, type Delegation } from "@madarch/contract-auth";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { actions, expiry, text, types } from "./credentials.ts";
import { approveSchema, emptySchema, issueSchema, rejectSchema, revokeSchema } from "./auth.operation-schemas.ts";
import { createService } from "./service.ts";
export const authOperations: ServiceToken<OperationProvider> = { name: "operations.provider.auth", version: "1.0.0" };
function stringField(input: unknown, key: string): string {
  const value: unknown =
    input !== null && typeof input === "object" && Object.hasOwn(input, key) ? Reflect.get(input, key) : null;
  if (!text(value)) throw new Error("Invalid auth operation input");
  return value;
}
function delegation(input: unknown): Omit<Delegation, "principalId" | "workspaceId"> {
  if (!input || typeof input !== "object") throw new Error("Invalid delegation");
  const { actions: a, types: t, expiresAt } = input as Record<string, unknown>;
  if (!actions(a) || !types(t)) throw new Error("Invalid delegation");
  const date = expiry(expiresAt);
  return { name: stringField(input, "name"), actions: a, types: t, ...(date ? { expiresAt: date } : {}) };
}
const committed = (value: unknown) => ({ outcome: "committed", value });
function op<T>(
  name: string,
  mode: "read" | "write",
  inputSchema: OperationSpec["inputSchema"],
  parse: (input: unknown) => T,
  handler: (input: T, context: Parameters<OperationSpec["handler"]>[1]) => Promise<unknown>,
): OperationSpec {
  return {
    name,
    mode,
    permission: "auth.manage",
    description: name,
    inputSchema,
    validate: (input) => {
      parse(input);
      return true;
    },
    handler: (input, ctx) => {
      if (ctx.runPrincipal) throw new Error("Auth management requires direct access");
      return handler(parse(input), ctx);
    },
  };
}
const bound = (input: ReturnType<typeof delegation>, ctx: Parameters<OperationSpec["handler"]>[1]) => ({
  ...input,
  principalId: ctx.principal.id,
  workspaceId: ctx.workspaceId,
});
function tokenOps(svc: Auth): OperationSpec[] {
  return [
    op("auth.tokens.issue", "write", issueSchema, delegation, async (input, ctx) =>
      committed(await svc.issueToken(bound(input, ctx), ctx.signal)),
    ),
    op(
      "auth.tokens.list",
      "read",
      emptySchema,
      () => null,
      (_, ctx) => svc.listTokens(ctx.workspaceId, ctx.signal),
    ),
    op(
      "auth.tokens.revoke",
      "write",
      revokeSchema,
      (i) => stringField(i, "id"),
      async (id, ctx) => committed(await svc.revokeToken(ctx.workspaceId, id, ctx.signal)),
    ),
  ];
}
function provider(svc: Auth): OperationProvider {
  return {
    owner: "auth-local",
    prefix: "auth",
    operations: [
      ...tokenOps(svc),
      op(
        "auth.pairing.approve",
        "write",
        approveSchema,
        (i) => ({ pairingSecret: stringField(i, "code"), input: delegation(i) }),
        async ({ pairingSecret, input }, ctx) =>
          committed(await svc.approvePairing(pairingSecret, bound(input, ctx), ctx.signal)),
      ),
      op(
        "auth.pairing.reject",
        "write",
        rejectSchema,
        (i) => ({ pairingSecret: stringField(i, "code") }),
        async ({ pairingSecret }, ctx) =>
          committed(await svc.rejectPairing(pairingSecret, ctx.principal.id, ctx.signal)),
      ),
    ],
  };
}
export function createLocalAuth(): Plugin {
  return {
    manifest: { id: "auth-local", requires: [authStore.name], provides: [auth.name, authOperations.name] },
    setup(ctx) {
      const store = ctx.get(authStore);
      if (!store) throw new Error("Auth store unavailable");
      const svc = createService(store);
      ctx.provide(auth, svc);
      ctx.provide(authOperations, provider(svc));
    },
  };
}
