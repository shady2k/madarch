import type { UnitToolAnswer } from '../fill/commands/types.js';
import { AuthoredRefusal } from '../graph/authored.js';
import { EntityIdRefusal } from '../graph/entity-id.js';
import { WriteRefusal } from '../graph/graph-writes.js';
import { ProducerActionRefusal } from '../graph/producer-binding.js';
import { GraphRefusal } from '../graph/validation.js';
import { WorkQueueRefusal } from '../graph/work-queue.js';
import { WikiReadError } from '../knowledge/read-error.js';
import { LoopRefusal } from '../loop/answer.js';
import { stripEngineLocation } from '../server/engine-location.js';
import { failure, operationError } from './contract.js';

export const productErrors = ['CATALOGUE_UNAVAILABLE', 'TARGET_UNAVAILABLE', 'REVISION_CONFLICT', 'CONFLICT', 'PARENT_DELETE_RESTRICTED', 'WORK_REFUSED', 'RESERVATION_REFUSED'] as const;

export async function productAnswer(call: () => Promise<unknown>): Promise<UnitToolAnswer> {
  try {
    return { answer: await call(), isError: false };
  } catch (error) {
    if (error instanceof ProducerActionRefusal) return failure('FORBIDDEN', stripEngineLocation(error.message));
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'PARENT_DELETE_RESTRICTED') return failure('PARENT_DELETE_RESTRICTED', stripEngineLocation(error.message));
      if (error.code === 'P0001') {
        // Published stores raise graph constraints with PostgreSQL's default
        // RAISE EXCEPTION code and put the graph diagnostic after its location.
        const relation = error.message.split(': CARDINALITY_INVALID for ')[1];
        if (relation !== undefined) return failure('CONFLICT', 'The write would violate the cardinality of relation ' + relation + '.');
      }
    }
    if (!(error instanceof AuthoredRefusal || error instanceof EntityIdRefusal || error instanceof LoopRefusal
       || error instanceof WorkQueueRefusal || error instanceof GraphRefusal || error instanceof WikiReadError)) throw error;
    const message = stripEngineLocation(error.message);
    if (error instanceof WorkQueueRefusal) return failure(error.code === 'reservation' ? 'RESERVATION_REFUSED' : 'WORK_REFUSED', message);
    if (error instanceof WikiReadError || (error instanceof WriteRefusal && error.expected.includes('published'))) {
      return failure('CATALOGUE_UNAVAILABLE', message, undefined, message.includes('being published'));
    }
    const status = 'status' in error ? error.status : 400;
    const code = error instanceof GraphRefusal && error.code === 'SOURCE_FORBIDDEN' ? 'FORBIDDEN' : status === 412 ? 'REVISION_CONFLICT' : status === 409 ? 'CONFLICT'
      : status === 404 ? 'TARGET_UNAVAILABLE' : status === 403 ? 'FORBIDDEN' : 'INVALID_ARGUMENT';
    const field = error instanceof AuthoredRefusal ? error.field : undefined;
    const path = error instanceof GraphRefusal ? error.path : error instanceof AuthoredRefusal ? error.refusal?.path : undefined;
    const result = failure(code, message, path ?? (field === undefined ? undefined : '/values/' + field.replaceAll('~', '~0').replaceAll('/', '~1')));
    if (error instanceof AuthoredRefusal && error.conflict !== undefined) {
      const body = operationError.parse(result.answer);
      return { isError: true, answer: { error: { ...body.error, conflict: error.conflict } } };
    }
    return result;
  }
}
