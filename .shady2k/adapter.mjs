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
// Until M2, the legacy export bridges unresolved task IDs and unpublished trackers.
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPORT = '.beads/issues.jsonl';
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
const UNAVAILABLE_TRACKER = Symbol('unavailable tracker');
// An unpublished graph reaches this process through the CLI, which names the refusal by code location:
// `<file>:<line>: ` from the work command, then `<$bunfs module or source>:<line>: ` from the graph
// layer, and the field path the refusal names — empty for the manifest itself, hence the bare `: `.
// Skip those locations (bounded, so no line can backtrack for long) and read the phrase whole: any
// other refusal of the graph, such as a kind the manifest does not declare, still fails the check.
const legacyTrackerError = /^(?:unknown subcommand "work"(?=[:\n]|$)|(?:[^\n]{0,4096}?:\d+: ?){0,4}[: ]{0,2}expected the graph holds no published manifest(?=[,\n]|$))/;
const missingTrackerColumn = /^(?:[^\r\n]+:\d+: )?(?:database owner "[^\r\n]+": )?column "[^"\r\n]+" does not exist$/;

function workCommand(words, { root = ROOT, actor, allowLegacy = false } = {}) {
  const args = ['work', ...words, '--json'];
  if (process.env.MADARCH_WORK_PRODUCT) args.push('--product', process.env.MADARCH_WORK_PRODUCT);
  const env = { ...process.env };
  // Git hooks set these for their own checkout. The CLI may read a separate product.
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[name];
  if (actor !== undefined) env.GIT_AUTHOR_NAME = actor;
  const result = spawnSync('madarch', args, { cwd: root, env, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER });
  const command = `madarch work ${words.join(' ')} --json`;
  if (result.status !== 0) {
    const reason = result.error?.message || result.stderr?.trim() || result.signal || `exit ${result.status}`;
    if (allowLegacy && result.status !== null && !result.error
      && (legacyTrackerError.test(reason) || missingTrackerColumn.test(reason))) return UNAVAILABLE_TRACKER;
    throw new Error(`${adapterFile}:1: ${command} failed: ${reason}`);
  }
  try { return JSON.parse(result.stdout); } catch (error) {
    throw new Error(`${adapterFile}:1: ${command} returned invalid JSON: ${error.message}`);
  }
}

