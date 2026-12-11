// Tests for the document adapter and wrapper (.shady2k/documents.mjs), run
// against throwaway git repositories: real files, real git, a fixture for the tracker CLI.
//   node --test .shady2k/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { digest, decided } from './checks/check-docs.mjs';
import { parseChange, buildInputs, runCheck, commitGate, isProduct, revisionOf, checkRevisionOf } from './documents.mjs';

const VISION = `# Vision

## Audience
Architects of large systems.

## Problem
Their diagrams go stale.

## Outcome
A graph that stays current.

## Exclusions
Runtime observation.
`;
const MILESTONE = `# MVP

## Outcomes and acceptance
1. A person sees the graph.

## Exclusions
- Authentication.
`;
const capability = (id, reqs) => `# ${id} capability

Capability: ${id}

## Purpose
What ${id} is for.
${reqs.map(([rid, statement, scenario = true]) => `
## Requirement: ${rid} — Title of ${rid}
${statement}
${scenario ? `
### Scenario: ${rid}-s1
- Given: a state
- When: an event
- Then: a result
` : ''}`).join('')}`;

const change = ({ id = 'add-views', base, tasks = 'm-leaf', kind = 'behavior', extra = '', coverage, preserves = 'None.', rationale = '', seen = 'Kind: command\nPlace: `madarch views` in a terminal\n\n1. The person runs it and sees the views listed.' }) => `# Add views

Change: ${id}
Base: ${base}
Tasks: ${tasks}
Kind: ${kind}

## Intent
Let a person see views.

## Out of scope
Everything else.
${rationale ? `\n## Rationale\n${rationale}\n` : ''}
## Changes to requirements
See the proposed capability files beside this record.

## Preserved contracts
${preserves}

