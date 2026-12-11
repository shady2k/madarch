// Tests for the tracker adapter's claim operation (.shady2k/adapter.mjs): the
// judgement on pure data and the CLI handoff in a throwaway repository.
//   node --test .shady2k/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { claimPlan, normalize } from './adapter.mjs';
import { spansOf } from './checks/time-format.mjs';

const leaf = (id, extra = {}) => ({ id, type: 'task', status: 'open', parent: 'stage', blockedBy: [], holder: null, ...extra });
const done = (id, extra = {}) => leaf(id, { status: 'implemented', integration: { revision: 'r1', evidence: 'x' }, ...extra });
const merged = (rev) => rev === 'r1';
const stage = { id: 'stage', type: 'epic', status: 'open', parent: null, blockedBy: [], holder: null };

test('work records: every [shady2k-time comment goes out raw, with its tracker id, time and author; others stay out', () => {
  const body = '[shady2k-time v1] claim\nat: 2026-09-27T10:00:00Z\n  trailing space kept  \n';
  const row = { id: 'm-1', title: 't', issue_type: 'task', status: 'open', labels: [], created_at: '2026-09-27T09:00:00Z', updated_at: '2026-09-27T09:00:00Z',
    comments: [
      { id: 7, issue_id: 'm-1', author: 'claude-coordinator:x@y:main#1', text: body, created_at: '2026-09-27T10:00:01Z' },
      { id: 8, issue_id: 'm-1', author: 'someone', text: 'implemented: {}', created_at: '2026-09-27T10:05:00Z' },
      { id: 9, issue_id: 'm-1', author: 'someone', text: ' [shady2k-time v1] not at the start', created_at: '2026-09-27T10:06:00Z' },
    ] };
  const [issue] = normalize(JSON.stringify(row) + '\n', 'test').issues;
  assert.deepEqual(issue.comments, [{ id: '7', at: '2026-09-27T10:00:01Z', author: 'claude-coordinator:x@y:main#1', body }]);
  const [plain] = normalize(JSON.stringify({ ...row, comments: undefined }) + '\n', 'test').issues;
  assert.deepEqual(plain.comments, []);
});

test('claim: a leaf with no open blocker is claimed without force', () => {
  assert.deepEqual(claimPlan([stage, leaf('a')], 'a', merged), { force: false });
  assert.deepEqual(claimPlan([stage, leaf('p', { status: 'closed' }), leaf('a', { blockedBy: ['p'] })], 'a', merged), { force: false });
});

test('claim: an implemented prerequisite in the same stage is allowed after its revision lands', () => {
  assert.deepEqual(claimPlan([stage, done('p'), leaf('a', { blockedBy: ['p'] })], 'a', merged), { force: true });
});

test('claim: every other prerequisite refuses, and says why', () => {
  const cases = [
    [[done('p', { integration: { revision: 'r2' } })], /does not contain; merge it first/],
    [[done('p', { integration: undefined })], /no recorded revision/],
    [[done('p', { parent: 'other' })], /another stage \(other\)/],
    [[leaf('p')], /is open; it must be closed, or implemented/],
    [[leaf('p', { status: 'submitted' })], /is submitted/],
    [[leaf('p', { status: 'active' })], /is active/],
    [[], /not in the tracker/],
  ];
  for (const [pre, reason] of cases) {
    const plan = claimPlan([stage, ...pre, leaf('a', { blockedBy: ['p'] })], 'a', merged);
    assert.match(plan.refuse ?? '', reason);
  }
  // One good prerequisite does not excuse a bad one.
  const mixed = claimPlan([stage, done('p'), leaf('q'), leaf('a', { blockedBy: ['p', 'q'] })], 'a', merged);
  assert.match(mixed.refuse, /prerequisite q is open/);
});

test('claim: a same-stage prerequisite needs a real stage as the shared parent', () => {
  const task = { ...stage, type: 'task' };
  assert.match(claimPlan([task, done('p'), leaf('a', { blockedBy: ['p'] })], 'a', merged).refuse, /another stage/);
  assert.match(claimPlan([done('p'), leaf('a', { blockedBy: ['p'] })], 'a', merged).refuse, /another stage/);
});

