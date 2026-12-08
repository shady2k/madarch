/**
 * The one read of madarch's logs (madarch-64o5.88): every source parses into one entry shape, filters and pages are one
 * answer, and what a record holds beside its message never carries a secret. The route that serves it is read here too,
 * against a store of logs written by this file.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentExchangeRecorder } from '../src/fill/agent-exchange.js';
import { agentExchangeFolder, recordFileName } from '../src/fill/run-records.js';
import { DEFAULT_LOG_SOURCES, LOG_SOURCES, MAX_ENTRIES, engineEventOf, logRuns, readLogs } from '../src/knowledge/logs.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { byCodePoint } from '../src/model/order.js';
import { createKnowledgePart } from '../src/server/knowledge.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/** A store and the knowledge root above it, with one record of every source. */
function fixture(): { store: string; knowledgeRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'madarch-logs-'));
  roots.push(root);
  const knowledgeRoot = join(root, 'knowledge');
  const store = join(knowledgeRoot, 'shop');
  const traces = join(store, 'traces');
  mkdirSync(traces, { recursive: true });
  const log = (path: string, records: readonly Record<string, unknown>[]): void => { writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8'); };
  const pluginLogFolder = (folder: string, run: string): string => join(folder, `${run}.plugins`);
  mkdirSync(join(knowledgeRoot, 'traces'), { recursive: true });
  log(join(knowledgeRoot, 'traces', 'server-77.log.jsonl'), [
    { time: '2026-11-15T09:00:00.000Z', level: 'info', message: 'the server opened the product' },
  ]);
  log(join(traces, 'fill-a.log.jsonl'), [
    { time: '2026-11-15T09:41:01.000Z', level: 'info', message: 'fill started', runId: 'fill-a', unitId: 'disk:code.file' },
    { time: '2026-11-15T09:41:02.500Z', level: 'warn', message: 'the plugin read a file its parser does not know', path: '/work/product/repos/app/notes.txt', token: 'secret-token-123' },
    { time: '2026-11-15T09:41:03.000Z', level: 'error', message: 'the plugin session failed: src/plugin/host.ts:1: the plugin is pinned to bun 1.4.2', file: 'madarch/plugins.lock', error: { name: 'Error', message: 'the plugin is pinned to bun 1.4.2', stack: 'Error: the plugin is pinned to bun 1.4.2\n    at startPluginProcess (src/plugin/sandbox.ts:210:11)' } },
  ]);
  mkdirSync(pluginLogFolder(traces, 'fill-a'), { recursive: true });
  writeFileSync(join(pluginLogFolder(traces, 'fill-a'), recordFileName('disk:code.file', 'log')), 'reading src/index.ts\ncould not parse line 4\n', 'utf8');
  const exchange = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-a'), run: 'fill-a', unit: 'agent-fill:doc.term', agent: 'fixture' });
  exchange.setGiven({ prompt: 'Fill the term from its documents.', task: { kind: 'doc.term' }, files: ['repo/docs/a.md'] });
  exchange.answer('{"vertices":[],"end":{"state":"complete"}}', 'end_turn');
  exchange.finish();
  writeFileSync(join(traces, 'fill-a.jsonl'), `${JSON.stringify({ name: 'plugin.unit', startTimeUnixNano: '1763199661000000000', endTimeUnixNano: '1763199661500000000', status: { code: 'STATUS_CODE_UNSET' }, attributes: [{ key: 'madarch.plugin.unit', value: { stringValue: 'disk:code.file' } }, { key: 'api_key', value: { stringValue: 'secret-key' } }] })}\n`, 'utf8');
  writeFileSync(join(store, 'postgres.log'), 'database system is ready to accept connections\n', 'utf8');
  return { store, knowledgeRoot };
}

/** The fixture's store with a second run's plugin and agent logs beside the first run's. */
function twoRuns(): { store: string; knowledgeRoot: string } {
  const { store, knowledgeRoot } = fixture();
  const traces = join(store, 'traces');
  mkdirSync(join(traces, 'fill-b.plugins'), { recursive: true });
  writeFileSync(join(traces, 'fill-b.plugins', recordFileName('disk:code.file', 'log')), 'the other run read src/b.ts\n', 'utf8');
  const exchange = new AgentExchangeRecorder({ folder: agentExchangeFolder(traces, 'fill-b'), run: 'fill-b', unit: 'agent-fill:doc.term', agent: 'fixture' });
  exchange.setGiven({ prompt: 'Fill the term from another run.', task: { kind: 'doc.term' }, files: [] });
  exchange.answer('{"vertices":[],"end":{"state":"complete"}}', 'end_turn');
  exchange.finish();
  return { store, knowledgeRoot };
}

