import { EMPTY_CONTRACT } from '../src/graph/contract.js';
/**
 * The hard loop breaker of one agent turn (madarch-stm0.15, PR 1 section 2; owner's decision, 2026-11-30): it works
 * whether or not the run has a token bound. The cases here prove the counting before dispatch, the checkpoint that only
 * a committed batch moves, the refusal series that ignores wording, the bounds derived from the unit's plan, and the
 * server that keeps no tool authority once the breaker tripped.
 *
 * No model runs here: the graph server is madarch's own code, and the cases speak its protocol exactly as an agent's
 * session does.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAgentGraph } from '../src/fill/attempt-api.js';
import { TurnBreaker, breakerLimitsOf, type TurnBreakerStop } from '../src/fill/turn-breaker.js';
import type { AgentGraphSource } from '../src/fill/attempt-api.js';
import { parseKinds } from '../src/product/manifest/kinds.js';

/** The folders the cases make, removed when the file ends. */
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/**
 * The smallest manifest whose schema the graph server answers: one product kind with a key and two fields. The owner is
 * a stub that throws when read: a case that reaches the graph at all says so, instead of passing on an empty store.
 */
function source(ownerThatMustNotRun: () => never): AgentGraphSource {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-breaker-'));
  roots.push(folder);
  mkdirSync(join(folder, 'templates'), { recursive: true });
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFileSync(join(folder, 'templates/entity.yaml'), 'template: entity\n');
  const file = join(folder, 'madarch/catalog.yaml');
  const text = 'kinds:\n  demo.page:\n    source: graph\n    title: name\n    key: [name]\n    fields:\n      - { name: name, type: text, producers: [person] }\n      - { name: body, type: text, producers: [person] }\n';
  writeFileSync(file, text);
  const read = parseKinds(text, file, folder);
  expect(read.findings).toEqual([]);
  const owner = new Proxy({} as AgentGraphSource['owner'], { get: () => () => ownerThatMustNotRun() });
  return { owner, folder };
}

async function call(client: ReturnType<typeof startAgentGraph>, path: string) {
  const response = await fetch(new URL(path, client.endpoint.url), {
    headers: { authorization: 'Bearer ' + client.endpoint.token },
  });
  return { isError: !response.ok, text: await response.text() };
}

describe('the bounds of one turn come from the unit plan', () => {
  test('a research allowance raises the idle limit and preserves the total and refusal limits', () => {
    const shape = { kinds: 1, relations: 0, fields: 2 };
    const normal = breakerLimitsOf(shape);
    const limits = breakerLimitsOf({ ...shape, researchCalls: 40 });
    expect(limits).toEqual({ ...normal, idleCalls: 40 });
    const breaker = new TurnBreaker(limits);
    for (let i = 0; i < 40; i++) expect(breaker.beforeToolCall('read_text').allowed).toBe(true);
    const verdict = breaker.beforeToolCall('read_text');
    expect(verdict.stop).toMatchObject({ bound: 'idle-calls', calls: 41, limit: 40 });
    expect(verdict.stop?.message).toContain(`${normal.calls} calls total, 40 between batches, 3 matching refusals`);
    const pause = breaker.cut('budget-pause', 'Late usage crossed the pause threshold');
    expect(pause).toMatchObject({ bound: 'budget-pause', calls: 41 });
    expect(pause.message).toContain(verdict.stop!.message);
    expect(breaker.beforeToolCall('put_entities')).toEqual({ allowed: false, stop: pause });
    expect(breaker.cut('budget-pause', 'A second pause request')).toBe(pause);
  });
  test('a plan that must answer more holds more calls, and the idle series stays under the whole turn', () => {
    const small = breakerLimitsOf({ kinds: 1, relations: 0, fields: 2 });
    const large = breakerLimitsOf({ kinds: 3, relations: 6, fields: 20 });
    expect(large.calls).toBeGreaterThan(small.calls);
    expect(large.idleCalls).toBeGreaterThan(small.idleCalls);
    expect(small.idleCalls).toBeLessThan(small.calls);
    // The derivation is a function of the plan alone: the same plan answers the same bounds.
    expect(breakerLimitsOf({ kinds: 1, relations: 0, fields: 2 })).toEqual(small);
    expect(small.repeatedFailures).toBe(3);
  });

  test('a limit that is no whole positive number is refused with this module, file and site', () => {
    expect(() => new TurnBreaker({ calls: 0, idleCalls: 1, repeatedFailures: 3 })).toThrow(/src\/fill\/turn-breaker\.ts:TurnBreaker: the calls bound is a whole number of 1 or more/u);
  });
});

