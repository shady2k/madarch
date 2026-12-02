import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, unlinkSync } from 'node:fs';
import { watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '../src/graph/digest.js';
import { constitutionBindings } from '../src/graph/constitution-bindings.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { callProductTool } from '../src/mcp/authored.js';
import { watchAgentInstructions } from '../src/product/agent-instructions.js';
import { createDraft } from '../src/product/draft.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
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
    const productRef = { kind: 'product', key: { name } };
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
        { ...productRef, ...initialSource, values: {} },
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
    expect(text()).toMatch(/\/e\/constitution\/[0-9a-f-]{36}/);
    expect(text()).toContain('Keep the example small.');
    expect(text()).toMatch(/First practice text\.[\s\S]*Keep convention text\.[\s\S]*Keep principle text\./);
    expect(text()).toContain('Applies to src/**.');
    expect(text()).not.toContain('Do not publish this text.');
    expect(text()).toMatch(/<!-- product:maintained -->[\s\S]*First practice text\.[\s\S]*<!-- \/product:maintained -->/);
    expect(text()).toEndWith(localInstructions);
    expect(readFileSync(claude, 'utf8')).toBe('@AGENTS.md\n');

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
    const listener = await watchAgentInstructions(owner, folder, store, kind => kinds.has(kind), line => errors.push(line));
    try {
      expect(readFileSync(claude, 'utf8')).toBe('@AGENTS.md\n');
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
    } finally {
      await listener.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await product.close();
    await owner.close();
  }
}, 60_000);
