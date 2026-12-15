import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

test.skipIf(process.platform !== 'linux')('pinned Codex ACP opens a session in the Linux fill sandbox', async () => {
  const script = resolve(import.meta.dir, '../scripts/check-fill-acp.ts');
  const child = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe', timeout: 25_000, killSignal: 'SIGKILL' });
  const [status, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  expect(status, `${script}: ${stderr}`).toBe(0);
  expect(stdout).toContain('reported');
}, 28_000);
