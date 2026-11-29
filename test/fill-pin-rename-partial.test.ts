/**
 * A partial root beside a sibling that deferred (decision 0027, PR C of ALX-2101, `barrierReadinessIn`): the sibling\'s
 * confirmed groups may not be replayed over an answer that never finished reading. The owner\'s rule of 2026-11-15 keeps
 * a partial root from blocking the barrier where the run owes nothing; here the run does owe something, so the barrier
 * stands blocked with both facts named, and the run never reports `succeeded`.
 */
import { expect, test } from 'bun:test';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { driveRun, planRun, startRun } from '../src/fill/orchestrator.js';
import { active, BARRIER, seedTree, world } from './fill-pin-rename-fixture.js';

test('a partial root does not let the barrier replay a sibling\'s deferred retirements over it', async () => {
  const opened = await world();
  try {
    // The tree the product held before this run, stated under the tree plugin\'s own source: the run below retires it.
    await seedTree(opened, { repository: 'repo-old', directories: ['src'], files: ['src/main.ts'], markers: [] });
    // The pin moved, and the second plugin answers PARTIAL: its own turn owes no deferred group, but a sibling\'s turn does.
    opened.pin({ repository: 'repo-new', directories: ['src'], files: ['src/main.ts'], markers: [], partial: true });
    expect((await startRun(opened.orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(opened.orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    const driven = await driveRun(opened.orchestrator, { runId: 'run-1' });
    expect(driven.run.state).not.toBe('succeeded');
    const blocked = (await readProgress(opened.owner, 'run-1'))
      .filter((event) => event.unitId === BARRIER && event.kind === 'unit-blocked').map((event) => event.summary).join('\n');
    // Both facts are named: the root that ended partial, and the sibling generation that still holds confirmed groups.
    expect(blocked).toMatch(/required root plugin-turns\/marker:code\.marker generation 1 completed as abstained \(partial\), while root plugin-turns\/tree:code\.(directory|repository) generation 1 holds 1 confirmed deferred group the barrier may not replay over it/u);
    // Nothing was replayed over the partial answer: the barrier wrote no statement of its own, and the old tree stands.
    expect((await readProgress(opened.owner, 'run-1')).filter((event) => event.unitId === BARRIER && event.kind === 'unit-progress')).toEqual([]);
    expect(await active(opened, 'code.repository', 'name', 'repo-old')).toBe(true);
  } finally {
    await opened.close();
  }
}, 120_000);
