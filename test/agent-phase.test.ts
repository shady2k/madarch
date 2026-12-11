/**
 * The phase record of a fill attempt and the replay of its refusal (ALX-3711): every command the agent asks lands in
 * the run's own trace with the phase it belongs to and the identity of the attempt it ran under, its answer carries
 * the coverage, the UID, the line range, the evidence base and the receipt a reader would otherwise open the graph
 * for, and a refusal keeps the argv and the standard input that produced it so the same request answers the same
 * machine code and path again on a clean snapshot — with no model anywhere in the replay.
 *
 * The fixture is a product the test makes itself: a store folder, a trace opened by `openTrace`, and the attempt's
 * own loopback listener from `startFillRunHttp`. No agent process, no provider request.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  AGENT_FAILURE_SCHEMA, AgentPhaseRecorder, AgentRefusals, agentArgvOf, agentCommandFacts, agentPhaseOfTool,
  type AgentCommandOutcome,
} from '../src/fill/agent-phase.js';
import { agentExchangeFolder, agentFailureFolder } from '../src/fill/run-records.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { closeTrace, openTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { startFillRunHttp } from '../src/fill/run-http.js';
import { fillCommands } from '../src/fill/commands/dispatch.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';

function folder(): string {
  return mkdtempSync(join(tmpdir(), 'madarch-agent-phase-'));
}

/** The spans one trace wrote, read back as the reader reads a recorded run. */
function spansOf(file: string, name: string): readonly { attributes: Record<string, unknown> }[] {
  return readTraceSpans(file).filter((span) => span.name === name) as unknown as readonly { attributes: Record<string, unknown> }[];
}

describe('the phase of one command of a fill attempt', () => {
  test('every command the attempt offers has its phase and its argv, and an unknown name is marked unknown', () => {
    const phases: Record<string, string> = {
      graph_overview: 'discover', search_entities: 'discover',
      get_entities: 'read', read_text: 'read', graph_text: 'read',
      put_entities: 'write', put_relations: 'write', retract_facts: 'write', open_question: 'write', report_problem: 'write',
      finish_fill: 'finish',
    };
    for (const [tool, phase] of Object.entries(phases)) {
      expect([tool, agentPhaseOfTool(tool)]).toEqual([tool, phase]);
      expect([tool, agentArgvOf(`fill/${tool}`) ?? agentArgvOf(`graph/${tool}`)]).not.toEqual([tool, undefined]);
    }
    // A name the vocabulary does not hold is not guessed: the phase says so, and no argv is invented for it.
    expect(agentPhaseOfTool('graph_query')).toBe('unknown');
    expect(agentPhaseOfTool('something_else')).toBe('unknown');
    expect(agentArgvOf('graph/not_a_command')).toBeUndefined();
    // The scoped CLI names each read differently from the attempt's own tool name, and the record keeps that argv.
    expect(agentArgvOf('graph/search_entities')).toEqual(['madarch', 'graph', 'search', '--json']);
    expect(agentArgvOf('fill/put_entities')).toEqual(['madarch', 'fill', 'put-entities', '--json']);
    expect(agentArgvOf('graph/describe')).toEqual(['madarch', 'graph', 'describe', '--json']);
    expect(agentArgvOf('fill/describe')).toEqual(['madarch', 'fill', 'describe', '--json']);
  });

  test('a search answers its coverage and its count, a text read its UID, range and evidence base', () => {
    const search = agentCommandFacts('search_entities', {
      isError: false,
      answer: { data: { hits: [{}, {}], total: 7, coverage: { graph: 'complete', sourceText: 'partial', excludedReasons: ['PINNED_TEXT_INDEX_UNAVAILABLE'] } } },
    });
    expect(search).toMatchObject({
      'http.response.status_code': 200, 'madarch.hits.total': 7, 'madarch.hits.page': 2,
      'madarch.coverage.graph': 'complete', 'madarch.coverage.sourceText': 'partial',
      'madarch.coverage.excluded': 'PINNED_TEXT_INDEX_UNAVAILABLE',
    });
    const text = agentCommandFacts('read_text', {
      isError: false,
      answer: { data: {
        ref: { uid: 'uid-1' }, kind: 'doc.file', field: 'source', text: 'one\ntwo',
        range: { lineStart: 4, lineEnd: 9 },
        evidenceBase: { target: { uid: 'blob-1' }, path: 'docs/a.md', commit: 'abc', digest: 'sha256:ff' },
      } },
    });
    expect(text).toMatchObject({
      'madarch.uid': 'uid-1', 'madarch.range.start': 4, 'madarch.range.end': 9,
      'madarch.evidence.base': 'docs/a.md@sha256:ff', 'madarch.evidence.uid': 'blob-1', 'madarch.evidence.commit': 'abc',
    });
    // A refusal names its machine code and the path of the field the agent must correct.
    const refused = agentCommandFacts('put_entities', {
      isError: true,
      answer: { error: { code: 'INVALID_ARGUMENT', path: '/entities/0/evidence', message: 'bad evidence' } },
    });
    expect(refused).toMatchObject({
      'http.response.status_code': 422, 'madarch.error.code': 'INVALID_ARGUMENT', 'madarch.error.path': '/entities/0/evidence',
    });
    const malformed = agentCommandFacts('search_entities', { isError: true, inputError: 'Expected one JSON value.', answer: undefined });
    expect(malformed).toMatchObject({ 'http.response.status_code': 400, 'madarch.error.code': 'INVALID_ARGUMENT' });
  });

  test('a write states its receipt, the rows it accepted and the ones it refused with their UID and place', () => {
    const facts = agentCommandFacts('put_entities', {
      isError: false,
      answer: {
        receipt: 'r-9', committed: 2,
        items: [
          { index: 0, status: 'accepted', uid: 'uid-a' },
          { index: 1, status: 'duplicate', uid: 'uid-b' },
          { index: 2, status: 'rejected', code: 'EVIDENCE_INVALID', path: '/entities/2/evidence' },
        ],
      },
    });
    expect(facts).toMatchObject({
      'madarch.receipt': 'r-9', 'madarch.receipt.rows': 3, 'madarch.receipt.accepted': 1,
      'madarch.receipt.duplicate': 1, 'madarch.receipt.rejected': 1, 'madarch.receipt.uids': 'uid-a,uid-b',
      'madarch.receipt.rejected.rows': '2:EVIDENCE_INVALID:/entities/2/evidence',
    });
  });
});

