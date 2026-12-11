// Tests for the push checks (.githooks/pre-push, .shady2k/push.mjs), through
// real `git push` from a throwaway clone to a scratch bare remote.
//   node --test .shady2k/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, renameSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX)$/.test(k)));
const made = [];
process.on('exit', () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });

const row = (id) => JSON.stringify({ id, title: 't', issue_type: 'task', status: 'open', labels: [], created_at: '2026-09-29T09:00:00Z', updated_at: '2026-09-29T09:00:00Z' });

function setup() {
  const top = mkdtempSync(join(tmpdir(), 'madarch-push-'));
  made.push(top);
  const root = join(top, 'repo');
  const remote = join(top, 'remote.git');
  const bin = join(top, 'bin');
  const snapshot = join(top, 'work.json');
  mkdirSync(bin);
  const cli = join(bin, 'madarch');
  writeFileSync(cli, '#!/bin/sh\n[ "$*" = "work list --details --json" ] || exit 2\n'
    + 'if [ -n "$WORK_FAIL" ]; then printf "%s\\n" "$WORK_FAIL" >&2; exit 2; fi\ncat "$WORK_FIXTURE"\n');
  chmodSync(cli, 0o755);
  const setWork = (...ids) => writeFileSync(snapshot, JSON.stringify(ids.map(id => ({
    id: `madarch-${id}`, uid: `${id.padEnd(8, '0')}-0000-4000-8000-000000000000`, kind: 'native-task', parent: null,
  }))));
  setWork('a1');
  const fixtureEnv = { ...env, PATH: `${bin}:${env.PATH}`, WORK_FIXTURE: snapshot, WORK_FAIL: '' };
  // What the product's tracker answers instead of a list, for the bridge's own cases.
  const failWith = (reason) => { fixtureEnv.WORK_FAIL = reason; };
  const run = (cmd, args, input, cwd = root) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: fixtureEnv, input });
    return { code: r.status ?? 2, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  execFileSync('git', ['init', '-q', '--bare', remote], { env });
  mkdirSync(root);
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'test@example.com'], ['config', 'user.name', 'test'],
    ['config', 'commit.gpgsign', 'false'], ['config', 'tag.gpgsign', 'false'], ['remote', 'add', 'origin', remote]]) run('git', args);
  const files = [['adapter.mjs', '.shady2k/adapter.mjs'], ['push.mjs', '.shady2k/push.mjs'], ['config.json', '.shady2k/config.json'],
    ['checks/check-commits.mjs', '.shady2k/checks/check-commits.mjs'], ['checks/check-present.mjs', '.shady2k/checks/check-present.mjs'],
    ['checks/document-format.mjs', '.shady2k/checks/document-format.mjs'],
    // check-commits.mjs reads a task's criterion through check.mjs, which reads time-format.mjs (setup 0.51.0).
    ['checks/check.mjs', '.shady2k/checks/check.mjs'], ['checks/time-format.mjs', '.shady2k/checks/time-format.mjs'],
    // Since setup 0.56.0 the checks read their arguments and paths through argv.mjs and regular-file.mjs.
    ['checks/argv.mjs', '.shady2k/checks/argv.mjs'], ['checks/regular-file.mjs', '.shady2k/checks/regular-file.mjs'],
    ['../.githooks/pre-push', '.githooks/pre-push']];
  for (const [from, to] of files) {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    copyFileSync(join(HERE, from), join(root, to));
  }
  mkdirSync(join(root, '.beads'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, '.beads/issues.jsonl'), `${row('madarch-t1')}\n`);
  writeFileSync(join(root, 'src/tool.ts'), 'export {};\n');
  writeFileSync(join(root, 'AGENTS.md'), '# agents\n\nThe tool lives in `src/tool.ts`.\n');
  const commit = (message) => { run('git', ['add', '-A']); return run('git', ['commit', '-q', '-m', message]); };
  commit('base\n\nTask: madarch-t1');
  run('git', ['push', '-q', 'origin', 'main']);
  run('git', ['config', 'core.hooksPath', '.githooks']);
  const push = (...args) => run('git', ['push', 'origin', ...args]);
  const hook = (input) => run('sh', ['.githooks/pre-push', 'origin', remote], input);
  return { root, run, commit, push, hook, setWork, snapshot, failWith };
}

test('a tag and a new branch on a commit the remote holds introduce nothing and pass', () => {
  const s = setup();
  s.run('git', ['tag', '-a', 'v0', '-m', 'v0']);
  let r = s.push('v0');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /refs\/tags\/v0 -> refs\/tags\/v0 introduces no commits: nothing to check/);
  s.run('git', ['branch', 'held']);
  r = s.push('held');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /refs\/heads\/held introduces no commits: nothing to check/);
});

test('a branch or a tag carrying a commit without a task link is refused, naming the commit', () => {
  const s = setup();
  s.run('git', ['switch', '-q', '-c', 'work']);
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('no link here');
  let r = s.push('work');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Push refused: every commit refs\/heads\/work -> refs\/heads\/work introduces must name an existing task/);
  s.run('git', ['tag', 'unlinked']);
  r = s.push('unlinked');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /refs\/tags\/unlinked introduces 1 commit/);
  const ls = s.run('git', ['ls-remote', 'origin']);
  assert.doesNotMatch(ls.out, /work|unlinked/);
});

test('a linked commit passes; an unknown task is refused', () => {
  const s = setup();
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-nope');
  assert.equal(s.push('main').code, 1);
  s.run('git', ['commit', '-q', '--amend', '-m', 'note\n\nTask: madarch-t1']);
  const r = s.push('main');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /introduces 1 commit/);
});

