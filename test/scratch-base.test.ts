/**
 * Where madarch makes its throwaway folders (ALX-3957). A daemon started from a task run keeps the task's `TMPDIR` after
 * the platform deletes that folder, and `mkdtemp` under a folder that is gone answers ENOENT — a 500 on a path that only
 * reads. `scratchBase` answers a folder that exists and says which of the three it chose, and the agent choices route
 * turns "nowhere to write" into a sentence with the folder in it instead of a 500.
 */
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { madarchHome, scratchBase } from '../src/product/home.js';
import { type StartedServer } from '../src/server/http.js';

const FAKE_AGENT = join(import.meta.dir, 'fixtures', 'acp-fake-agent', 'acp-fake-agent.ts');
const made: string[] = [];
const servers: StartedServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop().catch(() => undefined);
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const where = mkdtempSync(join(tmpdir(), 'madarch-scratch-base-'));
  made.push(where);
  return where;
}

test('a named scratch folder wins, is made when it is missing, and the temporary folder is not read', () => {
  const where = folder();
  const named = join(where, 'scratch', 'deeper');
  expect(scratchBase({ MADARCH_SCRATCH: ` ${named} `, TMPDIR: join(where, 'gone'), HOME: join(where, 'user') })).toBe(named);
  expect(statSync(named).isDirectory()).toBe(true);
});

test('a temporary folder that is gone falls back to the madarch home, and that folder is made', () => {
  const where = folder();
  const env = { TMPDIR: join(where, 'gone'), TMP: join(where, 'gone'), HOME: join(where, 'user') };
  expect(scratchBase(env)).toBe(join(madarchHome(env), 'tmp'));
  expect(statSync(join(where, 'user', 'madarch', 'tmp')).isDirectory()).toBe(true);
});

test('a temporary folder that still exists is used as it is', () => {
  const where = folder();
  expect(scratchBase({ TMPDIR: where, HOME: join(where, 'user') })).toBe(where);
  expect(existsSync(join(where, 'user'))).toBe(false);
});

test('a scratch folder that cannot be made anywhere is one error that names it', () => {
  const where = folder();
  const blocked = join(where, 'blocked');
  writeFileSync(blocked, '');
  expect(() => scratchBase({ TMPDIR: join(where, 'gone'), TMP: join(where, 'gone'), MADARCH_HOME: blocked, HOME: join(where, 'user') })).toThrow(join(blocked, 'tmp'));
});

test('a process whose own temporary folder is gone answers in words instead of failing at mkdtemp', () => {
  // The case as production meets it (ALX-3957): the daemon's own TMPDIR names a folder the platform deleted, so the
  // process that asks is the one whose `os.tmpdir()` is gone. The child answers one JSON sentence, and the folder it
  // could not make is in it — before the fix it died at `mkdtemp` with ENOENT and the route answered 500.
  const where = folder();
  const bin = join(where, 'bin');
  mkdirSync(bin);
  const record = join(where, 'record.jsonl');
  writeFileSync(record, '');
  writeFileSync(join(bin, 'claude-agent-acp'), `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} --record ${record} --models\n`);
  chmodSync(join(bin, 'claude-agent-acp'), 0o755);
  const blocked = join(where, 'blocked');
  writeFileSync(blocked, '');
  const program = join(where, 'program.ts');
  writeFileSync(program, `import { queryAgentChoices } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'knowledge', 'agents.ts'))};\nconsole.log(JSON.stringify(await queryAgentChoices('claude-code', process.env)));\n`);
  const child = Bun.spawnSync({
    cmd: [process.execPath, program],
    env: { HOME: join(where, 'user'), PATH: `${bin}:${process.env.PATH ?? ''}`, TMPDIR: join(where, 'gone'), TMP: join(where, 'gone'), MADARCH_HOME: blocked },
    stdout: 'pipe', stderr: 'pipe',
  });
  const said = child.stdout.toString().trim().split('\n').at(-1) ?? '';
  expect(child.stderr.toString(), said).toBe('');
  expect(child.exitCode).toBe(0);
  const answer = JSON.parse(said) as { ok?: boolean; message?: string };
  expect(answer.ok).toBe(false);
  expect(answer.message ?? '').toContain(join(blocked, 'tmp'));
}, 30_000);

test('the agent choices route answers 409 with the folder it could not make, never a 500', async () => {
  const where = folder();
  const bin = join(where, 'bin');
  mkdirSync(bin);
  const record = join(where, 'record.jsonl');
  writeFileSync(record, '');
  writeFileSync(join(bin, 'claude-agent-acp'), `#!/bin/sh\nexec ${process.execPath} ${FAKE_AGENT} --record ${record} --models\n`);
  chmodSync(join(bin, 'claude-agent-acp'), 0o755);
  // Nowhere to write: the folder the run's TMPDIR names is gone, and `MADARCH_HOME` names a regular file.
  const blocked = join(where, 'blocked');
  writeFileSync(blocked, '');
  const product = join(where, 'product');
  mkdirSync(product);
  const server = await startServer({
    productFolder: product, allowNoManifest: true, appFolder: where, port: 0,
    log: () => undefined, errorLog: () => undefined,
    env: { HOME: join(where, 'user'), PATH: `${bin}:${process.env.PATH ?? ''}`, TMPDIR: join(where, 'gone'), TMP: join(where, 'gone'), MADARCH_HOME: blocked },
  });
  servers.push(server);
  const response = await browserFetch(`${server.url}/api/agent-choices?agent=claude-code`);
  const body = await response.text();
  expect(response.status).toBe(409);
  expect(body).toContain(join(blocked, 'tmp'));
}, 30_000);
