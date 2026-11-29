/**
 * A person\'s own `restrict` child under the old repository (decision 0027, PR C of ALX-2101): the barrier finds the
 * retirement still held, names the subject and the role/edge that holds it, and the run never reports `succeeded`. The
 * person\'s rows and the parent they hold stand unchanged, and the next run refuses to inherit the generation that left
 * a confirmed group nothing replayed.
 */
import { expect, test } from 'bun:test';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { planRun, startRun, driveRun } from '../src/fill/orchestrator.js';
import { active, BARRIER, directoryRef, fileRef, fill, world } from './fill-pin-rename-fixture.js';

test('a person\'s own restrict child stops the barrier: the run names the subject and the role and never succeeds', async () => {
  const opened = await world();
  try {
    opened.pin({ repository: 'repo-old', directories: ['src'], files: ['src/main.ts'], markers: [] });
    expect((await fill(opened, 'run-1')).state).toBe('succeeded');
    // A person states their own directory under the old repository: no producer may retire the parent while it stands.
    await opened.owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, opened.contract, '019a0000-0000-7000-8000-0000000000aa');
      await publishGraphDrafts(tx, opened.contract, {
        vertices: [
          { ...directoryRef('docs', 'repo-old'), producer: 'human', producerVersion: '1' },
          { ...fileRef('docs/note.md', 'docs', 'repo-old'), producer: 'human', producerVersion: '1' },
        ],
        removals: [],
      });
    });
    opened.pin({ repository: 'repo-new', directories: ['src'], files: ['src/main.ts'], markers: [] });
    expect((await startRun(opened.orchestrator, { runId: 'run-2' })).ok).toBe(true);
    expect((await planRun(opened.orchestrator, { runId: 'run-2' })).outcome).toBe('planned');
    const driven = await driveRun(opened.orchestrator, { runId: 'run-2' });
    // The barrier found the repository\'s retirement still held: it names the subject, the role, the child and the edge,
    // and the run does not report a success the graph does not hold.
    expect(driven.run.state).not.toBe('succeeded');
    const refused = (await readProgress(opened.owner, 'run-2'))
      .filter((event) => event.unitId === BARRIER && event.kind === 'unit-failed').map((event) => event.summary).join('\n');
    expect(refused).toMatch(/BLOCKED_DEFERRED_GROUP/u);
    expect(refused).toMatch(/code\.repository \{"name":"repo-old"\} is still held by the code\.directory-repository role of a code\.directory through code\.directory-repository/u);
    // The person\'s own rows are intact, and so is the parent they hold.
    expect(await active(opened, 'code.directory', 'path', 'docs')).toBe(true);
    expect(await active(opened, 'code.file', 'path', 'docs/note.md')).toBe(true);
    expect(await active(opened, 'code.repository', 'name', 'repo-old')).toBe(true);
    // A later fill on unchanged pins refuses the inheritance: the generation left a confirmed group nothing replayed.
    expect((await startRun(opened.orchestrator, { runId: 'run-3' })).ok).toBe(true);
    const again = await planRun(opened.orchestrator, { runId: 'run-3' });
    if (again.outcome !== 'planned') throw new Error(`run-3 did not plan: ${JSON.stringify(again)}`);
    expect(again.reused).not.toContain('plugin-turns/tree:code.repository');
  } finally {
    await opened.close();
  }
}, 120_000);
