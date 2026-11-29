/**
 * The renamed pin, end to end (decision 0027, PR C of ALX-2101): two fills over the mini-graph `fill-pin-rename-fixture.ts`
 * builds — the REAL plugin turn stage, orchestrator, operation host, file listing and the closed deferred seams. A
 * product's repository pin is renamed (`repo-old` → `repo-new`, with `src/main.ts` standing under both, so only the full
 * key-edge identity tells the two files apart). The second fill publishes the new tree, retires the old one through the
 * barrier the stage plans, keeps the immutable evidence vertex, leaves no confirmed deferred group open, and deletes
 * nothing where nothing moved.
 *
 * On the base this case stands on (`5965d385a`) the barrier is wired but never planned: a turn whose retirement the
 * graph still holds fails with `PARENT_DELETE_RESTRICTED` instead of deferring to a finalizer that will finish it.
 */
import { expect, test } from 'bun:test';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { readConfirmedRoots, readOpenDeferred, readProgress } from '../src/graph/fill-orchestration.js';
import { active, BARRIER, currentFacts, directoryRef, fileRef, fill, repositoryRef, world } from './fill-pin-rename-fixture.js';
import { graphFiles, producerEntities } from '../src/graph/plugin-turns.js';

test('the renamed pin publishes the new tree, retires the old one bottom up and leaves nothing deferred', async () => {
  const opened = await world();
  try {
    // A repository the product unlinked and never filled again: its files stand, and the pinned listing never names them.
    await opened.owner.transaction('write', async (tx) => {
      const { binding } = await startupBinding(tx, opened.contract, 'legacy-files', [
        { kind: 'code.repository', properties: ['$exists', 'name'], assert: true, retractOwn: true },
        { kind: 'code.directory', properties: ['$exists', 'path'], assert: true, retractOwn: true },
        { kind: 'code.file', properties: ['$exists', 'path'], assert: true, retractOwn: true },
        { kind: 'code.directory-repository', properties: ['$exists'], assert: true, retractOwn: true },
        { kind: 'code.file-repository', properties: ['$exists'], assert: true, retractOwn: true },
        { kind: 'code.file-directory', properties: ['$exists'], assert: true, retractOwn: true },
      ]);
      bindWriteCapability(tx, binding);
      await publishGraphDrafts(tx, opened.contract, {
        vertices: [
          { ...repositoryRef('repo-legacy'), producer: 'legacy-files', producerVersion: '1' },
          { ...directoryRef('src', 'repo-legacy'), producer: 'legacy-files', producerVersion: '1' },
          { ...fileRef('src/main.ts', 'src', 'repo-legacy'), producer: 'legacy-files', producerVersion: '1' },
        ],
        removals: [],
      });
    });
    // The first fill: the repository the product pinned, its tree, the commit it stands on, and a marker the second plugin holds.
    opened.pin({ repository: 'repo-old', directories: ['src'], files: ['src/main.ts'], commit: 'c0ffee', markers: ['first'] });
    const first = await fill(opened, 'run-1');
    expect(first.state).toBe('succeeded');
    expect(await active(opened, 'code.repository', 'name', 'repo-old')).toBe(true);
    expect(await active(opened, 'code.file', 'path', 'src/main.ts')).toBe(true);
    expect(await active(opened, 'code.commit', 'hash', 'c0ffee')).toBe(true);
    // The old partition identity is selected from the producer's own entities, without any repository read.
    const source = (await opened.owner.run((tx) => tx.query<{ uid: string }>(`SELECT DISTINCT source.uid::text AS uid FROM assertion a
      JOIN edge lineage ON lineage.from_node=a.assertion_id JOIN entity lineage_kind ON lineage_kind.id=lineage.entity_id AND lineage_kind.name='system.assertion-source'
      JOIN node source ON source.id=lineage.to_node JOIN assertion_vertex_subject subject ON subject.assertion_id=a.assertion_id
      JOIN node held ON held.id=(SELECT to_node FROM edge WHERE id=subject.subject_edge_id) WHERE held.key->>'name'='repo-old' LIMIT 1`))).rows[0];
    expect(source).toBeDefined();
    expect((await producerEntities(opened.owner, opened.contract, 'code.repository', source!.uid)).map((entity) => entity.key['name'])).toContain('repo-old');
    // The pinned listing names the run's own repository alone, never the unlinked one.
    const pinned = await graphFiles(opened.owner, opened.contract, { repositories: ['repo-old'] });
    expect(pinned.map((row) => `${row.repository}/${row.path}`)).toEqual(['repo-old/src/main.ts']);
    // The second fill: the pin is renamed, `src/main.ts` stands under the new repository too, and the marker is gone.
    opened.pin({ repository: 'repo-new', directories: ['src'], files: ['src/main.ts'], markers: [] });
    const second = await fill(opened, 'run-2');
    expect(second.state).toBe('succeeded');
    // The new tree, and nothing of the old one: the repository, its directory and its file all left the graph.
    expect(await active(opened, 'code.repository', 'name', 'repo-new')).toBe(true);
    expect(await active(opened, 'code.repository', 'name', 'repo-old')).toBe(false);
    expect(await active(opened, 'code.directory', 'path', 'src')).toBe(true);
    expect(await active(opened, 'code.marker', 'name', 'first')).toBe(false);
    // The immutable evidence vertex is not a fact its producer holds up to date: it stands across the rename.
    expect(await active(opened, 'code.commit', 'hash', 'c0ffee')).toBe(true);
    // The file listing names the run's pin alone: the old repository and the unlinked one are never a file input.
    const moved = await graphFiles(opened.owner, opened.contract, { repositories: ['repo-new'] });
    expect(moved.map((row) => `${row.repository}/${row.path}`)).toEqual(['repo-new/src/main.ts']);
    // Nothing confirmed is still open: the barrier replayed exactly the two groups the turns deferred.
    const notes = (await readProgress(opened.owner, 'run-2')).filter((event) => event.unitId === BARRIER && event.kind === 'unit-progress').map((event) => event.summary);
    expect(notes.join('\n')).toMatch(/the finalizing barrier replayed 2 deferred groups: [1-9][0-9]* statements/u);
    const roots = await readConfirmedRoots(opened.owner, BARRIER, 2);
    expect(roots.length).toBeGreaterThan(0);
    expect(await readOpenDeferred(opened.owner, { runId: 'run-2', unitId: BARRIER, generation: 2, roots })).toEqual([]);
    // The repeat fill on unchanged pins inherits every unit and deletes no current fact of the product.
    const before = await currentFacts(opened);
    const third = await fill(opened, 'run-3');
    expect(third.state).toBe('succeeded');
    expect(third.reused.length).toBeGreaterThan(0);
    expect(await currentFacts(opened)).toEqual(before);
  } finally {
    await opened.close();
  }
}, 120_000);