test('claim: a prerequisite in an accepted, still open stage of the same feature counts once the accepted revision is here', () => {
  const feature = { id: 'feat', type: 'epic', status: 'open', parent: null, blockedBy: [], holder: null };
  const s1 = { id: 's1', type: 'epic', status: 'open', parent: 'feat', blockedBy: [], holder: null, acceptance: { revision: 'r1' } };
  const s2 = { id: 's2', type: 'epic', status: 'open', parent: 'feat', blockedBy: [], holder: null };
  const pre = done('p', { parent: 's1', integration: { revision: 'r0' } });
  const a = leaf('a', { parent: 's2', blockedBy: ['p'] });
  assert.deepEqual(claimPlan([feature, s1, s2, pre, a], 'a', merged), { force: true });
  // Not accepted yet, or accepted at a revision this checkout lacks: refused.
  assert.match(claimPlan([feature, { ...s1, acceptance: undefined }, s2, pre, a], 'a', merged).refuse, /stage s1 is not accepted/);
  assert.match(claimPlan([feature, { ...s1, acceptance: { revision: 'r2' } }, s2, pre, a], 'a', merged).refuse, /accepted at r2, which this checkout does not contain/);
  // Another feature's stage: it must close first, accepted or not.
  const other = { ...s1, parent: 'other-feature' };
  assert.match(claimPlan([feature, other, s2, pre, a], 'a', merged).refuse, /another feature/);
  // A prerequisite that is not implemented is still refused, whatever its stage.
  assert.match(claimPlan([feature, s1, s2, leaf('p', { parent: 's1' }), a], 'a', merged).refuse, /prerequisite p is open/);
});

test('acceptance: a stage carries the final revision of its latest accepted: record', () => {
  const row = (comments) => ({ id: 's', title: 't', issue_type: 'epic', status: 'open', labels: [], comments });
  const c = (id, text) => ({ id, text, author: 'x', created_at: `2026-10-0${id}T00:00:00Z` });
  const one = (comments) => normalize(JSON.stringify(row(comments)) + '\n', 'test').issues[0].acceptance;
  assert.deepEqual(one([c(1, 'accepted: {"base": "b1", "final": "f1"}\nmore')]), { revision: 'f1' });
  assert.deepEqual(one([c(1, 'accepted: stage s — title\n\nBase: aaa1111\nFinal: bbb2222cc')]), { revision: 'bbb2222cc' });
  assert.deepEqual(one([c(1, 'accepted: x\nBase revision: aaa1111. Final revision: ccc3333 (documents).')]), { revision: 'ccc3333' });
  assert.deepEqual(one([c(1, 'accepted: {"final": "f1"}'), c(2, 'accepted: {"final": "f2"}')]), { revision: 'f2' });
  assert.equal(one([c(1, 'accepted: owner said yes')]), undefined);
  assert.equal(one([c(1, 'note: accepted: {"final": "f1"}')]), undefined);
});

test('claim: the recheck after claiming wants the claim held by this actor and the blockers still good', () => {
  const held = leaf('a', { status: 'active', holder: 'w1', blockedBy: ['p'] });
  assert.deepEqual(claimPlan([stage, done('p'), held], 'a', merged, 'w1'), { force: true });
  assert.match(claimPlan([stage, done('p'), held], 'a', merged, 'w2').refuse, /held by w1, not by w2/);
  assert.match(claimPlan([stage, leaf('p'), held], 'a', merged, 'w1').refuse, /prerequisite p is open/);
});

test('claim: only an open, unheld leaf is claimed', () => {
  assert.match(claimPlan([stage, leaf('a')], 'stage', merged).refuse, /not a leaf/);
  assert.match(claimPlan([{ ...stage, id: 'lone' }], 'lone', merged).refuse, /not a leaf/);
  assert.match(claimPlan([stage, leaf('a', { holder: 'w1' })], 'a', merged).refuse, /already held by w1/);
  assert.match(claimPlan([stage, leaf('a', { status: 'active' })], 'a', merged).refuse, /is active, not open/);
  assert.match(claimPlan([stage, leaf('a', { status: 'implemented' })], 'a', merged).refuse, /is implemented, not open/);
  assert.match(claimPlan([stage], 'missing', merged).refuse, /not in the tracker/);
});

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX|COMMON_DIR)$/.test(k)
  && k !== 'MADARCH_WORK_PRODUCT'));

const at = '2026-12-11T00:00:00Z';
const workRow = (id, extra = {}) => ({
  id: `demo-${id}`, uid: `${id}0000000-0000-4000-8000-000000000000`, kind: 'native-task', status: 'open',
  title: id, body: '', parent: null, labels: [], blockedBy: [], holder: null, reservationId: null, comments: [],
  createdAt: at, updatedAt: at, ...extra,
});
const workRecord = (uid, text) => ({ uid, text, author: 'worker', at });

