import { randomUUID } from 'node:crypto';
import { startupEnabled, startupIdentifiers } from '../obs/startup-context.js';
import { startupOperation, startupBegin, withStartupContext } from '../obs/log.js';
/** Owner-only schema service. API and fill processes request preparation over an authenticated loopback channel. */
import { withSpan } from '../obs/trace.js';
import { join } from 'node:path';
import { resolve } from 'node:path';
import type { GraphContract } from '../graph/contract.js';

export interface PreparationRequest {
  readonly startup?: { readonly operation: string; readonly collection?: string; readonly keyId?: string };
  readonly store: string;
  readonly database?: string;
  readonly contract?: GraphContract;
  readonly installedPlugins?: readonly { readonly id: string; readonly version: string }[];
  readonly histories?: boolean;
  readonly reset?: boolean;
  readonly rename?: { readonly from: string; readonly to: string };
}
const ADDRESS = 'MADARCH_STORE_OWNER_URL';
const TOKEN = 'MADARCH_STORE_OWNER_TOKEN';

/** Ask the owning process; a role without its owner refuses instead of creating schemas itself. */
export async function requestStorePreparation(store: string, contract?: GraphContract, installedPlugins?: PreparationRequest['installedPlugins']): Promise<void> {
  await withSpan('store.prepare', { 'file.path': store }, async () => await request({ store, ...(contract === undefined ? {} : { contract }), ...(installedPlugins === undefined ? {} : { installedPlugins }) }));
}
export async function requestStoreReset(store: string, contract: GraphContract): Promise<void> {
  await withSpan('store.prepare', { 'file.path': store }, async () => await request({ store, contract, reset: true }));
}
export async function requestHistoryPreparation(store: string, database?: string): Promise<void> {
  await withSpan('store.prepare', { 'file.path': store }, async () => await request({ store, ...(database === undefined ? { histories: true } : { database }) }));
}
export async function requestHistoryRename(store: string, from: string, to: string): Promise<void> {
  await withSpan('store.prepare', { 'file.path': store }, async () => await request({ store, rename: { from, to } }));
}
async function request(body: PreparationRequest): Promise<void> {
  const url = process.env[ADDRESS];
  const token = process.env[TOKEN];
  if (url === undefined || token === undefined) throw new Error(`${resolve(body.store)}:1: the store needs its owning madarch process for schema preparation (src/product/store-preparation.ts)`);
  if (!startupEnabled()) { await sendRequest(body, url, token); return; }
  const operation = startupOperation() ?? randomUUID();
  await withStartupContext(operation, async () => {
    const terminal = startupBegin('schema.request', resolve(body.store, 'pgdata'));
    try {
      await sendRequest({ ...body, startup: { operation, ...startupIdentifiers() } }, url, token);
      terminal('ok');
    } catch (error) { terminal('error'); throw error; }
  });
}
async function sendRequest(body: PreparationRequest, url: string, token: string): Promise<void> {
  const response = await withSpan('net.fetch', { 'http.method': 'POST', 'http.url': url, 'http.bytes': Buffer.byteLength(JSON.stringify(body)) }, async (span) => {
    const answer = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    span.setAttribute('http.status', answer.status);
    return answer;
  });
  if (!response.ok) throw new Error(`${resolve(body.store)}:1: the store owner refused: ${await response.text()} (src/product/store-preparation.ts)`);
}

export async function withStorePreparationOwner<T>(work: () => Promise<T>): Promise<T> {
  const { withStorePreparationOwner: own } = await import('../adapters/store-preparation-owner.js');
  return await own(work);
}