describe('every log in one read', () => {
  test('every source parses into one shape, oldest first, with the place an error stands at and no secret', () => {
    const { store, knowledgeRoot } = fixture();
    const page = readLogs({ store, knowledgeRoot }, { sources: [...LOG_SOURCES] });
    expect(page.truncated).toBe(false);
    const sources = new Set(page.entries.map((entry) => entry.source));
    expect([...sources].sort()).toEqual([...LOG_SOURCES].sort());
    // A read that names no source takes every log; a run's spans are asked for, since they are many and not a log.
    expect(new Set(readLogs({ store, knowledgeRoot }).entries.map((entry) => entry.source))).toEqual(new Set(DEFAULT_LOG_SOURCES));
    const times = page.entries.map((entry) => entry.at ?? Number.MAX_SAFE_INTEGER);
    expect(times).toEqual([...times].sort((left, right) => left - right));
    const error = page.entries.find((entry) => entry.level === 'error' && entry.source === 'fill');
    expect(error).toMatchObject({ file: 'host.ts', line: 1, run: 'fill-a' });
    expect(error?.detail).toContain('at startPluginProcess (src/plugin/sandbox.ts:210:11)');
    const warn = page.entries.find((entry) => entry.level === 'warn');
    expect(warn?.path).toBe('/work/product/repos/app/notes.txt');
    // A field that could hold a secret is dropped from the context, and it stands in no other part of the entry.
    expect(warn?.fields['token']).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain('secret-token-123');
    expect(JSON.stringify(page)).not.toContain('secret-key');
    // The plugin's own output is kept as its lines, and the agent's exchange as what it was given, did and returned.
    expect(page.entries.filter((entry) => entry.source === 'plugin').map((entry) => entry.message)).toEqual(['reading src/index.ts', 'could not parse line 4']);
    expect(page.entries.filter((entry) => entry.source === 'agent').map((entry) => entry.level)).toEqual(['info', 'info']);
    expect(page.entries.find((entry) => entry.source === 'agent' && entry.message.includes('was given'))?.detail).toBe('Fill the term from its documents.');
    const trace = page.entries.find((entry) => entry.source === 'trace');
    expect(trace?.message).toBe('plugin.unit 500 ms');
    expect(trace?.fields).toEqual({ 'madarch.plugin.unit': 'disk:code.file' });
    // The engine's own events carry a code and its arguments, and the page words them; outside text is quoted.
    const started = page.entries.find((entry) => entry.message === 'fill started');
    expect(started).toMatchObject({ code: 'fill-started', arguments: {}, quoted: false });
    const failed = page.entries.find((entry) => entry.message.startsWith('the plugin session failed:'));
    expect(failed).toMatchObject({ code: 'plugin-session-failed', file: 'host.ts', line: 1 });
    expect(failed?.arguments['detail']).toContain('src/plugin/host.ts:1: the plugin is pinned');
    expect(page.entries.filter((entry) => entry.source === 'plugin').every((entry) => entry.quoted && entry.code === null)).toBe(true);
    expect(page.entries.filter((entry) => entry.source === 'store').every((entry) => entry.quoted)).toBe(true);
    expect(trace?.quoted).toBe(false);
    expect(page.entries.find((entry) => entry.message.includes('was given'))?.code).toBe('agent-given');
    expect(page.entries.find((entry) => entry.source === 'agent' && entry.code === 'agent-returned')?.arguments['unit']).toBe('agent-fill:doc.term');
  });

  test('filters read one source, one level, one run, one text and one window; a page keeps the newest and says what it left', () => {
    const { store, knowledgeRoot } = fixture();
    expect(readLogs({ store, knowledgeRoot }, { sources: ['fill'] }).entries.every((entry) => entry.source === 'fill')).toBe(true);
    expect(readLogs({ store, knowledgeRoot }, { level: 'warn' }).entries.every((entry) => entry.level === 'warn' || entry.level === 'error')).toBe(true);
    const oneRun = readLogs({ store, knowledgeRoot }, { run: 'fill-a' }).entries;
    expect(oneRun.every((entry) => entry.run === 'fill-a')).toBe(true);
    expect(oneRun.some((entry) => entry.source === 'store')).toBe(false);
    expect(readLogs({ store, knowledgeRoot }, { q: 'PINNED' }).entries.map((entry) => entry.level)).toEqual(['error']);
    const since = Date.parse('2026-11-15T09:41:03.000Z');
    expect(readLogs({ store, knowledgeRoot }, { from: Date.parse('2026-11-15T09:41:01.000Z') }).entries.every((entry) => (entry.at ?? 0) > Date.parse('2026-11-15T09:41:01.000Z'))).toBe(true);
    const before = readLogs({ store, knowledgeRoot }, { before: since }).entries;
    expect(before.every((entry) => (entry.at ?? 0) < since)).toBe(true);
    const page = readLogs({ store, knowledgeRoot }, { limit: 2 });
    expect(page.entries).toHaveLength(2);
    expect(page.more).toBe(true);
    expect(logRuns(store)).toContain('fill-a');
  });

  test.each(['engine', 'fill', 'trace'] as const)('%s keeps the file quota before exclusive cursors and the page limit', (source) => {
    const { store, knowledgeRoot } = fixture();
    const folder = join(source === 'engine' ? knowledgeRoot : store, 'traces');
    const run = 'range';
    const file = source === 'trace' ? `${run}.jsonl` : `${run}.log.jsonl`;
    const boundary = Date.parse('2026-11-28T06:00:30Z');
    const format = (offset: number | null): string => {
      const at = offset === null ? undefined : boundary + offset * 1000;
      return JSON.stringify(source === 'trace' ? {
        name: 'span', endTimeUnixNano: at === undefined ? undefined : String(BigInt(at) * 1_000_000n),
      } : { message: 'record', time: at === undefined ? undefined : new Date(at).toISOString() });
    };
    const quota = MAX_ENTRIES / 2;
    writeFileSync(join(folder, file), [
      format(-10), format(10), format(-1), format(2), ...Array<string>(quota - 5).fill(format(0)),
      format(-2), format(1), format(null), 'malformed', '{}', '',
    ].join('\n'));

    const before = readLogs({ store, knowledgeRoot }, { sources: [source, 'plugin'], run, before: boundary, limit: 1 });
    expect(before).toMatchObject({ scanned: 2, more: true, truncated: false });
    expect(before.entries.map(({ at, id }) => [at, id])).toEqual([[boundary - 1000, `${run}:${file}:2`]]);
    const from = readLogs({ store, knowledgeRoot }, { sources: [source, 'plugin'], run, from: boundary, limit: 2 });
    expect(from).toMatchObject({ scanned: 2, more: false, truncated: false });
    expect(from.entries.map(({ at, id }) => [at, id])).toEqual([
      [boundary + 1000, `${run}:${file}:${quota}`],
      [boundary + 2000, `${run}:${file}:3`],
    ]);
  });

  test('a run\'s units answer its filter: the plugin and agent logs under `<run>.plugins` and `<run>.agents` name the run itself', () => {
    const { store, knowledgeRoot } = twoRuns();
    // The plugin's own lines are the run's, and the other run's line stays out of this one's answer.
    const plugins = readLogs({ store, knowledgeRoot }, { sources: ['plugin'], run: 'fill-a' });
    expect(plugins.entries.map((entry) => entry.message)).toEqual(['reading src/index.ts', 'could not parse line 4']);
    expect(plugins.entries.every((entry) => entry.run === 'fill-a')).toBe(true);
    expect(plugins.scanned).toBe(2);
    const otherPlugins = readLogs({ store, knowledgeRoot }, { sources: ['plugin'], run: 'fill-b' });
    expect(otherPlugins.entries.map((entry) => entry.message)).toEqual(['the other run read src/b.ts']);
    expect(otherPlugins.entries.every((entry) => entry.run === 'fill-b')).toBe(true);
    // The agent's exchange is the run's the same way, read through the same rule.
    const agents = readLogs({ store, knowledgeRoot }, { sources: ['agent'], run: 'fill-a' });
    expect(agents.entries.length).toBeGreaterThan(0);
    expect(agents.entries.every((entry) => entry.run === 'fill-a')).toBe(true);
    expect(agents.entries.some((entry) => entry.detail === 'Fill the term from its documents.')).toBe(true);
    const otherAgents = readLogs({ store, knowledgeRoot }, { sources: ['agent'], run: 'fill-b' });
    expect(otherAgents.entries.length).toBeGreaterThan(0);
    expect(otherAgents.entries.every((entry) => entry.run === 'fill-b')).toBe(true);
    expect(otherAgents.entries.some((entry) => entry.detail === 'Fill the term from its documents.')).toBe(false);
  });

  test('the runs the filter offers are bare ids, sorted, without duplicates and without an empty one', () => {
    const { store, knowledgeRoot } = twoRuns();
    const traces = join(store, 'traces');
    // A folder that names no run holds no run's logs: it is attributed to none, and offered to no reader.
    mkdirSync(join(traces, '.plugins'), { recursive: true });
    writeFileSync(join(traces, '.plugins', recordFileName('disk:code.file', 'log')), 'no run wrote this\n', 'utf8');
    const runs = logRuns(store);
    expect(runs).toContain('fill-a');
    expect(runs).toContain('fill-b');
    expect(runs.filter((run) => run === 'fill-a')).toHaveLength(1);
    expect(runs).not.toContain('');
    expect(runs.some((run) => run.endsWith('.plugins') || run.endsWith('.agents'))).toBe(false);
    expect(runs).toEqual([...runs].sort(byCodePoint).reverse());
    const orphan = readLogs({ store, knowledgeRoot }, { sources: ['plugin'] }).entries.find((entry) => entry.message === 'no run wrote this');
    expect(orphan?.run).toBeNull();
  });

  test('the route answers one page, and refuses a source or a level it does not know', async () => {
    const { store, knowledgeRoot } = fixture();
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product as unknown as Record<string, unknown>, { storeFolder: () => store, options: { productFolder: join(store, '..'), storeRoot: knowledgeRoot } });
    const part = createKnowledgePart({ json: (status, body) => Response.json(body, { status }), refused: (status, error) => ({ response: Response.json({ error }, { status }) }), errorLog: () => undefined }, product, () => []);
    const answered = await part.logs(new Request('http://wiki.test/api/logs?source=fill&level=warn&run=fill-a&limit=5'));
    expect(answered.response.status).toBe(200);
    const body = await answered.response.json() as { entries: { source: string }[]; sources: string[]; levels: string[]; runs: string[] };
    expect(body.sources).toEqual([...LOG_SOURCES]);
    expect(body.levels).toEqual(['debug', 'info', 'warn', 'error']);
    expect(body.runs).toContain('fill-a');
    // The source's error stands beside its warning: the quietest-level filter keeps both (warn and above).
    expect(body.entries.map((entry) => entry.source)).toEqual(['fill', 'fill']);
    const badSource = await part.logs(new Request('http://wiki.test/api/logs?source=everything'));
    expect(badSource.response.status).toBe(400);
    expect(((await badSource.response.json()) as { error: { message: string } }).error.message).toContain('everything');
    const badLevel = await part.logs(new Request('http://wiki.test/api/logs?level=shout'));
    expect(badLevel.response.status).toBe(400);
  });
});

