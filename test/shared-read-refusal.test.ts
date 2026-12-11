import { expect, test } from 'bun:test';
import { sharedGraphRead } from '../src/graph/shared-reads.js';

/**
 * A read refused for its arguments must send the agent where the answer is (madarch-yzsoi). The hint named the MCP
 * server's `tools/list`, which madarch stopped serving in C2: a free model followed it and lost calls looking for a tool
 * that is not there. The CLI's own `describe` names the fields and bounds of every read of the attempt.
 */
test('a read refused for its arguments points at the CLI, not at the MCP tool list', async () => {
  const read = sharedGraphRead({ owner: {} as never, folder: '/product' });
  const refused = await read('search_entities', { query: 'ledger', notAField: true });
  expect(refused.isError).toBe(true);
  expect(refused.answer).toMatchObject({
    error: {
      code: 'INVALID_ARGUMENT',
      message: 'The arguments do not match the tool schema.',
      fixHint: 'Run madarch graph describe --json for the required fields and bounds.',
      path: '/notAField',
    },
  });
});
