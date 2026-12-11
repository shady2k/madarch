#!/usr/bin/env node
// Tracker adapter: reads madarch work and prints the normalized input the shady2k-skills checks expect (see the skills' model.md).
//
//   adapter.mjs backlog                       normalized live backlog
//   adapter.mjs commits --message <file>      commit-link input for a pending message
//   adapter.mjs commits --range <a>..<b>      commit-link input for every commit in a range
//   (push.mjs builds the same input for the commits a push introduces: commitLinks)
//   adapter.mjs claim <id> --actor <name>     the integration's claim operation (see claimPlan)
//
// The live backlog preserves raw `[shady2k-time` comments for the run script.
// The product's PostgreSQL store is the only tracker: M2 retired the beads export
// bridge, so a tracker that cannot be read refuses the gate instead of falling back.
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// A lived-in tracker can exceed the default 1 MiB child-process buffer.
const GIT_MAX_BUFFER = 1 << 28;
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });

// Task links: one or more trailer lines "Task: <id>[, <id>...]".
export const TASK_LINE = /^Task:\s*(.+)$/gim;
export function taskIds(message) {
  const ids = [];
  for (const m of message.matchAll(TASK_LINE)) for (const id of m[1].split(/[\s,]+/)) if (id) ids.push(id);
  return ids;
}

const TYPES = { epic: 'epic', feature: 'epic', task: 'task', bug: 'bug', chore: 'chore' };
const STATUSES = { open: 'open', blocked: 'open', in_progress: 'active', deferred: 'deferred', closed: 'closed' };

// A handoff record carries its revision and evidence on the first line.
// Read the latest record of the status the adapter selected.
function recorded(issue, kind) {
  const hit = [...(issue.comments ?? [])].reverse().find((c) => (c.text ?? '').startsWith(`${kind}:`));
  if (!hit) return undefined;
  try { return JSON.parse(hit.text.slice(kind.length + 1).split('\n')[0]); } catch { return { revision: '', evidence: '' }; }
}

// A stage's acceptance record is a comment whose first line is "accepted:".
// New records carry {"base", "final"} as JSON on that line; older ones name
// the final revision in prose ("Final: <sha>", "Final revision: <sha>").
// The latest record wins; one that names no final revision gives none.
function accepted(issue) {
  const hit = [...(issue.comments ?? [])].reverse().find((c) => (c.text ?? '').startsWith('accepted:'));
  if (!hit) return undefined;
  try {
    const final = JSON.parse(hit.text.slice('accepted:'.length).split('\n')[0]).final;
    if (typeof final === 'string' && final) return { revision: final };
  } catch { /* prose record */ }
  const m = /\bfinal(?: revision)?:\s*([0-9a-f]{7,40})\b/i.exec(hit.text);
  return m ? { revision: m[1] } : undefined;
}

export function normalize(text, source) {
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((r) => r.status !== 'tombstone');
  const issues = rows.map((r) => {
    const labels = [...(r.labels ?? [])];
    let status = STATUSES[r.status] ?? 'open';
    if (status !== 'closed' && status !== 'deferred') {
      if (labels.includes('implemented')) status = 'implemented';
      else if (labels.includes('submitted')) status = 'submitted';
    }
    const deps = r.dependencies ?? [];
    const out = {
      id: r.id,
      title: r.title,
      type: TYPES[r.issue_type] ?? 'other',
      status,
      labels: labels.filter((l) => l !== 'implemented' && l !== 'submitted'),
      parent: deps.find((d) => d.type === 'parent-child' && d.issue_id === r.id)?.depends_on_id ?? null,
      // Only gating edges; related / discovered-from are provenance, never prerequisites.
      blockedBy: deps.filter((d) => d.type === 'blocks' && d.issue_id === r.id).map((d) => d.depends_on_id),
      body: [r.description, r.acceptance_criteria].filter(Boolean).join('\n\n'),
      updatedAt: r.updated_at,
      createdAt: r.created_at,
      holder: r.assignee || null,
      // The set's work records (claims, receipts, events), raw and whole, with
      // br's own comment id, time and author: the gate judges them as stored.
      records: (r.comments ?? []).map((c) => ({ id: String(c.id), at: c.created_at, author: c.author ?? '', body: c.text ?? '' })),
    };
    out.comments = out.records.filter(comment => comment.body.startsWith(RECORD));
    if (status === 'implemented') out.integration = recorded(r, 'implemented');
    if (status === 'submitted') out.delivery = recorded(r, 'submitted');
    if (out.type === 'epic') {
      const acceptance = accepted(r);
      if (acceptance) out.acceptance = acceptance;
    }
    return out;
  });
  return { generatedAt: new Date().toISOString(), source, issues };
}

