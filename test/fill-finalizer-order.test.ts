/**
 * The finalizing barrier the plugin turn stage plans (decision 0027, PR C of ALX-2101): what it does with the open
 * deferred groups of its run — nothing at all, or a bottom-up replay through the closed seam — and how it ends when the
 * graph still holds what a group wanted to retire.
 *
 * The order is read from the identities the receipts recorded, never from a scalar key: a `directory` a `repository`
 * holds and the group recorded deepest stand before the parent they hang under; a group that retires edges only
 * leaves no vertex behind and goes before every vertex retirement. Nothing here writes a graph: the seam the stage hands
 * its references to is the case's own recorder, and `test/fill-deferred-replay.test.ts` proves what the real seam writes.
 */
import { expect, test } from 'bun:test';
import { createPluginTurnStage, FINALIZE_RETIREMENTS_UNIT, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import type { OpenDeferredGroup } from '../src/graph/fill-orchestration.js';
import type { ReplayDeferredResult, StageContext } from '../src/fill/stage.js';
import type { ProducerOutcomeDraft } from '../src/fill/producer-outcomes.js';

/** A repository with a directory under it and a file under the directory: the key-edge chain the fixture retires. */
const repository = { kind: 'code.repository', key: { name: 'repo-old' } };
const directory = { kind: 'code.directory', key: { path: 'src' }, keyEdges: { 'code.directory-repository': repository } };

/** One open group, as the reader answers it: the reference and the order its recorded identities ask of the barrier. */
const group = (groupKey: string, over: Partial<OpenDeferredGroup> = {}): OpenDeferredGroup => ({
  unitId: 'disk:code.file', generation: 1, operationKey: 'reconcile-final-a', groupKey,
  removesVertices: true, depth: 1, ...over,
});

interface Recorder {
  readonly context: StageContext;
  readonly replayed: string[];
  readonly outcomes: ProducerOutcomeDraft[];
}

/** The stage's own execution over a seam that records the references it is handed and answers what the case says. */
function barrier(groups: readonly OpenDeferredGroup[], answer: (ref: { readonly groupKey: string }) => ReplayDeferredResult, seams: { readonly open?: boolean; readonly replay?: boolean } = {}): Recorder {
  const replayed: string[] = [];
  const outcomes: ProducerOutcomeDraft[] = [];
  const context = {
    unit: { id: FINALIZE_RETIREMENTS_UNIT, scope: '{"roots":["disk:code.file"]}' },
    ...(seams.open === false ? {} : { openDeferred: async () => groups }),
    ...(seams.replay === false ? {} : { replayDeferredOperation: async (ref: { groupKey: string }) => { replayed.push(ref.groupKey); return answer(ref); } }),
    completeOutcome: (outcome: ProducerOutcomeDraft) => outcomes.push(outcome),
    progress: () => undefined,
    graph: { query: async () => [] },
    config: {},
    signal: new AbortController().signal,
  } as unknown as StageContext;
  return { context, replayed, outcomes };
}

/** The stage's finalizing unit as the orchestrator runs it. */
const barrierUnit = { id: FINALIZE_RETIREMENTS_UNIT, scope: '{"roots":["disk:code.file"]}', untracked: [] } as unknown as Parameters<ReturnType<typeof createPluginTurnStage>['execute']>[0];

test('a barrier with nothing open writes no fact and finishes cleanly', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  const opened = barrier([], () => ({ status: 'applied', written: 0 }));
  expect(await stage.execute(barrierUnit, opened.context)).toEqual({ outcome: 'draft' });
  expect(opened.replayed).toEqual([]);
  expect(opened.outcomes).toEqual([{ plugin: FINALIZE_RETIREMENTS_UNIT, kind: FINALIZE_RETIREMENTS_UNIT, outcome: 'empty', produced: 0, end: 'complete', problems: 0 }]);
});