describe('the breaker counts before dispatch and only a committed batch moves the checkpoint', () => {
  test('every call is counted, its refusal included, and a tripped breaker keeps no authority', () => {
    const breaker = new TurnBreaker({ calls: 2, idleCalls: 2, repeatedFailures: 3 });
    expect(breaker.beforeToolCall('graph_query')).toEqual({ allowed: true });
    expect(breaker.afterToolCall('graph_query', { query: '{ a }' }, { isError: false })).toEqual({ allowed: true });
    expect(breaker.beforeToolCall('graph_query')).toEqual({ allowed: true });
    const third = breaker.beforeToolCall('graph_query');
    expect(third.allowed).toBe(false);
    expect(third.stop?.bound).toBe('calls');
    expect(third.stop?.calls).toBe(3);
    // The tool keeps no authority: the fourth call is refused with the same stop, and the count does not grow.
    const fourth = breaker.beforeToolCall('graph_text');
    expect(fourth.allowed).toBe(false);
    expect(fourth.stop).toEqual(third.stop);
    expect(breaker.calls).toBe(3);
  });

  test('the idle series counts calls without a committed batch, and a checkpoint starts it again', () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 2, repeatedFailures: 3 });
    expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    // A committed batch answers what the calls were for: the series starts again.
    breaker.recordProgressCheckpoint();
    expect(breaker.idleCalls).toBe(0);
    expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    const third = breaker.beforeToolCall('graph_query');
    expect(third.allowed).toBe(false);
    expect(third.stop?.bound).toBe('idle-calls');
  });

  test('a read that is no refusal never clears the idle series: only the checkpoint does', () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 1, repeatedFailures: 3 });
    expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    expect(breaker.afterToolCall('graph_query', { query: '{ a }' }, { isError: false }).allowed).toBe(true);
    const next = breaker.beforeToolCall('graph_query');
    expect(next.allowed).toBe(false);
    expect(next.stop?.bound).toBe('idle-calls');
  });

  test('the same refusal at unchanged inputs trips whatever words the agent wrapped it in', () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 100, repeatedFailures: 3 });
    const args = { query: '{ allDemoPage { edges { node { name } } } }' };
    expect(breaker.afterToolCall('graph_query', args, { isError: true, message: 'src/graph/agent-reads.ts:41: the query names no field' }).allowed).toBe(true);
    expect(breaker.afterToolCall('graph_query', { query: args.query }, { isError: true, message: 'src/graph/agent-reads.ts:41: the query names no field' }).allowed).toBe(true);
    const third = breaker.afterToolCall('graph_query', args, { isError: true, message: 'src/graph/agent-reads.ts:41: the query names no field' });
    expect(third.allowed).toBe(false);
    expect(third.stop?.bound).toBe('repeated-failure');
    expect(third.stop?.tool).toBe('graph_query');
  });

  test('a different refusal, and a checkpoint, each start the series again', () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 100, repeatedFailures: 3 });
    const args = { query: '{ a }' };
    expect(breaker.afterToolCall('graph_query', args, { isError: true, message: 'the query names no field' }).allowed).toBe(true);
    expect(breaker.afterToolCall('graph_query', args, { isError: true, message: 'the query names no field' }).allowed).toBe(true);
    breaker.recordProgressCheckpoint();
    expect(breaker.afterToolCall('graph_query', args, { isError: true, message: 'the query names no field' }).allowed).toBe(true);
    // And a refusal of another reason is not the same repetition.
    expect(breaker.afterToolCall('graph_query', args, { isError: true, message: 'the query is no GraphQL operation' }).allowed).toBe(true);
  });

  test('arguments are normalized by key order, so one call written two ways is one refusal', () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 100, repeatedFailures: 2 });
    expect(breaker.afterToolCall('graph_text', { kind: 'a', key: { digest: 'x' } }, { isError: true, message: 'no such field' }).allowed).toBe(true);
    const second = breaker.afterToolCall('graph_text', { key: { digest: 'x' }, kind: 'a' }, { isError: true, message: 'no such field' });
    expect(second.allowed).toBe(false);
    expect(second.stop?.bound).toBe('repeated-failure');
  });

  test('a cut from outside the call path stops the turn at once, with its own typed reason', () => {
    const breaker = new TurnBreaker({ calls: 10, idleCalls: 10, repeatedFailures: 3 });
    const stop: TurnBreakerStop = breaker.cut('budget-pause', 'the run spent its pause threshold');
    expect(stop.bound).toBe('budget-pause');
    expect(stop.tool).toBeNull();
    expect(breaker.beforeToolCall('graph_schema').allowed).toBe(false);
    expect(breaker.beforeToolCall('graph_schema').stop).toEqual(stop);
    // A cut is final: a checkpoint moves nothing once the turn is cut.
    breaker.recordProgressCheckpoint();
    expect(breaker.stop()).toEqual(stop);
  });
});