## Coverage
${coverage ?? '- views/show: test-views'}
${seen === null ? '' : `\n## Where it is seen\n${seen}\n`}
## Blocking questions
None.
${extra}`;

const row = (id, type = 'task', extra = {}) => ({ id, title: id, issue_type: type, status: 'open', labels: ['mvp', 'views'], created_at: '2026-09-24T00:00:00Z', updated_at: '2026-09-24T00:00:00Z', ...extra });
const child = (id, parent, extra = {}) => row(id, 'task', { dependencies: [{ issue_id: id, depends_on_id: parent, type: 'parent-child' }], ...extra });
const comment = (text, at = '2026-09-24T01:00:00Z') => ({ text, created_at: at });

const DOC_CONFIG = { mode: 'new', approvalFor: ['behavior'], exempt: { adoptedAt: '2026-09-24', tasks: ['m-old'] } };
const POLICY = {
  schemaVersion: 1, requireApproval: true,
  requiredChecks: [
    { id: 'static', kind: 'static', appliesTo: ['behavior', 'no-behavior'] },
    { id: 'test', kind: 'test', appliesTo: ['behavior', 'no-behavior'] },
    { id: 'mutation', kind: 'mutation', appliesTo: ['behavior', 'no-behavior'] },
    { id: 'review', kind: 'review' },
  ],
};

// A hook runs with git's own index in GIT_INDEX_FILE; the throwaway repositories must not use it.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX)$/.test(k)));
const made = [];
process.on('exit', () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
const bin = mkdtempSync(join(tmpdir(), 'madarch-docs-cli-'));
made.push(bin);
const cli = join(bin, 'madarch');
writeFileSync(cli, '#!/bin/sh\n[ "$*" = "work list --details --json" ] || exit 2\ncat .git/work.json\n');
chmodSync(cli, 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
const uid = id => createHash('sha256').update(id).digest('hex').slice(0, 32)
  .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');


function repo() {
  const root = mkdtempSync(join(tmpdir(), 'madarch-docs-'));
  made.push(root);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  };
  const remove = (path) => rmSync(join(root, path), { recursive: true, force: true });
  const tracker = (rows) => write('.git/work.json', rows.map(r => ({
    id: r.id, uid: uid(r.id), title: r.title, kind: r.issue_type, status: r.status,
    labels: r.labels, body: r.description ?? '', parent: r.dependencies?.[0] ? uid(r.dependencies[0].depends_on_id) : null,
    blockedBy: [], holder: null, reservationId: null, createdAt: r.created_at, updatedAt: r.updated_at,
    externalReferences: r.externalReferences,
    comments: (r.comments ?? []).map((c, index) => ({ uid: String(c.id ?? `native-${index}`), at: c.created_at, author: 'Test', text: c.text })),
  })));
  const commit = (msg = 'c') => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg); return git('rev-parse', 'HEAD'); };
  write('.shady2k/config.json', { currentMilestone: 'mvp' });
  write('.shady2k/documents.json', DOC_CONFIG);
  write('.shady2k/document-policy.json', POLICY);
  write('docs/vision.md', VISION);
  write('docs/milestones/mvp.md', MILESTONE);
  tracker([row('m-leaf'), row('m-epic', 'epic'), row('m-other'), row('m-old'), child('m-split', 'm-old')]);
  const base = commit('base');
  return { root, git, write, remove, tracker, commit, base };
}

const ids = (violations) => [...new Set(violations.map((v) => v.id))].sort();
const approval = (r, id) => {
  const { model } = buildInputs(r.root, { phase: 'feature', change: id, candidate: 'worktree' });
  return comment(`approval: ${JSON.stringify({ changeDigest: digest(decided(model.change)), reference: 'owner: "yes" in the preflight' })}`);
};

test('product code is everything outside docs, tooling, tracker, hooks and root notes', () => {
  for (const p of ['src/a.ts', 'package.json', 'test/x.test.ts', 'docs2/a.md', '.github/dependabot.yml', '.github/workflows2/x.yml', '.github/CODEOWNERS.bak']) assert.equal(isProduct(p), true, p);
  for (const p of ['docs/vision.md', '.shady2k/documents.mjs', '.beads/issues.jsonl', '.githooks/pre-commit', 'README.md', '.gitattributes', '.github/workflows/ci.yml', '.github/CODEOWNERS'])
    assert.equal(isProduct(p), false, p);
});

test('a change record parses its header, sections and bullets', () => {
  const c = parseChange(change({ base: 'abc', tasks: 'm-leaf, m-other', preserves: '- views/show: unchanged', coverage: '- views/show: test-views, review' }), 'add-views');
  assert.equal(c.id, 'add-views');
  assert.equal(c.base, 'abc');
  assert.deepEqual(c.taskIds, ['m-leaf', 'm-other']);
  assert.equal(c.kind, 'behavior');
  assert.equal(c.intent, 'Let a person see views.');
  assert.deepEqual(c.preserves, [{ capability: 'views', requirement: 'show' }]);
  assert.deepEqual(c.coverage, [{ capability: 'views', requirement: 'show', checks: ['test-views', 'review'] }]);
  assert.deepEqual(c.openQuestions, []);
});

test('a change record that cannot be read exactly is refused, not guessed', () => {
  assert.throws(() => parseChange(change({ base: 'abc', extra: '\n## Notes\nx\n' }), 'add-views'), /unrecognized section: Notes/);
  assert.throws(() => parseChange(change({ base: 'abc', extra: '\n## Intent\nagain\n' }), 'add-views'), /duplicate section: Intent/);
  assert.throws(() => parseChange(change({ base: 'abc' }).replace('Kind: behavior\n', ''), 'add-views'), /Kind/);
  assert.throws(() => parseChange(change({ base: 'abc', kind: 'feature' }), 'add-views'), /Kind/);
  assert.throws(() => parseChange(change({ base: 'abc' }), 'other-dir'), /directory/);
  assert.throws(() => parseChange(change({ base: 'abc', coverage: 'views/show is covered' }), 'add-views'), /Coverage/);
  assert.throws(() => parseChange(change({ base: 'abc' }).replace('Base: abc\n', ''), 'add-views'), /Base/);
});

test('product phase: a complete vision and charter pass, a missing vision is refused', () => {
  const r = repo();
  assert.deepEqual(runCheck(r.root, { phase: 'product', candidate: 'worktree' }).violations, []);
  r.remove('docs/vision.md');
  assert.deepEqual(ids(runCheck(r.root, { phase: 'product', candidate: 'worktree' }).violations), ['unfinished-content']);
});

test('deltas are computed from the pinned base, and an absent baseline admits additions', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const { model } = buildInputs(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' });
  assert.equal(model.change.deltas.length, 1);
  assert.equal(model.change.deltas[0].before, null);
  assert.equal(model.change.deltas[0].after.statement, 'When asked, the server shall show views.');
  assert.deepEqual(model.baseline, []);
  assert.deepEqual(model.current, []);
});

test('feature phase: ready change passes; missing scenario, unknown task, epic and missing approval are refused', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.tracker([row('m-leaf', 'task', { comments: [] }), row('m-epic', 'epic')]);
  assert.deepEqual(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations), ['missing-approval']);
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] }), row('m-epic', 'epic')]);
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);

  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.', false]]));
  assert.ok(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations).includes('missing-scenario'));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));

  for (const tasks of ['m-nope', 'm-epic']) {
    r.write('docs/changes/add-views/change.md', change({ base: r.base, tasks }));
    assert.ok(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations).includes('untracked-change'), tasks);
  }
});

test('where a change is seen: its section parses into whereSeen, wrapped lines joined', () => {
  const seen = 'Kind: screen\nPlace: the views page,\n  under the product\nMockup: docs/mockups/views.png\n\n1. The person opens the page\n   from the sidebar.\n- They see the views.';
  assert.deepEqual(parseChange(change({ base: 'abc', seen }), 'add-views').whereSeen, {
    kind: 'screen', place: 'the views page, under the product', mockup: 'docs/mockups/views.png',
    steps: ['The person opens the page from the sidebar.', 'They see the views.'],
  });
  assert.deepEqual(parseChange(change({ base: 'abc', seen: 'Kind: internal\nPlace: the fill store\nReason: nothing a person reaches changes\n\n1. A test reads the store.' }), 'add-views').whereSeen,
    { kind: 'internal', place: 'the fill store', internalReason: 'nothing a person reaches changes', steps: ['A test reads the store.'] });
  assert.equal(parseChange(change({ base: 'abc', seen: null }), 'add-views').whereSeen, undefined);
});

test('a where-it-is-seen section that cannot be read exactly is refused, not guessed', () => {
  const parse = (seen) => () => parseChange(change({ base: 'abc', seen }), 'add-views');
  assert.throws(parse('Kind: page\nPlace: x\n\n1. y'), /Kind: page is not one of screen, command, request, log, internal/);
  assert.throws(parse('Place: x\n\n1. y'), /missing "Kind:/);
  assert.throws(parse('Kind: command\n\n1. y'), /missing "Place:/);
  assert.throws(parse('Kind: command\nKind: log\nPlace: x'), /duplicate line "Kind:"/);
  assert.throws(parse('Kind: command\nPlace: x\n\nThe person runs it.'), /expected "Kind:"/);
  assert.throws(parse('Kind: command\nPlace: x\n\n1. y\nReason: late'), /expected "Kind:"/);
});

test('feature phase: a change with no section, or a screen without a mockup in the tree, is refused and told the form', () => {
  const r = repo();
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.write('docs/changes/add-views/change.md', change({ base: r.base, seen: null }));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] })]);
  const missing = runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' });
  assert.deepEqual(ids(missing.violations), ['missing-observation']);
  assert.match(missing.text, /## Where it is seen/);

  const screen = 'Kind: screen\nPlace: the views page\nMockup: docs/mockups/views.png\n\n1. The person opens it.';
  r.write('docs/changes/add-views/change.md', change({ base: r.base, seen: screen }));
  assert.deepEqual(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations), ['missing-mockup']);
  r.write('docs/mockups/views.png', '');
  assert.deepEqual(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations), ['missing-mockup'], 'an empty file is no mockup');
  r.remove('docs/mockups/views.png');
  symlinkSync('missing.png', join(r.root, 'docs/mockups/views.png'));
  assert.deepEqual(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations), ['missing-mockup'], 'a symlink is no mockup');
  r.remove('docs/mockups/views.png');
  r.write('docs/mockups/views.png', 'png');
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);
  r.write('docs/changes/add-views/change.md', change({ base: r.base, seen: screen.replace('docs/mockups/views.png', 'docs/prototypes/P-001-views.md') }));
  r.write('docs/prototypes/P-001-views.md', '# P-001 views\n');
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);
});

test('a requirement the proposal keeps unchanged is no delta', () => {
  const r = repo();
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const base = r.commit('views accepted');
  r.write('docs/changes/add-views/change.md', change({ base, coverage: '- views/group: test-views' }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [
    ['show', 'When asked, the server shall show views.'], ['group', 'When a domain is large, the server shall group it.']]));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] })]);
  const { model } = buildInputs(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' });
  assert.deepEqual(model.change.deltas.map((d) => d.requirement), ['group']);
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);
});

test('stale requirement: the target moved the requirement since the pinned base', () => {
  const r = repo();
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const base = r.commit('views accepted');
  r.write('docs/changes/add-views/change.md', change({ base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show grouped views.']]));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] })]);
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);
  // Another change lands on the target and rewrites the same requirement.
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views within a second.']]));
  r.commit('another change landed');
  assert.ok(ids(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations).includes('stale-base'));
});

test('an unrelated parallel change landing on the target does not disturb this one', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] })]);
  r.write('docs/system/capabilities/ingest.md', capability('ingest', [['clone', 'When given an address, the server shall clone it.']]));
  r.commit('ingest accepted elsewhere');
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }).violations, []);
});

test('acceptance: missing and stale receipts are refused, receipts for this revision pass', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.write('src/views.ts', 'export const views = 1;\n');
  const appr = approval(r, 'add-views');
  r.tracker([row('m-leaf', 'task', { comments: [appr] })]);
  const head = r.commit('implemented');
  assert.ok(ids(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations).includes('unproved-check'));

  const rev = revisionOf(r.root, head);
  const receipts = (revision) => ['static', 'test', 'mutation', 'review', 'test-views'].map((id) =>
    comment(`check: ${JSON.stringify({ id, status: 'passed', reference: `log:${id}`, revision })}`));
  r.tracker([row('m-leaf', 'task', { comments: [appr, ...receipts('content:old')] })]);
  assert.ok(ids(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations).includes('stale-evidence'));
  r.tracker([row('m-leaf', 'task', { comments: [appr, ...receipts(rev)] })]);
  assert.deepEqual(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations, []);
  // The tracker file is not part of the revision: recording evidence does not stale it.
  r.commit('evidence recorded');
  assert.equal(revisionOf(r.root, 'HEAD'), rev);
});

test('a receipt stands for what its check reads: an ignored path keeps it, any other edit stales it', () => {
  const r = repo();
  const policy = { ...POLICY, requiredChecks: POLICY.requiredChecks.map((c) => (c.id === 'review' ? c : { ...c, ignores: ['docs/'] })) };
  r.write('.shady2k/document-policy.json', policy);
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.write('src/views.ts', 'export const views = 1;\n');
  const appr = approval(r, 'add-views');
  const head = r.commit('implemented');
  const pin = (id, at = head) => (policy.requiredChecks.find((c) => c.id === id)?.ignores ? checkRevisionOf(r.root, at, id) : revisionOf(r.root, at));
  const receipts = (at) => ['static', 'test', 'mutation', 'review', 'test-views'].map((id) =>
    comment(`check: ${JSON.stringify({ id, status: 'passed', reference: `log:${id}`, revision: pin(id, at) })}`));
  // Each check with ignores is exported with a pin of its own; the others read the whole revision.
  const { model } = buildInputs(r.root, { phase: 'acceptance', change: 'add-views', candidate: head });
  assert.deepEqual(model.checkRevisions.map((x) => x.id), ['static', 'test', 'mutation']);
  assert.ok(model.checkRevisions.every((x) => x.revision === pin(x.id) && x.revision !== model.revision));
  r.tracker([row('m-leaf', 'task', { comments: [appr, ...receipts(head)] })]);
  assert.deepEqual(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations, []);

  // A prose edit under docs/ stales only the receipt of the check that reads it (review).
  r.write('docs/vision.md', `${VISION}\nA sentence more.\n`);
  const prose = r.commit('prose');
  const after = runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: prose });
  assert.deepEqual(after.violations.filter((v) => v.id === 'stale-evidence').map((v) => v.at), ['review', 'test-views']);
  assert.match(after.text, new RegExp(`"id":"review","status":"passed","reference":"<where its output is kept>","revision":"${revisionOf(r.root, prose)}"`));

  // An edit to a file the checks read stales every receipt.
  r.write('src/views.ts', 'export const views = 2;\n');
  const code = r.commit('code');
  const stale = runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: code });
  assert.deepEqual(stale.violations.filter((v) => v.id === 'stale-evidence').map((v) => v.at).sort(), ['review', 'static', 'test', 'test-views']);
  // A mutation receipt gone stale is a note, never a refusal: the run measures the tests (setup 0.45.0).
  assert.deepEqual(stale.notes.map((n) => n.at), ['mutation']);
  assert.match(stale.text, /not-made: mutation — a mutation run measures how strong the tests are/);
  assert.match(stale.text, new RegExp(`"id":"static","status":"passed","reference":"<where its output is kept>","revision":"${checkRevisionOf(r.root, code, 'static')}"`));
});

test('close: current specs must equal the replayed change', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const appr = approval(r, 'add-views');
  r.commit('proposed');
  const rev = revisionOf(r.root, 'HEAD');
  const receipts = ['static', 'test', 'mutation', 'review', 'test-views'].map((id) =>
    comment(`check: ${JSON.stringify({ id, status: 'passed', reference: `log:${id}`, revision: rev })}`));
  r.tracker([row('m-leaf', 'task', { comments: [appr, ...receipts] })]);
  assert.deepEqual(ids(runCheck(r.root, { phase: 'close', change: 'add-views', candidate: 'worktree' }).violations), ['unsynced-current']);
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  assert.deepEqual(runCheck(r.root, { phase: 'close', change: 'add-views', candidate: 'worktree' }).violations, []);
});

test('commit gate: product code needs a ready change; docs alone need only the product phase', () => {
  const r = repo();
  const message = (tasks) => `Do it\n\nTask: ${tasks}\n`;
  r.write('docs/vision.md', VISION + '\nMore.\n');
  r.git('add', '-A');
  assert.equal(commitGate(r.root, message('m-leaf')).ok, true);
  r.commit('docs');

  r.write('src/views.ts', 'export const views = 1;\n');
  r.git('add', '-A');
  let result = commitGate(r.root, message('m-leaf'));
  assert.equal(result.ok, false);
  assert.match(result.text, /docs\/changes\/<change>\/change\.md/);
  assert.match(result.text, /Tasks: m-leaf/);

  r.write('docs/changes/add-views/change.md', change({ base: r.base, kind: 'supporting', coverage: 'None.', rationale: 'Tooling only.' }));
  r.git('add', '-A');
  result = commitGate(r.root, message('m-leaf'));
  assert.equal(result.ok, false);
  assert.match(result.text, /supporting/);

  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] }), row('m-old'), child('m-split', 'm-old')]);
  r.git('add', '-A');
  assert.equal(commitGate(r.root, message('m-leaf')).ok, true, commitGate(r.root, message('m-leaf')).text);
});

test('commit gate: a task split from an exempt one stays exempt', () => {
  const r = repo();
  r.write('src/legacy.ts', 'export const legacy = 1;\n');
  r.git('add', '-A');
  assert.equal(commitGate(r.root, 'Fix\n\nTask: m-split\n').ok, true);
  assert.equal(commitGate(r.root, 'Fix\n\nTask: m-other\n').ok, false);
});

test('commit gate: a current spec edited without a change that owns it is refused', () => {
  const r = repo();
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.git('add', '-A');
  const result = commitGate(r.root, 'Edit\n\nTask: m-leaf\n');
  assert.equal(result.ok, false);
  assert.match(result.text, /docs\/system\/capabilities\/views\.md/);
});

test('the refusal says what the change kind owes and how to record a check', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.tracker([row('m-leaf', 'task', { comments: [approval(r, 'add-views')] })]);
  const head = r.commit('implemented');
  const { text } = runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head });
  assert.match(text, /kind behavior/);
  assert.match(text, /owes/);
  assert.match(text, /'check: \{"id":"static"[^\n]+ \| madarch work comment 'm-leaf'/);
  assert.match(text, new RegExp(revisionOf(r.root, head)));
  assert.ok(!existsSync(join(r.root, 'docs/system/capabilities/views.md')));
  assert.match(text, /docs\/system\/capabilities\/views\.md \(absent on the target/);
});

test('settings come from the candidate: an unstaged exemption or policy edit does not weaken a commit', () => {
  const r = repo();
  r.write('src/a.ts', 'export const a = 1;\n');
  r.git('add', 'src/a.ts');
  r.write('.shady2k/documents.json', { ...DOC_CONFIG, exempt: { adoptedAt: '2026-09-24', tasks: ['m-old', 'm-leaf'] } });
  assert.equal(commitGate(r.root, 'Fix\n\nTask: m-leaf\n').ok, false);

  r.write('.shady2k/documents.json', DOC_CONFIG);
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.git('add', '-A');
  r.write('.shady2k/document-policy.json', { ...POLICY, requireApproval: false });
  assert.equal(commitGate(r.root, 'Views\n\nTask: m-leaf\n').ok, false, 'no approval recorded, whatever the unstaged policy says');
});

test('Base must be a commit id on the target history, not a moving name', () => {
  const r = repo();
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.write('docs/changes/add-views/change.md', change({ base: 'main' }));
  assert.throws(() => buildInputs(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }), /commit id/);
  r.git('switch', '-q', '-c', 'side');
  const side = r.commit('side only');
  r.git('switch', '-q', 'main');
  r.write('docs/changes/add-views/change.md', change({ base: side }));
  assert.throws(() => buildInputs(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }), /not on the target's history/);
});

test('the latest receipt across all the change\'s tasks wins, and a malformed one is refused', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base, tasks: 'm-leaf, m-other' }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const appr = approval(r, 'add-views');
  const head = r.commit('implemented');
  const rev = revisionOf(r.root, head);
  const receipt = (id, status, at) => comment(`check: ${JSON.stringify({ id, status, reference: `log:${id}`, revision: rev })}`, at);
  const passedAll = ['static', 'test', 'mutation', 'test-views'].map((id) => receipt(id, 'passed'));
  // The newer failure sits on the task that comes first in the file; the older pass on the later one.
  r.tracker([row('m-other', 'task', { comments: [receipt('review', 'failed', '2026-09-24T05:00:00Z')] }),
    row('m-leaf', 'task', { comments: [appr, ...passedAll, receipt('review', 'passed', '2026-09-24T01:00:00Z')] })]);
  assert.deepEqual(ids(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations), ['unproved-check']);
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, comment('check: {"id":"review","status":"ok"}')] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /malformed check record/);
  // The malformed receipt is retired by a void naming its comment id; the right one then counts.
  const bad = { ...comment('check: {"id":"review","status":"ok"}'), id: 41 };
  const good = receipt('review', 'passed', '2026-09-24T06:00:00Z');
  const voidOf = (target, reason = 'written without its revision') => comment(`void: ${JSON.stringify({ comment: target, reason })}`, '2026-09-24T05:30:00Z');
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, bad, voidOf(41), good] })]);
  assert.deepEqual(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations, []);
  // A void without its reason, or naming a comment not on its task, is refused, never ignored.
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, bad, voidOf(41, ''), good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /malformed void record/);
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, bad, voidOf(99), good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /names comment 99, which is not on m-leaf/);
  // A void line out of shape, or one naming a void, is refused too.
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, comment('void: nonsense'), good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /malformed void record/);
  const firstVoid = { ...voidOf(41), id: 42 };
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, bad, firstVoid, comment(`void: ${JSON.stringify({ comment: 42, reason: 'undo' })}`, '2026-09-24T05:40:00Z'), good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /not a check or approval record/);
  // A void cannot retire a record written after it.
  const later = { ...comment('check: {"id":"review","status":"ok"}', '2026-09-24T07:00:00Z'), id: 43 };
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, voidOf(43), later, good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /written after it/);
  // In the same second, the comment ids decide: a void with the lower id stands before its target.
  const sameSecond = '2026-09-24T07:00:00Z';
  const tieRecord = { ...comment('check: {"id":"review","status":"ok"}', sameSecond), id: 51 };
  const tieVoid = { ...comment(`void: ${JSON.stringify({ comment: 51, reason: 'no revision' })}`, sameSecond), id: 50 };
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, tieVoid, tieRecord, good] })]);
  assert.throws(() => runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }), /written after it/);
  r.tracker([row('m-other'), row('m-leaf', 'task', { comments: [appr, ...passedAll, { ...tieRecord, id: 50 }, { ...tieVoid, id: 51, text: `void: ${JSON.stringify({ comment: 50, reason: 'no revision' })}` }, good] })]);
  assert.deepEqual(runCheck(r.root, { phase: 'acceptance', change: 'add-views', candidate: head }).violations, []);
});

test('a no-behavior change needs preserved contracts with coverage and no approval', () => {
  const r = repo();
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const base = r.commit('views accepted');
  r.write('docs/changes/speed-up/change.md', change({ id: 'speed-up', base, kind: 'no-behavior', rationale: 'Faster, same behaviour.', preserves: '- views/show: unchanged', coverage: '- views/show: test-views' }));
  assert.deepEqual(runCheck(r.root, { phase: 'feature', change: 'speed-up', candidate: 'worktree' }).violations, []);
  r.write('src/views.ts', 'export const views = 2;\n');
  r.git('add', '-A');
  assert.equal(commitGate(r.root, 'Speed up\n\nTask: m-leaf\n').ok, true);
  r.write('docs/changes/speed-up/change.md', change({ id: 'speed-up', base, kind: 'no-behavior', rationale: 'Faster.', preserves: 'None.', coverage: 'None.' }));
  assert.ok(ids(runCheck(r.root, { phase: 'feature', change: 'speed-up', candidate: 'worktree' }).violations).includes('change-kind'));
});

test('commit gate: closing a change by syncing its capability passes; a non-Markdown file there is refused', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  const appr = approval(r, 'add-views');
  const head = r.commit('accepted');
  const rev = revisionOf(r.root, head);
  const receipts = ['static', 'test', 'mutation', 'review', 'test-views'].map((id) =>
    comment(`check: ${JSON.stringify({ id, status: 'passed', reference: `log:${id}`, revision: rev })}`));
  r.tracker([row('m-leaf', 'task', { comments: [appr, ...receipts] })]);
  r.write('docs/system/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  r.git('add', '-A');
  const closed = commitGate(r.root, 'Close views\n\nTask: m-leaf\n');
  assert.equal(closed.ok, true, closed.text);
  r.write('docs/system/capabilities/views.yaml', 'show: yes\n');
  r.git('add', '-A');
  const refused = commitGate(r.root, 'Close views\n\nTask: m-leaf\n').text;
  assert.match(refused, /not a capability document/);
  assert.doesNotMatch(refused, /proposes capability views\.y/);
});

test('the product phase needs no main line; a phase that reads the baseline says how to get one', () => {
  const r = repo();
  r.git('branch', '-m', 'main', 'work');
  assert.deepEqual(runCheck(r.root, { phase: 'product', candidate: 'worktree' }).violations, []);
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  assert.throws(() => buildInputs(r.root, { phase: 'feature', change: 'add-views', candidate: 'worktree' }), /git branch -f main origin\/main/);
});

test('command line: exit 0 clean, 1 refused, 2 unreadable input', () => {
  const r = repo();
  const cli = (...args) => {
    try { execFileSync('node', [join(dirname(new URL(import.meta.url).pathname), 'documents.mjs'), ...args], { cwd: r.root, env: cleanEnv(), stdio: 'pipe' }); return 0; }
    catch (e) { return e.status; }
  };
  assert.equal(cli('check', '--phase', 'product'), 0);
  r.write('docs/changes/add-views/change.md', change({ base: r.base }));
  r.write('docs/changes/add-views/capabilities/views.md', capability('views', [['show', 'When asked, the server shall show views.']]));
  assert.equal(cli('check', '--phase', 'feature', '--change', 'add-views'), 1);
  r.write('docs/changes/add-views/change.md', change({ base: r.base, extra: '\n## Notes\nx\n' }));
  assert.equal(cli('check', '--phase', 'feature', '--change', 'add-views'), 2);
  assert.equal(cli('check', '--phase', 'someday'), 2);
});

test('the revision leaves out exactly the tracker, change records, current specs and their catalogue', () => {
  const r = repo();
  r.write('src/a.ts', 'export const a = 1;\n');
  r.write('docs/changes/add-views/change.md', 'draft\n');
  r.write('docs/system/index.md', '# System\n');
  r.write('docs/system/capabilities/views.md', 'x\n');
  const before = revisionOf(r.root, r.commit('seed'));
  for (const [path, text] of [
    ['.beads/issues.jsonl', JSON.stringify(row('m-new')) + '\n'],
    ['docs/changes/add-views/change.md', 'edited\n'],
    ['docs/changes/add-views/capabilities/views.md', 'proposal\n'],
    ['docs/system/index.md', '# System\n\n- views\n'],
    ['docs/system/capabilities/views.md', 'synced\n'],
  ]) {
    r.write(path, text);
    assert.equal(revisionOf(r.root, r.commit(`edit ${path}`)), before, `${path} must not stale evidence`);
  }
  for (const path of ['src/a.ts', 'docs/glossary.md', 'docs/system/architecture.md', 'docs/system/index.md.bak', 'docs/vision.md']) {
    r.write(path, `changed ${path}\n`);
    const after = revisionOf(r.root, r.commit(`edit ${path}`));
    assert.notEqual(after, before, `${path} must change the revision`);
  }
});

test('the tests ignore a hook\'s index: throwaway repositories work with GIT_INDEX_FILE set', () => {
  const saved = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = join(tmpdir(), 'madarch-no-such-dir', 'index.lock');
  try { assert.doesNotThrow(() => repo()); } finally {
    if (saved === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = saved;
  }
});

test('document evidence refuses an unreadable product store', () => {
  const r = repo();
  r.remove('.git/work.json');
  assert.throws(() => buildInputs(r.root, { phase: 'product' }), /madarch work list --details --json failed/);
});

test('a change record finds evidence on an imported task named by its beads ID', () => {
  const r = repo();
  r.write('docs/changes/add-views/change.md', change({ base: r.base, tasks: 'madarch-old' }));
  const check = { id: 'test', status: 'passed', revision: r.base, reference: 'The test output' };
  r.tracker([row('madarch-ab12', 'task', {
    externalReferences: [{ system: 'beads', externalId: 'madarch-old' }],
    comments: [comment(`check: ${JSON.stringify(check)}`)],
  })]);
  const { model, evidence } = buildInputs(r.root, { phase: 'feature', change: 'add-views' });
  assert.deepEqual(model.change.taskIds, ['madarch-ab12']);
  assert.deepEqual(evidence.checks, [check]);
});