describe('the phase record of one attempt', () => {
  test('each event lands in its phase under the attempt identity, and the recorded trace alone states the facts', () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-phases' });
    try {
      const recorder = new AgentPhaseRecorder({
        identity: { run: 'run-phases', unit: 'plugin:doc.file', generation: 2, attempt: 3 },
        traces: join(store, 'traces'),
      });
      const answer = (tool: string, outcome: AgentCommandOutcome) => {
        const event = recorder.begin({ command: `graph/${tool}`, tool, stdin: '{}' });
        event.answer(outcome);
      };
      answer('search_entities', { isError: false, answer: { data: { hits: [{}], total: 1, coverage: { graph: 'complete', sourceText: 'complete', excludedReasons: [] } } } });
      answer('read_text', { isError: false, answer: { data: { ref: { uid: 'uid-1' }, range: { lineStart: 2, lineEnd: 3 }, evidenceBase: { target: { uid: 'blob-1' }, path: 'a.md', digest: 'sha256:ff' } } } });
      const write = recorder.begin({ command: 'fill/put_entities', tool: 'put_entities', stdin: '{"entities":[]}' });
      write.answer({ isError: false, answer: { receipt: 'r-1', items: [{ index: 0, status: 'accepted', uid: 'uid-1' }] } });
      answer('graph_overview', { isError: false, answer: { data: { kinds: [{}, {}] } } });
      const finish = recorder.begin({ command: 'fill/finish_fill', tool: 'finish_fill', stdin: '{"status":"complete"}' });
      finish.answer({ isError: false, answer: { receipt: 'r-2', requestedStatus: 'complete', effectiveStatus: 'complete', acceptedCount: 1, rejectedCount: 0 } });
      answer('graph_query', { isError: false, answer: { data: {} } });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const events = spansOf(trace.file, 'fill.agent.command');
    expect(events).toHaveLength(6);
    const phases = events.map((span) => span.attributes['madarch.phase']);
    expect(phases).toEqual(['discover', 'read', 'write', 'discover', 'finish', 'unknown']);
    for (const span of events) {
      expect(span.attributes).toMatchObject({
        'madarch.run': 'run-phases', 'madarch.unit': 'plugin:doc.file', 'madarch.generation': 2, 'madarch.attempt': 3,
        'madarch.ok': true,
      });
    }
    const search = events[0]!;
    expect(search.attributes).toMatchObject({ 'madarch.coverage.sourceText': 'complete', 'madarch.hits.total': 1 });
    const text = events[1]!;
    expect(text.attributes).toMatchObject({ 'madarch.uid': 'uid-1', 'madarch.range.start': 2, 'madarch.range.end': 3, 'madarch.evidence.base': 'a.md@sha256:ff' });
    const written = events[2]!;
    expect(written.attributes).toMatchObject({ 'madarch.receipt': 'r-1', 'madarch.receipt.accepted': 1, 'madarch.receipt.uids': 'uid-1' });
    const ended = events[4]!;
    expect(ended.attributes).toMatchObject({ 'madarch.end.requested': 'complete', 'madarch.end.effective': 'complete' });
    // A command the vocabulary does not name is marked, never guessed into a phase.
    expect(events[5]!.attributes).toMatchObject({ 'madarch.phase': 'unknown', 'madarch.phase.unmapped': true });
    // No refusal was recorded, so the failure folder is not there and the exchanges' own record is untouched.
    expect(readdirSync(join(store, 'traces')).some((name) => name.endsWith('.failures'))).toBe(false);
  });

  test('the stop reason stands beside the phase the turn stopped in', () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-stop' });
    try {
      const recorder = new AgentPhaseRecorder({
        identity: { run: 'run-stop', unit: 'plugin:doc.file', generation: 1, attempt: 1 },
        traces: join(store, 'traces'),
      });
      recorder.begin({ command: 'fill/put_entities', tool: 'put_entities', stdin: '{}' })
        .answer({ isError: false, answer: { receipt: 'r', items: [] } });
      recorder.noteStop({ bound: 'tokens', words: 'The fill passed its 200,000-token cap.' });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const stops = spansOf(trace.file, 'fill.agent.stop');
    expect(stops).toHaveLength(1);
    expect(stops[0]!.attributes).toMatchObject({
      'madarch.phase': 'write', 'madarch.stop.bound': 'tokens',
      'madarch.stop': 'The fill passed its 200,000-token cap.',
      'madarch.run': 'run-stop', 'madarch.unit': 'plugin:doc.file', 'madarch.generation': 1, 'madarch.attempt': 1,
    });
  });

  test('a refusal is kept with its argv and standard input, and the exchange record beside it still reads', () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-refusal' });
    const stdin = '{"entities":[{"key":{"name":"x"}}]}';
    try {
      const recorder = new AgentPhaseRecorder({
        identity: { run: 'run-refusal', unit: 'plugin:doc.file', generation: 1, attempt: 2 },
        traces: join(store, 'traces'),
      });
      recorder.begin({ command: 'fill/put_entities', tool: 'put_entities', stdin })
        .answer({ isError: true, answer: { error: { code: 'INVALID_ARGUMENT', path: '/entities/0/evidence', message: 'bad evidence' } } });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const folderOfRun = agentFailureFolder(join(store, 'traces'), 'run-refusal');
    const read = new AgentRefusals(folderOfRun).read();
    expect(read.problems).toEqual([]);
    expect(read.failures).toHaveLength(1);
    expect(read.failures[0]).toMatchObject({
      schema: AGENT_FAILURE_SCHEMA, run: 'run-refusal', unit: 'plugin:doc.file', generation: 1, attempt: 2,
      phase: 'write', command: 'fill/put_entities', tool: 'put_entities',
      argv: ['madarch', 'fill', 'put-entities', '--json'], stdin, status: 422,
      error: { code: 'INVALID_ARGUMENT', path: '/entities/0/evidence' },
    });
    // The exchanges' reader keeps its own folder: a refusal's file is not an exchange record, and no `.json` file
    // of the agent record was added or changed by the phase record.
    expect(readRunAgentExchanges(join(store, 'traces'), 'run-refusal')).toEqual({ units: [], problems: [] });
    expect(existsSync(agentExchangeFolder(join(store, 'traces'), 'run-refusal'))).toBe(false);
  });
});

