import { z } from 'zod';
import { failure, issuePath } from '../operations/contract.js';
import { operationResponse } from './operations.js';

export { issuePath };

export function invalidRequest(path: string, message: string): Response {
  const answer = operationResponse(failure('INVALID_ARGUMENT', message, path));
  answer.headers.set('cache-control', 'no-store');
  return answer;
}

export function queryRefusal(url: URL, schema: z.ZodType = z.strictObject({})): Response | undefined {
  const query = url.searchParams;
  const values = Object.fromEntries(query);
  for (const key of Object.keys(values)) {
    if (query.getAll(key).length > 1) return invalidRequest('/' + key, 'Supply one value for this query parameter.');
  }
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return invalidRequest(issuePath(issue), issue.message);
  }
}
