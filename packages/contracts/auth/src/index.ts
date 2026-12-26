export { pairingRequested, pairingResolved, tokensChanged, tokenRejected, requestRejected } from "./pairing-events.ts";
import type { ServiceToken } from "@madarch/plugin-api";
type Audience = "browser" | "client";
export type AuthAction = "read" | "create" | "update" | "delete";
export type TokenRejectionReason = "revoked" | "expired";
export type TokenRejection = Readonly<{
  reason: TokenRejectionReason;
  workspaceId: string;
  clientId: string;
  clientName: string;
  channel: "cli" | "mcp";
  expiresAt?: string;
}>;
export type TokenInspection = Readonly<{
  id: string;
  workspaceId: string;
  name: string;
  adapter?: "cli" | "mcp" | "oauth";
  revokedAt: string | null;
  expiresAt: string;
}>;
export type AccessTokenInspection = Readonly<{
  grantId: string;
  workspaceId: string;
  clientId: string;
  clientName: string;
  revoked: boolean;
  expiresAt: string;
}>;
export type Delegation = Readonly<{
  principalId: string;
  workspaceId: string;
  name: string;
  actions: readonly AuthAction[];
  types: readonly string[];
  expiresAt?: string;
}>;
export type AuthGrant = Readonly<
  Pick<Delegation, "principalId" | "actions" | "types"> & {
    grantId: string;
    workspaceId: string | null;
    expiresAt: string;
    name?: string;
    resource?: string;
    agentId?: string;
    adapter?: "cli" | "mcp";
  }
>;
type Issued = Readonly<{ id: string; secret: string }>;
export type PendingPairing = Readonly<{
  code: string;
  adapter: "cli" | "mcp";
  expiresAt: string;
  name?: string;
  actions?: readonly AuthAction[];
  types?: readonly string[];
}>;
export const pendingPairingOperation = "auth.pairing.pending";
export type AgentPairing = Readonly<{
  adapter: "cli" | "mcp";
  previous?: string;
  name?: string;
  workspaceId?: string;
  actions?: readonly AuthAction[];
  types?: readonly string[];
}>;
type Pairing = Readonly<{ code: string; claim: string; expiresAt: string }>;
type Token = Omit<Delegation, "expiresAt"> & {
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
  readonly adapter?: "cli" | "mcp" | "oauth";
  readonly agentId?: string;
};
export type OAuthClientInput = Readonly<{ name: string; redirectUris: readonly string[] }>;
export type OAuthClient = OAuthClientInput & Readonly<{ id: string; createdAt: string }>;
export type OAuthCodeInput = Readonly<
  Pick<Delegation, "principalId" | "workspaceId" | "actions" | "types"> & {
    clientId: string;
    resource: string;
    redirectUri: string;
    codeChallenge: string;
  }
>;
type OAuthClientRef = Readonly<{ clientId: string; resource: string }>;
export type OAuthCodeExchange = OAuthClientRef & Readonly<{ code: string; redirectUri: string; codeVerifier: string }>;
export type OAuthRefreshInput = OAuthClientRef &
  Readonly<{ refreshToken: string; actions?: readonly AuthAction[]; types?: readonly string[] }>;
export type OAuthIssuedGrant = Readonly<{
  grantId: string;
  expiresIn: number;
  actions: readonly AuthAction[];
  types: readonly string[];
}>;
export type OAuthTokens = OAuthIssuedGrant & Readonly<{ accessToken: string; refreshToken: string }>;
export type OAuthExchangeStoreInput = OAuthClientRef &
  Readonly<{ codeHash: string; redirectUri: string; codeChallenge: string; accessHash: string; refreshHash: string }>;
export type OAuthRotateStoreInput = OAuthClientRef &
  Readonly<{
    refreshHash: string;
    actions?: readonly AuthAction[];
    types?: readonly string[];
    nextAccessHash: string;
    nextRefreshHash: string;
  }>;
