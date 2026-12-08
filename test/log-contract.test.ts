/**
 * The log line is a contract (ALX-3198): Pino writes the record, and what madarch's log reader
 * (`src/knowledge/logs.ts`) finds in it is the level, the moment, the message, the span of the work that wrote it and
 * the fields the callers name. This file pins that record, so replacing the logger cannot quietly change what a page
 * shows, and pins what a process with no run writes to its own streams.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { log } from '../src/obs/log.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { closeTrace, openTrace, runInTrace, withSpan } from '../src/obs/trace.js';
import { readLogs } from '../src/knowledge/logs.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

interface Record_ { readonly [key: string]: any }
const recordsOf = (file: string): Record_[] => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record_);

describe('one log record', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-log-contract-'));
  roots.push(root);
  const knowledgeRoot = join(root, 'knowledge');
  const store = join(knowledgeRoot, 'shop');
  const run = openTrace({ store, runId: 'fill-contract' });

  test('states its level, its moment, its message, the run and its span, and the fields the caller named', async () => {
    try {
      await runInTrace(run, async () => withSpan('fill.unit', { 'madarch.unit': 'unit-a' }, async () => {
        log.info('fill started', { runId: 'fill-contract', unitId: 'unit-a', kind: 'doc.term' });
        log.warn('the plugin read a file its parser does not know', { runId: 'fill-contract', path: '/work/product/notes.txt' });
        log.error('unit not extracted: the plugin gave up', { runId: 'fill-contract', unitId: 'unit-a' }, new Error('the plugin gave up'));
        // The work's own detail: below the level the engine writes, so the record is not made at all.
        log.debug('the work\'s own detail', { runId: 'fill-contract' });
      }));
    } finally { closeTrace(run); }
    const records = recordsOf(run.logFile);
    expect(records.map((record) => record['level'])).toEqual(['info', 'warn', 'error']);
    // A record is exactly these keys: a level as its name, the moment ISO 8601, the message under `message`, the span
    // the work was in, and what the caller named — no process id, no host name, no second name for the message.
    const span = readTraceSpans(run.file).find((one) => one.name === 'fill.unit')!;
    expect(Object.keys(records[0]!).sort()).toEqual(['kind', 'level', 'message', 'runId', 'spanId', 'time', 'traceId', 'unitId']);
    expect(records[0]).toMatchObject({ level: 'info', message: 'fill started', runId: 'fill-contract', unitId: 'unit-a', kind: 'doc.term' });
    expect(records[0]!['time']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    // The line names the span the trace holds, so a log line leads to its span.
    expect([records[0]!['traceId'], records[0]!['spanId']]).toEqual([span.traceId, span.spanId]);
    // A failure keeps its name, its message and its stack, and nothing else of the thrown value.
    expect(records[2]!['error']).toMatchObject({ name: 'Error', message: 'the plugin gave up' });
    expect(records[2]!['error']['stack']).toContain('the plugin gave up');
    expect(Object.keys(records[2]!['error']).sort()).toEqual(['message', 'name', 'stack']);
  });

  test('is read back by the log reader as the same level, message and context', () => {
    const page = readLogs({ store, knowledgeRoot }, { sources: ['fill'], run: 'fill-contract' });
    expect(page.entries.map((entry) => [entry.level, entry.message])).toEqual([
      ['info', 'fill started'],
      ['warn', 'the plugin read a file its parser does not know'],
      ['error', 'unit not extracted: the plugin gave up'],
    ]);
    expect(page.entries[1]!.path).toBe('/work/product/notes.txt');
    expect(page.entries[0]!.fields).toMatchObject({ runId: 'fill-contract', unitId: 'unit-a', kind: 'doc.term' });
    expect(page.entries[2]!.code).toBe('unit-not-extracted');
  });
});

describe('a process with no run', () => {
  test('writes its warnings and failures to stderr as records, and its quieter work nowhere', async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures', 'log-without-run.ts')], { stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, stdout + stderr).toBe(0);
    // One line per warning or failure: the quiet record a command's own reader does not ask for is not printed.
    const printed = stderr.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record_);
    expect(printed.map((record) => [record['level'], record['message']])).toEqual([['warn', 'the plugin read a file its parser does not know'], ['error', 'fill was refused']]);
    expect(printed[0]).toMatchObject({ runId: 'run-a', path: '/work/product/notes.txt' });
    expect(stdout).toBe('');
  });
});