const adapterFile = fileURLToPath(import.meta.url);
const CONTAINERS = new Set(['epic', 'feature', 'stage', 'milestone']);
const uidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The product folder the work commands read (M2): `MADARCH_WORK_PRODUCT` first, then this clone's
 * own `madarch.workProduct` setting, written by `sh .shady2k/connect.sh`. A checkout whose manifest
 * carries no catalogue names its product here; the work commands then read that product's store
 * instead of resolving the checkout itself, whose empty manifest cannot declare a work kind.
 */
function workProduct(root) {
  const named = process.env.MADARCH_WORK_PRODUCT?.trim();
  let held = named;
  if (held === undefined || held === '') {
    try {
      const configured = execFileSync('git', ['config', '--get', 'madarch.workProduct'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      held = configured === '' ? undefined : configured;
    } catch { held = undefined; }
  }
  if (held === undefined) return undefined;
  if (isAbsolute(held)) return held;
  // A name this clone keeps may stand relative to the clone connect ran in, and a linked worktree
  // runs the hooks from its own folder: the name is read against the one repository, not that folder.
  let common = root;
  try {
    common = dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch { /* no repository: the working folder is the only place a relative name can mean */ }
  return resolve(common, held);
}

function workCommand(words, { root = ROOT, actor } = {}) {
  const args = ['work', ...words, '--json'];
  const product = workProduct(root);
  if (product !== undefined) args.push('--product', product);
  const env = { ...process.env };
  // Git hooks set these for their own checkout. The CLI may read a separate product.
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[name];
  if (actor !== undefined) env.GIT_AUTHOR_NAME = actor;
  const result = spawnSync('madarch', args, { cwd: root, env, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER });
  const command = `madarch work ${words.join(' ')} --json${product === undefined ? '' : ` --product ${product}`}`;
  if (result.status !== 0) {
    const reason = result.error?.message || result.stderr?.trim() || result.signal || `exit ${result.status}`;
    throw new Error(`${adapterFile}:1: ${command} failed: ${reason}`);
  }
  try { return JSON.parse(result.stdout); } catch (error) {
    throw new Error(`${adapterFile}:1: ${command} returned invalid JSON: ${error.message}`);
  }
}

function workList(root, { details = false } = {}) {
  const items = workCommand(['list', ...(details ? ['--details'] : [])], { root });
  if (!Array.isArray(items) || items.some(item => !item || typeof item.id !== 'string' || !item.id
    || typeof item.uid !== 'string' || !uidPattern.test(item.uid) || typeof item.kind !== 'string' || !item.kind
    || (item.parent !== null && (typeof item.parent !== 'string' || !uidPattern.test(item.parent))))
    || new Set(items.map(item => item.id)).size !== items.length || new Set(items.map(item => item.uid)).size !== items.length) {
    throw new Error(`${adapterFile}:1: madarch work list returned invalid or duplicate work identities`);
  }
  return items;
}

const hex = (id) => id.replaceAll('-', '').toLowerCase();
const beadsTaskIds = row => row.status === 'tombstone' ? []
  : (row.externalReferences ?? []).filter(ref => ref.system === 'beads').map(ref => ref.externalId);

function workType(row) {
  return CONTAINERS.has(row.kind) ? 'epic' : TYPES[row.values?.issue_type] ?? 'task';
}

function compareId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareBacklogId(a, b) {
  // The time gate reads claims with equal timestamps in backlog order.
  const left = beadsTaskIds(a)[0] ?? a.id;
  const right = beadsTaskIds(b)[0] ?? b.id;
  return left < right ? -1 : left > right ? 1 : compareId(a, b);
}

export function backlog({ root = ROOT, references = [] } = {}) {
  const items = workList(root, { details: true });
  const byUid = new Map(items.map(item => [item.uid, item.id]));
  const issues = items.filter(row => row.status !== 'tombstone').map(row => {
    const createdAt = row.values?.source_created_at ?? row.createdAt;
    const updatedAt = row.values?.source_updated_at ?? row.updatedAt;
    if (!Array.isArray(row.labels) || !row.labels.every(label => typeof label === 'string')
      || typeof row.body !== 'string' || !Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))
      || !Array.isArray(row.comments) || !row.comments.every(comment => typeof comment.text === 'string'
        && typeof comment.uid === 'string' && typeof comment.author === 'string' && Number.isFinite(Date.parse(comment.at)))
      || !Array.isArray(row.blockedBy) || !row.blockedBy.every(id => byUid.has(id)) || (row.parent !== null && !byUid.has(row.parent))
      || (row.holder !== null && typeof row.holder !== 'string') || (row.reservationId !== null && typeof row.reservationId !== 'string')) {
      throw new Error(`${adapterFile}:1: madarch work list returned incomplete details for ${row.id}`);
    }
    const labels = row.labels;
    let status = STATUSES[row.status] ?? ({ done: 'closed', archived: 'closed', submitted: 'submitted', implemented: 'implemented' })[row.status]
      ?? (row.status === null ? 'open' : undefined);
    if (status === undefined) throw new Error(`${adapterFile}:1: unknown work status ${row.status} on ${row.id}`);
    if ((row.status === 'open' || row.status === null) && row.reservationId === null) {
      const handoff = row.comments.findLast(comment => /^(implemented|submitted|reopened):/.test(comment.text));
      if (handoff?.text.startsWith('implemented:')) status = 'implemented';
      else if (handoff?.text.startsWith('submitted:')) status = 'submitted';
      else if (handoff === undefined && labels.includes('implemented')) status = 'implemented';
      else if (handoff === undefined && labels.includes('submitted')) status = 'submitted';
    }
    const records = row.comments.map(c => ({
      id: c.externalReferences?.find(ref => ref.system === 'beads:comment')?.externalId ?? c.uid,
      at: c.at, author: c.author, body: c.text,
    }));
    const issue = {
      id: row.id, uid: row.uid, title: row.title, type: workType(row), status, parent: byUid.get(row.parent) ?? null,
      ...(row.externalReferences === undefined ? {} : { externalReferences: row.externalReferences }),
      labels: labels.filter(label => label !== 'submitted' && label !== 'implemented'), blockedBy: row.blockedBy.map(id => byUid.get(id)),
      body: [row.body, row.values?.done_criterion].filter(Boolean).join('\n\n'), createdAt, updatedAt, holder: row.holder, reservationId: row.reservationId,
      comments: records.filter(record => record.body.startsWith(RECORD)), records,
    };
    if (status === 'implemented') issue.integration = recorded(row, 'implemented');
    if (status === 'submitted') issue.delivery = recorded(row, 'submitted');
    const acceptance = accepted(row);
    if (acceptance) issue.acceptance = acceptance;
    return issue;
  });
  // A change record may name a task by the identifier its tracker gave it (a beads id such as
  // `madarch-7dihq`): the published store keeps that identifier as the task's external reference,
  // and the aliases below are how the document gate finds the native work item behind it.
  const { aliases } = resolveRefs(items, new Set(references));
  return {
    generatedAt: new Date().toISOString(), source: 'madarch work list --json', issues: issues.sort(compareBacklogId),
    ...(aliases.size === 0 ? {} : { aliases: Object.fromEntries(aliases) }),
  };
}

function resolveRefs(items, requested) {
  const byId = new Map(items.map(item => [item.id.toLowerCase(), item.id]));
  const byExternalId = new Map();
  for (const item of items) {
    for (const externalId of beadsTaskIds(item)) {
      const key = externalId.toLowerCase();
      const existing = byExternalId.get(key);
      byExternalId.set(key, existing === undefined || existing === item.id ? item.id : null);
    }
  }
  const aliases = new Map();
  const missing = new Set();
  for (const ref of requested) {
    const exact = byId.get(ref.toLowerCase()) ?? byExternalId.get(ref.toLowerCase());
    if (exact === null) throw new Error(`${adapterFile}:1: ambiguous external work identity ${ref}`);
    if (exact !== undefined) {
      aliases.set(ref, exact);
      continue;
    }
    const candidates = [];
    for (const item of items) {
      const split = item.id.lastIndexOf('-') + 1;
      const prefix = item.id.slice(0, split).toLowerCase();
      const raw = ref.toLowerCase();
      const suffix = hex(prefix && raw.startsWith(prefix) ? raw.slice(split) : raw);
      if (/^[0-9a-f]+$/.test(suffix) && hex(item.uid).startsWith(suffix)) candidates.push({ item, suffix, split });
    }
    if (candidates.length === 1 && candidates[0].suffix.length >= candidates[0].item.id.length - candidates[0].split) {
      aliases.set(ref, candidates[0].item.id);
    } else {
      // A reference too short to name one item is left as it stands: the
      // commit check refuses it as a task the tracker does not hold.
      missing.add(ref);
    }
  }

  return { aliases, missing };
}

function commitInput(commits) {
  const requested = new Set(commits.flatMap(commit => commit.taskIds));
  if (!requested.size) return { issues: [], commits };
  const items = workList(ROOT, { details: true });
  const byUid = new Map(items.map(item => [item.uid, item.id]));
  const issues = items.map(row => ({ id: row.id, type: workType(row), parent: byUid.get(row.parent) ?? null }));
  const { aliases } = resolveRefs(items, requested);
  issues.sort(compareId);
  return { issues, commits: commits.map(commit => ({
    ...commit, taskIds: commit.taskIds.map(id => aliases.get(id) ?? id),
  })) };
}

export function commitLinks(shas) {
  return commitInput(shas.map((id) => ({
    id, taskIds: taskIds(git('log', '-1', '--format=%B', id)),
  })));
}

// The work records the run script posts (`[shady2k-time …) travel as tracker
// comments and reach the checks raw; nothing else about a comment is read here.
const RECORD = '[shady2k-time';

function commits(args) {
  let list;
  if (args.message) {
    const msg = readFileSync(args.message, 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');
    list = [{ id: 'pending-message', taskIds: taskIds(msg) }];
  } else if (args.range) {
    const out = git('log', '--format=%H%x00%B%x1e', args.range);
    list = out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [id, body] = s.split('\0');
      return { id, taskIds: taskIds(body ?? '') };
    });
    if (!list.length) throw new Error(`no commits in range ${args.range}`);
  } else throw new Error('commits needs --message <file> or --range <a>..<b>');
  return commitInput(list);
}

