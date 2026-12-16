/**
 * The phase record of a fill attempt and the replay of its refusal (ALX-3711): every command the agent asks lands in
 * the run's own trace with the phase it belongs to and the identity of the attempt it ran under, its answer carries
 * the coverage, the UID, the line range, the evidence base and the receipt a reader would otherwise open the graph
 * for, and a refusal keeps its real command line and the request it was sent so the same request answers the same
 * machine code and path again on a clean snapshot — with no model anywhere in the replay.
 *
 * The record's own contract is checked here as well: a secret-named value never reaches the file, the folder is
 * `0700` and its files `0600`, and a unit's file states its cut when it passes the records or bytes it holds.
 *
 * The fixture is a product the test makes itself: a store folder, a trace opened by `openTrace`, and the attempt's
 * own loopback listener from `startFillRunHttp`. No agent process, no provider request.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  AGENT_FAILURE_CUT_SCHEMA, AGENT_FAILURE_SCHEMA, AgentPhaseRecorder, AgentRefusals, agentCommandFacts,
  agentPhaseOfTool, keptArgv, keptInput, type AgentCommandOutcome,
} from '../src/fill/agent-phase.js';
import { agentExchangeFolder, agentFailureFolder } from '../src/fill/run-records.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { closeTrace, openTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { startAgentGraph } from '../src/fill/attempt-api.js';
import type { FillCommandPort } from '../src/fill/commands/port.js';
import { createTestDatabaseOwner } from './test-database.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';

function folder(): string {
  return mkdtempSync(join(tmpdir(), 'madarch-agent-phase-'));
}

/** The spans one trace wrote, read back as the reader reads a recorded run. */
function spansOf(file: string, name: string): readonly { attributes: Record<string, unknown> }[] {
  return readTraceSpans(file).filter((span) => span.name === name) as unknown as readonly { attributes: Record<string, unknown> }[];
}

