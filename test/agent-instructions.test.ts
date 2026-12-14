import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { withInstructionFileLock } from '../src/adapters/postgres-cluster.js';
import { sha256Hex } from '../src/graph/digest.js';
import { constitutionBindings } from '../src/graph/constitution-bindings.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { callProductTool } from './product-command-fixture.js';
import { watchAgentInstructions } from '../src/product/agent-instructions.js';
import { daemonFills } from '../src/product/daemon-fills.js';
import { createDraft } from '../src/product/draft.js';
import { updateAgentInstructionFile } from '../src/product/lifecycle.js';
import { readProduct } from '../src/product/manifest.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';

import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

test('committed rule edits, retirement and link removal update the product instructions in precedence order', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-instructions-'));
  const name = 'example';
  const title = { en: 'Example', ru: 'Пример' };
  const env = gitEnv(SAMPLE_IDENTITY);
  const draft = createDraft({ home, name, gitEnv: env, template: 'example', templates: [{
    id: 'example', title, description: title, kinds: ['product', 'constitution', 'principle', 'practice', 'code-convention'],
  }] });
  if (draft.outcome !== 'created') throw new Error(draft.message);
  const { folder } = draft;
  const agents = join(folder, 'AGENTS.md');
  const claude = join(folder, 'CLAUDE.md');
  const examples = 'Example imports:\n\n```md\n@AGENTS.md\n```\n\n    @AGENTS.md\n';
  writeFileSync(claude, examples);
  const definition = join(folder, 'madarch/kinds/strategy/product/product.yaml');
  const productKind = parse(readFileSync(definition, 'utf8'));
  productKind.key = ['slug'];
  productKind.fields.push({ name: 'slug', type: 'text', binding: { agent: 'The stable product identity.' } });
  writeFileSync(definition, stringify(productKind));
  const identity = readProduct(folder);
  if (!identity.ok) throw new Error(identity.message);
  const localInstructions = '\n## Local instructions\n\nAsk a maintainer about the test fixture.\n';
  appendFileSync(agents, localInstructions);
  const original = readFileSync(agents, 'utf8');
  const checked = validateProductManifests(folder);
  if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
  const contract = writeContractOf(checked.value.manifest);
  const storeRoot = knowledgeRootOf(home);
  const store = storeDatabasePath(productStoreFolder(folder, storeRoot));
  const owner = await createTestDatabaseOwner({ store, graphContract: contract });
  const errors: string[] = [];
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot, env, errorLog: line => errors.push(line) });
  try {
    await publishValidatedManifests(owner, checked.value, contract);
    setManifestPublicationState(folder, { status: 'published' });
    const productRef = { kind: 'product', key: { slug: identity.product.id } };
    const constitution = { kind: 'constitution', key: {}, keyEdges: { 'constitution-product': productRef } };
    const principle = { kind: 'principle', key: { name: 'A principle' } };
    const practice = { kind: 'practice', key: { name: 'Z practice' } };
    const convention = { kind: 'code-convention', key: { name: 'B convention' } };
    const unrelated = { kind: 'practice', key: { name: 'Unlinked practice' } };
    const content = 'Evidence for the fixture rules.';
    const snapshot = { kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(content)) } };
    const initialSource = { producer: 'fixture', producerVersion: '1' };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { removals: [], vertices: [
        { ...snapshot, ...initialSource, values: { content } },
        { ...productRef, ...initialSource, values: { name } },
        { ...constitution, ...initialSource, values: { body: 'Keep the example small.', precedence: ['Z practice', 'B convention', 'A principle'] } },
        { ...principle, ...initialSource, values: { statement: 'Keep principle text.' } },
        { ...convention, ...initialSource, values: { rule: 'Keep convention text.', paths: ['src/**'] } },
        { ...unrelated, ...initialSource, values: { rule: 'Do not publish this text.' } },
      ], edges: [{ kind: 'linksTo', discriminator: 'rule', from: constitution, to: principle, ...initialSource }] });
    });
    const binding = await product.provisionAgentBinding('constitution-test');
    const evidence = [{ target: snapshot }];
    async function write(tool: string, operationId: string, input: Record<string, unknown>): Promise<void> {
      const result = await callProductTool(product, { producer: 'fixture', version: '1', operationId }, tool, { ...input, evidence }, binding);
      expect(result.isError, JSON.stringify(result.answer)).toBe(false);
    }
    await write('put_entity', 'add-practice', { ...practice, values: { rule: 'First practice text.', status: 'active' } });
    const practiceLink = { kind: 'linksTo', discriminator: 'rule', from: constitution, to: practice };
    const conventionLink = { ...practiceLink, to: convention };
    await write('put_edge', 'link-practice', practiceLink);
    await write('put_edge', 'link-convention', conventionLink);
    const text = () => readFileSync(agents, 'utf8');
    expect(text()).toContain('Generated from the product graph.');
    expect(text()).toMatch(/\/products\/example\/e\/constitution\/[0-9a-f-]{36}/);
    expect(text()).toContain('Keep the example small.');
    expect(text()).toMatch(/First practice text\.[\s\S]*Keep convention text\.[\s\S]*Keep principle text\./);
    expect(text()).toContain('Applies to src/**.');
    expect(text()).not.toContain('Do not publish this text.');
    expect(text()).toMatch(/<!-- product:maintained -->[\s\S]*First practice text\.[\s\S]*<!-- \/product:maintained -->/);
    expect(text()).toEndWith(localInstructions);
    expect(readFileSync(claude, 'utf8')).toBe(examples + '\n@AGENTS.md\n');

    await write('put_entity', 'edit-practice', { ...practice, values: { rule: 'Edited practice text.' } });
    expect(text()).toMatch(/Edited practice text\.[\s\S]*Keep convention text\.[\s\S]*Keep principle text\./);
    expect(text()).not.toContain('First practice text.');
    await write('put_entity', 'retire-practice', { ...practice, values: { status: 'retired' } });
    expect(text()).not.toContain('Z practice');
    expect(text()).not.toContain('Edited practice text.');
    expect(text()).toMatch(/Keep convention text\.[\s\S]*Keep principle text\./);

    await write('retract', 'unlink-convention', { edge: conventionLink });
    expect(text()).not.toContain('Keep convention text.');
    expect(text()).toContain('Keep principle text.');
    const generated = /\n<!-- product:graph-constitution -->[\s\S]*?<!-- \/product:graph-constitution -->\n/;
    expect(text().replace(generated, '')).toBe(original);

    // A direct publication through another store owner also reaches the files, with no page or MCP write involved.
    unlinkSync(claude);
    const kinds = constitutionBindings(checked.value.manifest)?.kinds;
    if (kinds === undefined) throw new Error('starter catalogue requires instruction bindings');
    const appFolder = mkdtempSync(join(tmpdir(), 'instruction-wiki-'));
    writeFileSync(join(appFolder, 'index.html'), '<html><body>Product wiki</body></html>');
    const server = await startServer({ productHome: home, knowledgeRoot: storeRoot, appFolder, host: '127.0.0.1', port: 0 });
    try {
      const listener = await watchAgentInstructions(owner, folder, store, kind => kinds.has(kind), line => errors.push(line), server.url);
      try {
        expect(readFileSync(claude, 'utf8')).toBe('@AGENTS.md\n');
        const link = text().match(/\[constitution\]\(([^)]+)\)/)?.[1];
        expect(link).toStartWith(`${server.url}/products/example/e/constitution/`);
        const address = new URL(link!);
        const wiki = await browserFetch(address, { headers: { accept: 'text/html' } });
        expect(wiki.status).toBe(200);
        expect(await wiki.text()).toContain('Product wiki');
        const uid = address.pathname.split('/').at(-1);
        const response = await browserFetch(`${server.url}/products/example/graphql`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query: 'query ($id: ID!) { entity(id: $id) { id kind ... on KindConstitution { body } } }',
            variables: { id: uid },
          }),
        });
        expect(await response.json()).toEqual({ data: { entity: { id: uid, kind: 'constitution', body: 'Keep the example small.' } } });
        const managedText = 'The daemon published this edit.';
        const refreshed = (async () => {
          for await (const event of watch(folder, { signal: AbortSignal.timeout(10_000) })) {
            if (event.filename === 'AGENTS.md' && text().includes(managedText)) return;
          }
        })();
        await withInstructionFileLock(store, async () => {
          await write('put_entity', 'edit-with-watcher', { ...principle, values: { statement: managedText } });
          expect(text()).not.toContain(managedText);
        });
        await refreshed;
        expect(text()).toContain(link!);
        const restored = (async () => {
          for await (const event of watch(folder, { signal: AbortSignal.timeout(10_000) })) {
            if (event.filename === 'AGENTS.md' && text() === original) return;
          }
        })();
        await Promise.all([restored, owner.transaction('write', async tx => {
          await bindTestWriteCapability(tx, contract);
          await publishGraphDrafts(tx, contract, {
            removals: [],
            vertices: [{ ...constitution, ...initialSource, values: { status: 'retired' } }],
          });
        })]);
        expect(text()).toBe(original);
      } finally { await listener.close(); }
    } finally {
      await server.stop();
    }
    expect(errors).toEqual([]);
  } finally {
    await product.close();
    await owner.close();
  }
}, 60_000);

