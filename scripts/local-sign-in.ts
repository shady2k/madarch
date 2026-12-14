/** Read the sign-in line printed by the installed command without echoing the credential. */
export function localSignInUrl(stdout: string, origin: string): URL {
  const line = stdout.split('\n').find(part => part.trim().startsWith(origin + '/login#'));
  if (line === undefined) throw new Error('The local sign-in link did not name the expected listener.');
  return new URL(line.trim());
}