describe('the phase of one command of a fill attempt', () => {
  test('every command the attempt offers has its phase, and an unknown name is marked unknown', () => {
    const phases: Record<string, string> = {
      ls: 'discover', show: 'discover', grep: 'read', cat: 'read',
      open_question: 'write', report_problem: 'write', submit: 'write',
    };
    for (const [tool, phase] of Object.entries(phases)) {
      expect([tool, agentPhaseOfTool(tool)]).toEqual([tool, phase]);
    }
    // A name the vocabulary does not hold is not guessed: the phase says so.
    expect(agentPhaseOfTool('graph_query')).toBe('unknown');
    for (const retired of ['put_entities', 'put_relations', 'retract_facts', 'finish_fill']) {
      expect(agentPhaseOfTool(retired)).toBe('unknown');
    }
    expect(agentPhaseOfTool('something_else')).toBe('unknown');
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
    // The answer's own status is the one the trace states, not a status the recorder works out again.
    const failed = agentCommandFacts('put_entities', { isError: true, answer: undefined, status: 500 });
    expect(failed['http.response.status_code']).toBe(500);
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

  test('the kept command line is the one the agent typed, with secret-named values replaced', () => {
    const kept = keptArgv(['madarch', 'graph', 'search', 'payments', '--limit', '5', '--json']);
    expect(kept).toEqual({ argv: ['madarch', 'graph', 'search', 'payments', '--limit', '5', '--json'], redacted: false });
    expect(keptArgv(['madarch', 'graph', 'search', '--token', 'sk-live-123'])).toEqual({
      argv: ['madarch', 'graph', 'search', '--token', '[redacted]'], redacted: true,
    });
    expect(keptArgv(['madarch', 'graph', 'search', '--api-key=sk-live-123'])).toEqual({
      argv: ['madarch', 'graph', 'search', '--api-key=[redacted]'], redacted: true,
    });
    // A line too long to keep is not kept and is never reconstructed from the route.
    expect(keptArgv(['madarch', 'graph', ...Array.from({ length: 80 }, (_, index) => `w${String(index)}`)]).argv).toBeUndefined();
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
      const write = recorder.begin({ command: 'fill/report_problem', tool: 'report_problem', stdin: '{"entities":[]}' });
      write.answer({ isError: false, answer: { data: { receipt: 'r-1', items: [{ index: 0, status: 'accepted', uid: 'uid-1' }] } } });
      answer('graph_overview', { isError: false, answer: { data: { kinds: [{}, {}] } } });
      const finish = recorder.begin({ command: 'fill/finish_fill', tool: 'finish_fill', stdin: '{"status":"complete"}' });
      finish.answer({ isError: false, answer: { data: { receipt: 'r-2', requestedStatus: 'complete', effectiveStatus: 'complete', acceptedCount: 1, rejectedCount: 0 } } });
      answer('graph_query', { isError: false, answer: { data: {} } });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const events = spansOf(trace.file, 'fill.agent.command');
    expect(events).toHaveLength(6);
    const phases = events.map((span) => span.attributes['madarch.phase']);
    expect(phases).toEqual(['discover', 'read', 'write', 'discover', 'unknown', 'unknown']);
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
      recorder.begin({ command: 'fill/report_problem', tool: 'report_problem', stdin: '{}' })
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
      recorder.begin({
        command: 'fill/report_problem', tool: 'report_problem', stdin,
        argv: ['madarch', 'fill', 'report-problem', '--json'],
      }).answer({ isError: true, answer: { error: { code: 'INVALID_ARGUMENT', path: '/entities/0/evidence', message: 'bad evidence' } }, status: 422 });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const folderOfRun = agentFailureFolder(join(store, 'traces'), 'run-refusal');
    const read = new AgentRefusals(folderOfRun).read();
    expect(read.problems).toEqual([]);
    expect(read.cuts).toEqual([]);
    expect(read.failures).toHaveLength(1);
    expect(read.failures[0]).toMatchObject({
      schema: AGENT_FAILURE_SCHEMA, run: 'run-refusal', unit: 'plugin:doc.file', generation: 1, attempt: 2,
      phase: 'write', command: 'fill/report_problem', tool: 'report_problem',
      argv: ['madarch', 'fill', 'report-problem', '--json'], status: 422,
      input: { stdin, exact: true, redacted: false, bytes: Buffer.byteLength(stdin), digest: expect.stringMatching(/^[0-9a-f]{64}$/u) },
      error: { code: 'INVALID_ARGUMENT', path: '/entities/0/evidence' },
    });
    // The folder is the record's own and private: `0700`, and the file that holds it `0600`.
    expect(statSync(folderOfRun).mode & 0o777).toBe(0o700);
    expect(statSync(join(folderOfRun, readdirSync(folderOfRun)[0]!)).mode & 0o777).toBe(0o600);
    // The exchanges' reader keeps its own folder: a refusal's file is not an exchange record, and no `.json` file
    // of the agent record was added or changed by the phase record.
    expect(readRunAgentExchanges(join(store, 'traces'), 'run-refusal')).toEqual({ units: [], problems: [] });
    expect(existsSync(agentExchangeFolder(join(store, 'traces'), 'run-refusal'))).toBe(false);
  });

  test('submit records the refusal code without the request or raw diagnostic', () => {
    const store = folder();
    try {
      const traces = join(store, 'traces');
      const run = 'run-submit-refusal';
      const recorder = new AgentPhaseRecorder({ identity: { run, unit: 'fixture' }, traces });
      const privateText = 'fixture submission content';
      recorder.begin({
        command: 'api/attempt/submit', tool: 'submit', stdin: JSON.stringify({ vertices: [privateText] }),
        argv: ['submit', privateText],
      }).answer({ isError: true, status: 422, answer: { error: {
        code: 'INVALID_ARGUMENT', path: privateText, message: privateText,
      } } });
      recorder.close();
      const records = agentFailureFolder(traces, run);
      expect(readFileSync(join(records, readdirSync(records)[0]!), 'utf8')).not.toContain(privateText);
      const [failure] = new AgentRefusals(records).read().failures;
      expect(failure).toMatchObject({ phase: 'write', error: { code: 'INVALID_ARGUMENT' }, input: { exact: false } });
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  test('a secret-named value never reaches a refusal file, and the record says it was replaced', () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-secret' });
    const stdin = JSON.stringify({ question: 'what is this', apiKey: 'sk-live-123', nested: { password: 'hunter2', note: 'keep me' } });
    try {
      const recorder = new AgentPhaseRecorder({
        identity: { run: 'run-secret', unit: 'plugin:doc.file' },
        traces: join(store, 'traces'),
      });
      recorder.begin({ command: 'fill/open_question', tool: 'open_question', stdin })
        .answer({ isError: true, answer: { error: { code: 'INVALID_ARGUMENT', path: '/question' } }, status: 422 });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const folderOfRun = agentFailureFolder(join(store, 'traces'), 'run-secret');
    const file = join(folderOfRun, readdirSync(folderOfRun)[0]!);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('sk-live-123');
    expect(text).not.toContain('hunter2');
    expect(text).toContain('[redacted]');
    expect(text).toContain('keep me');
    const record = new AgentRefusals(folderOfRun).read().failures[0]!;
    expect(record.input).toMatchObject({ redacted: true, exact: false });
    expect(JSON.parse(record.input.stdin!)).toEqual({ question: 'what is this', apiKey: '[redacted]', nested: { password: '[redacted]', note: 'keep me' } });
    // A request that is not one JSON value is stated by size and digest, and its bytes are not kept.
    expect(keptInput('token=sk-live-123 not json')).toMatchObject({ redacted: false, exact: false, reason: expect.stringContaining('not one JSON value') });
    expect(keptInput('token=sk-live-123 not json').stdin).toBeUndefined();
  });

  test("a unit's file holds its bound and states the cut when it passes it", () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-bulk' });
    try {
      const recorder = new AgentPhaseRecorder({
        identity: { run: 'run-bulk', unit: 'plugin:doc.file' },
        traces: join(store, 'traces'),
      });
      for (let index = 0; index < 210; index += 1) {
        recorder.begin({ command: 'fill/report_problem', tool: 'report_problem', stdin: JSON.stringify({ index }) })
          .answer({ isError: true, answer: { error: { code: 'INVALID_ARGUMENT', path: `/entities/${String(index)}` } }, status: 422 });
      }
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const folderOfRun = agentFailureFolder(join(store, 'traces'), 'run-bulk');
    const read = new AgentRefusals(folderOfRun).read();
    expect(read.problems).toEqual([]);
    expect(read.failures).toHaveLength(200);
    expect(read.cuts).toHaveLength(1);
    expect(read.cuts[0]).toMatchObject({ schema: AGENT_FAILURE_CUT_SCHEMA, run: 'run-bulk', unit: 'plugin:doc.file', records: 200 });
    expect(read.cuts[0]!.reason).toContain('200');
    expect(statSync(join(folderOfRun, readdirSync(folderOfRun)[0]!)).size).toBeLessThanOrEqual(1_024 * 1_024);
  });
});

const QUESTION_ROUTE = 'api/fill-runs/:run/units/:unit/open-question';
const questionPort: FillCommandPort = {
  contract: EMPTY_CONTRACT, revision: 'fixture', relations: [], canRetract: false, canAsk: true,
  async execute() { return { status: 'opened', uid: 'fixture' }; },
};

async function attempt(folder: string, phases: AgentPhaseRecorder, commands = questionPort) {
  const owner = await createTestDatabaseOwner();
  const { run, unit } = phases.identity;
  const listener = startAgentGraph({ owner, folder }, { runId: run, unitId: unit, phases, commands });
  return {
    ...listener.endpoint,
    async close() {
      await listener.close();
      await owner.close();
    },
  };
}

describe('the replay of a recorded refusal', () => {
  test('the same request answers the same machine code and path on a clean snapshot, with no model', async () => {
    const identity = { run: 'run-replay', unit: 'plugin:doc.file', generation: 1, attempt: 1 } as const;
    const requested = { target: { kind: 'doc.file', key: { name: 'x' } }, question: 'é'.repeat(513) };
    const snapshotA = folder();
    const snapshotB = folder();
    const record = (() => {
      const traces = join(snapshotA, 'traces');
      const recorder = new AgentPhaseRecorder({ identity, traces });
      const event = recorder.begin({ command: QUESTION_ROUTE, tool: 'open_question', stdin: JSON.stringify(requested) });
      event.answer({
        isError: true,
        answer: { error: { code: 'INVALID_ARGUMENT', path: '/question', message: 'The arguments do not match the command.' } },
        status: 400,
      });
      recorder.close();
      const read = new AgentRefusals(agentFailureFolder(traces, 'run-replay')).read();
      expect(read.problems).toEqual([]);
      expect(read.failures).toHaveLength(1);
      return read.failures[0]!;
    })();
    expect(record.error?.path).toBe('/question');
    // A clean snapshot: a second store with its own attempt of the same identity, and nothing of the first run kept.
    const snapshotBAttempt = await attempt(snapshotB, new AgentPhaseRecorder({ identity, traces: join(snapshotB, 'traces') }));
    try {
      const replayed = await new AgentRefusals(agentFailureFolder(join(snapshotA, 'traces'), 'run-replay')).replay(record, snapshotBAttempt);
      expect(replayed.status).toBe(400);
      expect(replayed.code).toBe('INVALID_ARGUMENT');
      expect(replayed.path).toBe('/question');
      expect(replayed.exact).toBe(true);
      expect(replayed.same).toBe(true);
    } finally {
      await snapshotBAttempt.close();
    }
    // Another unit's attempt is not the authority the refusal stood under: its listener refuses the request rather
    // than answering under another unit, so the replay cannot borrow it.
    const foreign = await attempt(snapshotB, new AgentPhaseRecorder({ identity: { ...identity, unit: 'plugin:other.kind' }, traces: join(snapshotB, 'traces') }));
    try {
      const replayed = await new AgentRefusals(agentFailureFolder(join(snapshotA, 'traces'), 'run-replay')).replay(record, foreign);
      expect(replayed.status).toBe(409);
      expect(replayed.code).toBe('ATTEMPT_MISMATCH');
      expect(replayed.same).toBe(false);
    } finally {
      await foreign.close();
    }
    rmSync(snapshotA, { recursive: true, force: true });
    rmSync(snapshotB, { recursive: true, force: true });
  });

  test('a refusal the record could not keep a request for is stated, not replayed', async () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-keep-none' });
    try {
      const recorder = new AgentPhaseRecorder({ identity: { run: 'run-keep-none', unit: 'plugin:doc.file' }, traces: join(store, 'traces') });
      recorder.begin({ command: QUESTION_ROUTE, tool: 'open_question', stdin: 'not a JSON value' })
        .answer({ isError: true, inputError: 'Expected one JSON value.', answer: undefined, status: 400 });
      recorder.close();
    } finally {
      closeTrace(trace);
    }
    const read = new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-keep-none')).read();
    expect(read.failures).toHaveLength(1);
    expect(read.failures[0]!.status).toBe(400);
    expect(read.failures[0]!.input).toMatchObject({ exact: false, reason: expect.stringContaining('not one JSON value') });
    const listener = await attempt(store, new AgentPhaseRecorder({ identity: { run: 'run-keep-none', unit: 'plugin:doc.file' }, traces: join(store, 'traces') }));
    try {
      await expect(new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-keep-none')).replay(read.failures[0]!, listener))
        .rejects.toThrow(/keeps no request/u);
    } finally {
      await listener.close();
    }
    rmSync(store, { recursive: true, force: true });
  });

  test("a dispatcher's own failure keeps the status it answered, and a replay answers it again", async () => {
    const store = folder();
    const identity = { run: 'run-internal', unit: 'plugin:doc.file', generation: 1, attempt: 1 } as const;
    const trace = openTrace({ store, runId: 'run-internal' });
    const recorder = new AgentPhaseRecorder({ identity, traces: join(store, 'traces') });
    const commands: FillCommandPort = { ...questionPort, async execute() { throw new Error('the writer refused the command'); } };
    const listener = await attempt(store, recorder, commands);
    try {
      const refused = await fetch(new URL('/api/fill-runs/run-internal/units/plugin%3Adoc.file/open-question', listener.url), {
        method: 'POST', headers: { authorization: `Bearer ${listener.token}` }, body: '{"target":{"kind":"doc.file","key":{"name":"x"}},"question":"short"}',
      });
      expect(refused.status).toBe(500);
      expect(await refused.json()).toMatchObject({ error: { code: 'INTERNAL' } });
    } finally {
      await listener.close();
      recorder.close();
      closeTrace(trace);
    }
    const read = new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-internal')).read();
    expect(read.problems).toEqual([]);
    expect(read.failures).toHaveLength(1);
    expect(read.failures[0]!.status).toBe(500);
    expect(read.failures[0]!.error?.code).toBe('INTERNAL');
    // The clean attempt is a second listener of the same attempt identity, over the same failure the writer raised.
    const clean = await attempt(store, new AgentPhaseRecorder({ identity }), commands);
    try {
      const replayed = await new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-internal')).replay(read.failures[0]!, clean);
      expect(replayed.status).toBe(500);
      expect(replayed.code).toBe('INTERNAL');
      expect(replayed.same).toBe(true);
    } finally {
      await clean.close();
    }
    rmSync(store, { recursive: true, force: true });
  });
});

describe('the attempt listener records what the agent asked', () => {
  test('a successful problem report records its real response envelope', async () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-report' });
    const recorder = new AgentPhaseRecorder({ identity: { run: 'run-report', unit: 'plugin:doc.file' }, traces: join(store, 'traces') });
    const commands: FillCommandPort = { ...questionPort, async execute() { return { status: 'accepted' }; } };
    const listener = await attempt(store, recorder, commands);
    try {
      const body = { place: { target: { kind: 'doc.file', key: { path: 'a.md' } }, line: 1 }, message: 'Unreadable source' };
      const response = await fetch(new URL('/api/fill-runs/run-report/units/plugin%3Adoc.file/report-problem', listener.url), {
        method: 'POST', headers: { authorization: 'Bearer ' + listener.token, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { status: 'accepted' } });
    } finally { await listener.close(); recorder.close(); closeTrace(trace); }
    expect(spansOf(trace.file, 'fill.agent.command')[0]?.attributes).toMatchObject({
      'madarch.phase': 'write', 'madarch.ok': true, 'madarch.tool': 'report_problem',
    });
  });
  test('the listener writes the phase event, keeps the real argv, and a refusal keeps the standard input it was sent', async () => {
    const store = folder();
    const trace = openTrace({ store, runId: 'run-listener' });
    const recorder = new AgentPhaseRecorder({
      identity: { run: 'run-listener', unit: 'plugin:doc.file', generation: 1, attempt: 1 },
      traces: join(store, 'traces'),
    });
    const question = '{ "target": {"kind":"doc.file","key":{"name":"x"}}, "question": "" }\n';
    const argv = ['fill', 'unit', 'open-question', '--stdin', '--json'];
    const listener = await attempt(store, recorder);
    const clean = await attempt(store, new AgentPhaseRecorder({ identity: recorder.identity }));
    const cli = ['ls', '--type', 'not an extension', '--json'];
    try {
      const child = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...cli], {
        env: { ...process.env, MADARCH_API_URL: listener.url, MADARCH_RUN_TOKEN: listener.token },
        stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      });
      const [code, answer] = await Promise.all([child.exited, new Response(child.stdout).json(), new Response(child.stderr).text()]);
      expect(code).toBe(2);
      expect(answer).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/type' } });

      const writeChild = Bun.spawn([process.execPath, 'scripts/madarch.ts', ...argv], {
        env: {
          ...process.env, MADARCH_API_URL: listener.url, MADARCH_RUN_TOKEN: listener.token,
          MADARCH_RUN_ID: listener.runId, MADARCH_UNIT_ID: listener.unitId,
        },
        stdin: new Blob([question]), stdout: 'pipe', stderr: 'pipe',
      });
      const [writeCode, writeAnswer] = await Promise.all([
        writeChild.exited, new Response(writeChild.stdout).json(), new Response(writeChild.stderr).text(),
      ]);
      expect(writeCode).toBe(2);
      expect(writeAnswer).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/question' } });

      const refusals = new AgentRefusals(agentFailureFolder(join(store, 'traces'), 'run-listener'));
      const [search, write] = refusals.read().failures;
      expect(search).toMatchObject({ status: 400, command: 'api/attempt/source/ls', method: 'GET', argv: cli });
      expect(await refusals.replay(search!, clean)).toMatchObject({
        status: 400, code: 'INVALID_ARGUMENT', path: '/type', exact: true, same: true,
      });
      expect(write).toMatchObject({ command: QUESTION_ROUTE, method: 'POST', argv, input: { stdin: question, exact: true } });
      expect(await refusals.replay(write!, clean)).toMatchObject({
        status: 400, code: 'INVALID_ARGUMENT', path: '/question', exact: true, same: true,
      });

      const hidden = await fetch(new URL('/api/attempt/source/ls?path=fixtures&apiKey=fixture-secret', listener.url), {
        headers: { authorization: `Bearer ${listener.token}` },
      });
      expect(hidden.status).toBe(400);
      await hidden.text();
      const oldRoute = await fetch(new URL('/graph/search_entities', listener.url), {
        method: 'POST', headers: { authorization: `Bearer ${listener.token}` }, body: '{}',
      });
      expect(oldRoute.status).toBe(404);
      await oldRoute.text();
      const secretRefusal = refusals.read().failures[2];
      expect(secretRefusal?.input).toMatchObject({ exact: false, redacted: true });
      expect(secretRefusal?.input.stdin).toBeUndefined();

    } finally {
      await listener.close();
      await clean.close();
      recorder.close();
      closeTrace(trace);
    }
    const events = spansOf(trace.file, 'fill.agent.command');
    // The clean listener also emits spans for the two replayed requests.
    expect(events.map((span) => span.attributes['madarch.phase'])).toEqual([
      'discover', 'write', 'discover', 'write', 'discover', 'unknown',
    ]);
    expect(events[0]!.attributes).toMatchObject({
      'madarch.argv': cli.join(' '), 'madarch.error.path': '/type', 'http.response.status_code': 400,
    });
    expect(events[1]!.attributes).toMatchObject({ 'madarch.error.code': 'INVALID_ARGUMENT', 'madarch.ok': false, 'http.response.status_code': 400 });
    rmSync(store, { recursive: true, force: true });
  });
});