test('a hook given no ref lines, a bad line, or a remote head this clone lacks is refused as unreadable', () => {
  const s = setup();
  let r = s.hook('');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /no ref lines/);
  r = s.hook('refs/heads/main abc\n');
  assert.equal(r.code, 2, r.out);
  const head = s.run('git', ['rev-parse', 'HEAD']).out.trim();
  r = s.hook(`refs/heads/main ${head} refs/heads/main ${'1'.repeat(40)}\n`);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /this clone does not have: fetch, then push again/);
});

test('a deletion passes', () => {
  const s = setup();
  const r = s.hook(`(delete) ${'0'.repeat(40)} refs/heads/gone ${'0'.repeat(40)}\n`);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /deletes a ref: nothing to check/);
});

test('a push removing a path a present document names is refused with that path; restoring it passes', () => {
  const s = setup();
  s.run('git', ['switch', '-q', '-c', 'move']);
  renameSync(join(s.root, 'src/tool.ts'), join(s.root, 'src/moved.ts'));
  s.commit('move\n\nTask: madarch-t1');
  let r = s.push('move');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /src\/tool\.ts/);
  assert.match(r.out, /Push refused: a document that describes the present names a path/);
  renameSync(join(s.root, 'src/moved.ts'), join(s.root, 'src/tool.ts'));
  s.commit('move back\n\nTask: madarch-t1');
  r = s.push('move');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /new errors: 0/);
});

test('product task links use the live tracker without opening the beads export', () => {
  const s = setup();
  s.run('git', ['switch', '-q', '-c', 'side']);
  // A non-file export would make the hook fail if it tried to read it.
  rmSync(join(s.root, '.beads/issues.jsonl'));
  mkdirSync(join(s.root, '.beads/issues.jsonl'));
  writeFileSync(join(s.root, 'src/next.ts'), 'export {};\n');
  s.commit('next\n\nTask: madarch-a2');
  const before = s.push('side');
  assert.equal(before.code, 1, before.out);
  assert.match(before.out, /EISDIR/);
  s.setWork('a1', 'a2');
  const after = s.push('side');
  assert.equal(after.code, 0, after.out);
  assert.doesNotMatch(after.out, /M2/);
});

test('a missing product id uses the temporary bridge once per push', () => {
  const s = setup();
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-t1, madarch-a1');
  const r = s.push('main');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.match(/M2/g)?.length, 1, r.out);
});

test('a hex legacy id resolves by exact match even when it prefixes native ids', () => {
  const s = setup();
  s.setWork('a1b2c', 'a1b2d');
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-a1b2');
  assert.match(s.push('main').out, /task does not exist/);
  writeFileSync(join(s.root, '.beads/issues.jsonl'), `${row('madarch-a1b2')}\n`);
  const r = s.push('main');
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.match(/M2/g)?.length, 1, r.out);
});

test('a failed product read never makes a beads task look valid', () => {
  const s = setup();
  rmSync(s.snapshot);
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-t1');
  const r = s.push('main');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /madarch work list --details --json/);
  assert.doesNotMatch(r.out, /M2/);
});

// The CLI names an unpublished graph by code location: the work command's own, then the graph layer's,
// and an empty field path (hence `: `) before the refusal of the manifest itself (madarch-7dihq).
test('a push whose tracker reports an unpublished graph reads the beads export; a real refusal still fails it', () => {
  const s = setup();
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-t1');
  s.failWith(`${s.root}/madarch/catalog.yaml:1: /$bunfs/root/madarch-linux-x64:1: : expected the graph holds no published manifest, got null`);
  const bridged = s.push('main');
  assert.equal(bridged.code, 0, bridged.out);
  assert.equal(bridged.out.match(/M2/g)?.length, 1, bridged.out);

  // Another expectation from the same code locations is a real refusal of the graph: it must fail.
  writeFileSync(join(s.root, 'note2.md'), 'x\n');
  s.commit('note\n\nTask: madarch-t1');
  s.failWith(`${s.root}/madarch/catalog.yaml:1: /$bunfs/root/madarch-linux-x64:1: /kinds/term: expected declared kind, got "domain"`);
  const refused = s.push('main');
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /expected declared kind/);
  assert.doesNotMatch(refused.out, /M2/);
});

test('documents are compared with the revision before the first commit pushed, not the last', () => {
  const s = setup();
  s.run('git', ['switch', '-q', '-c', 'two']);
  renameSync(join(s.root, 'src/tool.ts'), join(s.root, 'src/moved.ts'));
  s.commit('move\n\nTask: madarch-t1');
  writeFileSync(join(s.root, 'note.md'), 'x\n');
  s.commit('note\n\nTask: madarch-t1');
  const r = s.push('two');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /src\/tool\.ts/);
});

test('a push from a linked worktree leaves the shared repository a work tree', () => {
  const s = setup();
  const wt = join(dirname(s.root), 'wt');
  s.run('git', ['worktree', 'add', '-q', '-b', 'side', wt]);
  writeFileSync(join(wt, 'note.md'), 'x\n');
  const inWt = (args) => s.run('git', args, undefined, wt);
  inWt(['add', '-A']);
  inWt(['commit', '-q', '-m', 'note\n\nTask: madarch-t1']);
  const r = inWt(['push', 'origin', 'side']);
  assert.equal(r.code, 0, r.out);
  const bare = spawnSync('git', ['config', '--file', join(s.root, '.git/config'), 'core.bare'], { encoding: 'utf8' });
  assert.equal(bare.stdout.trim(), 'false');
});
