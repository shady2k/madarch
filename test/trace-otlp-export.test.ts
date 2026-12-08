/**
 * Traces leave the process two ways (ALX-3198): the offline evidence sink writes every span of a run into the store's
 * `traces/` folder — what `madarch trace` and the log page read — and, when the environment names a collector, the
 * standard OpenTelemetry exporter also posts the run's spans there. Neither replaces the other: a collector that is
 * down costs the run nothing, and a run with no collector still holds its whole record.
 *
 * Two of the cases run a process of their own (`test/fixtures/trace-otlp-close.ts`), because what is proved is a
 * process's ending: a collector that refuses the batch must not change the exit code, and a stop that exits at once
 * must still deliver what the run handed the collector. A case inside this process holds the process alive by its own
 * awaits, so it cannot see either.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { closeTrace, openTrace, runInTrace, withSpan } from '../src/obs/trace.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const OTLP_VARIABLES = ['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'OTEL_EXPORTER_OTLP_ENDPOINT'] as const;
interface Sent { readonly path: string; readonly body: string }
interface Collector { readonly port: number; readonly posts: Sent[]; readonly stop: () => void }

/**
 * A collector listening on a port of its own: OpenTelemetry's own HTTP protocol, answering `status` — 200 keeps what
 * it was sent, 400 refuses the batch (`OTLPExporterError`), and `answer` runs past the run's close without answering.
 */
function collector(status = 200, answer: 'now' | 'never' = 'now'): Collector {
  const posts: Sent[] = [];
  const held: Promise<never>[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      posts.push({ path: new URL(request.url).pathname, body: await request.text() });
      if (answer === 'never') { held.push(new Promise<never>(() => {})); return await held[held.length - 1]!; }
      return new Response('{}', { status, headers: { 'content-type': 'application/json' } });
    },
  });
  return { port: server.port ?? 0, posts, stop: () => { void server.stop(true); } };
}

/** Runs `work` under exactly these OTLP variables, and puts the environment back whatever it answers. */
async function withEnvironment(variables: Partial<Record<typeof OTLP_VARIABLES[number], string>>, work: () => Promise<void>): Promise<void> {
  const previous = OTLP_VARIABLES.map((name) => [name, process.env[name]] as const);
  for (const name of OTLP_VARIABLES) delete process.env[name];
  for (const [name, value] of Object.entries(variables)) process.env[name] = value;
  try { await work(); } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

/** Waits, boundedly, for what the collector should receive: a batch crosses a socket after the run has closed. */
async function received(posts: readonly unknown[], bound = 5_000): Promise<boolean> {
  const deadline = Date.now() + bound;
  while (posts.length === 0 && Date.now() < deadline) await Bun.sleep(20);
  return posts.length > 0;
}

/**
 * Runs the closing fixture as a process of its own: one run, its close, the stop's wait, then `process.exit(0)` — the
 * order a stopping server keeps. `endpoint` is the collector it is told about; `undefined` names none.
 */
async function closedInItsOwnProcess(endpoint: string | undefined): Promise<{ code: number; folder: string; elapsed: number; output: string }> {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-otlp-process-'));
  roots.push(folder);
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of OTLP_VARIABLES) delete env[name];
  if (endpoint !== undefined) env['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'] = endpoint;
  const started = Date.now();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures', 'trace-otlp-close.ts'), folder, 'fill-close'], { env, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, folder, elapsed: Date.now() - started, output: stdout + stderr };
}

