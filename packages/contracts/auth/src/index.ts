import type { ServiceToken } from "@madarch/plugin-api";
type Audience = "browser" | "client";
export type AuthAction = "read" | "create" | "update" | "delete";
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
  }
>;
type Issued = Readonly<{ id: string; secret: string }>;
type Pairing = Readonly<{ code: string; claim: string; expiresAt: string }>;
type Token = Omit<Delegation, "expiresAt"> & {
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
};
export interface Auth {
  authenticate(credential: string, audience: Audience, signal: AbortSignal): Promise<AuthGrant | undefined>;
  createLoginCode(signal: AbortSignal): Promise<string>;
  openLocalSession(signal: AbortSignal): Promise<string>;
  login(code: string, signal: AbortSignal): Promise<string | undefined>;
  logout(session: string, signal: AbortSignal): Promise<void>;
  issueToken(input: Delegation, signal: AbortSignal): Promise<Issued>;
  listTokens(workspaceId: string, signal: AbortSignal): Promise<readonly Token[]>;
  revokeToken(workspaceId: string, id: string, signal: AbortSignal): Promise<boolean>;
  createPairing(signal: AbortSignal): Promise<Pairing>;
  approvePairing(code: string, input: Delegation, signal: AbortSignal): Promise<boolean>;
  rejectPairing(code: string, principalId: string, signal: AbortSignal): Promise<boolean>;
  claimPairing(claim: string, signal: AbortSignal): Promise<Issued | undefined>;
}
export const auth: ServiceToken<Auth> = { name: "auth", version: "1.0.0" };
export interface AuthStore {
  createLoginCode(hash: string, signal: AbortSignal): Promise<void>;
  createSession(hash: string, signal: AbortSignal): Promise<void>;
  consumeLoginCode(codeHash: string, sessionHash: string, signal: AbortSignal): Promise<boolean>;
  revokeSession(hash: string, signal: AbortSignal): Promise<void>;
  findSession(hash: string, signal: AbortSignal): Promise<AuthGrant | undefined>;
  findToken(hash: string, signal: AbortSignal): Promise<AuthGrant | undefined>;
  issueToken(hash: string, input: Delegation, signal: AbortSignal): Promise<string>;
  listTokens: Auth["listTokens"];
  revokeToken: Auth["revokeToken"];
  createPairing(codeHash: string, claimHash: string, signal: AbortSignal): Promise<string>;
  approvePairing(hash: string, input: Delegation, signal: AbortSignal): Promise<boolean>;
  rejectPairing(hash: string, principalId: string, signal: AbortSignal): Promise<boolean>;
  claimPairing(claimHash: string, tokenHash: string, signal: AbortSignal): Promise<string | undefined>;
}
export const authStore: ServiceToken<AuthStore> = { name: "auth.store", version: "1.0.0" };