describe('the agent graph server keeps no tool authority once the breaker tripped', () => {
  test('the call that crosses is refused, the read behind it does not run, and the caller is told the stop', async () => {
    const trips: TurnBreakerStop[] = [];
    const breaker = new TurnBreaker({ calls: 1, idleCalls: 5, repeatedFailures: 3 });
    let graphReads = 0;
    const opened = startAgentGraph(source(() => {
      graphReads += 1;
      throw new Error('fixture graph read');
    }), { runId: 'breaker', breaker, onTrip: (stop) => trips.push(stop) });
    const client = opened;
    try {
      // Operation metadata is available without spending a graph read call.
      expect((await call(client, '/api/operations')).isError).toBe(false);
      expect((await call(client, '/api/openapi.json')).isError).toBe(false);
      expect(breaker.calls).toBe(0);
      const allowed = await call(client, '/api/attempt/source/show?kind=demo.page');
      expect(allowed.isError).toBe(true);
      expect(allowed.text).toContain('INTERNAL');
      expect(graphReads).toBe(1);
      const refused = await call(client, '/api/attempt/source/show?kind=demo.page');
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('TURN_CUT');
      expect(refused.text).toContain('src/fill/turn-breaker.ts:TurnBreaker');
      expect(graphReads).toBe(1);
      expect(trips.map((stop) => stop.bound)).toEqual(['calls']);
    } finally {
      await opened.close();
    }
  });

  test('a turn cut before its first call asks the graph nothing at all', async () => {
    const breaker = new TurnBreaker({ calls: 10, idleCalls: 10, repeatedFailures: 3 });
    breaker.cut('budget-pause', 'the run spent its pause threshold');
    const opened = startAgentGraph(source(() => { throw new Error('the graph was read under a cut turn'); }), { runId: 'breaker', breaker });
    const client = opened;
    try {
      const refused = await call(client, '/api/attempt/source/show?kind=demo.page');
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('the run spent its pause threshold');
    } finally {
      await opened.close();
    }
  });
});

describe('the bounds follow the unit\'s own work and its refusals (review ALX-2214)', () => {
  test('a unit that reads more kinds is allowed the research that reading takes', () => {
    // One kind, one field and no relations is the smallest agent unit: thirteen useful source reads before its first
    // fact must not stop a working turn (review ALX-2214).
    const bare = breakerLimitsOf({ kinds: 1, relations: 0, fields: 1, inputs: 0 });
    const reading = breakerLimitsOf({ kinds: 1, relations: 0, fields: 1, inputs: 3 });
    expect(reading.idleCalls).toBeGreaterThan(bare.idleCalls);
    expect(bare.idleCalls + 3 * 3).toBe(reading.idleCalls);
    // A turn of thirteen reads is allowed, and one that reads without ever committing still ends.
    const breaker = new TurnBreaker(reading);
    for (let call = 0; call < 13; call += 1) expect(breaker.beforeToolCall('graph_query').allowed).toBe(true);
    expect(breaker.stop()).toBeUndefined();
  });

  test('malformed JSON is a repeated tool failure even when its text changes', async () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 100, repeatedFailures: 2 });
    const calls: string[] = [];
    const opened = startAgentGraph(source(() => { throw new Error('malformed input reached the graph'); }), {
      runId: 'malformed-json', breaker,
      commands: { contract: EMPTY_CONTRACT, revision: 'fixture', relations: [], canAsk: false, canRetract: false,
        execute: async () => { throw new Error('Malformed submission reached the unit'); } }, onToolCall: (tool, isError) => calls.push(`${tool}:${isError}`),
    });
    const request = (body: string) => fetch(new URL('/api/fill-runs/malformed-json/units/malformed-json/report-problem', opened.endpoint.url), {
      method: 'POST', headers: { authorization: 'Bearer ' + opened.endpoint.token }, body,
    });
    try {
      const first = await request('{');
      expect(first.status).toBe(400);
      const firstError = (await first.json() as { error: { code: string; message: string } }).error;
      expect(firstError.code).toBe('INVALID_ARGUMENT');
      expect(firstError.message).toContain('expected object');
      const second = await request('not JSON');
      expect(second.status).toBe(422);
      expect(await second.text()).toContain('TURN_CUT');
      expect(calls).toEqual(['report_problem:true', 'report_problem:true']);
      expect(breaker.stop()?.bound).toBe('repeated-failure');
    } finally {
      await opened.close();
    }
  });

  test('a tool this server does not hold is a call the turn made, and its refusal is part of the series', async () => {
    const breaker = new TurnBreaker({ calls: 100, idleCalls: 2, repeatedFailures: 2 });
    const trips: TurnBreakerStop[] = [];
    const opened = startAgentGraph(source(() => { throw new Error('the graph was read by a tool that does not exist'); }), { runId: 'breaker', breaker, onTrip: (stop) => trips.push(stop) });
    const client = opened;
    try {
      const unknown = () => call(client, '/api/graph/write');
      expect((await unknown()).isError).toBe(true);
      // The call was counted before the error answered it: the idle series moved, and the second identical refusal ends
      // the turn without waiting for an ACP event.
      expect(breaker.calls).toBe(1);
      expect(breaker.idleCalls).toBe(1);
      expect((await unknown()).isError).toBe(true);
      expect(trips.map((stop) => stop.bound)).toEqual(['repeated-failure']);
      expect(breaker.stop()?.bound).toBe('repeated-failure');
    } finally {
      await opened.close();
    }
  });
});
