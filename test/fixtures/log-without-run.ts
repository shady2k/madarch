/**
 * A process with no run open (ALX-3198): a command's own output is what it prints, so only a warning or a failure is a
 * record this process states — and it states it as the same JSON line the run's log holds, on stderr.
 */
import { log } from '../../src/obs/log.js';

log.info('fill started', { runId: 'run-a' });
log.warn('the plugin read a file its parser does not know', { runId: 'run-a', path: '/work/product/notes.txt' });
log.error('fill was refused', { runId: 'run-a', code: 'RUN_NOT_WRITABLE' }, new Error('RUN_NOT_WRITABLE run cancelling unit cancelled'));
