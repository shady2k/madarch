import type {
  AuthAction,
  AuthGrant,
  AuthStore,
  OAuthClient,
  OAuthExchangeStoreInput,
  OAuthIssuedGrant,
  OAuthRotateStoreInput,
} from "@madarch/contract-auth";
import type { Storage } from "@madarch/contract-storage";
import * as SQL from "./oauth-statements.ts";

type Row = Readonly<Record<string, unknown>>;
type Tx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
const date = (v: unknown) => (v as Date).toISOString();
const client = (r?: Row): OAuthClient | undefined =>
  r && {
    id: String(r.id),
    name: String(r.name),
    redirectUris: r.redirectUris as string[],
    createdAt: date(r.createdAt),
  };
const accessGrant = (r?: Row): AuthGrant | undefined =>
  r && {
    grantId: String(r.id),
    principalId: String(r.principal_id),
    workspaceId: String(r.workspace_id),
    actions: r.actions as readonly AuthAction[],
    types: r.types as readonly string[],
    expiresAt: date(r.expires_at),
    resource: String(r.resource),
  };
const subset = (req: readonly string[] | undefined, granted: readonly string[]): boolean =>
  req === undefined || (req.length > 0 && req.every((v) => granted.includes(v)));
const refreshMatches = (r: Row, i: OAuthRotateStoreInput): boolean =>
  r.revoked_at === null &&
  r.grant_revoked_at === null &&
  r.expired !== true &&
  String(r.client_id) === i.clientId &&
  String(r.resource) === i.resource;
function nextScope(r: Row, i: OAuthRotateStoreInput) {
  const [ga, gt] = [r.actions as readonly AuthAction[], r.types as readonly string[]];
  if (!subset(i.actions, ga) || !subset(i.types, gt)) return undefined;
  return { actions: i.actions ?? ga, types: i.types ?? gt, narrowed: Boolean(i.actions) || Boolean(i.types) };
}
async function revokeGrantChain(tx: Tx, grantId: string, familyId?: string): Promise<boolean> {
  if (familyId) await tx.query(SQL.REVOKE_REFRESH_FAMILY, [familyId]);
  await tx.query(SQL.REVOKE_GRANT_ACCESS, [grantId]);
  await tx.query(SQL.REVOKE_GRANT_REFRESH, [grantId]);
  return Boolean((await tx.query(SQL.REVOKE_GRANT, [grantId])).rows.length);
}
async function exchange(tx: Tx, i: OAuthExchangeStoreInput): Promise<OAuthIssuedGrant | undefined> {
  const code = (await tx.query(SQL.CONSUME_CODE, [i.codeHash, i.clientId, i.redirectUri, i.resource, i.codeChallenge]))
    .rows[0];
  if (!code) return undefined;
  const [actions, types] = [code.actions as readonly AuthAction[], code.types as readonly string[]];
  const g = (
    await tx.query(SQL.INSERT_GRANT, [
      code.client_id,
      code.principal_id,
      code.workspace_id,
      code.resource,
      actions,
      types,
    ])
  ).rows[0];
  const grantId = typeof g?.id === "string" ? g.id : "";
  if (!grantId) throw new Error("OAuth grant missing after exchange");
  await tx.query(SQL.INSERT_ACCESS, [i.accessHash, grantId]);
  await tx.query(SQL.INSERT_REFRESH, [i.refreshHash, grantId, null]);
  return { grantId, expiresIn: SQL.ACCESS_TTL_SECONDS, actions, types };
}
async function rotate(tx: Tx, i: OAuthRotateStoreInput): Promise<OAuthIssuedGrant | undefined> {
  const row = (await tx.query(SQL.LOCK_REFRESH, [i.refreshHash])).rows[0];
  if (!row) return undefined;
  const grantId = String(row.grant_id);
  if (row.used_at !== null) return (await revokeGrantChain(tx, grantId, String(row.family_id)), undefined);
  const scope = refreshMatches(row, i) ? nextScope(row, i) : undefined;
  if (!scope) return undefined;
  if (scope.narrowed) await tx.query(SQL.NARROW_GRANT, [grantId, scope.actions, scope.types]);
  await tx.query(SQL.MARK_REFRESH_USED, [row.id]);
  await tx.query(SQL.INSERT_ACCESS, [i.nextAccessHash, grantId]);
  await tx.query(SQL.INSERT_REFRESH, [i.nextRefreshHash, grantId, row.family_id]);
  return { grantId, expiresIn: SQL.ACCESS_TTL_SECONDS, actions: scope.actions, types: scope.types };
}
async function registerClient(tx: Tx, i: Parameters<AuthStore["registerOAuthClient"]>[0]): Promise<OAuthClient> {
  const created = client((await tx.query(SQL.REGISTER_CLIENT, [i.name, i.redirectUris])).rows[0]);
  if (!created) throw new Error("OAuth client missing after registration");
  return created;
}
async function createCode(tx: Tx, hash: string, i: Parameters<AuthStore["createOAuthCode"]>[1]): Promise<void> {
  const p = [
    hash,
    i.clientId,
    i.principalId,
    i.workspaceId,
    i.resource,
    i.actions,
    i.types,
    i.redirectUri,
    i.codeChallenge,
  ];
  if (!(await tx.query(SQL.CREATE_CODE, p)).rows.length) throw new Error("Invalid OAuth client or redirect URI");
}
export function createOAuthStore(db: Storage) {
  const run = async <T>(sig: AbortSignal, fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const result = await db.transaction(sig, fn);
    if (result.outcome !== "committed") throw new Error(`Auth transaction ${result.outcome}`);
    return result.value;
  };
  return {
    registerOAuthClient: (i: Parameters<AuthStore["registerOAuthClient"]>[0], s: AbortSignal) =>
      run(s, (tx) => registerClient(tx, i)),
    findOAuthClient: (id: string, s: AbortSignal) =>
      run(s, async (tx) => client((await tx.query(SQL.FIND_CLIENT, [id])).rows[0])),
    createOAuthCode: (hash: string, i: Parameters<AuthStore["createOAuthCode"]>[1], s: AbortSignal) =>
      run(s, (tx) => createCode(tx, hash, i)),
    exchangeOAuthCode: (i: OAuthExchangeStoreInput, s: AbortSignal) => run(s, (tx) => exchange(tx, i)),
    rotateRefreshToken: (i: OAuthRotateStoreInput, s: AbortSignal) => run(s, (tx) => rotate(tx, i)),
    findAccessToken: (hash: string, s: AbortSignal) =>
      run(s, async (tx) => accessGrant((await tx.query(SQL.FIND_ACCESS, [hash])).rows[0])),
    revokeOAuthToken: (hash: string, clientId: string, s: AbortSignal) =>
      run(s, async (tx) => {
        const row = (await tx.query(SQL.FIND_TOKEN_GRANT, [hash, clientId])).rows[0];
        return row ? revokeGrantChain(tx, String(row.id)) : false;
      }),
  };
}