function workList(root, { details = false, allowLegacy = false } = {}) {
  const items = workCommand(['list', ...(details ? ['--details'] : [])], { root, allowLegacy });
  if (items === UNAVAILABLE_TRACKER) return items;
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

function legacyBacklog(root) {
  const path = join(root, EXPORT);
  const snapshot = normalize(readFileSync(path, 'utf8'), path);
  if (process.env.MADARCH_LEGACY_BACKLOG_WARNED !== '1') {
    console.error(`${path}:1: warning: reading the backlog from the beads export until M2 removes the bridge.`);
  }
  snapshot.issues.sort(compareId);
  return snapshot;
}

function legacyIssues(root, missing) {
  if (![...missing].some(ref => /^madarch-[a-z0-9]+(?:\.[a-z0-9]+)*$/.test(ref))) return [];
  const path = join(root, EXPORT);
  let legacy;
  try { legacy = readFileSync(path, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  console.error(`${path}:1: warning: checking missing task ids in the beads export until M2 removes the bridge.`);
  return normalize(legacy, path).issues;
}

function requestedLegacy(root, missing, nativeIds) {
  const legacy = legacyIssues(root, missing);
  const byId = new Map(legacy.map(issue => [issue.id, issue]));
  const wanted = new Set(missing);
  for (const issue of legacy) if (missing.has(issue.parent)) wanted.add(issue.id);
  for (const id of wanted) {
    const parent = byId.get(id)?.parent;
    if (parent) wanted.add(parent);
  }
  return legacy.filter(issue => wanted.has(issue.id) && !nativeIds.has(issue.id.toLowerCase()));
}

export function backlog({ root = ROOT, references = [], allowLegacy = true } = {}) {
  const items = workList(root, { details: true, allowLegacy });
  if (items === UNAVAILABLE_TRACKER) return legacyBacklog(root);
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
  const nativeIds = new Set(items.map(row => row.id.toLowerCase()));
  const { aliases, missing } = resolveRefs(items, new Set(references));
  issues.push(...requestedLegacy(root, missing, nativeIds));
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
      // The bridge can resolve an exact legacy ID even when this is too short
      // to identify any native item unambiguously.
      missing.add(ref);
    }
  }

  return { aliases, missing };
}

function commitInput(commits) {
  const requested = new Set(commits.flatMap(commit => commit.taskIds));
  if (!requested.size) return { issues: [], commits };
  const items = workList(ROOT, { details: true, allowLegacy: true });
  if (items === UNAVAILABLE_TRACKER) {
    const { issues } = legacyBacklog(ROOT);
    return { issues: issues.map(({ id, type, parent }) => ({ id, type, parent })), commits };
  }
  const byUid = new Map(items.map(item => [item.uid, item.id]));
  const issues = items.map(row => ({ id: row.id, type: workType(row), parent: byUid.get(row.parent) ?? null }));
  const { aliases, missing } = resolveRefs(items, requested);
  issues.push(...requestedLegacy(ROOT, missing, new Set(issues.map(issue => issue.id.toLowerCase())))
    .map(({ id, type, parent }) => ({ id, type, parent })));
  issues.sort(compareId);
  return { issues, commits: commits.map(commit => ({
    ...commit, taskIds: commit.taskIds.map(id => aliases.get(id) ?? id),
  })) };
}

export function commitLinks(shas) {
  return commitInput(shas.map((id) => ({
    id, taskIds: taskIds(git('log', '-1', '--format=%B', id)), recordsOnly: recordsOnlyAt(id),
  })));
}

// A commit carries only records of what already happened when the tracker
// export is the one path it changes and every issue reads the same before and
// after once its update time and its added work-record comments are set aside:
// it appends time records and moves no work. Filing, claiming, closing or
// editing work is not that, and neither is changing or dropping a record that
// was already there. The commit check refuses such a commit: the records ride
// with the landing they describe (setup 0.45.0).
const RECORD = '[shady2k-time';
const isRecord = (c) => (c.text ?? '').startsWith(RECORD);
// Field order is br's, not meaning: the comparison sorts every object's keys.
const canonical = (v) => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
const rows = (text) => new Map(text.split('\n').filter((l) => l.trim()).map((line) => {
  const row = JSON.parse(line);
  return [row.id, row];
}));
export function onlyRecords(paths, before, after) {
  if (paths.length !== 1 || paths[0] !== EXPORT) return false;
  const was = rows(before), now = rows(after);
  if (was.size !== now.size) return false;
  let added = 0;
  for (const [id, issue] of now) {
    const old = was.get(id);
    if (!old) return false;
    const { updated_at: _a, comments: oldComments = [], ...oldRest } = old;
    const { updated_at: _b, comments: newComments = [], ...newRest } = issue;
    if (JSON.stringify(canonical(oldRest)) !== JSON.stringify(canonical(newRest))) return false;
    // Every comment that was there stays as it was; what is added is records only.
    const kept = new Set(newComments.map((c) => JSON.stringify(canonical(c))));
    if (!oldComments.every((c) => kept.has(JSON.stringify(canonical(c))))) return false;
    const before = new Set(oldComments.map((c) => JSON.stringify(canonical(c))));
    const fresh = newComments.filter((c) => !before.has(JSON.stringify(canonical(c))));
    if (!fresh.every(isRecord)) return false;
    added += fresh.length;
  }
  // A commit that only touches update times or comment order adds no record.
  return added > 0;
}

const showOr = (spec) => { try { return git('show', spec); } catch { return null; } };

// A committed revision: merges and the root commit are never records-only.
export function recordsOnlyAt(sha) {
  const parents = git('rev-list', '--parents', '-n', '1', sha).trim().split(/\s+/).slice(1);
  if (parents.length !== 1) return false;
  const paths = git('diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n').filter(Boolean);
  if (paths.length !== 1 || paths[0] !== EXPORT) return false;
  const before = showOr(`${sha}^:${EXPORT}`), after = showOr(`${sha}:${EXPORT}`);
  return before !== null && after !== null && onlyRecords(paths, before, after);
}

// The commit being made: what the index stages against the commit it will
// follow — HEAD, or HEAD's parent when the commit amends HEAD. git tells a
// hook nothing about amending, so the git process that runs the hook is read
// from the process table (`ps`, Linux and macOS).
export function amending(pid = process.ppid, depth = 6) {
  for (let p = pid, n = 0; p > 1 && n < depth; n++) {
    let line;
    try { line = execFileSync('ps', ['-o', 'ppid=,args=', '-p', String(p)], { encoding: 'utf8' }).trim(); } catch { return false; }
    const [, parent, args] = line.match(/^(\d+)\s+(.*)$/) ?? [];
    if (!args) return false;
    if (/(^|\/)git(\s|$)/.test(args) && /\scommit\b/.test(args)) return /\s--amend\b/.test(args);
    p = Number(parent);
  }
  return false;
}
function recordsOnlyStaged() {
  const base = amending() ? 'HEAD^' : 'HEAD';
  const paths = git('diff', '--cached', '--name-only', base).split('\n').filter(Boolean);
  if (paths.length !== 1 || paths[0] !== EXPORT) return false;
  const before = showOr(`${base}:${EXPORT}`), after = showOr(`:${EXPORT}`);
  return before !== null && after !== null && onlyRecords(paths, before, after);
}

function commits(args) {
  let list;
  if (args.message) {
    const msg = readFileSync(args.message, 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');
    list = [{ id: 'pending-message', taskIds: taskIds(msg), recordsOnly: recordsOnlyStaged() }];
  } else if (args.range) {
    const out = git('log', '--format=%H%x00%B%x1e', args.range);
    list = out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [id, body] = s.split('\0');
      return { id, taskIds: taskIds(body ?? ''), recordsOnly: recordsOnlyAt(id) };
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
  if (!issue) return { refuse: `${id} is not in the tracker export.` };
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
    if (!pre) { reasons.push(`prerequisite ${b} is not in the tracker export`); continue; }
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
  const { issues } = backlog({ allowLegacy: false });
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
    const current = backlog({ allowLegacy: false }).issues;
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
