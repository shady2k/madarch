/**
 * The agent's MCP reads reach graph data only (owner's rule, 2026-11-15: the agent reads only the graph). The general
 * GraphQL executor also serves the reader's page layer, which reads the product's page templates from disk and names
 * absolute files of this machine; a fill's agent asks through `graph_query`, and neither answer may reach it.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDraft } from '../src/product/draft.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { callAgentGraphTool } from '../src/graph/agent-reads.js';
import { createTestDatabaseOwner } from './test-database.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

test('the agent cannot read template bodies or this machine\'s paths through graph_query', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-reads-'));
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home: root, name: 'agent-reads', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const folder = draft.folder;
    // A template the product's own check refuses: the reader's page layer reports it with the file it read.
    writeFileSync(join(folder, 'templates', 'broken.yaml'), 'template: broken\nsections:\n  - id: x\n    component: no-such-component\n    query: |\n      id\n');
    const validation = validateProductManifests(folder);
    if (!validation.ok) throw new Error(validation.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
    if (validation.value === undefined) throw new Error(`${folder}:1: no manifest`);
    const manifest = validation.value.manifest;
    const contract = withManifestContract(graphContractOf(manifest));
    owner = await createTestDatabaseOwner({ graphContract: contract });
    await publishValidatedManifests(owner, validation.value);
    const source = { owner, manifest, contract, folder };

    const bootstrap = await callAgentGraphTool(source, 'graph_query', { query: '{ bootstrap { templates { name body } } }' });
    expect(bootstrap.isError).toBe(true);
    expect(JSON.stringify(bootstrap.answer)).not.toContain('sections:');
    const findings = await callAgentGraphTool(source, 'graph_query', { query: '{ templateFindings { file } }' });
    expect(findings.isError).toBe(true);
    expect(JSON.stringify(findings.answer)).not.toContain(folder);
    expect(JSON.stringify(findings.answer)).not.toMatch(/templates\/broken\.yaml/);
    // Graph data still answers: the repositories the graph holds.
    const graph = await callAgentGraphTool(source, 'graph_query', { query: '{ allCodeRepository(first: 1) { totalCount } }' });
    expect(graph.isError).toBe(false);
  } finally {
    if (owner !== undefined) await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('graph_schema answers a compact, paged index and paged details, never the full SDL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-schema-'));
  let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home: root, name: 'agent-schema', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const validation = validateProductManifests(draft.folder);
    if (!validation.ok || validation.value === undefined) throw new Error('the draft product did not validate');
    const manifest = validation.value.manifest;
    const contract = withManifestContract(graphContractOf(manifest));
    owner = await createTestDatabaseOwner({ graphContract: contract });
    await publishValidatedManifests(owner, validation.value);
    const source = { owner, manifest, contract, folder: draft.folder };

    /** Every item of one request, following the cursor it names: a page is never the whole answer. */
    const all = async (request: Record<string, unknown>): Promise<{ items: Record<string, unknown>[]; pages: number }> => {
      const items: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const answer = await callAgentGraphTool(source, 'graph_schema', { ...request, ...(cursor === undefined ? {} : { cursor }) });
        expect(answer.isError).toBe(false);
        const schema = (answer.answer as { schema: { items: Record<string, unknown>[]; next?: string; windowBytes: number } }).schema;
        expect(Buffer.byteLength(JSON.stringify(schema.items), 'utf8')).toBeLessThanOrEqual(schema.windowBytes + 4096);
        items.push(...schema.items);
        cursor = schema.next;
        pages += 1;
        expect(pages).toBeLessThan(100);
      } while (cursor !== undefined);
      return { items, pages };
    };

    const index = await callAgentGraphTool(source, 'graph_schema', {});
    expect(index.isError).toBe(false);
    const schema = (index.answer as { schema: Record<string, unknown> }).schema;
    // The answer is the index, not the SDL the incident could not finish reading.
    expect(typeof schema).toBe('object');
    expect(JSON.stringify(schema)).not.toContain('scalar BigInt');
    expect(Array.isArray(schema['instructions'])).toBe(true);
    const firstItems = schema['items'] as Record<string, unknown>[];
    const firstKinds = firstItems.filter((item) => item['t'] === 'kind').map((item) => String(item['name']));
    expect(firstKinds).toEqual([...firstKinds].sort());
    const file = firstItems.find((item) => item['t'] === 'kind' && item['name'] === 'code.file');
    expect(file).toMatchObject({ type: 'KindCodeFile', list: 'allCodeFile' });
    // The example is a real operation of the served schema: the executor answers it without one error.
    const example = schema['example'] as { query: string; variables: Record<string, unknown> };
    const run = await callAgentGraphTool(source, 'graph_query', { query: example.query, variables: example.variables });
    expect(run.isError).toBe(false);
    // Its node selection names each field once: `id kind` lead it and are not written again after.
    const selected = /node \{ ([^}]*) \}/u.exec(example.query)?.[1]?.split(/\s+/u) ?? [];
    expect(selected.length).toBeGreaterThan(1);
    expect(new Set(selected).size).toBe(selected.length);

    // The whole index, page after page: the same kinds, no repeat and nothing lost between pages.
    const indexItems = await all({});
    const kindNames = indexItems.items.filter((item) => item['t'] === 'kind').map((item) => String(item['name']));
    expect(kindNames).toEqual([...new Set(kindNames)]);
    expect(kindNames).toContain('code.file');
    expect(kindNames).toContain('code.repository');
    expect(indexItems.items.some((item) => item['t'] === 'root' && item['name'] === 'source')).toBe(true);
    expect(indexItems.items.some((item) => item['t'] === 'edge' && item['name'] === 'code.file-repository')).toBe(true);
    // Every type is the served schema's own: a return type, an argument and its obligation, never a JS object.
    const typeShaped = /^\[?[A-Z][A-Za-z0-9_]*!?\]?!?$/u;
    for (const item of [...firstItems, ...indexItems.items]) {
      if (typeof item['type'] === 'string') expect(item['type']).toMatch(typeShaped);
      for (const argument of (item['args'] as { name: string; type: string }[] | undefined) ?? []) {
        expect(argument.name.length).toBeGreaterThan(0);
        expect(argument.type).toMatch(typeShaped);
      }
    }
    const sourceRoot = indexItems.items.find((item) => item['t'] === 'root' && item['name'] === 'source');
    expect(sourceRoot).toMatchObject({ type: 'SourceText', args: expect.arrayContaining([{ name: 'repository', type: 'String!' }, { name: 'blob', type: 'String' }]) });
    expect(JSON.stringify([firstItems, indexItems.items])).not.toContain('[object Object]');

    // The instruction leads to a query the schema accepts: the caller fills `<list>` and the fields it wants.
    const instructions = schema['instructions'] as string[];
    const line = instructions.find((one) => one.startsWith('Read through graph_query: '))!;
    const braces = (text: string): string => {
      let depth = 0;
      for (const [index, character] of [...text].entries()) {
        if (character === '{') depth += 1;
        if (character === '}') depth -= 1;
        if (depth === 0) return text.slice(0, index + 1);
      }
      return text;
    };
    const taught = braces(line.slice(line.indexOf('{ '))).replaceAll('<list>', 'allCodeFile').replace('...fields', 'path');
    const followed = await callAgentGraphTool(source, 'graph_query', { query: taught });
    expect(followed.isError).toBe(false);
    expect(JSON.stringify(followed.answer)).toContain('totalCount');
    // The names the schema does not take are not taught: a connection has `edges`, and order is `orderBy`.
    const taughtText = instructions.join('\n');
    expect(taughtText).toContain('orderBy');
    expect(taughtText).not.toContain('nodes {');
    expect(taughtText).not.toMatch(/where, order\b/u);

    // Details of one kind: its header, then its fields and its key edges, paged by a cursor.
    const details = await all({ kinds: ['code.file'] });
    const fields = details.items.filter((item) => item['t'] === 'field' && item['kind'] === 'code.file').map((item) => String(item['name']));
    expect(fields).toContain('path');
    expect(fields).toContain('blob');
    expect(details.items.some((item) => item['t'] === 'kind' && item['name'] === 'code.file')).toBe(true);
    // A field's type is the schema's own too: a kind's scalar field answers with its declared type, never a JS object.
    for (const item of details.items) {
      if (typeof item['type'] === 'string') expect(item['type']).toMatch(typeShaped);
      expect(JSON.stringify(item)).not.toContain('[object Object]');
    }
    expect(details.items.find((item) => item['t'] === 'field' && item['name'] === 'path' && item['kind'] === 'code.file')).toMatchObject({ type: 'String' });

    // A cursor belongs to the request that named it: another request is refused rather than answered wrongly.
    const onePage = await callAgentGraphTool(source, 'graph_schema', { kinds: ['code.file'], limit: 1 });
    const next = (onePage.answer as { schema: { next?: string } }).schema.next;
    expect(typeof next).toBe('string');
    const foreign = await callAgentGraphTool(source, 'graph_schema', { kinds: ['code.repository'], cursor: next! });
    expect(foreign.isError).toBe(true);
    // A name the catalogue does not hold is refused with the names it does hold.
    const unknown = await callAgentGraphTool(source, 'graph_schema', { kinds: ['no.such'] });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.answer)).toContain('code.file');
  } finally {
    if (owner !== undefined) await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
