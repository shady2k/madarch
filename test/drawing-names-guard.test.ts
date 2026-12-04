import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  decisionNames, declaredNames, folderNames, GUARDED_SETS, nameGuard, nameGuardPasses, nameGuardProblemLines, nameGuardSummary,
  type GuardedName, type GuardedSet,
} from '../scripts/check/architecture/name-guard.js';

/**
 * The drawing names of a page grow only by the owner's decision (ALX-2784, PR B): the components a template may name, the
 * renderers a diagram opens on, the renderer ids the app offers a reader, and the modules that render a picture. The
 * guard reads those four sets as the merge base states them and as the branch states them, and a name the branch adds
 * fails until a commit of the branch carries the owner's decision naming that entry and its type.
 *
 * Every case writes a repository of its own into a temporary folder — the four files the sets are declared in, and a
 * commit — so the guard is read against a base it can name, never against this repository.
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const git = (root: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** The four files the sets are declared in, as the app states them today. */
function files(overrides: Readonly<Record<string, string | null>> = {}): Record<string, string> {
  const held: Record<string, string> = {
    'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'facts', 'diagram',\n] as const;\n",
    'src/product/manifest/kinds.ts': "/** The renderers a diagram can open on. */\nexport const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify'];\n",
    'wiki/app/src/components/diagram.tsx': "type Tab = 'likec4' | 'mermaid' | 'archify';\n\nconst TABS: readonly { readonly id: Tab; readonly label: string }[] = [\n  { id: 'likec4', label: 'LikeC4' },\n  { id: 'mermaid', label: 'Mermaid' },\n  { id: 'archify', label: 'archify' },\n];\n",
    'wiki/app/src/components/diagram-panes/likec4-pane.tsx': 'export const LikeC4Pane = 1;\n',
    'src/server/knowledge-contract.ts': "export const queryRequests = {\n  'render a diagram': z.strictObject({ entity: text, format: z.enum(['likec4', 'mermaid', 'archify']) }),\n};\n",
    'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  if (asked.request.format !== 'likec4') return archify(asked);\n}\n",
  };
  for (const [file, text] of Object.entries(overrides)) {
    if (text === null) delete held[file];
    else held[file] = text;
  }
  return held;
}

function repository(held: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-drawing-names-'));
  roots.push(root);
  execFileSync('git', ['-C', root, 'init', '--quiet'], { stdio: 'ignore' });
  write(root, held);
  git(root, ['add', '--all']);
  git(root, ['commit', '--quiet', '-m', 'the names the page draws with']);
  return root;
}

function write(root: string, held: Readonly<Record<string, string | null>>): void {
  for (const [file, text] of Object.entries(held)) {
    const path = join(root, file);
    if (text === null) {
      rmSync(path, { force: true });
      continue;
    }
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(path, text);
  }
}

/** The base the guard compares against: the commit the fixture's first files stand on. */
function baseOf(root: string): string {
  return git(root, ['rev-parse', 'HEAD']).trim();
}

/** A branch that states the names `held` and commits them, under `message`. */
function commit(root: string, held: Readonly<Record<string, string | null>>, message: string): void {
  write(root, held);
  git(root, ['add', '--all']);
  git(root, ['commit', '--quiet', '--allow-empty', '-m', message]);
}