describe('the replay of a recorded refusal', () => {
  /** An attempt's listener over the fill commands' own dispatch, with a refusal a test can rely on. */
  function attempt(run: string): { url: string; token: string; close(): Promise<void> } {
    const commands = fillCommands({
      contract: EMPTY_CONTRACT, revision: 'fixture', relations: [], canRetract: false, canAsk: true,
      async execute() { return { accepted: true }; },
    });
    return startFillRunHttp(run, undefined, async (_command, input) => await commands.call('open_question', input));
  }

  test('the same argv and standard input answer the same machine code and path on a clean snapshot, with no model', async () => {
    const requested = { target: { kind: 'doc.file', key: { name: 'x' } }, question: 'é'.repeat(513) };
    const snapshotA = folder();
    const record = (() => {
      const traces = join(snapshotA, 'traces');
      const recorder = new AgentPhaseRecorder({ identity: { run: 'run-replay', unit: 'plugin:doc.file', generation: 1, attempt: 1 }, traces });
      const event = recorder.begin({ command: 'fill/open_question', tool: 'open_question', stdin: JSON.stringify(requested) });
      event.answer({
        isError: true,
        answer: { error: { code: 'INVALID_ARGUMENT', path: '/question', message: 'The arguments do not match the command.' } },
      });
      recorder.close();
      const read = new AgentRefusals(agentFailureFolder(traces, 'run-replay')).read();
      expect(read.problems).toEqual([]);
      expect(read.failures).toHaveLength(1);
      return read.failures[0]!;
    })();
    expect(record.error?.path).toBe('/question');
    // A clean snapshot: a second store, a second listener over the same dispatch, and nothing of the first run kept.
    const snapshotB = folder();
    const replayAttempt = attempt('run-replay');
    try {
      const replayed = await new AgentRefusals(agentFailureFolder(join(snapshotA, 'traces'), 'run-replay')).replay(record, {
        endpoint: { url: replayAttempt.url, token: replayAttempt.token },
        identity: { run: 'run-replay', unit: 'plugin:doc.file', generation: 1, attempt: 1 },
      });
      expect(replayed.status).toBe(422);
      expect(replayed.code).toBe('INVALID_ARGUMENT');
      expect(replayed.path).toBe('/question');
      expect(replayed.same).toBe(true);
    } finally {
      await replayAttempt.close();
    }
    // Another unit's attempt answers under another authority: that is not the refusal's replay, and it is refused.
    const foreign = attempt('run-replay');
    try {
      await expect(new AgentRefusals(agentFailureFolder(join(snapshotA, 'traces'), 'run-replay')).replay(record, {
        endpoint: { url: foreign.url, token: foreign.token },
        identity: { run: 'run-replay', unit: 'plugin:other.kind', generation: 1, attempt: 1 },
      })).rejects.toThrow(/belongs to unit/);
    } finally {
      await foreign.close();
    }
    rmSync(snapshotA, { recursive: true, force: true });
    rmSync(snapshotB, { recursive: true, force: true });
  });
});

