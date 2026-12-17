import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';

const script = fileURLToPath(new URL('../../.githooks/privacy-range.sh', import.meta.url));
const base = 'fixture-base';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'privacy-range-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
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

  return { cwd, env, call, git, name, scan, expectRefusal, docs, baseCommit };
}

test('privacy range refuses staged, unstaged, untracked and subsequently removed additions', (t) => {
  const { cwd, git, name, scan, expectRefusal, docs } = fixture(t);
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
});

test('privacy range checks empty file paths in the index, working tree and commit history', (t) => {
  const { cwd, git, scan, expectRefusal, name } = fixture(t);
  const path = `${name}\tfixture.md`;
  writeFileSync(join(cwd, path), '');
  git('add', '-N', '--', path);
  expectRefusal(scan('--private'), /working tree diff/);
  git('add', '--', path);
  expectRefusal(scan('--private'), /staged diff/);
  git('commit', '-qm', 'Add empty fixture');
  const added = git('rev-parse', 'HEAD');
  git('rm', '-q', '--', path);
  git('commit', '-qm', 'Remove empty fixture');
  expectRefusal(scan('--private'), new RegExp(`commit ${added}`));
  git('branch', '-f', base, added);
  assert.equal(scan('--private').status, 0, 'A deletion alone introduces no forbidden path');
});

test('privacy range selects binary additions as bytes and scans past invalid UTF-8', (t) => {
  const { cwd, env, call, git, name, expectRefusal } = fixture(t);
  const bin = join(cwd, 'bin');
  const sed = call('sh', ['-c', 'command -v sed']);
  assert.equal(sed.status, 0, sed.stderr);
  mkdirSync(bin);
  writeFileSync(join(bin, 'sed'), [
    '#!/bin/sh',
    'if [ "${LC_ALL-}" != C ]; then',
    '  echo "sed: RE error: illegal byte sequence" >&2',
    '  exit 1',
    'fi',
    'exec "$FIXTURE_SED" "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  git('add', '--', 'bin/sed');
  git('commit', '-qm', 'Install byte selector probe');
  const source = join(cwd, 'payload.bin');
  const bytePrefix = Buffer.from([0xff, 0xfe, 0x00]);
  const configDir = join(env.XDG_CONFIG_HOME, 'madarch');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'private-patterns'), name + '\n');
  const scan = () => call('sh', [script, '--private', base], {
    ...env, PATH: `${bin}:${env.PATH}`, LC_ALL: 'en_US.UTF-8', FIXTURE_SED: sed.stdout.trim(),
  });
  writeFileSync(source, Buffer.concat([bytePrefix, Buffer.from('Public payload\n')]));
  git('add', '--', 'payload.bin');
  const allowed = scan();
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  writeFileSync(source, Buffer.concat([bytePrefix, Buffer.from(name + '\n')]));
  expectRefusal(scan(), /working tree diff/);
  git('add', '--', 'payload.bin');
  expectRefusal(scan(), /staged diff/);
  git('commit', '-qm', 'Add binary fixture');
  const committed = git('rev-parse', 'HEAD');
  git('rm', '-q', '--', 'payload.bin');
  git('commit', '-qm', 'Remove binary fixture');
  expectRefusal(scan(), new RegExp(`commit ${committed}`));
});

function checksSteps() {
  return parse(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')).jobs.checks.steps;
}

const neutralityStep = 'Check repository neutrality in pushed commits';

test('the CI neutrality step checks branch history and uses the previous SHA on main', (t) => {
  const { cwd, call, env, git, expectRefusal, docs, baseCommit } = fixture(t);
  mkdirSync(join(cwd, '.githooks'));
  writeFileSync(join(cwd, '.githooks/privacy-range.sh'), readFileSync(script));
  git('add', '.githooks/privacy-range.sh');
  git('commit', '-qm', 'Install the scanner');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));

  const marker = ['MULTICA', 'RUNTIME'].join('-');
  writeFileSync(docs, `Public instructions\n${marker}\n`);
  git('commit', '-qam', 'First push');
  const firstPush = git('rev-parse', 'HEAD');
  writeFileSync(docs, 'Public instructions\n');
  git('commit', '-qam', 'Second push');
  const { run } = checksSteps().find(step => step.name === neutralityStep);
  const check = (ref, before) => call('bash', ['-e', '-c', run], { ...env, GITHUB_REF: ref, PUSH_BASE: before });

  expectRefusal(check('refs/heads/topic', firstPush), new RegExp(`commit ${firstPush}`));
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  expectRefusal(check('refs/heads/main', baseCommit), new RegExp(`commit ${firstPush}`));
  assert.equal(check('refs/heads/main', firstPush).status, 0);
  assert.notEqual(check('refs/heads/main', '0'.repeat(40)).status, 0);
});

test('CI takes the cleanliness snapshot before running neutrality', () => {
  const steps = checksSteps();
  const snapshot = steps.findIndex(step => step.run?.includes('snapshot "$RUNNER_TEMP/before-run.txt"'));
  assert.ok(snapshot >= 0);
  assert.ok(steps.findIndex(step => step.name === neutralityStep) > snapshot);
});
