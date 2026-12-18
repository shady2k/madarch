import { describe, expect, test } from 'bun:test';
import { commandRequests, queryRequests } from '../src/server/knowledge-contract.js';
import { parseRequest } from '../src/graph/door-contract.js';
import { GraphRefusal } from '../src/graph/validation.js';

describe('HTTP command contracts', () => {
  test.each([
    ['save the answer', { question: 'q', text: 'answer', extra: true }, '/extra'],
    ['read the product settings', { language: 'en', pauseAfterTokens: -1 }, '/pauseAfterTokens'],
    ['choose the agent', { agent: null, install: 'yes' }, '/install'],
    ['start over', { preview: { store: [] } }, '/preview/agentPages'],
    ['propose the task of an answer', { question: 'q', choice: 'code', language: 'de' }, '/language'],
  ])('refuses %s', (command, body, path) => {
    try { parseRequest(commandRequests[command]!, body); throw new Error('accepted malformed input'); }
    catch (error) {
      expect(error).toBeInstanceOf(GraphRefusal);
      expect((error as GraphRefusal).toJSON()).toMatchObject({ code: 'SCHEMA_INVALID', path, retryable: false });
    }
  });
  test('refuses unknown read selectors', () => {
    expect(() => parseRequest(queryRequests['read the run']!, { run: 'r', field: 'missing' })).toThrow(GraphRefusal);
    expect(() => parseRequest(queryRequests['read the graph verdicts']!, { limit: '-2' })).toThrow(GraphRefusal);
  });
});


import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKnowledgePart } from '../src/server/knowledge.js';
import type { KnowledgeProduct } from '../src/knowledge/product.js';
import { readPluginsUnconfined } from '../src/knowledge/settings.js';
import { operationRequest } from './operation-request.js';

test('HTTP refuses malformed commands before any effect and unknown kind reads', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'door-http-'));
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFileSync(join(folder, 'madarch/catalog.yaml'), 'name: demo\n');
  let effects = 0;
  const product = {
    folder,
    setLanguage: async () => { effects++; return { ok: true }; },
    setPauseAfterTokens: async () => { effects++; return { ok: true }; },
    publishedKindDeclared: async (kind: string) => kind === 'published.kind',
    kindUsage: async () => { effects++; return {}; },
    startFill: async () => { effects++; throw new Error('Unexpected fill start'); },
  } as unknown as KnowledgeProduct;
  const part = createKnowledgePart({
    json: (status, value) => Response.json(value, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, product, () => []);
  for (const body of [{ language: 'en', extra: true }, { language: 'en', pauseAfterTokens: -1 }]) {
    const answer = await part.productSettings(new Request('http://localhost/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    expect(answer).not.toBeNull();
    const response = answer!.response;
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: 'SCHEMA_INVALID', retryable: false });
  }
  const { response: fill } = await operationRequest(part, new Request('http://localhost/api/fill-runs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ selected: ['demo.file'], pluginsOnly: 'true' }),
  }));
  expect(fill.status).toBe(400);
  expect((await fill.json()).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/pluginsOnly', retryable: false });
  const answer = await part.kindUsage(new Request('http://localhost/kind-usage?kind=missing.kind'));
  expect(answer!.response.status).toBe(400);
  expect((await answer!.response.json()).error).toMatchObject({ code: 'SCHEMA_INVALID', path: '/kind', actual: 'missing.kind' });
  expect(effects).toBe(0);
  const published = await part.kindUsage(new Request('http://localhost/kind-usage?kind=published.kind'));
  expect(published!.response.status).toBe(200);
  expect(effects).toBe(1);
});