describe('the attempt listener records what the agent asked', () => {
  test('the listener writes the phase event, and a refusal keeps the standard input it was sent', async () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-listener' });
    const recorder = new AgentPhaseRecorder({
      identity: { run: 'run-listener', unit: 'plugin:doc.file', generation: 1, attempt: 1 },
      traces: join(store, 'traces'),
    });
    const question = '{"target":{"kind":"doc.file","key":{"name":"x"}},"question":"short"}';
    const listener = startFillRunHttp('run-listener', undefined, async (command) => {
      // The first command answers a search; the second refuses the question with the path of the field to correct.
      if (command === 'graph/search_entities') {
        return { isError: false, answer: { data: { hits: [{}, {}], total: 2, coverage: { graph: 'complete', sourceText: 'unavailable', excludedReasons: ['PINNED_TEXT_INDEX_UNAVAILABLE'] } } } };
      }
      return { isError: true, answer: { error: { code: 'INVALID_ARGUMENT', path: '/question', message: 'too long' } } };
    }, { phases: recorder });
    try {
      const search = await fetch(new URL('/graph/search_entities', listener.url), {
        method: 'POST', headers: { authorization: `Bearer ${listener.token}` }, body: '{"query":"payments"}',
      });
      expect(search.status).toBe(200);
      const refused = await fetch(new URL('/fill/open_question', listener.url), {
        method: 'POST', headers: { authorization: `Bearer ${listener.token}` }, body: question,
      });
      expect(refused.status).toBe(422);
    } finally {
      await listener.close();
      recorder.close();
      closeTrace(trace);
    }
    const events = spansOf(trace.file, 'fill.agent.command');
    expect(events.map((span) => span.attributes['madarch.phase'])).toEqual(['discover', 'write']);
    expect(events[0]!.attributes).toMatchObject({ 'madarch.hits.total': 2, 'madarch.coverage.excluded': 'PINNED_TEXT_INDEX_UNAVAILABLE', 'madarch.ok': true });
    expect(events[1]!.attributes).toMatchObject({ 'madarch.error.code': 'INVALID_ARGUMENT', 'madarch.error.path': '/question', 'madarch.ok': false, 'http.response.status_code': 422 });
    // The listener kept the bytes the agent sent, not a value it parsed again: replay answers the same input.
    const refusal = new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-listener')).read().failures[0]!;
    expect(refusal.stdin).toBe(question);
    expect(refusal.argv).toEqual(['madarch', 'fill', 'open-question', '--json']);
    rmSync(store, { recursive: true, force: true });
  });
});
