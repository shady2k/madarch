import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../../.githooks/privacy-range.sh', import.meta.url));
const base = 'fixture-base';

test('privacy range refuses staged, unstaged, untracked and subsequently removed additions', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'privacy-range-'));
  const configDir = join(cwd, '.config');
  const patternFile = join(configDir, 'madarch', 'private-patterns');
  const env = { ...process.env, XDG_CONFIG_HOME: configDir };
  const call = (binary, args, commandEnv = env) => spawnSync(binary, args, { cwd, env: commandEnv, encoding: 'utf8' });
  const git = (...args) => {
    const result = call('git', args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const name = 'Example Private Customer';
  const scan = (mode, patterns = name) => {
    mkdirSync(join(configDir, 'madarch'), { recursive: true });
    writeFileSync(patternFile, patterns);
    return call('sh', [script, mode, base], env);
  };
  const expectRefusal = (result, diagnostic) => {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.ok(!result.stderr.includes(name));
  };

  try {
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.test');
    git('config', 'user.name', 'Fixture');
    git('config', 'core.hooksPath', join(cwd, 'hooks'));
    const docs = join(cwd, 'AGENTS.md');
    writeFileSync(join(cwd, '.gitignore'), '.config/\n');
    writeFileSync(docs, 'Public instructions\n');
    git('add', '.');
    git('commit', '-qm', 'Public base');
    const baseCommit = git('rev-parse', 'HEAD');
    git('branch', base, baseCommit);

    assert.equal(scan('--private').status, 0);
    expectRefusal(scan('--private', ''), /supply the owner/);
    expectRefusal(scan('--private', '['), /unable to scan/);

    const untracked = join(cwd, 'new instructions.md');
    writeFileSync(untracked, name + '\n');
    expectRefusal(scan('--private'), /untracked files/);
    rmSync(untracked);

    const runtime = ['MULTICA', 'RUNTIME'].join('-');
    writeFileSync(docs, 'Public instructions\n<!-- BEGIN ' + runtime + ' -->\n');
    expectRefusal(scan('--neutrality'), /working tree diff/);

    writeFileSync(docs, 'Public instructions\n' + name + '\n');
    git('add', '.');
    expectRefusal(scan('--private'), /staged diff/);
    git('commit', '-qm', 'Add fixture');
    writeFileSync(docs, 'Public instructions\n');
    git('commit', '-qam', 'Remove fixture');
    expectRefusal(scan('--private'), /forbidden pattern was found in commit [a-f0-9]+/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