test('daemon publication without instruction bindings clears stale generated text on startup', async () => {
  const home = mkdtempSync(join(tmpdir(), 'instruction-withdrawal-'));
  const title = { en: 'Example', ru: 'Пример' };
  const draft = createDraft({ home, name: 'example', gitEnv: gitEnv(SAMPLE_IDENTITY), template: 'example', templates: [{
    id: 'example', title, description: title, kinds: ['product'],
  }] });
  if (draft.outcome !== 'created') throw new Error(draft.message);
  const agents = join(draft.folder, 'AGENTS.md');
  const original = readFileSync(agents, 'utf8') + '\nMaintainer notes.\n';
  writeFileSync(agents, original + '\n<!-- product:graph-constitution -->\nStale policy.\n<!-- /product:graph-constitution -->\n');
  const checked = validateProductManifests(draft.folder);
  if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
  expect(constitutionBindings(checked.value.manifest)).toBeUndefined();
  const release = await retainTestStorePreparationOwner();
  const errors: string[] = [];
  const fills = daemonFills(home, { log: line => errors.push(line) });
  try {
    await fills.publishManifests(checked.value);
    expect(readFileSync(agents, 'utf8')).toBe(original);
    expect(errors).toEqual([]);
  } finally {
    try { await fills.stop(); } finally { await release(); }
  }
}, 60_000);

test.each([false, true])('instruction publication rebases an editor save (existing file: %s)', existing => {
  const folder = mkdtempSync(join(tmpdir(), 'instruction-editor-'));
  const file = join(folder, 'AGENTS.md');
  const original = existing ? 'Starting notes.\n' : '';
  if (existing) writeFileSync(file, original);
  const humanEdit = 'Saved by the editor.\n';
  let attempts = 0;
  updateAgentInstructionFile(file, text => {
    if (++attempts === 1) appendFileSync(file, humanEdit);
    return text + 'Generated instructions.\n';
  });
  expect(attempts).toBe(2);
  expect(readFileSync(file, 'utf8')).toBe(original + humanEdit + 'Generated instructions.\n');
});
