import { definePlugin } from 'madarch-plugin-sdk';
import { contract, mode, firstCommit, files, sourceDigest } from './scenario.js';

// One ordinary plugin has independently scoped outputs. No native stage or model.
await definePlugin({
  name: 'scenarios', version: '1.0.0', graph: true, graphReads: ['value'], contract,
  ...(mode === 'incomplete-partition' ? {
    async planOutput(unit) {
      if (unit.kind !== 'Partitioned' || Boolean(unit.inputs.incompleteFiles) !== (unit.inputs.repositories[0]?.commit === firstCommit)) {
        throw new Error('partition enumeration did not receive the upstream file coverage');
      }
      return { partitions: [{ keys: [{ id: 'visible-file' }] }] };
    },
  } : {}),
  ...(mode === 'partitioned-repository' ? {
    // One partition per file of the pinned repository: an unchanged repository enumerates the same partitions, and a
    // partition is the same work on a later fill (madarch-aljjs).
    async planOutput(unit) {
      if (unit.kind !== 'File') throw new Error('the fixture partitions one kind only');
      if (unit.inputs.repositories?.[0]?.commit === undefined) throw new Error('partition enumeration did not receive the pinned repository');
      return { partitions: files.map(file => ({ keys: [{ path: file.path }] })) };
    },
  } : {}),
  async extract(unit, context) {
    const evidence = { target: { kind: 'system.content-snapshot', key: { digest: sourceDigest } }, path: 'source.md', lineStart: 1, lineEnd: 1 };
    if (mode === 'partitioned-repository') {
      const held = files.find(file => file.path === unit.inputs.keys[0].path);
      if (held === undefined) throw new Error(`the partition ${JSON.stringify(unit.inputs.keys)} names no file of the repository`);
      return { vertices: [{ kind: 'File', key: { path: held.path }, values: { text: held.content },
        evidence: { target: { kind: 'system.content-snapshot', key: { digest: held.digest } }, path: held.path, lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } };
    }
    if (unit.kind === 'code.file' && mode === 'incomplete-partition') {
      const end = unit.inputs.repositories[0]?.commit === firstCommit
        ? { state: 'partial', cause: 'Only one fixture file could be read' } : { state: 'complete' };
      return { vertices: [{ kind: 'code.file', key: { path: 'source.md' }, values: { text: 'Visible file' }, evidence }], end };
    }
    if (unit.kind === 'Partitioned') return { vertices: [], end: { state: 'complete' } };
    if (mode === 'applicability' && (unit.inputs.repositories[0]?.commit === firstCommit ||
      (unit.inputs.paths !== undefined && !unit.inputs.paths.includes('source.md')))) {
      return { vertices: [], end: { state: 'complete' } };
    }
    if (unit.kind === 'Files') {
      const vertices = files.map(file => ({ kind: 'Files', key: { path: file.path },
        values: { content: file.content, description: file.description },
        evidence: { target: { kind: 'system.content-snapshot', key: { digest: file.digest } }, path: file.path, lineStart: 1, lineEnd: 1 } }));
      if (mode === 'unselected-write') vertices.push({ kind: 'Summary', key: { id: 'forbidden' }, values: { text: 'must not publish' }, evidence });
      return { vertices, end: { state: 'complete' } };
    }
    if (unit.kind === 'X' || unit.kind === 'Y') return {
      vertices: [{ kind: unit.kind, key: { id: 'source' }, values: { text: 'authored ' + unit.kind }, evidence }],
      end: { state: 'complete' },
    };
    const input = unit.kind === 'A' ? 'X' : unit.kind === 'B' ? 'Y' : 'Files';
    const field = input === 'Files' ? 'description' : 'text';
    const key = input === 'Files' ? { path: files[0].path } : { id: 'source' };
    const text = await context.graph.value(mode === 'undeclared-read' ? 'Y' : input, key, field);
    return { vertices: [{ kind: unit.kind, key: { id: 'result' }, values: { text }, evidence }], end: { state: 'complete' } };
  },
});
