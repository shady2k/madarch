/**
 * The order a finalizing barrier replays its open deferred groups in (decision 0027, ALX-2113): the dependency graph the
 * READER builds from the recorded bodies and from the blockers their own answers recorded, and the stage that replays the
 * groups in exactly that order. The order is read from whole identities — a child's key-edge chain — never from a scalar
 * key and never from a rank of depth alone: two sources may each defer a shallow retirement that only the other's group
 * frees.
 *
 * `test/fill-deferred-groups.test.ts` and `test/fill-pin-rename-*.test.ts` prove the same relation through the real
 * writer; this file pins the reader's own answer and the stage's obedience to it.
 */
import { expect, test } from 'bun:test';
import { createPluginTurnStage, FINALIZE_RETIREMENTS_UNIT, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { orderDeferredGroups, type OpenDeferredGroup, type RecordedReceiptText } from '../src/graph/fill-orchestration.js';
import type { ReplayDeferredResult, StageContext } from '../src/fill/stage.js';
import type { ProducerOutcomeDraft } from '../src/fill/producer-outcomes.js';

/** A repository with a directory under it and a file under the directory: the key-edge chains the cases retire. */
const repository = { kind: 'code.repository', key: { name: 'repo-old' } };
const directory = { kind: 'code.directory', key: { path: 'src' }, keyEdges: { 'code.directory-repository': repository } };
const file = { kind: 'code.file', key: { path: 'src/main.ts' }, keyEdges: { 'code.file-repository': repository, 'code.file-directory': directory } };
const elsewhere = { kind: 'code.repository', key: { name: 'repo-new' } };

/** One open group, as the reader answers it: the reference and nothing else. */
const group = (groupKey: string, over: Partial<OpenDeferredGroup> = {}): OpenDeferredGroup => ({
  unitId: 'disk:code.file', generation: 1, operationKey: 'reconcile-final-a', groupKey, ...over,
});

/** One receipt as the host recorded it: the request that named the groups, and the answer that judged them. */
function receipt(groups: readonly { readonly key: string; readonly operation: Record<string, unknown> }[], answers: readonly { readonly key: string; readonly status: string; readonly blockers?: readonly unknown[] }[]): RecordedReceiptText {
  return {
    request: JSON.stringify({ request: { reconciliation: 'final', groups } }),
    result: JSON.stringify({ groups: answers }),
  };
}
/** One group with the receipt its own body and answer were recorded in. */
const orderOf = (groupKey: string, held: RecordedReceiptText) => ({ group: group(groupKey), receipt: held });

test('edge retirements go first, then the deepest recorded identity, then the reader\'s code-point order', () => {
  const held = receipt([
    { key: 'repo', operation: { removals: [repository] } },
    { key: 'file', operation: { removals: [file] } },
    { key: 'edge', operation: { edgeRemovals: [{ kind: 'code.file-repository', from: file, to: repository }] } },
    { key: 'directory', operation: { removals: [directory] } },
    { key: 'directory-b', operation: { removals: [{ ...directory }] } },
  ], [{ key: 'repo', status: 'deferred' }, { key: 'file', status: 'deferred' }, { key: 'edge', status: 'deferred' }, { key: 'directory', status: 'deferred' }, { key: 'directory-b', status: 'deferred' }]);
  const ordered = orderDeferredGroups(['repo', 'file', 'edge', 'directory', 'directory-b'].map((key) => orderOf(key, held)));
  expect(ordered.map((one) => one.groupKey)).toEqual(['edge', 'file', 'directory', 'directory-b', 'repo']);
});

test('a group that retires the other end of an ordinary edge runs before the group that edge holds', () => {
  // Source A defers retiring P: another source owns an ordinary edge from Q to P, and no key edge is either end's, so P
  // stands at depth 0 beside Q. The recorded blocker names the edge and the OTHER end, so the order is readable.
  const retiringP = receipt(
    [{ key: 'a-retire-p', operation: { removals: [{ kind: 'code.repository', key: { name: 'repo-a' } }] } }],
    [{ key: 'a-retire-p', status: 'deferred', blockers: [{ subject: { kind: 'code.repository', key: { name: 'repo-a' } }, role: 'edge', edge: 'code.imports', child: 'code.imports', reason: 'dependency', counterpart: { kind: 'code.repository', key: { name: 'repo-b' } } }] }],
  );
  const retiringQ = receipt(
    [{ key: 'b-retire-q', operation: { removals: [{ kind: 'code.repository', key: { name: 'repo-b' } }] } }],
    [{ key: 'b-retire-q', status: 'deferred' }],
  );
  const entries = [orderOf('a-retire-p', retiringP), orderOf('b-retire-q', retiringQ)];
  // Replaying A first would stop at P even though B frees it: the recorded edge orders B first.
  expect(orderDeferredGroups(entries).map((one) => one.groupKey)).toEqual(['b-retire-q', 'a-retire-p']);
  // An answer that recorded no blocker names no relationship, and the code-point order stands instead of a guess.
  const unanswered = receipt([{ key: 'a-retire-p', operation: { removals: [{ kind: 'code.repository', key: { name: 'repo-a' } }] } }], [{ key: 'a-retire-p', status: 'deferred' }]);
  expect(orderDeferredGroups([orderOf('a-retire-p', unanswered), orderOf('b-retire-q', retiringQ)]).map((one) => one.groupKey)).toEqual(['a-retire-p', 'b-retire-q']);
});

test('a group that retires a child runs before the group a restrict role holds through that child', () => {
  const held = receipt(
    [{ key: 'a-parent', operation: { removals: [repository] } }],
    [{ key: 'a-parent', status: 'deferred', blockers: [{ subject: repository, role: 'code.directory-repository', edge: 'code.directory-repository', child: 'code.directory', reason: 'restrict' }] }],
  );
  const retiringChild = receipt([{ key: 'z-child', operation: { removals: [directory] } }], [{ key: 'z-child', status: 'deferred' }]);
  expect(orderDeferredGroups([orderOf('a-parent', held), orderOf('z-child', retiringChild)]).map((one) => one.groupKey)).toEqual(['z-child', 'a-parent']);
  // Another repository stands at the same depth as the blocked parent and is no child of it: the recorded identity
  // decides, never a scalar key that answers both.
  const elsewhereRoot = receipt([{ key: 'z-other', operation: { removals: [elsewhere] } }], [{ key: 'z-other', status: 'deferred' }]);
  expect(orderDeferredGroups([orderOf('a-parent', held), orderOf('z-other', elsewhereRoot)]).map((one) => one.groupKey)).toEqual(['a-parent', 'z-other']);
});

test('a group a blocked group still waits for runs first even where its name sorts later', () => {
  // The child is retired at depth 1 and the parent at depth 0: depth alone already orders them, and the dependency read
  // from the recorded blocker must not make that order wait for anything.
  const held = receipt(
    [{ key: 'a-parent', operation: { removals: [repository] } }, { key: 'b-child', operation: { removals: [directory] } }],
    [{ key: 'a-parent', status: 'deferred', blockers: [{ subject: repository, role: 'code.directory-repository', edge: 'code.directory-repository', child: 'code.directory', reason: 'restrict' }] }, { key: 'b-child', status: 'deferred' }],
  );
  expect(orderDeferredGroups([orderOf('a-parent', held), orderOf('b-child', held)]).map((one) => one.groupKey)).toEqual(['b-child', 'a-parent']);
});

/** One recorder: the stage's own execution over a seam that records the references it is handed. */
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

test('the barrier replays the groups in the order the reader answered, never one of its own', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  // The reader's answer is the order: a stage that sorted again would replay `repo` first and a `restrict` role would
  // stop it at the parent.
  const opened = barrier([group('file'), group('edge'), group('repo')], () => ({ status: 'applied', written: 2 }));
  expect(await stage.execute(barrierUnit, opened.context)).toEqual({ outcome: 'draft' });
  expect(opened.replayed).toEqual(['file', 'edge', 'repo']);
  expect(opened.outcomes).toEqual([{ plugin: FINALIZE_RETIREMENTS_UNIT, kind: FINALIZE_RETIREMENTS_UNIT, outcome: 'completed', produced: 0, end: 'complete', problems: 0 }]);
});

test('a group the graph still holds ends the barrier with the subject and the role or edge that holds it', async () => {
  const stage = createPluginTurnStage({ manifest: { file: '/product/kinds.yaml', kinds: new Map(), plugins: new Map() } } as unknown as PluginTurnWiring);
  const opened = barrier([
    group('directory'),
    group('repo'),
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
    openDeferred: async () => [group('file'), group('repo')],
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