describe('the drawing names a page may use', () => {
  test('a branch that states the same names gains nothing', () => {
    const root = repository(files());
    const base = baseOf(root);
    commit(root, files({ 'wiki/app/src/components/diagram.tsx': files()['wiki/app/src/components/diagram.tsx']!.replace('LikeC4', 'LikeC4 (the engine)') }), 'reword a label');
    const report = nameGuard({ root, base });
    expect(report.baseHasSets).toBe(true);
    expect(report.added).toEqual([]);
    expect(nameGuardPasses(report)).toBe(true);
    expect(nameGuardProblemLines(report)).toEqual([]);
    expect(nameGuardSummary(report)).toBe(`architecture: 0 drawing names gained since ${base}`);
  });

  test('a component the branch adds fails until the owner\'s decision names it and its type', () => {
    const root = repository(files());
    const base = baseOf(root);
    commit(root, files({ 'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'facts', 'diagram', 'entity-relations',\n] as const;\n" }), 'register a renderer of the database schema');
    const refused = nameGuard({ root, base });
    expect(refused.added).toEqual([{ kind: 'component', file: 'src/page-contract/schema.ts', name: 'entity-relations', line: 2 }]);
    expect(nameGuardPasses(refused)).toBe(false);
    const problems = nameGuardProblemLines(refused);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${join(root, 'src/page-contract/schema.ts')}:2:`);
    expect(problems[0]).toContain('the component "entity-relations" joined the page\'s drawing names');
    expect(problems[0]).toContain('Owner-decision:');

    commit(root, files({
      'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'facts', 'diagram', 'entity-relations',\n] as const;\n",
    }), 'register a renderer of the database schema\n\nOwner-decision: add the component "entity-relations" as a renderer of the database schema for Iteration 1');
    const allowed = nameGuard({ root, base });
    expect(allowed.added).toHaveLength(1);
    expect(nameGuardPasses(allowed)).toBe(true);
    expect(nameGuardSummary(allowed)).toContain('1 by the owner\'s decision');
  });

  test('a decision that names another entry, or no type at all, does not pass', () => {
    const root = repository(files());
    const base = baseOf(root);
    commit(root, files({ 'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'facts', 'diagram', 'carousel',\n] as const;\n" }), 'register a component');
    for (const decision of [
      'Owner-decision: add the component "entity-relations"',
      'Owner-decision: add the renderer "carousel"',
      'Owner-decision: allow the new drawing names',
      'Owner-decision: the page may draw its own pictures now',
    ]) {
      commit(root, files({ 'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'facts', 'diagram', 'carousel',\n] as const;\n" }), `register a component\n\n${decision}`);
      const report = nameGuard({ root, base });
      expect(report.decisions).toContain(decision.slice('Owner-decision: '.length));
      expect(report.unapproved).toHaveLength(1);
      expect(nameGuardPasses(report)).toBe(false);
    }
    // The decision that names it passes even beside the ones that do not.
    const named = nameGuard({ root, base });
    expect(named.unapproved.map((entry) => entry.name)).toEqual(['carousel']);
    expect(decisionNames('add the component "carousel" to the page\'s components', { kind: 'component', file: 'x', name: 'carousel', line: 1 })).toBe(true);
    expect(decisionNames('add the component "carousel-item"', { kind: 'component', file: 'x', name: 'carousel', line: 1 })).toBe(false);
  });

  test('a name the branch leaves out passes: the list of names only shrinks without a decision', () => {
    const root = repository(files());
    const base = baseOf(root);
    commit(root, {
      ...files({
        'src/page-contract/schema.ts': "export const COMPONENT_NAMES = [\n  'header', 'diagram',\n] as const;\n",
        'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['mermaid', 'archify'];\n",
        'src/server/knowledge-contract.ts': "export const queryRequests = {\n  'render a diagram': z.strictObject({ entity: text, format: z.enum(['mermaid', 'archify']) }),\n};\n",
        'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  if (asked.request.format !== 'archify') return archify(asked);\n}\n",
        'wiki/app/src/components/diagram.tsx': "const TABS = [\n  { id: 'mermaid', label: 'Mermaid' },\n  { id: 'archify', label: 'archify' },\n];\n",
      }),
      'wiki/app/src/components/diagram-panes/likec4-pane.tsx': null,
    }, 'remove a component, a renderer and a pane');
    const report = nameGuard({ root, base });
    expect(report.added).toEqual([]);
    expect(nameGuardPasses(report)).toBe(true);
  });

  test('a renderer the app offers and the manifest states are both entries, and one decision names both', () => {
    const root = repository(files());
    const base = baseOf(root);
    const added = files({
      'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'erd'];\n",
      'wiki/app/src/components/diagram.tsx': "const TABS = [\n  { id: 'likec4', label: 'LikeC4' },\n  { id: 'mermaid', label: 'Mermaid' },\n  { id: 'erd', label: 'ERD' },\n];\n",
    });
    commit(root, added, 'add a renderer');
    const refused = nameGuard({ root, base });
    expect(refused.added.map((entry) => `${entry.kind}:${entry.name}`)).toEqual(['renderer:erd', 'selection:erd']);
    expect(nameGuardPasses(refused)).toBe(false);
    expect(nameGuardProblemLines(refused)).toHaveLength(2);
    expect(nameGuardProblemLines(refused)[0]).toContain('the renderer "erd" joined');
    expect(nameGuardProblemLines(refused)[1]).toContain('the selection "erd" joined');

    commit(root, added, 'add a renderer\n\nOwner-decision: add the renderer "erd" to draw a database\'s entity relationship diagram');
    const allowed = nameGuard({ root, base });
    expect(allowed.added).toHaveLength(2);
    expect(nameGuardPasses(allowed)).toBe(true);
  });

  test('a new rendering module is an entry point of its own', () => {
    const root = repository(files());
    const base = baseOf(root);
    const pane = files({
      'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'erd'];\n",
      'wiki/app/src/components/diagram-panes/erd-pane.tsx': 'export const ErdPane = 1;\n',
    });
    commit(root, pane, 'add a rendering pane');
    const refused = nameGuard({ root, base });
    expect(refused.added).toEqual([
      { kind: 'renderer', file: 'src/product/manifest/kinds.ts', name: 'erd', line: 1 },
      { kind: 'rendering-entry', file: 'wiki/app/src/components/diagram-panes', name: 'erd-pane.tsx', line: 1 },
    ]);
    expect(nameGuardProblemLines(refused)[0]).toContain(`${join(root, 'src/product/manifest/kinds.ts')}:1:`);
    expect(nameGuardProblemLines(refused)[0]).toContain('the renderer "erd" joined');
    expect(nameGuardProblemLines(refused)[1]).toContain(`${join(root, 'wiki/app/src/components/diagram-panes')}:1:`);
    expect(nameGuardProblemLines(refused)[1]).toContain('the rendering-entry "erd-pane.tsx" joined');

    commit(root, pane, 'add a rendering pane\n\nOwner-decision: add the renderer "erd" and the rendering pane "erd-pane.tsx" for the entity relationship diagram');
    expect(nameGuardPasses(nameGuard({ root, base }))).toBe(true);
  });

  test('a base that states none of the sets is not a base to compare with', () => {
    const root = repository({ 'README.md': 'a repository with no page\n' });
    const base = baseOf(root);
    commit(root, files(), 'introduce the names');
    const report = nameGuard({ root, base });
    expect(report.baseHasSets).toBe(false);
    expect(report.added).toEqual([]);
    expect(nameGuardPasses(report)).toBe(true);
    expect(nameGuardSummary(report)).toContain('introduced by this branch');
  });

  test('the sets are read from the files that declare them', () => {
    const component = GUARDED_SETS.find((set) => set.kind === 'component')!;
    expect(declaredNames(files()['src/page-contract/schema.ts']!, component.file, component)?.names).toEqual([
      { name: 'header', line: 2 }, { name: 'facts', line: 2 }, { name: 'diagram', line: 2 },
    ]);
    const selection = GUARDED_SETS.find((set) => set.kind === 'selection')!;
    const held = declaredNames(files()['wiki/app/src/components/diagram.tsx']!, selection.file, selection);
    expect(held?.names.map((entry) => [entry.name, entry.line])).toEqual([['likec4', 4], ['mermaid', 5], ['archify', 6]]);
    // A set whose declaration the file does not hold is no set at all.
    expect(declaredNames('export const OTHER = 1;', component.file, component)).toBeUndefined();
    const entries: GuardedSet = GUARDED_SETS.find((set) => set.kind === 'rendering-entry')!;
    expect(folderNames(['erd-pane.tsx', 'likec4-pane.tsx', 'diagram-pane.css'], entries)).toEqual([
      { name: 'erd-pane.tsx', line: 1 }, { name: 'likec4-pane.tsx', line: 1 },
    ]);
  });

  test('the decision approves the exact pair it states, and no other name or type', () => {
    const addition = (kind: GuardedName['kind'], name: string): GuardedName => ({ kind, file: 'x', name, line: 1 });
    expect(decisionNames('add the component "carousel"', addition('component', 'carousel'))).toBe(true);
    expect(decisionNames('add the component carousel to the kit', addition('component', 'carousel'))).toBe(true);
    expect(decisionNames('add the component "carousel"', addition('component', 'carousel-item'))).toBe(false);
    expect(decisionNames('add the component "carousel"', addition('renderer', 'carousel'))).toBe(false);
    expect(decisionNames('add the rendering entry "erd-pane.tsx"', addition('rendering-entry', 'erd-pane.tsx'))).toBe(true);
    expect(decisionNames('add the renderer "erd"', addition('selection', 'erd'))).toBe(true);
  });

  test('a claim approves only its own kind\'s name: a mixed decision approves neither the other name nor the other type', () => {
    const addition = (kind: GuardedName['kind'], name: string): GuardedName => ({ kind, file: 'x', name, line: 1 });
    const mixed = 'add the component custom; existing renderer archify stays';
    expect(decisionNames(mixed, addition('component', 'custom'))).toBe(true);
    expect(decisionNames(mixed, addition('renderer', 'custom'))).toBe(false);
    expect(decisionNames(mixed, addition('renderer', 'archify'))).toBe(false);
    const both = 'add the renderer "custom" and the component "carousel"';
    expect(decisionNames(both, addition('renderer', 'custom'))).toBe(true);
    expect(decisionNames(both, addition('component', 'carousel'))).toBe(true);
    expect(decisionNames(both, addition('renderer', 'carousel'))).toBe(false);
    expect(decisionNames(both, addition('component', 'custom'))).toBe(false);
    // A sentence of its own says its own thing.
    expect(decisionNames('add the renderer custom. The component panel is unchanged.', addition('component', 'panel'))).toBe(false);
  });

  test('a refusal approves nothing, and the affirmative approval beside it approves the exact pair', () => {
    const addition = (kind: GuardedName['kind'], name: string): GuardedName => ({ kind, file: 'x', name, line: 1 });
    expect(decisionNames('do not add the renderer custom', addition('renderer', 'custom'))).toBe(false);
    expect(decisionNames('never add the component carousel', addition('component', 'carousel'))).toBe(false);
    expect(decisionNames('refuse the renderer "custom", add the renderer "erd"', addition('renderer', 'custom'))).toBe(false);
    expect(decisionNames('refuse the renderer "custom", add the renderer "erd"', addition('renderer', 'erd'))).toBe(true);
    expect(decisionNames('add the renderer "erd", not the renderer "custom"', addition('renderer', 'custom'))).toBe(false);
    expect(decisionNames('add the renderer "erd", not the renderer "custom"', addition('renderer', 'erd'))).toBe(true);
  });

  test('a descriptive phrase approves no pair of its own, and a name with no kind\'s word is no pair (ALX-2806, finding 7)', () => {
    const addition = (kind: GuardedName['kind'], name: string): GuardedName => ({ kind, file: 'x', name, line: 1 });
    // A comparison names the component and only describes a renderer: the renderer's name is not approved.
    const comparison = 'add the component "panel", compared with renderer "custom"';
    expect(decisionNames(comparison, addition('component', 'panel'))).toBe(true);
    expect(decisionNames(comparison, addition('renderer', 'custom'))).toBe(false);
    // The negation stands beside the renderer's word, so no pair approves the name it refuses.
    const negated = 'add the renderer "standard" but not "custom"';
    expect(decisionNames(negated, addition('renderer', 'custom'))).toBe(false);
    expect(decisionNames(negated, addition('renderer', 'standard'))).toBe(true);
    // A mixed affirmative statement lists both pairs, and approves both of them.
    const both = 'add the component "panel" and the renderer "custom"';
    expect(decisionNames(both, addition('component', 'panel'))).toBe(true);
    expect(decisionNames(both, addition('renderer', 'custom'))).toBe(true);
    expect(decisionNames(both, addition('renderer', 'panel'))).toBe(false);
    expect(decisionNames(both, addition('component', 'custom'))).toBe(false);
  });

  test('a set stated as a spread is read through its array, and one the guard cannot read is a diagnostic, never a green run', () => {
    const root = repository(files());
    const base = baseOf(root);
    // A constant array of the same file is read: the spread states the names it holds.
    commit(root, files({ 'src/page-contract/schema.ts': "const BASE = ['header', 'facts'] as const;\nexport const COMPONENT_NAMES = [...BASE, 'diagram', 'carousel'] as const;\n" }), 'spread a constant array');
    const listed = nameGuard({ root, base });
    expect(listed.errors).toEqual([]);
    expect(listed.added.map((entry) => entry.name)).toEqual(['carousel']);
    // A set from another module is no set this guard can read: the run fails whatever names it states.
    commit(root, files({ 'src/page-contract/schema.ts': "import { BASE } from './base.js';\nexport const COMPONENT_NAMES = [...BASE, 'diagram'] as const;\n" }), 'spread another module');
    const refused = nameGuard({ root, base });
    expect(nameGuardPasses(refused)).toBe(false);
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors[0]).toContain('src/page-contract/schema.ts:1:');
    expect(refused.errors[0]).toContain('spreads');
    expect(nameGuardProblemLines(refused)).toContain(refused.errors[0]!);
    // A declaration that is no array literal is a diagnostic of its own.
    commit(root, files({ 'src/page-contract/schema.ts': "export const COMPONENT_NAMES = components();\n" }), 'a call states the names');
    const called = nameGuard({ root, base });
    expect(called.errors[0]).toContain('not an array literal');
    // A declaration the base states that the branch leaves without one is a diagnostic, never an empty set.
    commit(root, files({ 'src/page-contract/schema.ts': "export const PAGE_COMPONENTS = ['header', 'facts', 'diagram'] as const;\n" }), 'rename the declaration');
    const renamed = nameGuard({ root, base });
    expect(renamed.errors).toHaveLength(1);
    expect(renamed.errors[0]).toContain('src/page-contract/schema.ts:1:');
    expect(renamed.errors[0]).toContain('states no names the guard can read');
    expect(nameGuardPasses(renamed)).toBe(false);
  });

  test('the alternate entry points state renderer names, and a name added there is an addition of its own', () => {
    const root = repository(files());
    const base = baseOf(root);
    // The `/render/diagram` contract: a format the enum states is a name the page draws with.
    commit(root, files({ 'src/server/knowledge-contract.ts': "export const queryRequests = {\n  'render a diagram': z.strictObject({ entity: text, format: z.enum(['likec4', 'mermaid', 'archify', 'erd']) }),\n};\n" }), 'offer another format');
    const offered = nameGuard({ root, base });
    expect(offered.added).toEqual([{ kind: 'renderer', file: 'src/server/knowledge-contract.ts', name: 'erd', line: 2 }]);
    expect(nameGuardPasses(offered)).toBe(false);
    // The read worker's dispatch: a format it branches on is the same addition.
    commit(root, files({
      'src/server/knowledge-contract.ts': "export const queryRequests = {\n  'render a diagram': z.strictObject({ entity: text, format: z.enum(['likec4', 'mermaid', 'archify']) }),\n};\n",
      'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  if (asked.request.format === 'erd') return erdText(asked);\n  if (asked.request.format !== 'likec4') return archify(asked);\n}\n",
    }), 'dispatch another format');
    const dispatched = nameGuard({ root, base });
    expect(dispatched.added).toEqual([{ kind: 'renderer', file: 'src/graph/read-worker.ts', name: 'erd', line: 3 }]);
    expect(nameGuardPasses(dispatched)).toBe(false);
    // One decision approves the renderer and the choice a reader makes, and the dispatch branch beside them.
    commit(root, files({
      'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'erd'];\n",
      'src/server/knowledge-contract.ts': "export const queryRequests = {\n  'render a diagram': z.strictObject({ entity: text, format: z.enum(['likec4', 'mermaid', 'archify', 'erd']) }),\n};\n",
      'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  if (asked.request.format === 'erd') return erdText(asked);\n  if (asked.request.format !== 'likec4') return archify(asked);\n}\n",
      'wiki/app/src/components/diagram.tsx': "const TABS = [\n  { id: 'likec4', label: 'LikeC4' },\n  { id: 'mermaid', label: 'Mermaid' },\n  { id: 'archify', label: 'archify' },\n  { id: 'erd', label: 'ERD' },\n];\n",
      'wiki/app/src/components/diagram-panes/erd-pane.tsx': 'export const ErdPane = 1;\n',
    }), 'offer, dispatch and draw the erd\n\nOwner-decision: add the renderer "erd" and the rendering pane "erd-pane.tsx" to draw a database\'s entity relationship diagram');
    const approved = nameGuard({ root, base });
    expect(approved.added.map((entry) => `${entry.kind}:${entry.file}:${entry.name}`)).toEqual([
      'renderer:src/product/manifest/kinds.ts:erd',
      'renderer:src/server/knowledge-contract.ts:erd',
      'renderer:src/graph/read-worker.ts:erd',
      'selection:wiki/app/src/components/diagram.tsx:erd',
      'rendering-entry:wiki/app/src/components/diagram-panes:erd-pane.tsx',
    ]);
    expect(approved.errors).toEqual([]);
    expect(nameGuardPasses(approved)).toBe(true);
    expect(nameGuardSummary(approved)).toContain('5 by the owner\'s decision');
  });

  test('the read worker\'s switch is the same dispatch, and a case the guard cannot read is a diagnostic (ALX-2806, finding 6)', () => {
    const root = repository(files());
    const base = baseOf(root);
    // One comparison stays beside a switch on the same field: the cases are the dispatch's names too.
    commit(root, files({
      'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'erd'];\n",
      'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  switch (asked.request.format) {\n    case 'erd': return erdText(asked);\n    default: return archify(asked);\n  }\n}\n",
    }), 'dispatch another format through a switch');
    const switched = nameGuard({ root, base });
    expect(switched.errors).toEqual([]);
    expect(switched.added).toEqual([
      { kind: 'renderer', file: 'src/product/manifest/kinds.ts', name: 'erd', line: 1 },
      { kind: 'renderer', file: 'src/graph/read-worker.ts', name: 'erd', line: 4 },
    ]);
    expect(nameGuardPasses(switched)).toBe(false);
    // A case the guard cannot name is a diagnostic even beside the comparison it does read: the dispatch is read whole.
    commit(root, files({
      'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'erd'];\n",
      'src/graph/read-worker.ts': "function picture(asked) {\n  if (asked.request.format === 'mermaid') return mermaidText(asked);\n  switch (asked.request.format) {\n    case FORMAT: return erdText(asked);\n    default: return archify(asked);\n  }\n}\n",
    }), 'dispatch a case the guard cannot read');
    const unread = nameGuard({ root, base });
    expect(unread.errors).toHaveLength(1);
    expect(unread.errors[0]).toStartWith(`${join(root, 'src/graph/read-worker.ts')}:4:`);
    expect(unread.errors[0]).toContain('cannot read as a name');
    expect(nameGuardPasses(unread)).toBe(false);
  });

  test('an unreadable format comparison fails the guard beside a literal comparison', () => {
    const root = repository(files());
    const base = baseOf(root);
    const worker = 'src/graph/read-worker.ts';
    for (const comparison of ['asked.request.format === resolveFormat()', 'resolveFormat() === asked.request.format']) {
      commit(root, files({
        [worker]: [
          'function picture(asked) {',
          "  if (asked.request.format === 'mermaid') return mermaidText(asked);",
          `  if (${comparison}) return anotherPicture(asked);`,
          "  if (asked.request.format !== 'likec4') return archify(asked);",
          '}',
          '',
        ].join('\n'),
      }), 'dispatch a format through an expression');
      const report = nameGuard({ root, base });
      expect(report.added).toEqual([]);
      expect(nameGuardPasses(report)).toBe(false);
      const problems = nameGuardProblemLines(report);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith(`${join(root, worker)}:3:`);
      expect(problems[0]).toContain('resolveFormat()');
    }
  });

  test('one denial rejects both a component and a renderer until each is explicitly approved', () => {
    const root = repository(files());
    const base = baseOf(root);
    const schema = 'src/page-contract/schema.ts';
    const registry = 'src/product/manifest/kinds.ts';
    const additions = files({
      [schema]: "export const COMPONENT_NAMES = ['header', 'facts', 'diagram', 'panel'] as const;\n",
      [registry]: "export const DIAGRAM_RENDERER_NAMES = ['likec4', 'mermaid', 'archify', 'sketch'] as const;\n",
    });
    const pairs = 'the component "panel" and the renderer "sketch"';
    commit(root, additions, `register two names\n\nOwner-decision: do not add ${pairs}`);
    const refused = nameGuard({ root, base });
    expect(nameGuardPasses(refused)).toBe(false);
    expect(nameGuardProblemLines(refused)).toEqual([
      expect.stringContaining(`${join(root, schema)}:1: the component "panel" joined`),
      expect.stringContaining(`${join(root, registry)}:1: the renderer "sketch" joined`),
    ]);

    commit(root, additions, `record approval\n\nOwner-decision: do not add ${pairs}, but do add the renderer "sketch"`);
    const partlyApproved = nameGuard({ root, base });
    expect(partlyApproved.unapproved.map(({ name }) => name)).toEqual(['panel']);

    commit(root, additions, `approve both names\n\nOwner-decision: add ${pairs}`);
    expect(nameGuardPasses(nameGuard({ root, base }))).toBe(true);
  });

  test('the tree\'s diagram entry points may state a subset of the registry and no other name', () => {
    const root = repository(files());
    const base = baseOf(root);
    // The app chooses a renderer the registry does not hold: the guard reads both and names the place.
    commit(root, files({
      'wiki/app/src/components/diagram.tsx': "const TABS = [\n  { id: 'likec4', label: 'LikeC4' },\n  { id: 'mermaid', label: 'Mermaid' },\n  { id: 'archify', label: 'archify' },\n  { id: 'carousel', label: 'Carousel' },\n];\n",
      'wiki/app/src/components/diagram-panes/carousel-pane.tsx': 'export const CarouselPane = 1;\n',
    }), 'choose a renderer the product does not declare\n\nOwner-decision: add the renderer "carousel" and the rendering pane "carousel-pane.tsx"');
    const report = nameGuard({ root, base });
    expect(report.unapproved).toEqual([]);
    expect(report.errors).toHaveLength(2);
    expect(report.errors[0]).toContain('diagram.tsx:5: the renderer choice "carousel" names no renderer the product declares');
    expect(report.errors[1]).toContain('diagram-panes:1: the rendering module "carousel-pane.tsx" names no renderer the product declares');
    expect(nameGuardPasses(report)).toBe(false);
    // A subset of the registry passes: `echarts` is a product's engine the wiki opens no tab for.
    commit(root, {
      ...files({ 'src/product/manifest/kinds.ts': "export const DIAGRAM_RENDERER_NAMES: readonly string[] = ['likec4', 'mermaid', 'archify', 'echarts'];\n" }),
      'wiki/app/src/components/diagram-panes/carousel-pane.tsx': null,
    }, 'declare an engine no tab opens');
    const subset = nameGuard({ root, base });
    expect(subset.errors).toEqual([]);
    expect(subset.unapproved.map((entry) => entry.name)).toEqual(['echarts']);
  });
});
