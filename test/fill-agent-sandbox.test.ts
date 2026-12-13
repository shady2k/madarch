import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connectAcpAgent } from '../src/fill/acp.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';
import { darwinFillProfile } from '../src/plugin/sandbox-darwin.js';

const available = process.platform === 'linux' ? Bun.which('bwrap') !== null
  : process.platform === 'darwin';

test.skipIf(!available).each(['confined', 'off'])('an ACP fill reads and reports through madarch in mode %s', async (mode) => {
  const scratch = mkdtempSync(join(tmpdir(), 'fill-agent-boundary-'));
  const outside = join(scratch, 'private.txt');
  const cwd = join(scratch, 'workspace');
  mkdirSync(cwd);
  writeFileSync(outside, 'outside the fill');
  expect(readFileSync(outside, 'utf8')).toBe('outside the fill');
  const seen: unknown[] = [];
  const endpoint = startFillRunHttp('isolation-test', 'unit', undefined, async request => {
    const path = new URL(request.url).pathname;
    seen.push([path, request.method === 'POST' ? await request.json() : {}]);
    return Response.json({ data: { text: '' } });
  });
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  if (mode === 'off') process.env.MADARCH_FILL_SANDBOX = 'off';
  else delete process.env.MADARCH_FILL_SANDBOX;
  try {
    connection = await connectAcpAgent({
      id: 'sandbox-fixture', command: process.execPath,
      args: [
        fileURLToPath(new URL('./fixtures/acp-fake-agent/acp-fake-agent.ts', import.meta.url)),
        '--scenario', 'fill-cli-isolation', '--outside', pathToFileURL(outside).href,
      ],
    }, { cwd, fillSandbox: true, env: { MADARCH_API_URL: endpoint.url, MADARCH_RUN_TOKEN: endpoint.token, MADARCH_RUN_ID: endpoint.runId, MADARCH_UNIT_ID: endpoint.unitId } });
    await connection.initialize();
    const session = await connection.newSession({ cwd });
    const answer = await session.prompt('Finish the fill.');
    expect(JSON.parse(answer.text)).toMatchObject({
      outsideReadable: mode === 'off',
      permission: { outcome: { outcome: 'selected', optionId: 'once' } },
      read: { isError: false },
      result: { isError: false },
    });
    expect(seen).toEqual([['/api/attempt/source/ls', {}], ['/api/fill-runs/isolation-test/units/unit/report-problem', { place: { target: { kind: 'fixture', key: { name: 'fixture' } }, line: 1 }, message: 'Fixture report' }]]);
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
    await connection?.close();
    await endpoint.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('an invalid sandbox setting refuses to launch an ACP fill', async () => {
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  process.env.MADARCH_FILL_SANDBOX = 'invalid';
  try {
    await expect(connectAcpAgent({ id: 'fixture', command: process.execPath }, { cwd: tmpdir(), fillSandbox: true }))
      .rejects.toThrow('MADARCH_FILL_SANDBOX accepts only unset or off');
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
  }
});

test.skipIf(process.platform !== 'linux' || Bun.file('/run/current-system/sw/bin/bwrap').size > 0)(
  'a Linux fill with no system or installed bubblewrap is refused', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'fill-no-bwrap-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', `
        import { connectAcpAgent } from ${JSON.stringify(new URL('../src/fill/acp.js', import.meta.url).href)};
        await connectAcpAgent({ id: 'fixture', command: process.execPath }, { cwd: process.cwd(), fillSandbox: true });
      `], { cwd: scratch, env: { PATH: scratch, MADARCH_HOME: scratch, HOME: scratch } });
      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toContain('no verified bubblewrap (bwrap) is installed');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test('the macOS profile allows path resolution and system DNS and TLS', () => {
  const policy = darwinFillProfile('/private/tmp/work', ['/opt/adapter'], ['/opt/adapter/bin/agent'], ['/opt/adapter/bin']);
  for (const rule of ['(deny default)', '(allow file-read-metadata)', '(literal "/private/etc/resolv.conf")',
    '(subpath "/private/etc/ssl")', '(global-name "com.apple.mDNSResponder")', '(global-name "com.apple.trustd")',
    '(allow process-exec (literal "/opt/adapter/bin/agent") (subpath "/opt/adapter/bin"))']) {
    expect(policy).toContain(rule);
  }
});
