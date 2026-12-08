/**
 * A run that closes and then ends its process the way a stopping server does (ALX-3198): the stop waits for what the
 * run handed its collector, and the process exits at once after it. A process that exits on `closeTrace` alone ends
 * with the batch still in its socket, so this fixture is the one that proves the wait is really there.
 */
import { closeTrace, flushTraceExport, openTrace, runInTrace, withSpan } from '../../src/obs/trace.js';

const [folder, runId] = process.argv.slice(2);
const run = openTrace({ store: `${folder ?? '.'}/store`, runId: runId ?? 'fill-close' });
await runInTrace(run, async () => withSpan('fill.unit', { 'madarch.unit': 'unit-a' }, async () => undefined));
closeTrace(run);
await flushTraceExport(run);
process.exit(0);
