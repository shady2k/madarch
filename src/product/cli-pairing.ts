import { setTimeout as delay } from 'node:timers/promises';
import type { Command } from 'commander';
import { z } from 'zod';
import { withSpan } from '../obs/trace.js';
import { accessMetadata } from '../operations/access.js';
import { delegatedAccessToken, pairingWaitToken } from '../operations/credentials.js';
import { accessExpiry, pairingStart, productScope } from '../pairing.js';
import { apiAddress } from './cli-authorization.js';
import { daemonUrl } from './daemon.js';
import { saveActiveCliOrigin, saveCliProfile, writeCliCredentialFile } from './home.js';

const startReply = z.strictObject({ requestId: z.uuid(), waitToken: pairingWaitToken, expiresAt: accessExpiry });
const claimReply = z.strictObject({ status: z.literal('approved'), token: delegatedAccessToken, access: accessMetadata });
const pendingReply = z.strictObject({ status: z.literal('pending'), expiresAt: accessExpiry });

interface Options {
  apiUrl?: string;
  name: string;
  productScope?: string;
  actions?: string;
  kinds?: string;
  expiresAt?: string;
  tokenFile?: string;
  json?: boolean;
}

function splitList(value: string | undefined) {
  return value?.split(',').map(item => item.trim());
}

async function submit(origin: string, path: string, body: string, timeout: number, token?: string) {
  try {
    return await withSpan('auth.pairing.http', { 'http.route': path }, () => fetch(new URL(path, origin), {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: 'Bearer ' + token }),
      },
      body,
    }));
  } catch {
    throw new Error('The pairing server could not be reached before the request deadline.');
  }
}

async function pairClient(options: Options) {
  const address = options.apiUrl ?? process.env.MADARCH_API_URL ?? daemonUrl({ preferPublic: true });
  if (address === undefined) throw new Error('No madarch daemon is running for this products home. Supply --api-url or run madarch start.');
  const url = apiAddress(address);
  const { origin } = url;
  const scope = productScope.optional().safeParse(options.productScope);
  if (!scope.success) throw new Error('Invalid --product-scope. Choose current or all.');
  const [, area, segment] = url.pathname.split('/');
  const productSegment = area === 'products' && segment ? segment : undefined;
  const proposedProduct = scope.data === 'all' ? null
    : scope.data === 'current' ? (productSegment === undefined ? undefined : decodeURIComponent(productSegment)) : undefined;
  const proposal = pairingStart.safeParse({
    name: options.name, product: proposedProduct, actions: splitList(options.actions),
    kinds: splitList(options.kinds), expiresAt: options.expiresAt,
  });
  if (!proposal.success) {
    const field = String(proposal.error.issues[0]?.path[0]);
    throw new Error(`Invalid --${field === 'expiresAt' ? 'expires-at' : field}: ${proposal.error.issues[0]?.message}`);
  }
  if (proposal.data.expiresAt !== undefined && Date.parse(proposal.data.expiresAt) <= Date.now()) {
    throw new Error('--expires-at must be in the future.');
  }

  const body = JSON.stringify(proposal.data);
  if (Buffer.byteLength(body) > 2048) throw new Error('The pairing proposal exceeds 2048 bytes.');
  const started = await submit(origin, '/api/pairing/requests', body, 10_000);
  if (started.status !== 201) {
    throw new Error(started.status === 429 ? 'Too many pairing requests. Try again later.'
      : `The server refused to start pairing (HTTP ${started.status}).`);
  }
  const request = startReply.safeParse(await started.json().catch(() => undefined));
  if (!request.success) throw new Error('The server returned an invalid pairing request.');
  const deadline = Date.parse(request.data.expiresAt);
  console.error(`Approve this request in the wiki’s Access settings at ${origin}.`);

  while (Date.now() < deadline) {
    const claim = await submit(origin, '/api/pairing/claim', '{}', Math.min(10_000, Math.max(1, deadline - Date.now())), request.data.waitToken);
    if (claim.status === 202) {
      if (!pendingReply.safeParse(await claim.json().catch(() => undefined)).success) throw new Error('The server returned an invalid pending response.');
      await delay(Math.max(0, Math.min(1000, deadline - Date.now())));
      continue;
    }
    if (claim.status === 403) throw new Error('The person rejected this pairing request.');
    if (claim.status === 410) break;
    if (claim.status === 401) throw new Error('The server refused the pairing wait token.');
    if (claim.status !== 200) throw new Error(`The server failed to complete pairing (HTTP ${claim.status}).`);
    const issued = claimReply.safeParse(await claim.json().catch(() => undefined));
    if (!issued.success) throw new Error('The server returned an invalid pairing approval.');
    try {
      if (options.tokenFile === undefined) await saveCliProfile(origin, issued.data.token);
      else {
        await writeCliCredentialFile(options.tokenFile, issued.data.token);
        await saveActiveCliOrigin(origin);
      }
    } catch {
      throw new Error('Pairing was approved, but the CLI could not save the credential.');
    }
    console.log(options.json ? JSON.stringify({ origin, access: issued.data.access }) : `Connected to ${origin}. Credential saved.`);
    return;
  }
  throw new Error('The pairing request expired. Run madarch connect to try again.');
}

export function configureConnectCommand(root: Command, acceptExit: (exit: number) => void): void {
  root.description('Pair a client with a person’s approval in the wiki and save the delegated credential')
    .requiredOption('--name <label>', 'Proposed name for this client')
    .option('--api-url <url>', 'Server or product URL')
    .option('--product-scope <scope>', 'Propose the current product or all products')
    .option('--actions <list>', 'Propose comma-separated actions: read, create, update, delete')
    .option('--kinds <list>', 'Propose comma-separated catalogue kinds')
    .option('--expires-at <iso>', 'Propose a token expiry in ISO 8601 with an offset')
    .option('--token-file <path>', 'Save the credential here instead of in the CLI profile')
    .option('--json', 'Print connection metadata as JSON')
    .addHelpText('after', '\nExample: madarch connect --api-url https://wiki.example.org --name "Example client" --actions read')
    .action(async (options: Options) => {
      try { await pairClient(options); }
      catch (error) {
        console.error(error instanceof Error ? error.message : 'Pairing failed.');
        acceptExit(1);
      }
    });
}