function workFixture(runTest) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-handoff-'));
  try {
    const cli = join(root, 'madarch');
    writeFileSync(cli, '#!/bin/sh\n[ "$*" = "work list --details --json" ] || exit 2\ncat work.json\n');
    chmodSync(cli, 0o755);
    mkdirSync(join(root, '.shady2k'));
    copyFileSync(fileURLToPath(new URL('./adapter.mjs', import.meta.url)), join(root, '.shady2k/adapter.mjs'));
    const env = { ...cleanEnv(), PATH: `${root}:${process.env.PATH}` };
    const read = (...items) => {
      writeFileSync(join(root, 'work.json'), JSON.stringify(items));
      return JSON.parse(execFileSync(process.execPath, ['.shady2k/adapter.mjs', 'backlog'], {
        cwd: root, env, encoding: 'utf8',
      })).issues;
    };
    runTest(read);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a submitted task can be reopened after review and a reservation reports active', () => workFixture(read => {
  const submitted = workRecord('submission', 'submitted: {"revision":"r1","evidence":"local checks"}');
  const reopened = workRecord('reopen', 'reopened: review requested changes');
  const task = workRow('a', { comments: [submitted] });
  assert.match(claimPlan(read(task), task.id, merged).refuse, /is submitted/);
  const open = read({ ...task, comments: [submitted, reopened] });
  assert.equal(open[0].status, 'open');
  assert.equal(open[0].delivery, undefined);
  assert.deepEqual(claimPlan(open, task.id, merged), { force: false });
  assert.equal(read({ ...task, labels: ['submitted'], comments: [submitted, reopened] })[0].status, 'open');
  const resubmitted = workRecord('resubmission', 'submitted: {"revision":"r2","evidence":"updated checks"}');
  assert.deepEqual(read({ ...task, comments: [submitted, reopened, resubmitted] })[0].delivery,
    { revision: 'r2', evidence: 'updated checks' });

  const reservation = { holder: 'worker', reservationId: workRow('b').uid };
  const held = read({ ...task, ...reservation, status: 'in_progress' });
  assert.equal(held[0].status, 'active');
  assert.deepEqual(claimPlan(held, task.id, merged, 'worker'), { force: false });
  assert.equal(read({ ...task, ...reservation })[0].status, 'open');
}));

test('imported comments retain the IDs and dates the gate reads', () => workFixture(read => {
  const imported = workRow('a', {
    values: { source_created_at: '2026-12-10T00:00:00Z', source_updated_at: '2026-12-10T01:00:00Z' },
    comments: [
      { ...workRecord('original', '[shady2k-time v1] claim'), externalReferences: [{ system: 'beads:comment', externalId: '5109' }] },
      { ...workRecord('void', '[shady2k-time v1] void\ncomment: 5109\nat: 2026-12-11T00:01:00Z\nnote: Superseded\n'), at: '2026-12-11T00:01:00Z' },
    ],
  });
  const issues = read(imported);
  assert.deepEqual(issues[0].comments.map(record => record.id), ['5109', 'void']);
  assert.equal(issues[0].createdAt, imported.values.source_created_at);
  assert.equal(issues[0].updatedAt, imported.values.source_updated_at);
  const result = spansOf({ issues });
  assert.ok(result.voided.has('5109'));
  assert.deepEqual(result.idle, []);
  assert.deepEqual(result.damaged, []);
}));

test('the backlog keeps historical task order when new IDs reverse it', () => workFixture(read => {
  const first = workRow('b', { externalReferences: [{ system: 'beads', externalId: 'madarch-first' }] });
  const second = workRow('a', { externalReferences: [{ system: 'beads', externalId: 'madarch-second' }] });
  assert.deepEqual(read(second, first).map(issue => issue.id), [first.id, second.id]);
}));

