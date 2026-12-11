import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectAcpAgent } from '../src/fill/acp.js';

/** Collect a fixture's observations after its confined process has stopped. */
export function connectRecordingAgent(record: string): typeof connectAcpAgent {
  return async (spec, options) => {
    const connection = await connectAcpAgent(spec, options);
    const close = connection.close.bind(connection);
    const fixtureOutput = join(options.cwd, 'fixture-observations.jsonl');
    let collected = false;
    return {
      ...connection,
      async close() {
        await close();
        if (!collected && existsSync(fixtureOutput)) appendFileSync(record, readFileSync(fixtureOutput));
        collected = true;
      },
    };
  };
}
