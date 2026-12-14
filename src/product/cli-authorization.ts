import { createInterface } from 'node:readline';
import { Command } from 'commander';
import { z } from 'zod';
import { cliAccessToken, cliDataToken, credentialHelp, loginCode } from '../operations/credentials.js';
import { withSpan } from '../obs/trace.js';
import { cliProfilePath, deleteCliProfile, readActiveCliServer, readCliCredentialFile, saveCliProfile } from './home.js';
import { daemonUrl } from './daemon.js';

export const API_URL_OPTION_HELP = 'Server URL (http://host:port) or product URL (http://host:port/products/<name>)';
export const PRODUCT_OPTION_HELP = 'Product name or folder (defaults to the current folder; with a server --api-url, names the product)';

const argument = z.string().trim().min(1);
const authOptions = z.strictObject({ apiUrl: argument.optional(), home: argument.optional(), tokenFile: argument.optional() });
type CredentialSource = 'MADARCH_TOKEN' | '--token-file' | 'saved profile';
type Credential = { token: string; source: CredentialSource };
const profileSchema = z.strictObject({ origin: z.string(), token: cliAccessToken });
const exchangeReply = z.strictObject({ token: cliAccessToken });

export class CredentialError extends Error {}

export function apiAddress(value: string): URL {
  const url = URL.parse(value);
  if (url === null || url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('The API URL must be an HTTP or HTTPS address without credentials, query or fragment.');
  }
  return url;
}

/**
 * The endpoint one CLI command talks to: an explicit `--api-url`, then `MADARCH_API_URL`, then a local daemon named by an
 * explicit `--home`, then the active server saved by sign-in, then the default local daemon.
 * A saved address that names the local daemon retains local product discovery.
 */
export async function resolveCliEndpoint(options: { apiUrl?: string; home?: string }): Promise<{ url: URL; local: boolean }> {
  const explicit = options.apiUrl ?? process.env.MADARCH_API_URL;
  if (explicit !== undefined) return { url: apiAddress(explicit), local: false };
  const daemon = daemonUrl({ home: options.home, preferPublic: true });
  const local = daemon === undefined ? undefined : apiAddress(daemon);
  if (options.home === undefined) {
    const active = await readActiveCliServer().catch(() => undefined);
    if (active !== undefined) {
      try {
        const url = apiAddress(active);
        return { url, local: url.origin === local?.origin };
      } catch { /* Ignore a malformed active record and fall through to the local daemon. */ }
    }
  } else if (local === undefined) {
    throw new Error(`No madarch daemon is running for --home ${JSON.stringify(options.home)}. Run madarch start for this products home.`);
  }
  if (local !== undefined) return { url: local, local: true };
  throw new Error('No madarch daemon is running for this products home. Run madarch start, or supply --api-url or sign in with madarch auth login.');
}

export async function resolveCliCredential(origin: string, tokenFile?: string): Promise<Credential> {
  const source: CredentialSource = process.env.MADARCH_TOKEN !== undefined ? 'MADARCH_TOKEN'
    : tokenFile !== undefined ? '--token-file' : 'saved profile';
  try {
    let token: string;
    if (source === 'MADARCH_TOKEN') token = process.env.MADARCH_TOKEN!;
    else if (source === '--token-file') token = (await readCliCredentialFile(tokenFile!)).trim();
    else {
      const profile = profileSchema.parse(JSON.parse(await readCliCredentialFile(cliProfilePath(origin))));
      if (profile.origin !== origin) throw new Error('Profile server mismatch.');
      token = profile.token;
    }
    if (!cliDataToken.safeParse(token).success) throw new Error('Invalid credential format.');
    return { token, source };
  } catch {
    throw new CredentialError(source === 'saved profile'
      ? 'Explicit sign-in is required for CLI access. The saved profile is missing or invalid. Sign in with madarch auth login.'
      : `The ${source} credential is unreadable or invalid.`);
  }
}