test('an unavailable tracker refuses the gate instead of reading the beads export', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-tracker-refusal-'));
  try {
    mkdirSync(join(root, '.shady2k'));
    mkdirSync(join(root, '.beads'));
    const adapter = join(root, '.shady2k/adapter.mjs');
    copyFileSync(fileURLToPath(new URL('./adapter.mjs', import.meta.url)), adapter);
    writeFileSync(join(root, '.beads/issues.jsonl'),
      JSON.stringify({ id: 'madarch-legacy', title: 'Legacy task', issue_type: 'task', status: 'open', created_at: at, updated_at: at }) + '\n');
    const cli = join(root, 'madarch');
    writeFileSync(cli, `#!/bin/sh
printf '%s' "$WORK_STDOUT"
printf '%s\n' "$WORK_STDERR" >&2
exit "$WORK_STATUS"
`, { mode: 0o755 });
    const run = (args, { stderr = '', status = 1, stdout = '' } = {}) =>
      spawnSync(process.execPath, [adapter, ...args], {
        cwd: root, encoding: 'utf8', env: { ...cleanEnv(), PATH: `${root}:${process.env.PATH}`,
          WORK_STATUS: String(status), WORK_STDERR: stderr, WORK_STDOUT: stdout },
      });
    // The commit-link input names a task, so a refusal below is the CLI's own refusal of the
    // tracker and never a read of a message file the test forgot to write.
    const message = join(root, 'message');
    writeFileSync(message, 'note\n\nTask: madarch-legacy\n');
    // Shapes the CLI has handed this adapter: no work command at all, the graph refusing an
    // unpublished manifest, and a store whose schema is older than the one the CLI reads.
    for (const stderr of [
      'unknown subcommand "work": the subcommands are "init" and "version"',
      '/product/madarch/catalog.yaml:1: expected the graph holds no published manifest, got null',
      '/home/dev/repos/madarch/madarch/catalog.yaml:1: /$bunfs/root/madarch-linux-x64:1: : expected the graph holds no published manifest, got null',
      '/product/madarch/catalog.yaml:1: database owner "/store/graph (postgres:///store/graph/.pgsock:5432/madarch)": column "missing_field" does not exist',
    ]) {
      const result = run(['backlog'], { stderr });
      assert.equal(result.status, 2, result.stderr);
      assert.ok(result.stderr.includes(stderr), result.stderr);
      assert.equal(result.stdout, '', 'the beads export is never read');
      assert.doesNotMatch(result.stderr, /warning:/);
      const links = run(['commits', '--message', message], { stderr });
      assert.equal(links.status, 2, links.stderr);
      assert.ok(links.stderr.includes(stderr), 'the refusal is the CLI text the tracker gave');
      assert.doesNotMatch(links.stderr, /ENOENT|no such file/);
    }
    for (const [options, reason] of [
      [{ stderr: '/product/madarch/catalog.yaml:1: database owner "/store/graph": permission denied' }, /permission denied/],
      [{ stderr: '/product/madarch/catalog.yaml:1: no such product' }, /no such product/],
      [{ stderr: '/product/madarch/catalog.yaml:1: invalid manifest: /kinds is not a mapping' }, /invalid manifest/],
      [{ stderr: 'relation "work_items" does not exist' }, /relation "work_items" does not exist/],
      [{ stdout: 'invalid JSON', status: 0 }, /returned invalid JSON/],
      [{ stdout: 'null', status: 0 }, /returned invalid or duplicate work identities/],
      [{ stdout: JSON.stringify([workRow('a', { body: 'column "x" does not exist', comments: null })]), status: 0 },
        /returned incomplete details/],
    ]) {
      const result = run(['backlog'], options);
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, reason);
      assert.doesNotMatch(result.stderr, /warning:/);
    }
    const live = run(['backlog'], { stdout: JSON.stringify([workRow('a')]), status: 0 });
    assert.equal(live.status, 0, live.stderr);
    assert.equal(live.stderr, '');
    assert.deepEqual(JSON.parse(live.stdout).issues.map(issue => issue.id), ['demo-a']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the product the hooks read is named by this clone: MADARCH_WORK_PRODUCT, then madarch.workProduct', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-tracker-product-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: root, env: cleanEnv(), stdio: 'pipe' });
    git('init');
    mkdirSync(join(root, '.shady2k'));
    const adapter = join(root, '.shady2k/adapter.mjs');
    copyFileSync(fileURLToPath(new URL('./adapter.mjs', import.meta.url)), adapter);
    const cli = join(root, 'madarch');
    writeFileSync(cli, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> calls\nprintf \'[]\\n\'\n', { mode: 0o755 });
    const run = (env) => {
      rmSync(join(root, 'calls'), { force: true });
      const result = spawnSync(process.execPath, [adapter, 'backlog'], {
        cwd: root, encoding: 'utf8', env: { ...cleanEnv(), PATH: `${root}:${process.env.PATH}`, ...env },
      });
      assert.equal(result.status, 0, result.stderr);
      return readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
    };
    assert.deepEqual(run({}), ['work list --details --json']);
    git('config', 'madarch.workProduct', '/products/madarch');
    assert.deepEqual(run({}), ['work list --details --json --product /products/madarch']);
    assert.deepEqual(run({ MADARCH_WORK_PRODUCT: '/elsewhere/product' }),
      ['work list --details --json --product /elsewhere/product']);
    assert.deepEqual(run({ MADARCH_WORK_PRODUCT: '  ' }), ['work list --details --json --product /products/madarch']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live prerequisite cannot bypass its current status with an old integration record', () => workFixture(read => {
  const stage = workRow('a', { kind: 'stage' });
  const blocker = workRow('b', {
    parent: stage.uid, comments: [workRecord('integration', 'implemented: {"revision":"r1","evidence":"checks"}')],
  });
  const dependent = workRow('c', { parent: stage.uid, blockedBy: [blocker.uid] });
  assert.deepEqual(claimPlan(read(stage, blocker, dependent), dependent.id, merged), { force: true });
  for (const [status, projected] of [['blocked', 'open'], ['in_progress', 'active']]) {
    const issues = read(stage, { ...blocker, status }, dependent);
    assert.equal(issues.find(issue => issue.id === blocker.id).integration, undefined);
    assert.match(claimPlan(issues, dependent.id, merged).refuse, new RegExp(`prerequisite demo-b is ${projected}`));
  }
}));