/**
 * The packaged engine's own locations never reach the reader (madarch-64o5.200): on a shipped binary every engine frame
 * and every `import.meta.url` is `/$bunfs/root/madarch-linux-x64`, and the owner's acceptance read the run's journal,
 * the extract-failed row and the opened stack of the fill-failed row. The words the failure carries stay; the bundle's
 * own offsets go, because a reader can open no line of them. The file on disk keeps them as evidence.
 */
test('a packaged record is shown without the engine\'s own locations and keeps the failure\'s words', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-logs-packaged-'));
  roots.push(root);
  const knowledgeRoot = join(root, 'knowledge');
  const store = join(knowledgeRoot, 'mini-repo');
  const traces = join(store, 'traces');
  mkdirSync(traces, { recursive: true });
  const bundle = '/$bunfs/root/madarch-linux-x64';
  const stack = `Error: ${bundle}:87: RUN_NOT_WRITABLE run cancelling unit cancelled\n    at <anonymous> (${bundle}:82276:26)\n    at async withSpan (${bundle}:3229:33)\n    at processTicksAndRejections (native:7:39)`;
  writeFileSync(join(traces, 'fill-packaged.log.jsonl'), [
    { time: '2026-11-28T05:24:13.000Z', level: 'error', message: `unit not extracted: src/plugin/host.ts:1: agent.run failed: src/plugin/agent.ts:1: ${bundle}: the agent answer is no JSON`, file: `${bundle}:152346:42`, path: `${bundle}:152346:42`, unitId: 'agent-fill:idea', runId: 'fill-packaged' },
    { time: '2026-11-28T05:24:14.000Z', level: 'error', message: 'fill failed', file: `${bundle}:152346:42`, path: '/work/walk/home/mini-repo', runId: 'fill-packaged', error: { name: 'Error', message: `${bundle}:87: RUN_NOT_WRITABLE run cancelling unit cancelled`, stack } },
  ].map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8');
  const page = readLogs({ store, knowledgeRoot }, { sources: ['fill'], run: 'fill-packaged' });
  const extracted = page.entries.find((entry) => entry.code === 'unit-not-extracted');
  expect(extracted?.message).toBe('unit not extracted: src/plugin/host.ts:1: agent.run failed: src/plugin/agent.ts:1: the agent answer is no JSON');
  expect(extracted?.arguments['detail']).toBe('src/plugin/host.ts:1: agent.run failed: src/plugin/agent.ts:1: the agent answer is no JSON');
  expect(extracted).toMatchObject({ file: 'host.ts', line: 1, path: null });
  expect(extracted?.fields['path']).toBeUndefined();
  const failed = page.entries.find((entry) => entry.code === 'fill-failed');
  expect(failed?.path).toBe('/work/walk/home/mini-repo');
  expect(failed?.detail).toBe('RUN_NOT_WRITABLE run cancelling unit cancelled\n    at processTicksAndRejections (native:7:39)');
  // A context field that held only the bundle's own offset names nothing a reader can use, and the product's path stands.
  expect(failed?.fields).toEqual({ path: '/work/walk/home/mini-repo', runId: 'fill-packaged' });
  expect(JSON.stringify(page)).not.toContain('bunfs');
  expect(JSON.stringify(page)).not.toContain('madarch-linux-x64');
});

