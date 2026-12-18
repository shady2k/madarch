import { createHash } from 'node:crypto';
import { graphFileBlobs } from 'madarch-plugin-sdk';
import type { EntityRef, ExtractContext, Unit, UnitResult, VertexResult, EdgeResult } from 'madarch-plugin-sdk';
import { quarantinedTests } from './parser.js';

/** Source bytes come only from host graph reads; this plugin opens no repository or tracker. */

/**
 * One file's text, by the blob id the graph names: the host routes the read to the core plugin that owns git (decision
 * 0037, decision 0038). Absent when the graph names no blob or the blob is no text.
 */
async function textOf(context: ExtractContext, file: EntityRef, blob: string | null | undefined): Promise<string | undefined> {
  if (typeof blob !== 'string' || blob === '') return undefined;
  const repository = file.keyEdges?.['code.file-repository']?.key['name'];
  if (typeof repository !== 'string') throw new Error(`${import.meta.path}:15: ${String(file.key['path'])}:1: file lacks its repository key edge`);
  const read = await context.read({ repository, blob });
  return read.binary ? undefined : read.text;
}
export async function extract(unit: Unit, context: ExtractContext): Promise<UnitResult> {
  const files = await context.graph.files('**/*.test.*');
  const vertices: VertexResult[] = [];
  const blobVertices: VertexResult[] = [];
  const edges: EdgeResult[] = [];
  const errors: string[] = [];
  const edgeOutputs = (unit.inputs as { edgeOutputs?: readonly { kind: string }[] } | undefined)?.edgeOutputs;
  const enabled = (kind: string): boolean => edgeOutputs?.some(edge => edge.kind === kind) ?? true;
  const exists = async (ref: EntityRef, field: string): Promise<boolean> =>
    await context.graph.value(ref.kind, ref.key, field, ref.keyEdges) != null;
  const reports: { repository: string; entry: Record<string, unknown> }[] = [];
  const reportFiles = await context.graph.files('**/quarantine-results.json');
  const reportBlobs = await graphFileBlobs(context.graph, reportFiles);
  for (const [index, report] of reportFiles.entries()) {
    const content = await textOf(context, report, reportBlobs[index]);
    if (typeof content !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(content);
      if (parsed === null || typeof parsed !== 'object' || !Array.isArray((parsed as { cases?: unknown }).cases)) throw new Error('expected {cases: [...]}');
      for (const entry of (parsed as { cases: unknown[] }).cases) {
        if (entry !== null && typeof entry === 'object') reports.push({ repository: String(report.keyEdges?.['code.file-repository']?.key['name'] ?? ''), entry: entry as Record<string, unknown> });
      }
    } catch (error) {
      errors.push(`${String(report.keyEdges?.['code.file-repository']?.key['name'] ?? '')}/${String(report.key['path'])}:1: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const testFiles = files.flatMap(file => {
    context.signal.throwIfAborted();
    const repositoryRef = file.keyEdges?.['code.file-repository'];
    if (repositoryRef === undefined) throw new Error(`${import.meta.path}:1: ${String(file.key['path'])}:1: file lacks repository identity`);
    const path = String(file.key['path'] ?? '');
    return /\.test\.[cm]?[jt]sx?$/.test(path) ? [{ file, repositoryRef, path }] : [];
  });
  const testBlobs = await graphFileBlobs(context.graph, testFiles.map(item => item.file));
  const contents: (string | undefined)[] = new Array(testFiles.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, testFiles.length) }, async () => {
    while (next < testFiles.length) {
      const index = next++;
      context.signal.throwIfAborted();
      contents[index] = await textOf(context, testFiles[index]!.file, testBlobs[index]);
    }
  }));
  for (const [index, { file, repositoryRef, path }] of testFiles.entries()) {
    if (index % 64 === 0) {
      context.signal.throwIfAborted();
      context.progress(index, testFiles.length, 'checking test quarantine markers');
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    const repository = String(repositoryRef.key['name']);
    const source = contents[index];
    if (typeof source !== 'string') continue;
    let tests: ReturnType<typeof quarantinedTests>;
    try {
      tests = quarantinedTests(source, `${repository}/${path}`);
    } catch (error) {
      const failure = error as { loc?: { line?: number }; message?: string };
      errors.push(failure.loc === undefined ? String(failure.message ?? error) : `${repository}/${path}:${failure.loc.line ?? 1}: ${failure.message ?? error}`);
      continue;
    }
    if (tests.length === 0) continue;

    const digest = createHash('sha256').update(source).digest('hex');
    const blob = { kind: 'code.blob', key: { digest } };
    let used = false;
    for (const test of tests) {
      const since = { kind: 'code.commit', key: { hash: test.since } };
      if (enabled('code.test-quarantine-since') && !(await exists(since, 'hash'))) {
        errors.push(`${repository}/${path}:${test.lineStart}: introducing commit ${test.since} is absent from the graph`);
        continue;
      }

      const from = { kind: 'code.test-quarantine', key: { path, name: test.name }, keyEdges: { 'code.test-quarantine-repository': repositoryRef } };
      const target = { kind: 'code.test-case', key: { name: test.name }, keyEdges: { 'code.test-case-file': file } };
      const task = { kind: 'task', key: { tracker: 'beads', key: test.task } };
      const results = reports.filter(({ repository: owner, entry }) => owner === repository && entry['file'] === path
        && entry['name'] === test.name && entry['task'] === test.task && entry['since'] === test.since
        && (entry['result'] === 'PASS' || entry['result'] === 'FAIL') && typeof entry['commit'] === 'string'
        && typeof entry['finishedAt'] === 'string');
      const latest = results.sort((a, b) => String(b.entry['finishedAt']).localeCompare(String(a.entry['finishedAt'])))[0]?.entry;
      const link = async (kind: string, to: EntityRef, field: string): Promise<void> => {
        if (enabled(kind) && await exists(to, field)) edges.push({ kind, from, to });
      };

      const fileRef: EntityRef = { kind: file.kind, key: file.key, ...(file.keyEdges === undefined ? {} : { keyEdges: file.keyEdges }) };
      vertices.push({ ...from, values: { quarantine_reason: test.reason }, evidence: { target: blob, source: fileRef, digest, path, lineStart: test.lineStart, lineEnd: test.lineEnd } });
      used = true;
      if (enabled('code.test-quarantine-since')) edges.push({ kind: 'code.test-quarantine-since', from, to: since });
      await link('code.test-quarantine-test', target, 'name');
      await link('code.test-quarantine-task', task, 'key');
      if (typeof latest?.['finishedAt'] === 'string') {
        await link('code.test-quarantine-latest-result', { kind: 'test-result', key: { at: latest['finishedAt'] }, keyEdges: { 'test-result-test': target } },
          'at');
      }
    }
    if (used) {
      blobVertices.push({ ...blob, values: { content: source } });
      edges.push({ kind: 'code.blob-about', from: blob, to: file });
    }
  }
  return {
    vertices: [...new Map(blobVertices.map(blob => [blob.key['digest'], blob])).values(), ...vertices],
    edges,
    end: errors.length ? { state: 'partial', cause: errors.join('\n') } : { state: 'complete' },
  };
}