test('the settings command saves the isolation answer the preparation page presses', async () => {
  const home = mkdtempSync(join(tmpdir(), 'door-settings-'));
  try {
    const env = { ...process.env, MADARCH_HOME: home };
    const product = { folder: join(home, 'product'), declaredRoles: async () => ['architect'] } as unknown as KnowledgeProduct;
    const part = createKnowledgePart({
      json: (status, value) => Response.json(value, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => [], env);
    const post = async (body: unknown) => await part.settings(new Request('http://localhost/api/settings', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    const isolation = await post({ pluginsUnconfined: true });
    expect(isolation.response.status).toBe(200);
    expect(await isolation.response.json()).toMatchObject({ pluginsUnconfined: true });
    expect(readPluginsUnconfined(env)).toBe(true);
    // The role answer stands beside it, and the closed envelope refuses another shape before anything is written.
    const role = await post({ role: 'architect' });
    expect(role.response.status).toBe(200);
    expect(await role.response.json()).toMatchObject({ role: 'architect' });
    for (const body of [{ pluginsUnconfined: 'yes' }, {}, { role: 'architect', pluginsUnconfined: true }]) {
      const refused = await post(body);
      expect(refused.response.status).toBe(400);
      expect((await refused.response.json()).error).toMatchObject({ code: 'SCHEMA_INVALID', retryable: false });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the settings route saves the bounds a preparation starts from, and refuses a take the engine cannot honour by field', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'door-bounds-'));
  try {
    mkdirSync(join(folder, 'madarch'), { recursive: true });
    writeFileSync(join(folder, 'madarch/catalog.yaml'), 'name: demo\n');
    const saved: Array<[string, number | null]> = [];
    let storeSaysNo = false;
    const answer = (value: number | null, name: string) => {
      if (storeSaysNo) return { ok: false as const, status: 400, message: `${name} is not one this store takes` };
      saved.push([name, value]);
      return { ok: true as const, value };
    };
    const product = {
      folder,
      setRunTokenCap: async (value: number | null) => answer(value, 'tokenCap'),
      setRunRetries: async (value: number | null) => answer(value, 'retries'),
      settingsView: async () => ({ language: 'ru', tokenCap: 300_000, retries: 2 }),
    } as unknown as KnowledgeProduct;
    const part = createKnowledgePart({
      json: (status, value) => Response.json(value, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const post = async (body: unknown) => await part.productSettings(new Request('http://localhost/api/product-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    // The form's two numbers are the product's remembered ones, and the answer is what the next preparation starts from.
    const named = await post({ tokenCap: 300_000 });
    expect(named!.response.status).toBe(200);
    expect(await named!.response.json()).toMatchObject({ tokenCap: 300_000, retries: 2 });
    const cleared = await post({ tokenCap: null, retries: 0 });
    expect(cleared!.response.status).toBe(200);
    // A bound the engine cannot take is refused before anything is written, and the refusal names its field.
    for (const body of [
      { tokenCap: 0 },
      { tokenCap: 1.5 },
      { tokenCap: 'many' },
      { retries: -1 },
      { retries: 2.5 },
      { retries: null, tokenCap: -1 },
    ]) {
      const refused = await post(body);
      expect(refused!.response.status, JSON.stringify(body)).toBe(400);
      expect((await refused!.response.json()).error, JSON.stringify(body)).toMatchObject({ code: 'SCHEMA_INVALID', retryable: false });
    }
    expect(saved).toEqual([['tokenCap', 300_000], ['tokenCap', null], ['retries', 0]]);
    // A bound the store itself turns down reaches the reader under the field that was asked, not as a bare failure.
    storeSaysNo = true;
    const turned = await post({ retries: 5 });
    expect(turned!.response.status).toBe(400);
    expect(await turned!.response.json()).toMatchObject({ error: { field: 'retries' } });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a disconnected Problems count is recorded as cancellation and genuine read errors stay visible', async () => {
  const controller = new AbortController();
  const reading = Promise.withResolvers<void>();
  const errors: string[] = [];
  const product = {
    folder: '/example',
    problemsSummary: async (signal: AbortSignal) => {
      reading.resolve();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  } as unknown as KnowledgeProduct;
  const part = createKnowledgePart({
    json: (status, value) => Response.json(value, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: line => errors.push(line),
  }, product, () => []);
  const url = 'http://localhost/api/problems?count=1';
  const answer = part.problems(new Request(url, { signal: controller.signal }));
  await reading.promise;
  controller.abort(new DOMException('', 'AbortError'));
  expect((await answer).response.status).toBe(499);
  expect(errors).toEqual([]);

  product.problemsSummary = async () => { throw new Error('/example/madarch/catalog.yaml:7: malformed fixture'); };
  expect((await part.problems(new Request(url))).response.status).toBe(500);
  expect(errors[0]).toContain('/example/madarch/catalog.yaml:7: malformed fixture');
});