export async function verifyCliCredential(origin: string, credential: Credential): Promise<void> {
  const response = await withSpan('auth.verify-cli-credential', {}, () => fetch(new URL('/api/auth/status', origin), {
    headers: { authorization: `Bearer ${credential.token}` },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  })).catch(() => undefined);
  if (response?.status === 401) throw new CredentialError(`The server refused the ${credential.source} credential.`);
  if (response?.status !== 204) throw new Error(`The server could not verify the ${credential.source} credential.`);
}

export async function verifyPersonCliCredential(origin: string, tokenFile?: string): Promise<void> {
  const credential = await resolveCliCredential(origin, tokenFile);
  if (!cliAccessToken.safeParse(credential.token).success) {
    throw new CredentialError('Local operations require a personal CLI credential. Sign in with madarch auth login.');
  }
  await verifyCliCredential(origin, credential);
}

async function signInInput(origin: string): Promise<string> {
  if (!process.stdin.isTTY) return (await Bun.stdin.text()).trim();
  console.error(`Paste the one-time sign-in link for ${origin} (madarch login --no-open).`);
  const lines = createInterface({ input: process.stdin });
  try {
    for await (const line of lines) return line.trim();
    return '';
  } finally { lines.close(); }
}

export function configureAuthCommands(root: Command, accept: (exit: number) => void): void {
  root.description('Sign the CLI in to a madarch server').addHelpText('after', '\n' + credentialHelp)
    .action(() => root.outputHelp());
  for (const [verb, description] of [
    ['login', 'Exchange a one-time sign-in link from standard input'],
    ['logout', 'Remove the saved profile for this server'],
    ['status', 'Verify the effective credential and show its source'],
  ] as const) {
    const command = root.command(verb).description(description)
      .option('--api-url <url>', API_URL_OPTION_HELP)
      .option('--home <folder>', 'Products home for local daemon discovery');
    if (verb === 'status') command.option('--token-file <path>', 'Read the token from a file');
    command.action(async () => {
      try {
        const options = authOptions.safeParse(command.opts());
        if (!options.success) {
          const field = String(options.error.issues[0]?.path[0]);
          const flag = Array.from(field, letter => letter >= 'A' && letter <= 'Z' ? '-' + letter.toLowerCase() : letter).join('');
          throw new Error(`Invalid --${flag}.`);
        }
        const { url } = await resolveCliEndpoint({ apiUrl: options.data.apiUrl, home: options.data.home });
        const { origin } = url;
        if (verb === 'status') {
          const credential = await resolveCliCredential(origin, options.data.tokenFile);
          await verifyCliCredential(origin, credential);
          console.log(`Signed in to ${origin} using ${credential.source}.`);
        } else if (verb === 'logout') {
          await deleteCliProfile(origin);
          console.log(`Saved profile removed for ${origin}.`);
        } else {
          const link = URL.parse(await signInInput(origin));
          const code = loginCode.safeParse(new URLSearchParams(link?.hash.slice(1)).get('code'));
          if (link?.origin !== origin || link.pathname !== '/login' || !code.success) {
            throw new Error('Supply the one-time sign-in link for this server.');
          }
          const response = await withSpan('auth.exchange-cli-code', {}, () => fetch(new URL('/api/auth/cli/exchange', origin), {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
            headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.data }),
          })).catch(() => undefined);
          if (!response?.ok) throw new Error('The server could not exchange the sign-in link. Obtain a fresh link with madarch login.');
          const reply = exchangeReply.safeParse(await response.json().catch(() => undefined));
          if (!reply.success) throw new Error('The server returned an invalid sign-in response.');
          await saveCliProfile(origin, reply.data.token).catch(() => { throw new Error('The CLI could not write the saved profile.'); });
          console.log(`Signed in to ${origin}.\n${credentialHelp}`);
        }
        accept(0);
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'The auth command failed.');
        accept(1);
      }
    });
  }
}
