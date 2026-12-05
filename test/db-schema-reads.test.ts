import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import type { ExtractContext, KeyValues, Unit, UnitResult } from '../src/plugin-sdk.js';

test('db-schema reads every pattern match with bounded overlap and keeps the same ordered answer', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'db-schema-reads-'));
  try {
    const pluginFolder = new URL('../plugins/db-schema/', import.meta.url);
    const source = readFileSync(new URL('main.ts', pluginFolder), 'utf8');
    writeFileSync(join(folder, 'main.ts'), source.replace("from 'madarch-plugin-sdk'", "from './sdk.ts'"));
    symlinkSync(new URL('node_modules', pluginFolder).pathname, join(folder, 'node_modules'), 'dir');
    const sdkPath = fileURLToPath(new URL('../src/plugin-sdk.ts', import.meta.url));
    const sdkStub = `export { codePointOrder, graphFileBlobs, PLUGIN_MESSAGE_BYTES } from ${JSON.stringify(sdkPath)};
export let plugin;
export async function definePlugin(value) { plugin = value; }`;
    writeFileSync(join(folder, 'sdk.ts'), sdkStub);
    await import(join(folder, 'main.ts'));
    type Extractor = { extract(unit: Unit, context: ExtractContext): Promise<UnitResult> };
    const { plugin } = await import(join(folder, 'sdk.ts')) as { plugin: Extractor };
    const serialSource = source.replace(/const CONTENT_READ_CONCURRENCY = 8;/, 'const CONTENT_READ_CONCURRENCY = 1;');
    writeFileSync(join(folder, 'serial.ts'), serialSource.replace("from 'madarch-plugin-sdk'", "from './serial-sdk.ts'"));
    writeFileSync(join(folder, 'serial-sdk.ts'), sdkStub);
    await import(join(folder, 'serial.ts'));
    const { plugin: serial } = await import(join(folder, 'serial-sdk.ts')) as { plugin: Extractor };
    const definitions = Array.from({ length: 18 }, (_, index) => ({ kind: 'code.file', key: { path: `${index}.ts` }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'own' } } } }));
    const run = async (extractor: Extractor) => {
      let active = 0;
      let peak = 0;
      let pattern = '';
      const reads: string[] = [];
      const patterns: string[] = [];
      const context: ExtractContext = {
        facts: { apply: async () => { throw new Error("unexpected immediate operation"); } },
        signal: new AbortController().signal, heartbeat() {}, progress() {}, async reconcile() { throw new Error('direct extraction must not invoke reconciliation'); },
        async agent() { throw new Error('no agent requested'); },
        // The text is the blob the graph names, asked of the host: the fixture answers it as the blob it names.
        async read(request: { readonly repository: string; readonly blob: string }) {
          const [heldPattern, suffix] = request.blob.split('-');
          const index = Number(suffix);
          peak = Math.max(peak, ++active);
          try {
            await new Promise<void>((resolve) => setTimeout(resolve, (18 - index) % 4));
            return { text: `const sql = "CREATE TABLE ${heldPattern}_${index} (id integer PRIMARY KEY)";`, lines: 1, bytes: 1, binary: false };
          } finally { active--; }
        },
        graph: {
          async ownFacts() { return { vertices: [], edges: [] }; },
          async files(value) { pattern = value; patterns.push(value); return value === 'first' ? definitions : [...definitions].reverse(); },
          async value<T>(_kind: string, key: KeyValues, field: string) {
            const index = Number(String(key['path']).split('.')[0]);
            const heldPattern = pattern;
            reads.push(`${heldPattern}:${String(key['path'])}:${field}`);
            // The graph names a blob per file; two files hold none, and the fixture reads no text for them.
            return (index === 0 ? null : index === 1 ? '' : `${heldPattern}-${index}`) as T;
          },
          async removedEnds() { return { rows: [] }; }, async unevidenced() { return { rows: [] }; },
        },
      };
      const answer = await extractor.extract({ unitId: 'schema', kind: 'code.table', key: {}, inputs: { patterns: ['first', 'second'] } }, context);
      return { answer, reads, peak, patterns };
    };
    const sequential = await run(serial);
    const concurrent = await run(plugin);
    expect(concurrent.answer).toEqual(sequential.answer);
    // Two files of the fixture hold no blob, and a selected file whose text was not read is stated, never dropped in
    // silence: the unit ends partial and names each such place once.
    expect(concurrent.answer.end.state).toBe('partial');
    expect((concurrent.answer.problems ?? []).map((problem) => `${problem.repository ?? ''}/${problem.path}:${String(problem.line)} ${problem.message}`)).toEqual([
      'own/0.ts:1 the graph read returned no blob for this file, so its text was not read',
      'own/1.ts:1 the graph read returned no blob for this file, so its text was not read',
    ]);
    const tables = concurrent.answer.vertices?.filter((vertex) => vertex.kind === 'code.table') ?? [];
    expect(tables).toHaveLength(16);
    expect(tables.every((vertex) => String(vertex.key['name']).startsWith('second_'))).toBe(true);
    expect(concurrent.patterns).toEqual(['first', 'second']);
    expect(concurrent.reads).toEqual([
      ...definitions.map((file) => `first:${file.key.path}:blob`),
      ...[...definitions].reverse().map((file) => `second:${file.key.path}:blob`),
    ]);
    expect(sequential.peak).toBe(1);
    expect(concurrent.peak).toBeGreaterThan(1);
    expect(concurrent.peak).toBeLessThanOrEqual(8);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
