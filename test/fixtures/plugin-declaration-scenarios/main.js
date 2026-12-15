import { definePlugin } from 'madarch-plugin-sdk';
import { createHash } from 'node:crypto';
import { contract, mode, firstCommit, files, sourceDigest } from './scenario.js';

// The pinned tree as the plugin reads it: the repository input the host mounts, at the commit the unit stands on. A
// producer that enumerates a tree owns git (decision 0038), and reading the tree it was pinned to is what makes a moved
// commit a new tree to enumerate rather than a list captured beside the plugin (madarch-aljjs).
const pinnedTree = (pin) => {
  const executable = process.env.MADARCH_TOOL_GIT;
  if (executable === undefined) throw new Error('the fixture reads a tree through the declared system git tool');
  const listed = Bun.spawnSync([executable, '-C', pin.root, 'ls-tree', '-r', '-z', '--name-only', pin.commit], {
    stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if (listed.exitCode !== 0) throw new Error(`the fixture could not list the tree at ${pin.commit}: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split('\u0000').filter(Boolean);
};

/** One path's text at the pinned commit, and the digest its evidence names. */
const pinnedText = (pin, path) => {
  const executable = process.env.MADARCH_TOOL_GIT;
  if (executable === undefined) throw new Error('the fixture reads a tree through the declared system git tool');
  const read = Bun.spawnSync([executable, '-C', pin.root, 'cat-file', 'blob', `${pin.commit}:${path}`], {
    stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if (read.exitCode !== 0) throw new Error(`the fixture could not read ${path} at ${pin.commit}: ${read.stderr.toString()}`);
  const text = read.stdout.toString();
  return { text, digest: createHash('sha256').update(text, 'utf8').digest('hex') };
};

// One ordinary plugin has independently scoped outputs. No native stage or model.
await definePlugin({
  name: 'scenarios', version: '1.0.0', graph: true, graphReads: ['value'], contract,
  ...(mode === 'partitioned-repository' ? { filesystem: true } : {}),
  ...(mode === 'incomplete-partition' ? {
    async planOutput(unit) {
      if (unit.kind !== 'Partitioned' || Boolean(unit.inputs.incompleteFiles) !== (unit.inputs.repositories[0]?.commit === firstCommit)) {
        throw new Error('partition enumeration did not receive the upstream file coverage');
      }
      return { partitions: [{ keys: [{ id: 'visible-file' }] }] };
    },
  } : {}),
  ...(mode === 'partitioned-repository' ? {
    // One partition per file of the pinned tree, read from the tree the unit stands on: an unchanged repository enumerates
    // the same partitions, and a moved pin enumerates the tree it moved to (madarch-aljjs).
    async planOutput(unit) {
      if (unit.kind !== 'File') throw new Error('the fixture partitions one kind only');
      const pin = unit.inputs.repositories?.[0];
      if (pin?.commit === undefined) throw new Error('partition enumeration did not receive the pinned repository');
      return { partitions: pinnedTree(pin).map(path => ({ keys: [{ path }] })) };
    },
  } : {}),
  async extract(unit, context) {
    const evidence = { target: { kind: 'system.content-snapshot', key: { digest: sourceDigest } }, path: 'source.md', lineStart: 1, lineEnd: 1 };
    if (mode === 'addressed-check') {
      const isCheck = unit.inputs.addressedCheck?.scope === unit.kind;
      if (unit.kind === 'Other' || (unit.kind === 'Parent' && !isCheck)) {
        if (!isCheck) await Bun.sleep(2000);
        return { vertices: [], end: { state: 'partial', cause: 'No matching source found' },
          ...(unit.kind === 'Other' && isCheck ? { problems: [{ path: files[0].path, line: 1, message: 'The source is incomplete' }] } : {}),
        };
      }
      const role = { First: 'first-input', Second: 'second-input' }[unit.kind];
      const relayEvidence = { ...evidence, path: files[0].path, target: { ...evidence.target, key: { digest: files[0].digest } } };
      return { vertices: [{ kind: unit.kind, key: { id: 'result' }, values: { text: 'turn ran' }, evidence: relayEvidence,
        ...(role === undefined ? {} : { keyEdges: { [role]: { kind: 'Parent', key: { id: 'result' } } } }),
      }], end: { state: 'complete' } };
    }
    if (mode === 'key-parents') {
      if (unit.kind === 'Parent') return { vertices: [], end: { state: 'partial', cause: 'The fixture abstained' } };
      if (unit.kind === 'A is missing') return { vertices: [], end: { state: 'complete' } };
      const keyEdges = unit.kind === 'Required' ? {
        'required-parent': { kind: 'Alternative', key: { id: 'existing' } },
        'required-anchor': { kind: 'Anchor', key: { id: 'existing' } },
      } : undefined;
      return { vertices: [{ kind: unit.kind, key: { id: 'result' }, values: { text: 'turn ran' },
        ...(keyEdges === undefined ? {} : { keyEdges }), evidence }], end: { state: 'complete' } };
    }
    if (mode === 'partitioned-repository') {
      const pin = unit.inputs.repositories[0];
      const path = unit.inputs.keys[0].path;
      const read = pinnedText(pin, path);
      return { vertices: [{ kind: 'File', key: { path }, values: { text: read.text },
        evidence: { target: { kind: 'system.content-snapshot', key: { digest: read.digest } }, path, lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } };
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