// Choose exactly the open prerequisites whose integration revisions are in
// this checkout. For a prerequisite in an earlier stage of the same feature,
// the earlier stage must also be accepted at a revision in this checkout.
// The store grants reservations under its graph write lock and keeps the edges.
export function claimPlan(issues, id, isMerged, heldBy = null) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const issue = byId.get(id);
  if (!issue) return { refuse: `${id} is not in the tracker.` };
  if (issue.type === 'epic' || issues.some((i) => i.parent === id)) return { refuse: `${id} is a feature or stage, not a leaf; only a leaf is claimed.` };
  if (heldBy) {
    if (issue.status !== 'active' || issue.holder !== heldBy) return { refuse: `${id} is ${issue.status}, held by ${issue.holder ?? 'nobody'}, not by ${heldBy}.` };
  } else {
    if (issue.status !== 'open') return { refuse: `${id} is ${issue.status}, not open.` };
    if (issue.holder) return { refuse: `${id} is already held by ${issue.holder}.` };
  }
  const stage = issue.parent ? byId.get(issue.parent) : undefined;
  const reasons = [];
  let force = false;
  for (const b of issue.blockedBy) {
    const pre = byId.get(b);
    if (!pre) { reasons.push(`prerequisite ${b} is not in the tracker`); continue; }
    if (pre.status === 'closed') continue;
    if (pre.status !== 'implemented') { reasons.push(`prerequisite ${b} is ${pre.status}; it must be closed, or implemented in the same stage`); continue; }
    const preStage = pre.parent ? byId.get(pre.parent) : undefined;
    if (pre.parent && pre.parent !== issue.parent && preStage?.type === 'epic' && stage?.type === 'epic') {
      // A later stage of the same feature: the prerequisite's stage must be
      // accepted, and its accepted revision in this checkout.
      if (!preStage.parent || preStage.parent !== stage.parent) { reasons.push(`prerequisite ${b} is implemented in stage ${pre.parent} of another feature; across features it must be closed`); continue; }
      const accRev = preStage.acceptance?.revision;
      if (!accRev) { reasons.push(`prerequisite ${b}'s stage ${pre.parent} is not accepted yet; accept it first`); continue; }
      if (!isMerged(accRev)) { reasons.push(`prerequisite ${b}'s stage ${pre.parent} is accepted at ${accRev}, which this checkout does not contain; merge it first`); continue; }
      force = true;
      continue;
    }
    if (!pre.parent || pre.parent !== issue.parent || stage?.type !== 'epic') { reasons.push(`prerequisite ${b} is implemented in another stage (${pre.parent ?? 'none'}); across stages of one feature its stage must be accepted, across features it must be closed`); continue; }
    const rev = pre.integration?.revision;
    if (!rev || !isMerged(rev)) { reasons.push(`prerequisite ${b} is implemented at ${rev || 'no recorded revision'}, which this checkout does not contain; merge it first`); continue; }
    force = true;
  }
  if (reasons.length) return { refuse: `${id} cannot be claimed: ${reasons.join('; ')}.` };
  return { force };
}