test('the barrier replays edge retirements first, then vertices bottom-up by the identities they recorded', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  // The repository is the shallow migration, the directory one level under it, the file two; the edge-only group asks no
  // vertex, and two groups of the same depth keep the reader's code-point order.
  const opened = barrier([
    group('repo', { depth: 0 }),
    group('file', { depth: 2 }),
    group('edge', { removesVertices: false, depth: 0 }),
    group('directory', { depth: 1 }),
    group('directory-b', { depth: 1 }),
  ], () => ({ status: 'applied', written: 2 }));
  expect(await stage.execute(barrierUnit, opened.context)).toEqual({ outcome: 'draft' });
  expect(opened.replayed).toEqual(['edge', 'file', 'directory', 'directory-b', 'repo']);
  expect(opened.outcomes).toEqual([{ plugin: FINALIZE_RETIREMENTS_UNIT, kind: FINALIZE_RETIREMENTS_UNIT, outcome: 'completed', produced: 0, end: 'complete', problems: 0 }]);
});

test('a group the graph still holds ends the barrier with the subject and the role or edge that holds it', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  const opened = barrier([
    group('repo', { depth: 0 }),
    group('directory', { depth: 1 }),
  ], (ref) => ref.groupKey === 'directory'
    ? { status: 'blocked', blockers: [{ subject: directory, role: 'code.file-directory', edge: 'code.file-directory', child: 'code.file', reason: 'restrict' }] }
    : { status: 'applied', written: 1 });
  // The file under the directory is somebody else's and still stands: the barrier names it and stops instead of
  // repeating a replay that cannot change, and the run never reports a success over work the graph still holds.
  await expect(stage.execute(barrierUnit, opened.context)).rejects.toThrow(/BLOCKED_DEFERRED_GROUP the deferred group directory of disk:code\.file generation 1 \(receipt reconcile-final-a\) cannot be replayed: code\.directory \{"path":"src"\} is still held by the code\.file-directory role of a code\.file through code\.file-directory/u);
  expect(opened.replayed).toEqual(['directory']);
  expect(opened.outcomes).toEqual([]);
});

test('a barrier with open groups and no replay seam refuses instead of leaving them unfinished', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  const withoutReplay = barrier([group('repo')], () => ({ status: 'applied', written: 0 }), { replay: false });
  await expect(stage.execute(barrierUnit, withoutReplay.context)).rejects.toThrow(/has 1 open deferred group \(disk:code\.file\/reconcile-final-a\/repo\) and the run wired no replay seam/u);
  const withoutReader = barrier([group('repo')], () => ({ status: 'applied', written: 0 }), { open: false });
  await expect(stage.execute(barrierUnit, withoutReader.context)).rejects.toThrow(/has no seam to read the deferred groups it must finish/u);
  expect(withoutReader.replayed).toEqual([]);
});

test('the barrier replays a group by reference alone, never by a body this stage reads', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  const references: unknown[] = [];
  const context = {
    unit: { id: FINALIZE_RETIREMENTS_UNIT, scope: '{"roots":["disk:code.file"]}' },
    openDeferred: async () => [group('file', { depth: 2 }), group('repo', { depth: 0 })],
    replayDeferredOperation: async (ref: unknown) => { references.push(ref); return { status: 'existing', written: 3 } as ReplayDeferredResult; },
    completeOutcome: () => undefined,
    progress: () => undefined,
    graph: { query: async () => [] },
    config: {},
    signal: new AbortController().signal,
  } as unknown as StageContext;
  expect(await stage.execute(barrierUnit, context)).toEqual({ outcome: 'draft' });
  // The stage hands over the receipt's own identity and nothing else: no body, no source, no precondition.
  expect(references).toEqual([
    { unitId: 'disk:code.file', generation: 1, operationKey: 'reconcile-final-a', groupKey: 'file' },
    { unitId: 'disk:code.file', generation: 1, operationKey: 'reconcile-final-a', groupKey: 'repo' },
  ]);
});
