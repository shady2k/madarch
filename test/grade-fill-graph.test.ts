/**
 * The grader of a published graph against the training fixture's reference v4 (`scripts/grade-fill-graph.ts`): a fact
 * counts when any source the graph cites for it really confirms it, not only the one field the grader looked at first
 * (owner's decision 2026-12-12, ALX-3869).
 *
 * The fixtures are the test's own: a small git repository with one commit, and reference entries of two kinds. No model,
 * no product and no network run here.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  citedPlaces, confirmerOf, gradeOf, USAGE, type Citation, type GradingScope, type ListedEntity, type Locator,
} from '../scripts/grade-fill-graph.js';
import type { ReferenceEdge, ReferenceEntry } from '../scripts/reference-graph-by-place.js';

const scratch: string[] = [];

afterEach(() => {
  for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** One fixture repository: `docs/glossary.md`, `docs/vision.md`, and the commit that holds them. */
function repositoryOf(): { folder: string; pin: string; root: string } {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-grade-'));
  scratch.push(folder);
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'docs', 'glossary.md'), '# Glossary\n\nOrder\n\nA purchase.\n\nIdempotency key\n\nA repeat-safe key.\n');
  writeFileSync(join(folder, 'docs', 'vision.md'), '# Vision\n\nOrders are placed.\n');
  const git = (...args: string[]): string => execFileSync('git', ['-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args]).toString();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'the fixture');
  return { folder, pin: git('rev-parse', 'HEAD').trim(), root: git('rev-parse', '--show-toplevel').trim() };
}

/** The digest the graph states for a file: sha256 of the bytes `git show` prints at the pin. */
function digestOf(folder: string, pin: string, path: string): string {
  return createHash('sha256').update(execFileSync('git', ['-C', folder, 'show', `${pin}:${path}`])).digest('hex');
}

function locatorOf(folder: string, pin: string, path: string, lineStart: number, lineEnd: number): Locator {
  return { path, commit: pin, digest: digestOf(folder, pin, path), lineStart, lineEnd };
}

function entry(id: string, kind: string, path: string, lineStart: number, lineEnd: number, acceptedNames?: readonly string[]): ReferenceEntry {
  return { id, kind, evidence: [{ path, startLine: lineStart, endLine: lineEnd }], ...(acceptedNames === undefined ? {} : { acceptedNames }) };
}

const scope: GradingScope = {
  pin: 'a'.repeat(40),
  kinds: ['domain', 'doc.term'],
  relations: ['term.in-domain'],
  entries: [
    entry('domain:docs/vision.md#Orders', 'domain', 'docs/vision.md', 3, 3, ['Orders']),
    // The term's own line names it; its definition is the three lines below it.
    entry('doc.term:docs/glossary.md#Idempotency key', 'doc.term', 'docs/glossary.md', 7, 7),
  ],
  edges: [{ relation: 'term.in-domain', from: 'doc.term:docs/glossary.md#Idempotency key', to: 'domain:docs/vision.md#Orders' }] as ReferenceEdge[],
};

describe('citedPlaces', () => {
  test('every citation the checkout confirms is a place the fact stands at', () => {
    const one: Locator = { path: 'docs/glossary.md', commit: 'b'.repeat(40), digest: 'd'.repeat(64), lineStart: 7, lineEnd: 7 };
    const two: Locator = { ...one, lineStart: 3, lineEnd: 3 };
    const confirm = (locator: Locator) => locator === one ? { path: one.path, startLine: 7, endLine: 7 }
      : locator === two ? { path: two.path, startLine: 3, endLine: 3 } : undefined;
    expect(citedPlaces([{ field: 'name', locator: one }, { field: 'definition', locator: two }] as Citation[], confirm))
      .toEqual([{ path: 'docs/glossary.md', startLine: 7, endLine: 7 }, { path: 'docs/glossary.md', startLine: 3, endLine: 3 }]);
  });

  test('a citation the checkout cannot confirm contributes nothing, and one place is stated once', () => {
    const one: Locator = { path: 'a.md', commit: 'b'.repeat(40), digest: 'd'.repeat(64), lineStart: 2, lineEnd: 2 };
    const confirm = () => ({ path: 'a.md', startLine: 2, endLine: 2 });
    expect(citedPlaces([{ field: 'name', locator: one }, { field: 'definition', locator: one }] as Citation[], confirm))
      .toEqual([{ path: 'a.md', startLine: 2, endLine: 2 }]);
    expect(citedPlaces([{ field: 'name', locator: one }] as Citation[], () => undefined)).toEqual([]);
    expect(citedPlaces([{ field: 'name' }, { field: 'definition', locator: null }] as Citation[], confirm)).toEqual([]);
  });
});

describe('the confirmer', () => {
  test('a locator confirms only at the pinned commit, in a range the file holds, with the digest of its bytes', () => {
    const { folder, pin } = repositoryOf();
    const confirm = confirmerOf(folder, pin);
    const good = locatorOf(folder, pin, 'docs/glossary.md', 7, 7);
    expect(confirm(good)).toEqual({ path: 'docs/glossary.md', startLine: 7, endLine: 7 });
    expect(confirm({ ...good, commit: 'c'.repeat(40) })).toBeUndefined();
    expect(confirm({ ...good, digest: 'd'.repeat(64) })).toBeUndefined();
    expect(confirm({ ...good, lineStart: 40, lineEnd: 40 })).toBeUndefined();
    expect(confirm({ ...good, path: 'docs/missing.md' })).toBeUndefined();
  });
});

describe('the grade', () => {
  function entity(uid: string, kind: string, label: string, evidence: ListedEntity['evidence'], edges: ListedEntity['edges'] = []): ListedEntity {
    return { ref: { uid }, identity: { kind }, label, fields: [{ field: 'name', value: label }], evidence, edges };
  }

  test('a term confirmed in its definition counts as the entry that names its own line', () => {
    const { folder, pin } = repositoryOf();
    const confirm = confirmerOf(folder, pin);
    // The graph cites the name line and the definition below it: the definition is the source that confirms the entry.
    const term = entity('term-1', 'doc.term', 'Idempotency key', [
      { field: 'name', locator: locatorOf(folder, pin, 'docs/glossary.md', 3, 3), state: { historicalValidity: 'current' } },
      { field: 'definition', locator: locatorOf(folder, pin, 'docs/glossary.md', 7, 7), state: { historicalValidity: 'current' } },
    ], [{ kind: 'term.in-domain', uid: 'edge-1', direction: 'out', other: { uid: 'domain-1' } }]);
    const domain = entity('domain-1', 'domain', 'Orders', [
      { field: 'description', locator: locatorOf(folder, pin, 'docs/vision.md', 3, 3) },
    ]);
    const grade = gradeOf('sample', [term, domain], { ...scope, pin }, confirm);
    expect(grade.counts['doc.term']).toEqual({ matched: 1, actual: 1, expected: 1, precision: 1, recall: 1 });
    expect(grade.counts['domain']).toEqual({ matched: 1, actual: 1, expected: 1, precision: 1, recall: 1 });
    expect(grade.matchedNodes).toContainEqual(['doc.term:docs/glossary.md#Idempotency key', 'term-1']);
    expect(grade.matchedEdges).toEqual([['term.in-domain', 'doc.term:docs/glossary.md#Idempotency key', 'domain:docs/vision.md#Orders']]);
  });

  test('a fact whose only confirmed source is a field the grader once skipped still counts', () => {
    const { folder, pin } = repositoryOf();
    const confirm = confirmerOf(folder, pin);
    // The graph states the term at line 7 but calls the field `statement`, which the old order never read; the name
    // citation points at a line the glossary does not hold, so nothing but the statement confirms the fact.
    const term = entity('term-1', 'doc.term', 'Idempotency key', [
      { field: 'name', locator: locatorOf(folder, pin, 'docs/glossary.md', 4, 4) },
      { field: 'statement', locator: locatorOf(folder, pin, 'docs/glossary.md', 7, 7) },
    ]);
    expect(gradeOf('sample', [term], { ...scope, pin, entries: scope.entries.filter((one) => one.kind === 'doc.term'), edges: [] }, confirm)
      .counts['doc.term']).toEqual({ matched: 1, actual: 1, expected: 1, precision: 1, recall: 1 });
  });

  test('a citation whose digest does not match the pinned bytes confirms nothing, and the fact is an extra', () => {
    const { folder, pin } = repositoryOf();
    const confirm = confirmerOf(folder, pin);
    const stale = { ...locatorOf(folder, pin, 'docs/glossary.md', 7, 7), digest: 'e'.repeat(64) };
    const term = entity('term-1', 'doc.term', 'Idempotency key', [{ field: 'definition', locator: stale }]);
    const grade = gradeOf('sample', [term], { ...scope, pin, entries: scope.entries.filter((one) => one.kind === 'doc.term'), edges: [] }, confirm);
    expect(grade.counts['doc.term']).toEqual({ matched: 0, actual: 1, expected: 1, precision: 0, recall: 0 });
    expect(grade.matchedNodes).toEqual([]);
    // The citation is still reported, so a reader sees which source the graph stated and the grader refused.
    expect(grade.citations[0]?.evidence).toEqual([{ field: 'definition', validity: undefined, source: null }]);
  });
});

test('the grader reads the flags every madarch command reads', () => {
  // The grader writes JSON and nothing else, so a caller that names the format must not be refused as unknown (review
  // ALX-3897); `--help` states the one form of the command instead of grading. A child process is the only way to read
  // what the script does with its own arguments, and it reads no product and runs no model.
  const run = (...args: string[]) => Bun.spawnSync(
    [process.execPath, join(import.meta.dir, '..', 'scripts', 'grade-fill-graph.ts'), ...args],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const text = (stream: Uint8Array) => new TextDecoder().decode(stream);
  const help = run('--help');
  expect(help.exitCode).toBe(0);
  expect(text(help.stdout)).toContain(USAGE);
  expect(text(help.stderr)).toBe('');
  const bare = run('--json');
  expect(bare.exitCode).toBe(2);
  expect(text(bare.stderr)).toContain('give at least one listing answer');
  expect(text(bare.stderr)).not.toContain('Unknown option');
});