test('a named collector receives the run spans through the standard OTLP exporter, and the run keeps its own record', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-otlp-'));
  roots.push(folder);
  const collectorOf = collector();
  let file = '';
  let posts: Sent[] = [];
  try {
    await withEnvironment({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${String(collectorOf.port)}/v1/traces` }, async () => {
      const opened = openTrace({ store: join(folder, 'store'), runId: 'fill-otlp' });
      try {
        await runInTrace(opened, async () => withSpan('fill.unit', { 'madarch.unit': 'unit-a', 'madarch.rows': 3 }, async () => undefined));
      } finally { closeTrace(opened); }
      file = opened.file;
      posts = collectorOf.posts;
      expect(await received(posts), 'the collector received no batch').toBe(true);
    });
  } finally { collectorOf.stop(); }
  // What arrived is OpenTelemetry's own export request, on the traces route, naming the span and what it stated.
  const body = posts.map((post) => post.body).join('');
  expect(posts.map((post) => post.path)).toContain('/v1/traces');
  expect(body).toContain('"resourceSpans"');
  expect(body).toContain('fill.unit');
  expect(body).toContain('"madarch.unit"');
  expect(body).toContain('unit-a');
  // The offline evidence sink holds the same span, read by the same reader: the network copy is beside it, not instead.
  expect(readTraceSpans(file).map((span) => span.name)).toContain('fill.unit');
  expect(readFileSync(file, 'utf8')).toContain('"madarch.unit"');
});

test('a run with no collector named builds no exporter, and a run with the layer off posts nothing to a named one', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-otlp-off-'));
  roots.push(folder);
  const collectorOf = collector();
  let built: boolean | undefined;
  let posts: Sent[] = [];
  try {
    // No variable: the exporter is not built at all, which is what "nothing leaves" rests on.
    await withEnvironment({}, async () => {
      const opened = openTrace({ store: join(folder, 'store'), runId: 'fill-quiet' });
      built = opened.network !== undefined;
      try {
        await runInTrace(opened, async () => withSpan('fill.unit', { 'madarch.unit': 'unit-a' }, async () => undefined));
      } finally { closeTrace(opened); }
    });
    // The collector's own address, named as the traces route, with the layer's own switch off: a send would land in
    // this collector, and none leaves.
    const previous = process.env['MADARCH_TRACE'];
    process.env['MADARCH_TRACE'] = 'off';
    try {
      await withEnvironment({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${String(collectorOf.port)}/v1/traces` }, async () => {
        const opened = openTrace({ store: join(folder, 'store'), runId: 'fill-quiet-off' });
        try {
          await runInTrace(opened, async () => withSpan('fill.unit', { 'madarch.unit': 'unit-a' }, async () => undefined));
        } finally { closeTrace(opened); }
      });
      await Bun.sleep(150);
      posts = collectorOf.posts;
    } finally {
      if (previous === undefined) delete process.env['MADARCH_TRACE']; else process.env['MADARCH_TRACE'] = previous;
    }
  } finally { collectorOf.stop(); }
  expect(built).toBe(false);
  expect(posts).toEqual([]);
});

test('a collector that refuses the batch does not change the process\'s exit code, and the sink keeps the span', async () => {
  const collectorOf = collector(400);
  let result: Awaited<ReturnType<typeof closedInItsOwnProcess>>;
  try {
    result = await closedInItsOwnProcess(`http://127.0.0.1:${String(collectorOf.port)}/v1/traces`);
    expect(collectorOf.posts.length, 'the batch was never offered to the collector').toBeGreaterThan(0);
  } finally { collectorOf.stop(); }
  // The refusal is telemetry's, not the work's: the process ends as it would have ended anyway.
  expect(result.code, result.output).toBe(0);
  expect(result.output).not.toContain('OTLPExporterError');
  expect(readTraceSpans(join(result.folder, 'store', 'traces', 'fill-close.jsonl')).map((span) => span.name)).toContain('fill.unit');
});

test('a stopping process delivers its batch to a healthy collector before it exits', async () => {
  const collectorOf = collector();
  let result: Awaited<ReturnType<typeof closedInItsOwnProcess>>;
  try {
    result = await closedInItsOwnProcess(`http://127.0.0.1:${String(collectorOf.port)}/v1/traces`);
  } finally { collectorOf.stop(); }
  expect(result.code, result.output).toBe(0);
  expect(collectorOf.posts.map((post) => post.path)).toContain('/v1/traces');
  expect(collectorOf.posts.map((post) => post.body).join('')).toContain('fill.unit');
});

test('a collector that never answers is given up at the stop\'s own bound, never waited on', async () => {
  const collectorOf = collector(200, 'never');
  let result: Awaited<ReturnType<typeof closedInItsOwnProcess>>;
  try {
    result = await closedInItsOwnProcess(`http://127.0.0.1:${String(collectorOf.port)}/v1/traces`);
  } finally { collectorOf.stop(); }
  // `TRACE_EXPORT_FLUSH_MS` in `src/obs/trace.ts` is 2 s: the stop answers at that bound, and the process ends there.
  expect(result.code, result.output).toBe(0);
  expect(result.elapsed).toBeLessThan(6_000);
  expect(readTraceSpans(join(result.folder, 'store', 'traces', 'fill-close.jsonl')).map((span) => span.name)).toContain('fill.unit');
});
