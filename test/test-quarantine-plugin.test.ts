import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { quarantinedTests } from '../plugins/test-quarantine/parser.js';
import { extract } from '../plugins/test-quarantine/main.js';
import { reconcileFacts, reconciliationBatches, type ContractDeclaration, type ExtractContext } from '../src/plugin-sdk.js';
import contract from '../plugins/test-quarantine/contract.json';
import { closureOf } from '../src/plugin/closure.js';
import { PluginHost } from '../src/plugin/host.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const since = '3ec0f2b1d7923fa81901d0293e2e92d34df300a8';
const marker = `quarantined('madarch-64o5.17', describe, 'slow', '${since}')`;
const source = [
  `describe('outer', () => {`,
  `  ${marker}('suite', () => {`,
  `    test('first', () => {});`,
  `    describe('nested', () => {`,
  `      it('second', () => {`,
  `        expect(true).toBe(true);`,
  `      });`,
  `    });`,
  `  });`,
  `});`,
].join('\n');
const repository = { kind: 'code.repository', key: { name: 'repo' } };
const file = { kind: 'code.file', key: { path: 'test/example.test.ts' }, keyEdges: { 'code.file-repository': repository } };
function context(content: string): ExtractContext {
  return {
    facts: { async apply() { throw new Error("pure extraction must return one atomic operation"); } },
    signal: new AbortController().signal, heartbeat() {}, progress() {}, async reconcile() { throw new Error('direct extraction must not invoke reconciliation'); },
      async agent() { throw new Error('this extraction does not request an agent'); },
      async read(request: { readonly repository: string; readonly blob: string }) {
        expect(request).toEqual({ repository: repository.key.name, blob: 'blob-of-the-file' });
        return { text: content, lines: content.split('\n').length, bytes: content.length, binary: false };
      },
    graph: {
      async ownFacts() { return { vertices: [], edges: [] }; },
      async removedEnds() { throw new Error('unexpected consistency read'); },
      async unevidenced() { throw new Error('unexpected consistency read'); },
      async files(pattern) { expect(['**/*.test.*', '**/quarantine-results.json']).toContain(pattern); return pattern === '**/*.test.*' ? [file] : []; },
      async value<T>(kind: string, key: Readonly<Record<string, string | number | boolean>>, field: string, keyEdges?: Readonly<Record<string, import('../src/plugin-sdk.js').EntityRef>>): Promise<T> {
        if (kind !== file.kind) return key[field] as T;
        expect(kind).toBe(file.kind); expect(key).toEqual(file.key); expect(keyEdges).toEqual(file.keyEdges); expect(field).toBe('blob');
        return 'blob-of-the-file' as T;
      },
    },
  };
}
const unit = { unitId: 'quarantine', kind: 'code.test-quarantine', key: {} };

