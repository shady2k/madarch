import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connectAcpAgent } from '../src/fill/acp.js';
import { startFillRunHttp } from '../src/fill/run-http.js';

const available = process.platform === 'linux' ? Bun.which('bwrap') !== null
  : process.platform === 'darwin';

test.skipIf(!available)('a confined ACP agent can read and finish through madarch and cannot read an outside file', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'fill-agent-boundary-'));
  const outside = join(scratch, 'private.txt');
  const cwd = join(scratch, 'workspace');
  mkdirSync(cwd);
  writeFileSync(outside, 'outside the fill');
  expect(readFileSync(outside, 'utf8')).toBe('outside the fill');
  const seen: unknown[] = [];
  const endpoint = startFillRunHttp('isolation-test', undefined, async (command, input) => {
    seen.push([command, input]);
    return { answer: { data: { status: 'complete' } }, isError: false };
  });
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  try {
    connection = await connectAcpAgent({
      id: 'sandbox-fixture', command: process.execPath,
      args: [
        fileURLToPath(new URL('./fixtures/acp-fake-agent/acp-fake-agent.ts', import.meta.url)),
        '--scenario', 'fill-cli-isolation', '--outside', pathToFileURL(outside).href,
      ],
    }, { cwd, fillSandbox: true, env: { MADARCH_API_URL: endpoint.url, MADARCH_RUN_TOKEN: endpoint.token } });
    await connection.initialize();
    const session = await connection.newSession({ cwd });
    const answer = await session.prompt('Finish the fill.');
    expect(JSON.parse(answer.text)).toMatchObject({
      outsideReadable: false,
      permission: { outcome: { outcome: 'selected', optionId: 'once' } },
      read: { isError: false },
      result: { isError: false },
    });
    expect(seen).toEqual([['graph/graph_overview', {}], ['fill/finish_fill', { status: 'complete' }]]);
  } finally {
    await connection?.close();
    await endpoint.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
