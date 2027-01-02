import { auth, authStore, pendingPairingOperation, type Auth, type Delegation } from "@madarch/contract-auth";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { actions, expiry, text, types } from "./credentials.ts";
import { approveSchema, emptySchema, issueSchema, rejectSchema, revokeSchema } from "./auth.operation-schemas.ts";
import { createService } from "./service.ts";
export const authOperations: ServiceToken<OperationProvider> = { name: "operations.provider.auth", version: "1.0.0" };
function stringField(input: object | null, key: "id" | "name" | "code"): string {
  if (input === null || !Object.hasOwn(input, key)) throw new Error("Invalid auth operation input");
  const value = readAuthField[key](input);
  if (!value) throw new Error("Invalid auth operation input");
  return value;
}
const readAuthField = {
  id: (input: object) => ("id" in input && text(input.id) ? input.id : undefined),
  name: (input: object) => ("name" in input && text(input.name) ? input.name : undefined),
  code: (input: object) => ("code" in input && text(input.code) ? input.code : undefined),
};
function delegation(input: object | null): Omit<Delegation, "principalId" | "workspaceId"> {
  if (!input) throw new Error("Invalid delegation");
  const a = "actions" in input ? input.actions : undefined;
  const t = "types" in input ? input.types : undefined;
  const expiresAt = "expiresAt" in input ? input.expiresAt : undefined;
  if (!actions(a) || !types(t)) throw new Error("Invalid delegation");
  const date = expiry(expiresAt);
  return { name: stringField(input, "name"), actions: a, types: t, ...(date ? { expiresAt: date } : {}) };
}
const committed = <T>(value: T) => ({ outcome: "committed", value });
const authInput = (input: unknown): input is object => input !== null && typeof input === "object";
function op<T, Out>(
  name: string,
  locales: NonNullable<OperationSpec["locales"]>,
  mode: "read" | "write",
  inputSchema: OperationSpec["inputSchema"],
  parse: (input: object | null) => T,
  handler: (input: T, context: Parameters<OperationSpec["handler"]>[1]) => Promise<Out>,
): OperationSpec {
  return {
    name,
    mode,
    permission: "auth.manage",
    description: name,
    locales,
    inputSchema,
    validate: (input) => {
      parse(authInput(input) ? input : null);
      return true;
    },
    handler: (input, ctx) => {
      if (ctx.runPrincipal) throw new Error("Auth management requires direct access");
      return handler(parse(authInput(input) ? input : null), ctx);
    },
  };
}
const bound = (input: ReturnType<typeof delegation>, ctx: Parameters<OperationSpec["handler"]>[1]) => ({
  ...input,
  principalId: ctx.principal.id,
  workspaceId: ctx.workspaceId,
});
const AUTH_LOCALES = {
  issue: { en: { title: "Issue access token" }, ru: { title: "Выпуск токена доступа" } },
  list: { en: { title: "List access tokens" }, ru: { title: "Список токенов доступа" } },
  revoke: { en: { title: "Revoke access token" }, ru: { title: "Отзыв токена доступа" } },
  approve: { en: { title: "Approve device pairing" }, ru: { title: "Подтверждение сопряжения" } },
  reject: { en: { title: "Reject device pairing" }, ru: { title: "Отклонение сопряжения" } },
  hint: { en: { title: "Pairing client name hint" }, ru: { title: "Подсказка имени клиента" } },
};
function tokenOps(svc: Auth): OperationSpec[] {
  return [
    op("auth.tokens.issue", AUTH_LOCALES.issue, "write", issueSchema, delegation, async (input, ctx) =>
      committed(await svc.issueToken(bound(input, ctx), ctx.signal)),
    ),
    op(
      "auth.tokens.list",
      AUTH_LOCALES.list,
      "read",
      emptySchema,
      () => null,
      (_, ctx) => svc.listTokens(ctx.workspaceId, ctx.signal),
    ),
    op(
      "auth.tokens.revoke",
      AUTH_LOCALES.revoke,
      "write",
      revokeSchema,
      (i) => stringField(i, "id"),
      async (id, ctx) => committed(await svc.revokeToken(ctx.workspaceId, id, ctx.signal)),
    ),
  ];
}
const pairOps = (svc: Auth): OperationSpec[] => [
  op(
    "auth.pairing.approve",
    AUTH_LOCALES.approve,
    "write",
    approveSchema,
    (i) => ({ pairingSecret: stringField(i, "code"), input: delegation(i) }),
    async ({ pairingSecret, input }, ctx) =>
      committed(await svc.approvePairing(pairingSecret, bound(input, ctx), ctx.signal)),
  ),
  op(
    "auth.pairing.reject",
    AUTH_LOCALES.reject,
    "write",
    rejectSchema,
    (i) => ({ pairingSecret: stringField(i, "code") }),
    async ({ pairingSecret }, ctx) =>
      committed(await svc.rejectPairing(pairingSecret, ctx.principal.id, ctx.signal, ctx.workspaceId)),
  ),
  op(
    "auth.pairing.hint",
    AUTH_LOCALES.hint,
    "read",
    rejectSchema,
    (i) => stringField(i, "code"),
    async (code, ctx) => {
      const name = await svc.pairingHint?.(code, ctx.signal);
      return { name: name ?? "", pending: name !== undefined };
    },
  ),
];
function provider(svc: Auth): OperationProvider {
  return {
    owner: "auth-local",
    prefix: "auth",
    operations: [
      ...tokenOps(svc),
      ...pairOps(svc),
      op(
        pendingPairingOperation,
        { en: { title: "Read pending pairing" }, ru: { title: "Ожидающий запрос подключения" } },
        "read",
        emptySchema,
        () => null,
        async (_, ctx) => (await svc.pendingPairing?.(ctx.workspaceId, ctx.signal)) ?? null,
      ),
    ],
  };
}
export function createLocalAuth(): Plugin {
  return {
    manifest: { version: "0.1.0", id: "auth-local", requires: [authStore], provides: [auth, authOperations] },
    setup(ctx) {
      const store = ctx.get(authStore);
      if (!store) throw new Error("Auth store unavailable");
      const svc = createService(store);
      ctx.provide(auth, svc);
      ctx.provide(authOperations, provider(svc));
    },
  };
}
