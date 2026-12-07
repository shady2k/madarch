import { expect, test } from 'bun:test';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { fillTargets } from '../src/knowledge/fill-targets.js';

const text = `kinds:
  input:
    source: graph
    
    derives-from: []
  summary:
    source: graph
    
    derives-from: [input]
  report:
    source: graph
    
    derives-from: [summary]
`;

test('selection fills only requested kinds and transitive prerequisites', () => {
  const parsed = parseKinds(text, '/fixture/madarch/kinds.yaml', '/fixture', { has: (path) => path.startsWith('templates/'), text: (path) => path.startsWith('templates/') ? '# Template' : undefined, size: () => 10 });
  expect(parsed.findings).toEqual([]);
  const answer = fillTargets(parsed, ['summary']);
  expect(answer.ok).toBe(true);
  if (answer.ok) expect(answer.targets.order).toEqual(['input', 'summary']);
});


test('the replaced depends-on field refuses with its declaration location', () => {
  const parsed = parseKinds(text.replaceAll('derives-from', 'depends-on'), '/fixture/madarch/kinds.yaml', '/fixture', { has: (path) => path.startsWith('templates/'), text: (path) => path.startsWith('templates/') ? '# Template' : undefined, size: () => 10 });
  expect(parsed.findings.some((finding) => finding.file === '/fixture/madarch/kinds.yaml' && finding.line === 5 && finding.message.includes('depends-on'))).toBe(true);
});

test('ALX-3124: a parent named only by key-edges is a dependency the plan names, and it runs first', () => {
  // `note` has no derives-from at all: its only tie to a team is the required key-edge role it cannot be written
  // without. The plan must still name the team as what the note needs, and order the team before it.
  const keyed = `kinds:
  team:
    source: graph
    title: name
    key: [name]
    fields:
      - { name: name, type: text, producers: [person] }
  note:
    source: graph
    title: text
    key: [path]
    derives-from: []
    fields:
      - { name: path, type: text, producers: [person] }
      - { name: text, type: text, producers: [person] }
    key-edges:
      - { role: note-team, edge: note.in-team, side: from }
edges:
  - name: note.in-team
    from: [note]
    to: [team]
    cardinality:
      from: { min: 1, max: 1 }
      to: { min: 0, max: null }
    labels:
      en: { out: in team, in: runs notes }
      ru: { out: в команде, in: ведёт заметки }
    on-parent-delete: restrict
`;
  const parsed = parseKinds(keyed, '/fixture/madarch/kinds.yaml', '/fixture', { has: (path) => path.startsWith('templates/'), text: (path) => path.startsWith('templates/') ? '# Template' : undefined, size: () => 10 });
  expect(parsed.findings).toEqual([]);
  const answer = fillTargets(parsed, ['note']);
  expect(answer.ok).toBe(true);
  if (!answer.ok) return;
  expect(answer.targets.order).toEqual(['team', 'note']);
  expect(answer.targets.entries.find((entry) => entry.kind === 'team')).toEqual({ kind: 'team', reason: 'dependency', namedBy: 'note' });
});