test('claim rechecks the store and releases its exact reservation when a new blocker appears', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-claim-'));
  try {
    const env = { ...cleanEnv(), PATH: `${root}:${process.env.PATH}` };
    const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
    run('git', ['init', '-q', '-b', 'main']);
    run('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
    const revision = run('git', ['rev-parse', 'HEAD']);
    mkdirSync(join(root, '.shady2k'));
    copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'adapter.mjs'), join(root, '.shady2k/adapter.mjs'));
    const stage = workRow('a', { kind: 'stage' });
    const record = { uid: workRow('d').uid, text: `implemented: ${JSON.stringify({revision, evidence: 'test'})}`, author: 'team', at: '2026-12-11T00:00:00Z' };
    const blocker = workRow('b', { parent: stage.uid, comments: [record] });
    const target = workRow('c', { parent: stage.uid, blockedBy: [blocker.uid] });
    const newBlocker = workRow('d');
    const reservation = workRow('e').uid;
    writeFileSync(join(root, 'before.json'), JSON.stringify([stage, blocker, target]));
    writeFileSync(join(root, 'after.json'), JSON.stringify([stage, blocker, newBlocker, {
      ...target, status: 'in_progress', holder: 'worker', reservationId: reservation, blockedBy: [blocker.uid, newBlocker.uid],
    }]));
    writeFileSync(join(root, 'madarch'), `#!/bin/sh
case "$*" in
  "work list --details --json") if [ -f claimed ]; then cat after.json; else cat before.json; fi ;;
  "work claim ${target.uid} --allow-blocker ${blocker.uid} --json")
    [ "$GIT_AUTHOR_NAME" = worker ] || exit 3
    touch claimed
    printf '%s\n' '{"reservationId":"${reservation}"}' ;;
  "work release ${reservation} --json")
    [ "$GIT_AUTHOR_NAME" = worker ] || exit 3
    printf '%s\n' "$3" > released
    printf '%s\n' '{}' ;;
  *) exit 2 ;;
esac
`);
    chmodSync(join(root, 'madarch'), 0o755);
    assert.throws(() => run(process.execPath, ['.shady2k/adapter.mjs', 'claim', target.id, '--actor', 'worker']), error => {
      assert.match(String(error.stderr), /reservation .* released: .*prerequisite demo-d is open/);
      return true;
    });
    assert.equal(readFileSync(join(root, 'released'), 'utf8').trim(), reservation);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a historical backlog request is refused before reading live inputs', () => {
  for (const revision of ['HEAD', 'no-such-revision', undefined]) {
    const adapter = join(dirname(fileURLToPath(import.meta.url)), 'adapter.mjs');
    const args = [adapter, 'backlog', '--at', ...revision === undefined ? [] : [revision]];
    assert.throws(() => execFileSync(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }), error => {
      assert.equal(error.status, 2);
      assert.equal(error.stdout.length, 0);
      assert.match(String(error.stderr), /does not provide backlog snapshots at Git revisions/);
      return true;
    });
  }
});