describe('test quarantine extraction', () => {
  test('expands suite leaves with qualified names and precise lines', () => {
    expect(quarantinedTests(source, file.key.path)).toEqual([
      { task: 'madarch-64o5.17', reason: 'slow', since, name: 'outer suite first', lineStart: 3, lineEnd: 3 },
      { task: 'madarch-64o5.17', reason: 'slow', since, name: 'outer suite nested second', lineStart: 5, lineEnd: 7 },
    ]);
  });
  test('ignores comments, string contents and ordinary skipped tests', () => {
    expect(quarantinedTests(`// ${marker}('comment', () => {});\nconst text = ${JSON.stringify(`${marker}('text', () => {});`)};\ntest.skip('ordinary', () => {});`, file.key.path)).toEqual([]);
  });
  test('refuses dynamic marker metadata and parent names instead of guessing', () => {
    expect(() => quarantinedTests(`quarantined('madarch-64o5.17', test, reason, '${since}')('case', () => {});`, file.key.path)).toThrow('literal reason');
    expect(() => quarantinedTests(`describe(dynamic, () => { ${marker}('suite', () => { test('case', () => {}); }); });`, file.key.path)).toThrow('literal names');
  });
  test('reads only host files and content, emits references and evidence, and replacement has no stale cases', async () => {
    const result = await extract(unit, context(source));
    expect(result.end).toEqual({ state: 'complete' });
    const cases = result.vertices?.filter(vertex => vertex.kind === 'code.test-quarantine');
    const blob = { kind: 'code.blob', key: { digest: createHash('sha256').update(source).digest('hex') } };
    expect(cases).toHaveLength(2);
    expect(result.vertices?.filter(vertex => vertex.kind === 'code.blob')).toEqual([{ ...blob, values: { content: source } }]);
    expect(result.edges?.filter(edge => edge.kind === 'code.blob-about')).toEqual([{ kind: 'code.blob-about', from: blob, to: file }]);
    expect(cases?.[0]).toMatchObject({
      kind: 'code.test-quarantine', key: { ...file.key, name: 'outer suite first' }, keyEdges: { 'code.test-quarantine-repository': repository },
      values: { quarantine_reason: 'slow' },
      evidence: { target: blob, digest: blob.key.digest, ...file.key, lineStart: 3, lineEnd: 3 },
    });
    expect(cases?.[0]?.values).not.toHaveProperty('latest_result');
    expect(result.edges?.filter(edge => edge.kind !== 'code.blob-about').map(edge => edge.kind)).toEqual(['code.test-quarantine-since', 'code.test-quarantine-test', 'code.test-quarantine-task', 'code.test-quarantine-since', 'code.test-quarantine-test', 'code.test-quarantine-task']);
    const replacement = await extract(unit, context(`test('repaired', () => {});`));
    expect(replacement).toEqual({ vertices: [], edges: [], end: { state: 'complete' } });
  });
  test('reads matching CI reports from host file content and excludes stale marker results', async () => {
    const ctx = context(source);
    const report = { kind: 'code.file', key: { path: 'madarch/quarantine-results.json' }, keyEdges: file.keyEdges };
    const result = { id: 'result-one', file: file.key.path, name: 'outer suite first', task: 'madarch-64o5.17', since, result: 'PASS', commit: 'a'.repeat(40), finishedAt: '2026-11-11T20:00:00Z' };
    ctx.graph.files = async pattern => pattern === '**/*.test.*' ? [file] : [report];
    const texts = new Map([
      ['blob-source', source],
      ['blob-report', JSON.stringify({ cases: [result, { ...result, since: 'b'.repeat(40), result: 'FAIL', finishedAt: '2026-11-11T21:00:00Z' }] })],
    ]);
    ctx.graph.value = async <T>(kind: string, key: Readonly<Record<string, string | number>>, field: string): Promise<T> => (
      kind !== file.kind ? key[field] : key['path'] === report.key.path ? 'blob-report' : 'blob-source'
    ) as T;
    ctx.read = async (request) => ({ text: texts.get(request.blob) ?? '', lines: 1, bytes: 1, binary: false });
    const extracted = await extract(unit, ctx);
    const cases = extracted.vertices!.filter(vertex => vertex.kind === 'code.test-quarantine');
    const first = cases[0]!;
    expect(extracted.edges?.filter(edge => edge.kind === 'code.test-quarantine-latest-result')).toEqual([{
      kind: 'code.test-quarantine-latest-result',
      from: { kind: first.kind, key: first.key, keyEdges: first.keyEdges },
      to: { kind: 'test-result', key: { at: result.finishedAt }, keyEdges: {
        'test-result-test': { kind: 'code.test-case', key: { name: 'outer suite first' }, keyEdges: { 'code.test-case-file': file } },
      } },
    }]);
    expect(cases[1]?.values).not.toHaveProperty('latest_result');
  });
  test('requires the introducing commit while allowing the test and task to arrive separately', async () => {
    const ctx = context(source);
    const original = ctx.graph.value;
    ctx.graph.value = async <T>(...args: Parameters<typeof original>): Promise<T> =>
      args[0] === file.kind || args[0] === 'code.commit' ? await original<T>(...args) : null as T;
    const result = await extract(unit, ctx);
    expect(result.end.state).toBe('complete');
    expect(result.edges?.filter(edge => edge.kind === 'code.test-quarantine-since')).toHaveLength(2);
    expect(result.edges?.filter(edge => ['code.test-quarantine-task', 'code.test-quarantine-test'].includes(edge.kind))).toEqual([]);
    expect(result.vertices?.filter(vertex => vertex.kind === unit.kind)).toHaveLength(2);
    ctx.graph.value = async <T>(...args: Parameters<typeof original>): Promise<T> =>
      args[0] === 'code.commit' ? null as T : await original<T>(...args);
    const missing = await extract(unit, ctx);
    expect(missing.vertices).toEqual([]);
    expect(missing.edges).toEqual([]);
    expect(missing.end).toEqual({ state: 'partial', cause: [
      `repo/${file.key.path}:3: introducing commit ${since} is absent from the graph`,
      `repo/${file.key.path}:5: introducing commit ${since} is absent from the graph`,
    ].join('\n') });
  });

  test('a new quarantine shares a write operation with its required commit edge across batch boundaries', async () => {
    const extracted = await extract(unit, context(source));
    const filler = Array.from({ length: 498 }, (_, index) => ({
      kind: 'code.blob', key: { digest: index.toString(16).padStart(64, '0') }, values: { content: '' },
    }));
    const writes = reconcileFacts({ ...extracted, vertices: [...filler, ...extracted.vertices!] }, { vertices: [], edges: [] }, {});
    const batches = [...reconciliationBatches(writes, contract.outputs as ContractDeclaration, unit)];
    expect(batches).toHaveLength(2);
    for (const batch of batches) {
      for (const fact of batch.vertices?.filter(vertex => vertex.kind === unit.kind) ?? []) {
        expect(batch.edges?.filter(edge => edge.kind === 'code.test-quarantine-since' && edge.from.key['name'] === fact.key['name'])).toHaveLength(1);
      }
    }
  });

  test('reports malformed source as partial rather than claiming a complete empty inventory', async () => {
    const result = await extract(unit, context('test('));
    expect(result.end.state).toBe('partial');
  });
  test('the real plugin protocol reads host bytes and returns the same leaves on repeated units', async () => {
    const folder = resolve('plugins/test-quarantine');
    const closure = closureOf(folder);
    const work = mkdtempSync(join(tmpdir(), 'madarch-quarantine-'));
    let content = source;
    const operations: import('../src/plugin-sdk.js').FactsOperation[] = [];
    // The host's own environment carries the choice, never the test process's: a leaked variable would run every later
    // plugin of the run unconfined.
    const host = new PluginHost({ pluginFolder: folder, repository: work, workRoot: work,
      trust: 'validation', closure, env: { ...process.env, MADARCH_PLUGIN_SANDBOX: 'off' }, operations: { async apply(_unitId, _key, operation) { operations.push(operation as import('../src/plugin-sdk.js').FactsOperation); return {accepted:true}; } },
      // The one blob read, as a fill's host answers it (decision 0038): the graph names the blob, and the reader the
      // caller gave answers its text.
      readBlob: async (ask) => ({ text: ask.blob === 'blob-of-the-file' ? content : '', lines: 1, bytes: content.length, binary: ask.blob !== 'blob-of-the-file' }),
      graph: { async ownFacts() { return { vertices: [], edges: [] }; }, async files(pattern) { return pattern === '**/*.test.*' ? [file] : []; }, async value(kind, key, field) { return kind === file.kind ? 'blob-of-the-file' : key[field]; } },
    });
    try {
      const session = await host.open();
      try {
        const first = await session.runUnit(unit);
        expect(first.state).toBe('extracted');
        if (first.state !== 'extracted') throw new Error(JSON.stringify(first));
        expect(operations).toHaveLength(1);
        expect(operations[0]!.vertices).toHaveLength(3);
        expect(operations[0]!.vertices?.filter(vertex => vertex.kind === 'code.test-quarantine')).toHaveLength(2);
        expect(operations[0]!.edges).toHaveLength(7);
        expect(first.result).not.toHaveProperty('vertices');
        content = `test('repaired', () => {});`;
        const second = await session.runUnit({ ...unit, unitId: 'after-repair' });
        expect(second.state).toBe('extracted');
        if (second.state !== 'extracted') throw new Error(JSON.stringify(second));
        expect(operations).toHaveLength(1);
        expect(second.result).not.toHaveProperty('vertices');
      } finally { await session.close(); }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
