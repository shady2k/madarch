import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const CI = new URL('../../.github/workflows/ci.yml', import.meta.url);
const PRIVACY = new URL('../../.github/workflows/privacy.yml', import.meta.url);
const CLEAN_INSTALLS = new URL('../../.github/workflows/clean-installs.yml', import.meta.url);
const workflow = () => parse(readFileSync(CI, 'utf8'));
const cleanInstallsWorkflow = () => parse(readFileSync(CLEAN_INSTALLS, 'utf8'));
const privacyWorkflow = () => parse(readFileSync(PRIVACY, 'utf8'));
const draftGuard = "github.event_name != 'pull_request' || github.event.pull_request.draft == false";

test('CI cancels superseded runs on main and branches while keeping tags isolated', () => {
  const { concurrency } = workflow();
  assert.match(concurrency.group, /startsWith\(github\.ref, 'refs\/tags\/'\) && github\.run_id \|\| 'ref'/);
  assert.equal(concurrency['cancel-in-progress'], "${{ !startsWith(github.ref, 'refs/tags/') }}");
});

test('CI runs heavy jobs only on main, tags and non-draft pull requests', () => {
  const { on } = workflow();
  assert.deepEqual(on.push.branches, ['main']);
  assert.deepEqual(on.push.tags, ['v*']);
  assert.deepEqual(on.pull_request.types, ['opened', 'synchronize', 'reopened', 'ready_for_review']);
  for (const [name, job] of Object.entries(workflow().jobs)) {
    assert.ok(job.if?.includes(draftGuard), `${name} skips Draft PRs`);
    assert.ok(!job.if?.includes('always('), `${name} does not start when the run is cancelled`);
  }
});

test('branch pushes get the lightweight neutrality workflow without the CI toolchain', () => {
  const privacy = privacyWorkflow();
  assert.deepEqual(privacy.on.push['branches-ignore'], ['main']);
  assert.deepEqual(privacy.on.push['tags-ignore'], ['v*']);
  const jobs = Object.values(privacy.jobs);
  assert.equal(jobs.length, 1);
  assert.ok(jobs[0].steps.some(step => step.uses?.startsWith('actions/checkout@')));
  assert.ok(jobs[0].steps.some(step => step.run === 'sh .githooks/privacy-range.sh --neutrality origin/main'));
  const text = readFileSync(PRIVACY, 'utf8');
  assert.ok(!text.includes('setup-bun'));
  assert.ok(!text.includes('bun install'));
});

test('CI bounds the shard and slow-file bursts to three parallel jobs each', () => {
  const jobs = workflow().jobs;
  assert.equal(jobs['test-shard'].strategy['max-parallel'], 3);
  assert.deepEqual(jobs['test-shard'].strategy.matrix.shard, [1, 2, 3]);
  const shardRun = jobs['test-shard'].steps.find(step => step.name === 'Run shard and record its file list');
  assert.match(shardRun.run, /--shard=\$\{\{ matrix\.shard \}\}\/3/);
  const verify = jobs.test.steps.find(step => step.name === 'Verify every blocking test file ran exactly once');
  assert.match(verify.run, /check-test-shards\.mjs "\$RUNNER_TEMP\/shard-files" 3 --exclude test\/slow-files\.json/);
  assert.equal(jobs['slow-files'].strategy['max-parallel'], 3);
  assert.equal(jobs['slow-files']['timeout-minutes'], 30);
});

