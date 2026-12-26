export interface PackagePolicy {
  readonly dir: string;
  readonly name: string;
  readonly entry?: string;
  readonly exports: Readonly<Record<string, string>> | undefined;
  readonly symbols: ReadonlySet<string>;
  readonly internal: ReadonlySet<string>;
  readonly typeOnlyInternal?: boolean;
  readonly external: Readonly<Record<string, string>>;
  readonly externalTypeOnly?: Readonly<Record<string, string>>;
  readonly externalFileOnly?: Readonly<Record<string, string>>;
}
export type Spec = readonly [string, string, string, string, Record<string, string>?, Partial<PackagePolicy>?];
export const authPluginSpecs = (api: string, storage: string, ops: string, types: { typeOnlyInternal: boolean }) =>
  [
    [
      "packages/contracts/auth",
      "@madarch/contract-auth",
      "AuthAction,AuthGrant,Delegation,Auth,AuthStore,auth,authStore,TokenRejectionReason,TokenRejection,TokenInspection,AccessTokenInspection,OAuthClientInput,OAuthClient,OAuthCodeInput,OAuthCodeExchange,OAuthRefreshInput,OAuthTokens,OAuthIssuedGrant,OAuthExchangeStoreInput,OAuthRotateStoreInput,pairingRequested,pairingResolved,tokensChanged,tokenRejected,requestRejected",
      api,
      {},
      types,
    ],
    [
      "plugins/auth/local",
      "@madarch/plugin-auth-local",
      "createLocalAuth,authOperations",
      `${api},${ops},packages/contracts/auth`,
      { "node:crypto": "builtin" },
    ],
    [
      "plugins/storage/auth",
      "@madarch/plugin-auth-storage",
      "createPostgresAuthStorage",
      `${api},${storage},packages/contracts/auth`,
    ],
  ] as const;
