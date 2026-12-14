/**
 * Whether this installation offers the one-click local sign-in (decision 0031: local identity is
 * the machine's own, there is no account to prove). The sign-in screen and its route read this
 * one predicate, and the shared-server stage turns it off when it brings the external provider —
 * until then every installation runs in the local mode the owner chose on 2026-12-14.
 */
export function localSignInEnabled(): boolean {
  return true;
}

export interface InstallationOwnerName {
  readonly label: string;
  readonly russianGenitive: string | null;
}
