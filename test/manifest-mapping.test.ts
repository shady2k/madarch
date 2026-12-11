/**
 * The manifest declares how a source tracker's export becomes entities (tracker decision Q1.17): the kind each record
 * becomes, the external reference that keeps its source identity, the values each slot takes, the fields the record
 * fills and the edges its links become. The import reads this declaration and holds no mapping of its own, so a key the
 * declaration does not know is a finding with its file and line rather than a silent gap.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDraft } from '../src/product/draft.js';
import { validateProductManifests } from '../src/graph/manifest-publication.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

describe('the manifest declares how a source export becomes entities (Q1.17)', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-mapping-'));
  let folder = '';
  const manifestFile = () => join(folder, 'madarch/catalog.yaml');
  beforeAll(() => {
    const home = join(root, 'home');
    mkdirSync(home);
    const draft = createDraft({ home, name: 'mapping-demo', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(`${root}:1: the product was not made: ${JSON.stringify(draft)}`);
    folder = draft.folder;
  });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  test('the shipped catalogue declares the beads mapping, its kind, its external reference and its links', () => {
    const read = validateProductManifests(folder);
    if (!read.ok || read.value === undefined) throw new Error(read.ok ? `${folder}:1: no manifest` : read.findings.map(one => `${one.file}:${one.line}: ${one.message}`).join('\n'));
    const manifest = read.value.manifest;
    const mapping = manifest.mapping?.get('beads');
    expect(mapping).toBeDefined();
    if (mapping === undefined) return;
    expect(mapping.kind).toBe('native-task');
    expect(mapping.externalReference).toMatchObject({
      kind: 'external-reference',
      edge: 'work.external-reference',
      system: 'beads',
      fields: { system: 'system', externalId: 'external_id', link: 'link' },
    });
    expect([...mapping.values.keys()].sort()).toEqual(['issue_type', 'priority', 'status']);
    expect(mapping.values.get('status')).toEqual({ open: 'open', in_progress: 'in_progress', closed: 'closed', deferred: 'deferred', tombstone: 'tombstone' });
    expect(mapping.values.get('priority')).toEqual({ '0': 'p0', '1': 'p1', '2': 'p2', '3': 'p3', '4': 'p4' });
    expect(mapping.values.get('issue_type')).toEqual({ task: 'task', bug: 'bug', epic: 'epic', chore: 'chore', feature: 'feature' });
    expect(mapping.edges).toEqual({ 'parent-child': 'parent', blocks: 'blocks', related: 'work.related', 'discovered-from': 'work.discovered-from' });
    expect(mapping.fields).toMatchObject({ title: 'title', status: 'status', priority: 'priority', issue_type: 'issue_type' });
  });

  test('the work kind holds the source statuses and fields the mapping fills', () => {
    const read = validateProductManifests(folder);
    if (!read.ok || read.value === undefined) throw new Error(`${folder}:1: the manifest does not read`);
    const task = read.value.manifest.kinds.get('native-task');
    expect(task).toBeDefined();
    if (task === undefined) return;
    const workflow = task.statusWorkflow;
    expect(workflow).toBeDefined();
    if (workflow === undefined) return;
    expect(workflow.statuses).toContain('deferred');
    expect(workflow.statuses).toContain('tombstone');
    expect(workflow.satisfies).toContain('tombstone');
    expect(workflow.satisfies).not.toContain('deferred');
    expect(workflow.queue).toEqual({ ready: 'open', claimed: 'in_progress' });
    const names = (task.fields ?? []).map(field => field.name);
    for (const name of ['description', 'labels', 'issue_type', 'closed_at', 'close_reason', 'defer_until', 'deleted_at', 'delete_reason']) expect([name, names.includes(name)]).toEqual([name, true]);
    const edges = read.value.manifest.edges;
    expect(edges).toBeDefined();
    if (edges === undefined) return;
    for (const name of ['work.related', 'work.discovered-from', 'work.external-reference']) expect([name, edges.has(name)]).toEqual([name, true]);
    expect(edges.get('work.external-reference')?.from).toContain('native-task');
    expect(edges.get('work.external-reference')?.from).toContain('comment');
    expect(edges.get('work.external-reference')?.to).toEqual(['external-reference']);
  });

  test('a mapping key the declaration does not know is a finding with its file and line', () => {
    const original = readFileSync(manifestFile(), 'utf8');
    try {
      writeFileSync(manifestFile(), original.replace('    kind: native-task\n', '    kind: native-task\n    kinds: nope\n'));
      const read = validateProductManifests(folder);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      const finding = read.findings.find(one => one.message.includes('unknown property "kinds"'));
      expect(finding).toBeDefined();
      expect(finding?.file).toBe(manifestFile());
      expect(finding?.message).toContain('mapping "beads"');
      expect(finding?.line).toBeGreaterThan(0);
    } finally {
      writeFileSync(manifestFile(), original);
    }
  });

  test('an unknown external reference slot reports its file and line', () => {
    const original = readFileSync(manifestFile(), 'utf8');
    const edited = original.replace(/^([ \t]*)externalId: external_id$/mu, '$&\n$1url: link');
    expect(edited).not.toBe(original);
    try {
      writeFileSync(manifestFile(), edited);
      const read = validateProductManifests(folder);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      expect(read.findings).toContainEqual(expect.objectContaining({
        file: manifestFile(), line: edited.split('\n').findIndex(line => line.trim() === 'url: link') + 1,
        message: expect.stringContaining('unknown property "url"'),
      }));
    } finally {
      writeFileSync(manifestFile(), original);
    }
  });

  test('a mapping that names a kind the manifest does not declare is a finding', () => {
    const original = readFileSync(manifestFile(), 'utf8');
    try {
      writeFileSync(manifestFile(), original.replace('    kind: native-task\n', '    kind: no-such-kind\n'));
      const read = validateProductManifests(folder);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      expect(read.findings.some(one => one.message.includes('"no-such-kind" is not declared'))).toBe(true);
    } finally {
      writeFileSync(manifestFile(), original);
    }
  });
});