export interface Auth {
  authenticate(credential: string, audience: Audience, signal: AbortSignal): Promise<AuthGrant | undefined>;
  /** Optional explanation for a credential that authenticated but is no longer live. */
  inspectRejected?(credential: string, audience: Audience, signal: AbortSignal): Promise<TokenRejection | undefined>;
  createLoginCode(signal: AbortSignal): Promise<string>;
  openLocalSession(signal: AbortSignal): Promise<string>;
  login(code: string, signal: AbortSignal): Promise<string | undefined>;
  logout(session: string, signal: AbortSignal): Promise<void>;
  issueToken(input: Delegation, signal: AbortSignal): Promise<Issued>;
  listTokens(workspaceId: string, signal: AbortSignal): Promise<readonly Token[]>;
  revokeToken(workspaceId: string, id: string, signal: AbortSignal): Promise<boolean>;
  createPairing(signal: AbortSignal, agent?: AgentPairing): Promise<Pairing>;
  pairingHint?(code: string, signal: AbortSignal): Promise<string | undefined>;
  approvePairing(code: string, input: Delegation, signal: AbortSignal): Promise<boolean>;
  rejectPairing(code: string, principalId: string, signal: AbortSignal, workspaceId?: string): Promise<boolean>;
  pendingPairing?(workspaceId: string, signal: AbortSignal): Promise<PendingPairing | undefined>;
  pairingDecision?(claim: string, workspaceId: string, signal: AbortSignal): Promise<string | undefined>;
  claimPairing(claim: string, signal: AbortSignal, workspaceId?: string): Promise<Issued | undefined>;
  registerOAuthClient(input: OAuthClientInput, signal: AbortSignal): Promise<OAuthClient>;
  getOAuthClient(clientId: string, signal: AbortSignal): Promise<OAuthClient | undefined>;
  issueOAuthCode(input: OAuthCodeInput, signal: AbortSignal): Promise<string>;
  exchangeOAuthCode(input: OAuthCodeExchange, signal: AbortSignal): Promise<OAuthTokens | undefined>;
  rotateOAuthToken(input: OAuthRefreshInput, signal: AbortSignal): Promise<OAuthTokens | undefined>;
  revokeOAuthToken(token: string, clientId: string, signal: AbortSignal): Promise<boolean>;
}
export const auth: ServiceToken<Auth> = {
  name: "auth",
  version: "1.0.0",
  contract: { controls: { authenticate: { 2: "signal" } } },
};
export interface AuthStore {
  inspectToken?(hash: string, signal: AbortSignal): Promise<TokenInspection | undefined>;
  inspectAccessToken?(hash: string, signal: AbortSignal): Promise<AccessTokenInspection | undefined>;
  createLoginCode(hash: string, signal: AbortSignal): Promise<void>;
  createSession(hash: string, signal: AbortSignal): Promise<void>;
  consumeLoginCode(codeHash: string, sessionHash: string, signal: AbortSignal): Promise<boolean>;
  revokeSession(hash: string, signal: AbortSignal): Promise<void>;
  findSession(hash: string, signal: AbortSignal): Promise<AuthGrant | undefined>;
  findToken(hash: string, signal: AbortSignal): Promise<AuthGrant | undefined>;
  issueToken(hash: string, input: Delegation, signal: AbortSignal): Promise<string>;
  listTokens: Auth["listTokens"];
  revokeToken: Auth["revokeToken"];
  createPairing(
    codeHash: string,
    claimHash: string,
    signal: AbortSignal,
    agent?: AgentPairing,
    requestCode?: string,
  ): Promise<string>;
  pairingName?(codeHash: string, signal: AbortSignal): Promise<string | undefined>;
  approvePairing(hash: string, input: Delegation, signal: AbortSignal, requestCode?: string): Promise<boolean>;
  rejectPairing(
    hash: string,
    principalId: string,
    signal: AbortSignal,
    workspaceId?: string,
    requestCode?: string,
  ): Promise<boolean>;
  pendingPairing?(workspaceId: string, signal: AbortSignal): Promise<PendingPairing | undefined>;
  pairingDecision?(claimHash: string, workspaceId: string, signal: AbortSignal): Promise<string | undefined>;
  claimPairing(
    claimHash: string,
    tokenHash: string,
    signal: AbortSignal,
    workspaceId?: string,
  ): Promise<string | undefined>;
  registerOAuthClient(input: OAuthClientInput, signal: AbortSignal): Promise<OAuthClient>;
  findOAuthClient(clientId: string, signal: AbortSignal): Promise<OAuthClient | undefined>;
  createOAuthCode(codeHash: string, input: OAuthCodeInput, signal: AbortSignal): Promise<void>;
  exchangeOAuthCode(input: OAuthExchangeStoreInput, signal: AbortSignal): Promise<OAuthIssuedGrant | undefined>;
  rotateRefreshToken(input: OAuthRotateStoreInput, signal: AbortSignal): Promise<OAuthIssuedGrant | undefined>;
  findAccessToken(hash: string, signal: AbortSignal): Promise<AuthGrant | undefined>;
  revokeOAuthToken(hash: string, clientId: string, signal: AbortSignal): Promise<boolean>;
}
export const authStore: ServiceToken<AuthStore> = {
  name: "auth.store",
  version: "1.0.0",
  contract: {
    controls: { findSession: { 1: "signal" }, findToken: { 1: "signal" }, findAccessToken: { 1: "signal" } },
  },
};
