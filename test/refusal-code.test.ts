/**
 * A run's recorded refusal keeps its code (ALX-3148, item 5): the engine records the sentence a refusal stood at, and the
 * run's answer names the code beside it, so a page words the refusal in the reader's language instead of handing over a
 * local path and a closure's 64-character hash.
 */
import { describe, expect, test } from 'bun:test';
import { refusalCodeOf, refusalOf } from '../src/knowledge/refusal-code.js';

const HASH = 'a3f1c9d2b7e45f8061a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708';

describe('a refusal sentence names its code', () => {
  test('a closure no madarch release carries is needs-approval', () => {
    const reason = `the unit disk:code.file raised: src/plugin/snapshot.ts:1: the plugin closure ${HASH} is not one a madarch release carries: it needs approval. Until a person approves this hash the plugin runs only as validation (madarch plugin check), publishing nothing`;
    expect(refusalCodeOf(reason)).toBe('needs-approval');
  });

  test('a closure that moved after it was hashed is closure-changed', () => {
    const copied = `the unit disk:code.file raised: src/plugin/snapshot.ts:1: the copy of the closure hashes to ${HASH}, and the closure was hashed as ${'b'.repeat(64)}: a run executes only the snapshot of the closure it hashed`;
    const changed = `the unit disk:code.file raised: src/plugin/snapshot.ts:1: the closure /work/product/plugins/disk changed after it was hashed: main.ts holds other bytes than the closure that was hashed`;
    expect(refusalCodeOf(copied)).toBe('closure-changed');
    expect(refusalCodeOf(changed)).toBe('closure-changed');
  });

  test('a folder the lock no longer describes is closure-lock', () => {
    const reason = `the unit disk:code.file raised: src/plugin/dependency-store.ts:1: the plugin disk at /work/product/plugins/disk hashes to ${HASH}, and madarch/plugins.lock locks ${'b'.repeat(64)}: a run executes exactly the closure the lock names, and a changed closure needs a person's approval`;
    expect(refusalCodeOf(reason)).toBe('closure-lock');
  });

  test('the code the plugin protocol wrapped in parentheses is read as it stands', () => {
    expect(refusalCodeOf('src/fill/plugin-turns.ts:1: the unit disk:code.file was not extracted (needs-approval): src/plugin/snapshot.ts:1: the closure is not trusted')).toBe('needs-approval');
  });

  test('the protocol envelope is the authority: another failure it wraps is no closure refusal', () => {
    // The engine's own sentence quotes a closure phrase in its tail, and the envelope already named a failure this engine
    // does not word: the code is the envelope's, and no phrase may stand in for it (ALX-3448, item 2).
    expect(refusalCodeOf('src/fill/plugin-turns.ts:1: the unit disk:code.file was not extracted (plugin-error): src/plugin/snapshot.ts:1: the plugin closure is not one a madarch release carries')).toBeUndefined();
    expect(refusalCodeOf('src/fill/plugin-turns.ts:1: the unit disk:code.file was not extracted (future-refusal): it needs approval')).toBeUndefined();
    expect(refusalCodeOf('src/fill/plugin-turns.ts:1: the unit disk:code.file was not extracted (plugin-import): a run executes exactly the closure the lock names')).toBeUndefined();
  });

  test('a code quoted outside the protocol envelope is no code of the refusal', () => {
    // A sentence that mentions `(needs-approval):` in its body — a document, a log, a note — names no such failure.
    expect(refusalCodeOf('the documentation says a refusal is written here (needs-approval): and waits for a person')).toBeUndefined();
    expect(refusalCodeOf('a note: при отказе движок пишет (needs-approval): и ждёт одобрения человека')).toBeUndefined();
  });

  test('a localized sentence keeps the code only through the protocol envelope', () => {
    // Words a locale gave the sentence name no code; the envelope is the protocol's own and its tail's language changes
    // nothing about the code it names.
    expect(refusalCodeOf('единица disk:code.file не извлечена: файлы плагина изменились, пока запуск их читал')).toBeUndefined();
    expect(refusalCodeOf('src/fill/plugin-turns.ts:1: the unit disk:code.file was not extracted (needs-approval): замыкание не одобрено')).toBe('needs-approval');
  });

  test('a runtime pin retains its refusal code in the durable reason', () => {
    expect(refusalCodeOf('/product/plugins/git/plugin.json:1: the plugin is pinned to bun 1.4.2, and this madarch runs bun 1.4.5: build the plugin again for this interpreter, or run it under the madarch release that pins the one it names')).toBe('interpreter-pin');
  });

  test('a sentence of any other failure carries no code', () => {
    expect(refusalCodeOf('the unit disk:code.file raised: Error: ENOENT: no such file or directory')).toBeUndefined();
    expect(refusalCodeOf('the plugin session failed: the plugin is pinned to an interpreter this machine does not run')).toBeUndefined();
    expect(refusalCodeOf('')).toBeUndefined();
  });

  test('the completion carries the code only where the sentence names one', () => {
    expect(refusalOf(`the plugin closure ${HASH} is not one a madarch release carries: it needs approval`)).toEqual({ code: 'needs-approval' });
    expect(refusalOf('the agent answered no JSON')).toBeUndefined();
    expect(refusalOf(undefined)).toBeUndefined();
  });
});
