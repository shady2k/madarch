import { operationRequest } from './operation-request.js';
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { createHandler } from '../src/server/http.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import type { KnowledgeProduct } from '../src/knowledge/product.js';
import { graphSchema, graphSearch, graphShow, graphText } from '../src/operations/graph.js';
import { manifestPublicationReady, manifestPublicationState, setManifestPublicationState } from '../src/product/manifest-publication-state.js';

function fixture(folder: string) {
  let reads = 0;
  const product = new Proxy({ folder }, {
    get(target, key) {
      if (key === 'folder') return target.folder;
      if (key === 'status') return async () => ({ manifest: 'not-filled', fill: { state: 'idle' }, publication: manifestPublicationState(folder)?.status === 'failed' ? 'failed' : 'pending' });
      if (key === 'startFill') return async () => ({ started: true, runId: 'fixture', fill: { state: 'running' } });
      return () => { reads++; throw new Error('a pending reader must not open the graph or prepare schemas'); };
    },
  }) as unknown as KnowledgeProduct;
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, body) => ({ response: Response.json(body, { status }) }),
    errorLog: () => {},
  }, product, () => []);
  return { part, reads: () => reads };
}

describe('startup manifest publication', () => {
  test('unmanaged products keep their normal reader path; folder names are normalized', () => {
    const folder = '/tmp/publication-unmanaged';
    expect(manifestPublicationState(folder)).toBeUndefined();
    expect(manifestPublicationReady(folder)).toBe(true);
    setManifestPublicationState(`${folder}/../publication-normalized`, { status: 'pending' });
    expect(manifestPublicationReady(resolve(folder, '../publication-normalized'))).toBe(false);
  });

  test('all graph-dependent routes refuse pending reads without touching the product', async () => {
    const folder = '/tmp/publication-pending';
    setManifestPublicationState(folder, { status: 'pending' });
    const { part, reads } = fixture(folder);
    const { operations, ...legacyHandlers } = part;
    expect(operations).toBeDefined();
    for (const [name, handle] of Object.entries(legacyHandlers)) {
      if (['identity', 'products', 'status', 'fill', 'fillSelected', 'graphqlSchema', 'graphql'].includes(name)) continue;
      const handled = await handle(new Request('http://localhost/api/catalog'));
      expect(handled.response.status).toBe(503);
      expect(handled.response.headers.get('retry-after')).toBe('1');
      expect(await handled.response.json()).toEqual({ publication: 'pending', message: expect.stringContaining('catalogue is being published') });
    }
    expect(reads()).toBe(0);
  });

  test('mounted graph operations refuse unpublished reads without touching the product', async () => {
    const folder = '/tmp/publication-pending-operations';
    const { part, reads } = fixture(folder);
    const handler = createHandler({
      wiki: {
        app: () => undefined,
        events: () => { throw new Error('graph requests must not open the event stream'); },
      },
      knowledge: part,
      log: () => {},
      errorLog: () => {},
    });
    const target = { uid: '155f9750-6f70-440f-97c3-950256355101' };
    const requests = [
      [graphSchema, '', undefined],
      [graphSearch, '?query=orchid', undefined],
      [graphShow, '', { targets: [target] }],
      [graphText, '', { target }],
    ] as const;

    for (const state of [{ status: 'pending' }, { status: 'failed', message: 'schema publication failed' }] as const) {
      const pending = state.status === 'pending';
      setManifestPublicationState(folder, state);
      for (const [operation, query, body] of requests) {
        const request = new Request(`http://localhost${operation.path!}${query}`, {
          method: operation.method!,
          ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
        });
        const response = await handler(request);
        expect(response.status, operation.id).toBe(503);
        expect(response.headers.get('retry-after'), operation.id).toBe(pending ? '1' : null);
        expect(response.headers.get('cache-control'), operation.id).toBe('no-store');
        expect(operation.error.parse(await response.json()).error, operation.id).toMatchObject({
          code: 'CATALOGUE_UNAVAILABLE',
          retryable: pending,
          message: expect.stringContaining(pending ? 'catalogue is being published' : state.message),
        });
      }
    }
    for (const path of ['/api/operations', '/api/operations/graph.search', '/api/openapi.json']) {
      expect((await handler(new Request(`http://localhost${path}`))).status, path).toBe(200);
    }
    expect(reads()).toBe(0);
  });

  test('status is healthy and Fill is accepted during publication; failed publication rejects Fill', async () => {
    const folder = '/tmp/publication-status-fill';
    const { part, reads } = fixture(folder);
    setManifestPublicationState(folder, { status: 'pending' });
    const status = await part.status(new Request('http://localhost/api/status'));
    expect(status.response.status).toBe(200);
    expect(await status.response.json()).toEqual({ manifest: 'not-filled', fill: { state: 'idle' }, publication: 'pending' });
    const fill = await operationRequest(part, new Request('http://localhost/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(fill.response.status).toBe(202);
    expect(reads()).toBe(0);
    setManifestPublicationState(folder, { status: 'failed', message: 'schema publication failed' });
    const failed = await operationRequest(part, new Request('http://localhost/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(failed.response.status).toBe(503);
    expect(await failed.response.json()).toMatchObject({ error: { code: 'CATALOGUE_UNAVAILABLE', message: expect.stringContaining('schema publication failed') } });
    expect((await part.status(new Request('http://localhost/api/status'))).response.status).toBe(200);
  });

  test('failure is explicit; successful publication releases the reader', async () => {
    const folder = '/tmp/publication-failed';
    const { part, reads } = fixture(folder);
    setManifestPublicationState(folder, { status: 'failed', message: 'database unavailable' });
    const failure = await part.run(new Request('http://localhost/api/run'));
    expect(failure.response.status).toBe(503);
    expect(failure.response.headers.get('retry-after')).toBeNull();
    expect(await failure.response.json()).toEqual({ publication: 'failed', message: expect.stringContaining('database unavailable') });
    expect(reads()).toBe(0);
    setManifestPublicationState(folder, { status: 'published' });
    expect(manifestPublicationReady(folder)).toBe(true);
    await part.run(new Request('http://localhost/api/run'));
    expect(reads()).toBe(1);
  });
});