/**
 * A location is one token (madarch-64o5.200, ALX-2065): the diagnostic that follows an engine location stands, and a
 * product that lives inside the engine checkout's own `src/` keeps its own coordinates. The cases are the ones the review
 * probed through `readLogs`: an inline bundle location before a plugin's path, a Windows-ended stack, an object-valued
 * context and the trace attributes the orchestrator writes.
 */
test('a location is one token: the text after it stands and a product inside the checkout keeps its place', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-logs-token-'));
  roots.push(root);
  const knowledgeRoot = join(root, 'knowledge');
  const store = join(knowledgeRoot, 'shop');
  const traces = join(store, 'traces');
  mkdirSync(traces, { recursive: true });
  const product = join(import.meta.dir, '..', 'src', 'demo-product');
  const pluginFile = join(product, 'plugin.ts');
  const bundle = '/$bunfs/root/madarch-linux-x64';
  // A Windows writer ended every line in `\r\n`: the frame at the end of a line ends in `)\r`.
  const stack = [
    `Error: ${bundle}:87: RUN_NOT_WRITABLE run cancelling unit cancelled`,
    `    at <anonymous> (${bundle}:82276:26)`,
    `    at readSource (${pluginFile}:12:3)`,
    `    at processTicksAndRejections (native:7:39)`,
  ].join('\r\n');
  const log = (path: string, records: readonly Record<string, unknown>[]): void => { writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8'); };
  log(join(traces, 'fill-token.log.jsonl'), [
    { time: '2026-11-28T05:24:13.000Z', level: 'error', runId: 'fill-token', unitId: 'agent-fill:idea', message: `unit not extracted: failed at ${bundle}:82276:26 while loading ${pluginFile}:12:3: permission denied` },
    { time: '2026-11-28T05:24:14.000Z', level: 'error', runId: 'fill-token', message: 'fill failed', file: `${bundle}:152346:42`, path: `${pluginFile}:12:3`, cause: { why: `${bundle}:152346:42`, note: 'keep me' }, error: { name: 'Error', message: `${bundle}:1: RUN_NOT_WRITABLE run cancelling unit cancelled`, stack } },
  ]);
  writeFileSync(join(traces, 'fill-token.jsonl'), `${JSON.stringify({ name: 'fill.unit', startTimeUnixNano: '1764307453000000000', endTimeUnixNano: '1764307453500000000', status: { code: 'STATUS_CODE_ERROR', message: `${bundle}:1: the unit gave up` }, attributes: [{ key: 'madarch.reason', value: { stringValue: `${bundle}:1: the agent answer is no JSON` } }, { key: 'madarch.unit', value: { stringValue: 'agent-fill:idea' } }] })}\n`, 'utf8');
  mkdirSync(join(traces, 'fill-token.plugins'), { recursive: true });
  writeFileSync(join(traces, 'fill-token.plugins', recordFileName('disk:code.file', 'log')), `bun exited at ${bundle}:1\n`, 'utf8');

  const page = readLogs({ store, knowledgeRoot, product }, { sources: ['fill', 'trace', 'plugin'] });
  // The location before the plugin's path is the engine's alone: the words after it and the plugin's own coordinates stay.
  const extracted = page.entries.find((entry) => entry.code === 'unit-not-extracted');
  expect(extracted?.message).toBe(`unit not extracted: failed at while loading ${pluginFile}:12:3: permission denied`);
  expect(extracted?.arguments['detail']).toBe(`failed at while loading ${pluginFile}:12:3: permission denied`);
  // The stack keeps the frames a reader can open, with their own line and column, and loses the bundle's offsets on both
  // ends of a line: a location that ends in `)\r` is a frame too.
  const failed = page.entries.find((entry) => entry.code === 'fill-failed');
  expect(failed?.detail).toBe(`RUN_NOT_WRITABLE run cancelling unit cancelled\r\n    at readSource (${pluginFile}:12:3)\r\n    at processTicksAndRejections (native:7:39)`);
  expect(failed?.path).toBe(`${pluginFile}:12:3`);
  // A context field that held only the bundle's offsets leaves no key, and an object value is read through.
  expect(failed?.fields).toEqual({ runId: 'fill-token', path: `${pluginFile}:12:3`, cause: '{"note":"keep me"}' });
  // The trace attributes the orchestrator writes carry the unit's failure reason, and it is read like the message it is.
  const trace = page.entries.find((entry) => entry.source === 'trace');
  expect(trace?.fields).toEqual({ 'madarch.reason': 'the agent answer is no JSON', 'madarch.unit': 'agent-fill:idea' });
  expect(trace?.detail).toBe('the unit gave up');
  // Text the engine did not write stands as it was written, and is marked quoted.
  const plugin = page.entries.find((entry) => entry.source === 'plugin');
  expect(plugin?.message).toBe(`bun exited at ${bundle}:1`);
  expect(plugin?.quoted).toBe(true);
  // Every engine-written row of the page is clean: only the plugin's own line may still name the file it ran from.
  expect(JSON.stringify(page.entries.filter((entry) => entry.source !== 'plugin'))).not.toContain('bunfs');
});

