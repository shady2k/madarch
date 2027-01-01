import { randomUUID } from "node:crypto";
import type * as A from "../packages/contracts/auth/src/index.ts";
import { createService } from "../plugins/auth/local/src/service.ts";
import { routeGateway, type OAuthRoute } from "../plugins/interface/web/src/oauth-route.ts";

const PRINCIPAL = "11111111-1111-4111-8111-111111111111";
const future = () => new Date(Date.now() + 3_600_000).toISOString();
type GrantRow = A.AuthGrant & { readonly clientId: string; readonly resource: string; revoked: boolean };
type RefreshRow = GrantRow & { used: boolean };
const bounds = (row: RefreshRow, input: A.OAuthRotateStoreInput) =>
  !row.revoked && row.clientId === input.clientId && row.resource === input.resource;
const within = (req: readonly string[] | undefined, granted: readonly string[]) =>
  req === undefined || (req.length > 0 && req.every((value) => granted.includes(value)));
const unsupportedAuthStoreCall = () => Promise.reject(new Error("Unexpected OAuth fixture store call"));

export class MemoryStore implements A.AuthStore {
  private readonly loginCodes = new Set<string>();
  private readonly sessions = new Map<string, A.AuthGrant>();
  private readonly clients = new Map<string, A.OAuthClient>();
  private readonly codes = new Map<string, { input: A.OAuthCodeInput; used: boolean }>();
  private readonly access = new Map<string, GrantRow>();
  private readonly refresh = new Map<string, RefreshRow>();
  readonly issueToken = unsupportedAuthStoreCall;
  readonly listTokens = unsupportedAuthStoreCall;
  readonly revokeToken = unsupportedAuthStoreCall;
  readonly createPairing = unsupportedAuthStoreCall;
  readonly approvePairing = unsupportedAuthStoreCall;
  readonly rejectPairing = unsupportedAuthStoreCall;
  readonly claimPairing = unsupportedAuthStoreCall;
  private session(): A.AuthGrant {
    return {
      grantId: randomUUID(),
      principalId: PRINCIPAL,
      workspaceId: null,
      actions: ["read", "create"],
      types: ["task", "adr"],
      expiresAt: future(),
    };
  }
  private revokeAll(grantId: string): void {
    for (const row of [...this.access.values(), ...this.refresh.values()])
      if (row.grantId === grantId) row.revoked = true;
  }
  private pair(
    clientId: string,
    resource: string,
    source: Pick<A.AuthGrant, "grantId" | "principalId" | "workspaceId" | "actions" | "types">,
    input: Partial<A.OAuthRotateStoreInput>,
  ) {
    const next: GrantRow = {
      grantId: source.grantId,
      principalId: source.principalId,
      workspaceId: source.workspaceId,
      actions: input.actions ?? source.actions,
      types: input.types ?? source.types,
      expiresAt: future(),
      resource,
      clientId,
      revoked: false,
    };
    if (input.nextAccessHash) this.access.set(input.nextAccessHash, next);
    return next;
  }
  createLoginCode(h: string): Promise<void> {
    this.loginCodes.add(h);
    return Promise.resolve();
  }
  createSession(h: string): Promise<void> {
    this.sessions.set(h, this.session());
    return Promise.resolve();
  }
  consumeLoginCode(ch: string, sh: string): Promise<boolean> {
    if (!this.loginCodes.delete(ch)) return Promise.resolve(false);
    this.sessions.set(sh, this.session());
    return Promise.resolve(true);
  }
  revokeSession(h: string): Promise<void> {
    this.sessions.delete(h);
    return Promise.resolve();
  }
  findSession(h: string): Promise<A.AuthGrant | undefined> {
    return Promise.resolve(this.sessions.get(h));
  }
  findToken(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  registerOAuthClient(input: A.OAuthClientInput): Promise<A.OAuthClient> {
    const client = { id: randomUUID(), ...input, createdAt: new Date().toISOString() };
    this.clients.set(client.id, client);
    return Promise.resolve(client);
  }
  findOAuthClient(id: string): Promise<A.OAuthClient | undefined> {
    return Promise.resolve(this.clients.get(id));
  }
  createOAuthCode(codeHash: string, input: A.OAuthCodeInput): Promise<void> {
    if (!this.clients.get(input.clientId)?.redirectUris.includes(input.redirectUri))
      return Promise.reject(new Error("Invalid OAuth client"));
    this.codes.set(codeHash, { input, used: false });
    return Promise.resolve();
  }
  exchangeOAuthCode(input: A.OAuthExchangeStoreInput): Promise<A.OAuthIssuedGrant | undefined> {
    const row = this.codes.get(input.codeHash);
    if (!row || row.used || row.input.clientId !== input.clientId || row.input.redirectUri !== input.redirectUri)
      return Promise.resolve(undefined);
    if (row.input.resource !== input.resource || row.input.codeChallenge !== input.codeChallenge)
      return Promise.resolve(undefined);
    row.used = true;
    const base = this.pair(
      input.clientId,
      input.resource,
      { ...row.input, grantId: randomUUID() },
      { nextAccessHash: input.accessHash },
    );
    this.refresh.set(input.refreshHash, { ...base, used: false });
    return Promise.resolve({ grantId: base.grantId, expiresIn: 900, actions: base.actions, types: base.types });
  }
  rotateRefreshToken(input: A.OAuthRotateStoreInput): Promise<A.OAuthIssuedGrant | undefined> {
    const row = this.refresh.get(input.refreshHash);
    if (!row || !bounds(row, input)) return Promise.resolve(undefined);
    if (row.used) {
      this.revokeAll(row.grantId);
      return Promise.resolve(undefined);
    }
    if (!within(input.actions, row.actions) || !within(input.types, row.types)) return Promise.resolve(undefined);
    row.used = true;
    const next = this.pair(row.clientId, row.resource, row, input);
    this.refresh.set(input.nextRefreshHash, { ...next, used: false });
    return Promise.resolve({ grantId: next.grantId, expiresIn: 900, actions: next.actions, types: next.types });
  }
  findAccessToken(h: string): Promise<A.AuthGrant | undefined> {
    const row = this.access.get(h);
    return Promise.resolve(row && !row.revoked && Date.parse(row.expiresAt) > Date.now() ? row : undefined);
  }
  revokeOAuthToken(h: string, clientId: string): Promise<boolean> {
    const row = this.access.get(h) ?? this.refresh.get(h);
    if (!row || row.clientId !== clientId) return Promise.resolve(false);
    this.revokeAll(row.grantId);
    return Promise.resolve(true);
  }
}
export function createOAuthFixture(overrides: Partial<OAuthRoute> = {}) {
  const memory = new MemoryStore();
  const svc = createService(memory);
  const route: OAuthRoute = {
    auth: () => svc,
    scope: () => ({ workspaceId: "ws-1", revision: "1" }),
    types: () => ({ known: ["task", "adr"], aliases: {} }),
    resource: "https://m.example/mcp",
    origin: "https://m.example",
    ...overrides,
  };
  let server: ReturnType<typeof Bun.serve> | undefined;
  return {
    svc,
    store: memory,
    start() {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          const url = new URL(request.url);
          return routeGateway(request, url, route, undefined, {}, () => true).then(
            (response) => response ?? new Response("Not found", { status: 404 }),
          );
        },
      });
      return Promise.resolve(`http://127.0.0.1:${String(server.port)}`);
    },
    stop: () => server?.stop(true),
    loginCode: () => svc.createLoginCode(new AbortController().signal),
  };
}