test('checks always run, and only documentation-only branch pushes skip the heavy test jobs', () => {
  const jobs = workflow().jobs;
  assert.equal(jobs.changes.steps.find(step => step.id === 'classify').id, 'classify');
  assert.equal(jobs.checks.needs, undefined);
  assert.equal(jobs.checks.if, draftGuard);
  for (const name of ['test-shard', 'partition-bootstrap', 'slow-plan']) {
    assert.ok(jobs[name].needs !== undefined, `${name} waits for the change classification`);
    assert.equal(jobs[name].if, `(${draftGuard}) && needs.changes.outputs.docs-only != 'true'`, name);
  }
  assert.equal(jobs['slow-files'].needs, 'slow-plan');
  assert.equal(jobs['slow-files'].if, draftGuard);
  // Quarantine is optional repair feedback: it waits for checks to finish so the
  // run stays within nine slots, and still runs when checks fails; a cancelled
  // workflow starts neither it nor test.
  assert.deepEqual(jobs.quarantine.needs, ['changes', 'checks']);
  assert.equal(jobs.quarantine.if, `!cancelled() && (${draftGuard}) && needs.changes.outputs.docs-only != 'true'`);
  assert.ok(jobs.test.needs.includes('changes'));
  assert.ok(jobs.test.needs.includes('checks'));
  assert.equal(jobs.test.if, `!cancelled() && (${draftGuard})`);
  const last = jobs.test.steps.at(-1);
  assert.equal(last.env.DOCS_ONLY, '${{ needs.changes.outputs.docs-only }}');
  assert.match(last.run, /docs-only run had unexpected heavy job result/);
  // A docs-only run verifies checks in seconds instead of preparing the toolchain.
  const heavySetup = jobs.test.steps.filter(step =>
    step.uses?.startsWith('actions/checkout@')
    || step.uses?.startsWith('oven-sh/setup-bun@')
    || step.uses?.startsWith('actions/cache@')
    || step.run === 'bun install --frozen-lockfile'
    || step.name === 'Delegate a cgroup to the plugin sandbox, and allow user namespaces');
  assert.equal(heavySetup.length, 5);
  for (const step of heavySetup) {
    assert.equal(step.if, "needs.changes.outputs.docs-only != 'true'", step.name ?? step.uses ?? step.run);
  }
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ci-changes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  writeFileSync(join(cwd, 'README.md'), 'base\n');
  writeFileSync(join(cwd, 'code.ts'), 'export const x = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'Base');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base);
  return { cwd, git, base };
}

function classify(cwd, { ref = 'refs/heads/topic', event = 'push', sha, prBase }) {
  const step = workflow().jobs.changes.steps.find(entry => entry.id === 'classify');
  const output = join(cwd, '.github-output');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['-e', '-c', step.run], {
    cwd,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref,
      GITHUB_SHA: sha,
      PR_BASE: prBase ?? '',
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return readFileSync(output, 'utf8').includes('docs_only=true');
}

test('the change classifier skips only documentation-only branch and pull request diffs', t => {
  const { cwd, git, base } = fixture(t);
  writeFileSync(join(cwd, 'docs.md'), 'documentation\n');
  git('add', '.');
  git('commit', '-qm', 'Docs only');
  const docsCommit = git('rev-parse', 'HEAD');
  assert.equal(classify(cwd, { sha: docsCommit }), true);
  assert.equal(classify(cwd, { sha: docsCommit, event: 'pull_request', ref: 'refs/pull/1/merge', prBase: base }), true);
  assert.equal(classify(cwd, { sha: docsCommit, ref: 'refs/heads/main' }), false);
  assert.equal(classify(cwd, { sha: docsCommit, ref: 'refs/tags/v1.0.0' }), false);
  assert.equal(classify(cwd, { sha: docsCommit, event: 'pull_request', ref: 'refs/pull/1/merge', prBase: '0'.repeat(40) }), false);
  assert.equal(classify(cwd, { sha: base }), false);

  writeFileSync(join(cwd, 'docs.md'), 'more documentation\n');
  git('commit', '-qam', 'Docs follow-up');
  const followUp = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'code.ts'), 'export const x = 2;\n');
  git('commit', '-qam', 'Code change');
  const codeCommit = git('rev-parse', 'HEAD');
  assert.equal(classify(cwd, { sha: codeCommit }), false);

  // The whole branch diff counts: a docs-only follow-up after a code commit
  // must not hide the earlier code change.
  git('reset', '-q', '--hard', followUp);
  writeFileSync(join(cwd, 'code.ts'), 'export const x = 3;\n');
  git('commit', '-qam', 'Code change');
  writeFileSync(join(cwd, 'docs.md'), 'docs after code\n');
  git('commit', '-qam', 'Docs-only follow-up');
  const mixed = git('rev-parse', 'HEAD');
  assert.equal(classify(cwd, { sha: mixed }), false);
  assert.equal(classify(cwd, { sha: mixed, event: 'pull_request', ref: 'refs/pull/1/merge', prBase: base }), false);
});

test('clean-install walks cancel superseded runs on main and branches while keeping tags isolated', () => {
  const { concurrency } = cleanInstallsWorkflow();
  assert.match(concurrency.group, /startsWith\(github\.ref, 'refs\/tags\/'\) && github\.run_id \|\| 'ref'/);
  assert.equal(concurrency['cancel-in-progress'], "${{ !startsWith(github.ref, 'refs/tags/') }}");
});

test('clean-install walks skip Draft PRs and gate every heavy job on the path classifier', () => {
  const { on, jobs } = cleanInstallsWorkflow();
  assert.deepEqual(on.pull_request.types, ['opened', 'synchronize', 'reopened', 'ready_for_review']);
  assert.ok(jobs.changes.if.includes(draftGuard));
  for (const [name, job] of Object.entries(jobs)) {
    if (name === 'changes') continue;
    assert.ok(job.if?.includes(draftGuard), `${name} skips Draft PRs`);
    assert.ok(job.if?.includes("needs.changes.outputs.run == 'true'"), `${name} follows the path classifier`);
    const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
    assert.ok(needs.includes('changes'), `${name} waits for the path classifier`);
  }
  assert.ok(jobs['published-linux-homebrew'].if.includes("github.event_name == 'workflow_dispatch'"));
  for (const [name, job] of Object.entries(jobs)) {
    assert.ok(!job.if?.includes('always('), `${name} does not start when the run is cancelled`);
  }
});

function classifyCleanInstalls(cwd, { ref = 'refs/heads/main', event = 'push', sha, before = '', prBase = '' }) {
  const step = cleanInstallsWorkflow().jobs.changes.steps.find(entry => entry.id === 'classify');
  const output = join(cwd, '.github-output-clean');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['-e', '-c', step.run], {
    cwd,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref,
      GITHUB_SHA: sha,
      EVENT_BEFORE: before,
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return readFileSync(output, 'utf8').includes('run=true');
}

test('the clean-install path classifier runs heavy walks only for installer and binary paths on main', t => {
  const { cwd, git, base } = fixture(t);
  const commit = (file, body) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), body);
    git('add', '.');
    git('commit', '-qm', `Change ${file}`);
    return git('rev-parse', 'HEAD');
  };

  const docs = commit('README.md', 'documentation twice\n');
  assert.equal(classifyCleanInstalls(cwd, { sha: docs, before: base }), false);
  const unrelated = commit('notes.txt', 'unrelated\n');
  assert.equal(classifyCleanInstalls(cwd, { sha: unrelated, before: docs }), false);
  const install = commit('scripts/install.sh', '#!/bin/sh\n');
  assert.equal(classifyCleanInstalls(cwd, { sha: install, before: unrelated }), true);
  for (const file of ['package.json', 'scripts/build-binary.ts', 'src/adapters/postgres-builds.ts', 'Formula/madarch.rb', '.github/workflows/clean-installs.yml', 'src/product/cli.ts']) {
    const sha = commit(file, 'changed\n');
    assert.equal(classifyCleanInstalls(cwd, { sha, before: install }), true, file);
  }

  const sha = git('rev-parse', 'HEAD');
  assert.equal(classifyCleanInstalls(cwd, { sha, before: '' }), true);
  assert.equal(classifyCleanInstalls(cwd, { sha, before: '0'.repeat(40) }), true);
  assert.equal(classifyCleanInstalls(cwd, { sha, before: 'f'.repeat(40) }), true);
  assert.equal(classifyCleanInstalls(cwd, { sha, before: base, ref: 'refs/tags/v1.0.0' }), true);
  assert.equal(classifyCleanInstalls(cwd, { sha, before: base, event: 'workflow_dispatch' }), true);
  assert.equal(classifyCleanInstalls(cwd, { sha, before: base, event: 'pull_request', ref: 'refs/pull/1/merge' }), true);
});