test('every fixed message the engine logs has a code the page words', async () => {
  // The engine's own log calls with a literal message: each must be one the page knows, or a Russian page would show an
  // English sentence. A message built with arguments is a family and is covered by `engineEventOf`'s patterns.
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files: string[] = [];
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts')) files.push(path);
    }
  };
  walk(join(import.meta.dir, '..', 'src'));
  const missing: string[] = [];
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(/log\.(?:info|warn|error|debug)\(\s*'([^'\\n]+)'/gu)) {
      const message = match[1] ?? '';
      if (engineEventOf(message) === null) missing.push(`${file}: ${message}`);
    }
  }
  expect(missing).toEqual([]);
});

test('engine families preserve their openings, captures, whitespace and multiline details', () => {
  for (const [message, code, args] of [
    ['unit not extracted: first\nsecond', 'unit-not-extracted', { detail: 'first\nsecond' }],
    ['the plugin session failed: ', 'plugin-session-failed', { detail: '' }],
    ['the sandbox could not resolve a runtime dependency: dep', 'sandbox-dependency', { detail: 'dep' }],
    ['😀:unit failed with no retry left: why\nnow', 'unit-failed-retry', { unit: '😀:unit', detail: 'why\nnow' }],
    ['x failed: ', 'unit-failed', { unit: 'x', detail: '' }],
    ['x is blocked: why', 'unit-blocked', { unit: 'x', detail: 'why' }],
    ['x cannot split: why', 'unit-cannot-split', { unit: 'x', detail: 'why' }],
    ['x waits for a resolution: a child failed', 'unit-blocked-child', { unit: 'x' }],
    ['the run is blocked: why', 'run-blocked', { detail: 'why' }],
  ] as const) expect(engineEventOf(message)).toEqual({ code, arguments: args });
  for (const message of [' x failed: why', 'x\tfailed: why', 'x waits for a resolution: a child failed\n', 'x y failed: why']) {
    expect(engineEventOf(message)).toBeNull();
  }
});

test('record file names replace each non-ASCII code point once and retain allowed punctuation', () => {
  expect(recordFileName('AZaz09._-😀é/', 'log').split('-').slice(0, -1).join('-')).toBe('AZaz09._----');
});
