import { expect, test } from 'bun:test';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { fixture, open } from './plugin-fill-scenario-fixture.js';

test('a real split and join keep the step running and consume no retry', async () => {
  const { owner, run } = await open(fixture('partitioned-repository'));
  const runId = 'partition-step';
  const unitId = 'plugin-turns/scenarios:File';
  const step = async () => {
    const view = await readFillRunDetail(owner, runId, { now: Date.now(), detail: true });
    return view !== null && 'steps' in view ? view.steps.find(step => step.kind === 'File') : undefined;
  };
  try {
    let during: Awaited<ReturnType<typeof step>>;
    const result = await run('File', runId, {
      limits: { retries: 0, maxInFlight: 1 },
      sink: async event => {
        if (event.kind === 'unit-split' && event.unitId === unitId) during = await step();
      },
    });
    const events = (await readProgress(owner, runId)).filter(event => event.unitId === unitId);
    expect(result, events.map(event => event.summary).join('\n')).toMatchObject({ ok: true, state: 'succeeded' });
    expect(events.map(event => event.kind)).toContain('unit-joined');
    if (!result.ok) throw new Error(result.reason);
    expect(result.units.find(unit => unit.unitId === unitId)?.attempts).toBe(2);
    expect([during, await step()]).toEqual([
      expect.objectContaining({ state: 'running', wait: null, attempt: 1, attemptLimit: 1, attemptReason: null }),
      expect.objectContaining({ state: 'settled', wait: null, attempt: 1, attemptLimit: 1, attemptReason: null,
        changes: expect.objectContaining({ availability: 'complete', created: expect.arrayContaining([
          expect.objectContaining({ kind: 'File', journal: expect.objectContaining({ runId, unitId: expect.stringContaining('#') }) }),
        ]) }),
      }),
    ]);
  } finally { await owner.close(); }
});