function claim(id, actor) {
  if (!id || !actor) throw new Error('claim needs <id> --actor <agent full name>');
  const isMerged = (rev) => { try { git('merge-base', '--is-ancestor', rev, 'HEAD'); return true; } catch { return false; } };
  const { issues } = backlog();
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  const { aliases } = resolveRefs(issues, [id]);
  const item = byId.get(aliases.get(id) ?? id);
  const plan = claimPlan(issues, item?.id ?? id, isMerged);
  if (plan.refuse) throw new Error(`${adapterFile}:1: ${plan.refuse}`);
  const blockers = item.blockedBy.map(ref => byId.get(ref)).filter(blocker => blocker.status !== 'closed');
  const answer = workCommand(['claim', item.uid, ...blockers.flatMap(blocker => ['--allow-blocker', blocker.uid])], { actor });
  if (!uidPattern.test(answer.reservationId)) throw new Error(`${adapterFile}:1: madarch work claim returned no reservation identity for ${id}`);
  // A writer can change prerequisites or the local holder label between the
  // reservation transaction and this read, and can still write after it.
  // If this snapshot disagrees, release only the reservation this call made.
  try {
    const current = backlog().issues;
    const held = current.find(issue => issue.uid === item.uid);
    if (held?.reservationId !== answer.reservationId) throw new Error(`reservation for ${id} changed during verification`);
    const again = claimPlan(current, held.id, isMerged, actor);
    if (again.refuse) throw new Error(again.refuse);
    const allowed = new Set(blockers.map(blocker => blocker.uid));
    const fresh = current.filter(issue => held.blockedBy.includes(issue.id) && issue.status !== 'closed' && !allowed.has(issue.uid));
    if (fresh.length) throw new Error(`new open prerequisites for ${id}: ${fresh.map(issue => issue.id).join(', ')}`);
  } catch (error) {
    try { workCommand(['release', answer.reservationId], { actor }); }
    catch (releaseError) { throw new Error(`${adapterFile}:1: ${error.message}. Release of ${answer.reservationId} failed: ${releaseError.message}`); }
    throw new Error(`${adapterFile}:1: reservation ${answer.reservationId} released: ${error.message}`);
  }
  process.stdout.write(JSON.stringify(answer) + '\n');
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = {};
  if (cmd === 'claim') {
    const actorAt = rest.indexOf('--actor');
    const extra = rest.filter((_, i) => i !== 0 && i !== actorAt && i !== actorAt + 1);
    if (actorAt < 1 || extra.length) throw new Error('usage: adapter.mjs claim <id> --actor <agent full name>');
    claim(rest[0], rest[actorAt + 1]);
    return undefined;
  }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--at' || rest[i].startsWith('--at=')) {
      throw new Error(`${adapterFile}:1: madarch work does not provide backlog snapshots at Git revisions; --at is unsupported.`);
    }
    else if (rest[i] === '--message') args.message = rest[++i];
    else if (rest[i] === '--range') args.range = rest[++i];
    else throw new Error(`unknown argument ${rest[i]}`);
  }
  if (cmd === 'backlog') return backlog();
  if (cmd === 'commits') return commits(args);
  throw new Error('usage: adapter.mjs backlog | commits --message <file> | commits --range <a>..<b> | claim <id> --actor <name>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const out = main();
    if (out !== undefined) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } catch (e) {
    console.error(`adapter: ${e.message}`);
    process.exit(2);
  }
}
