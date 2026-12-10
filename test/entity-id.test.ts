/**
 * The tracker's identity (Q1.1, docs/vision/tracker-decisions-2026-11-08.md): one identity per entity, made offline by
 * whoever creates it, shown and read back as its shortest unambiguous prefix. The cases below are the ones the owner's
 * agreement names: two creators that never meet make different ids, a prefix grows when another identity shares it, and
 * a prefix that names two entities is refused with both named.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { setSystemTime } from 'bun:test';
import { entityId, EntityIdRefusal, referenceHex, resolveEntityId, shortestUid } from '../src/graph/entity-id.js';
import { isCanonicalUuid, newUid } from '../src/graph/uid.js';

afterEach(() => { setSystemTime(); });

describe('an id needs no authority', () => {
  test('two creators that never meet make different ids, even in the same instant', () => {
    // One clock for both creators: a shared counter or the clock alone would give the second creator the first one's id.
    setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    const first = Array.from({ length: 256 }, () => newUid());
    setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    const second = Array.from({ length: 256 }, () => newUid());
    expect(new Set([...first, ...second]).size).toBe(512);
    for (const uid of [...first, ...second]) expect(isCanonicalUuid(uid)).toBe(true);
  });

  test('an id is 128 random bits, not a number a machine hands out', () => {
    const held = new Set<string>();
    for (let made = 0; made < 1000; made++) {
      const uid = newUid();
      // 128 bits: thirty-two hex digits, every one of them.
      expect(uid.replaceAll('-', '')).toMatch(/^[0-9a-f]{32}$/u);
      held.add(uid);
    }
    expect(held.size).toBe(1000);
  });
});

describe('the shortest unambiguous prefix', () => {
  const alone = 'a1b2c3d4-0000-4000-8000-000000000000';
  const sharingSeven = 'a1b2c3d5-0000-4000-8000-000000000000';
  const sharingNine = 'a1b2c3d4-1000-4000-8000-000000000000';

  test('is one digit when no other identity shares it', () => {
    expect(shortestUid(alone, [alone])).toBe('a');
    expect(entityId('madarch', alone, [alone])).toBe('madarch-a');
  });

  test('grows until it names this identity alone', () => {
    // The two uids share `a1b2c3d`, so the first must reach its eighth digit; the third shares two more.
    expect(shortestUid(alone, [alone, sharingSeven])).toBe('a1b2c3d4');
    expect(shortestUid(sharingSeven, [alone, sharingSeven])).toBe('a1b2c3d5');
    expect(shortestUid(alone, [alone, sharingNine])).toBe('a1b2c3d40');
    expect(shortestUid(alone, [alone, sharingSeven, sharingNine])).toBe('a1b2c3d40');
  });

  test('is computed over withdrawn identities too, whose identity persists', () => {
    const withdrawn = 'a1b2c3d4-2000-4000-8000-000000000000';
    expect(shortestUid(alone, [alone, withdrawn])).toBe('a1b2c3d40');
  });
});

describe('reading an id back', () => {
  const one = 'abcdef01-0000-4000-8000-000000000000';
  const two = 'abcdef02-0000-4000-8000-000000000000';
  const other = 'ab000000-0000-4000-8000-000000000000';
  const all = [one, two, other];

  test('the product prefix and the bare hex a person copies are both references', () => {
    expect(referenceHex('madarch', 'madarch-abcdef01')).toBe('abcdef01');
    expect(referenceHex('madarch', 'ABCDEF01')).toBe('abcdef01');
    expect(referenceHex('madarch', 'madarch-a1b2')).toBe('a1b2');
    expect(referenceHex('madarch', 'madarch-')).toBeUndefined();
    expect(referenceHex('madarch', 'madarch-xyz')).toBeUndefined();
    expect(referenceHex('', 'ab')).toBe('ab');
  });

  test('a full id, a full uid and a unique prefix all name the same entity', () => {
    expect(resolveEntityId('madarch', 'madarch-abcdef01', all)).toBe(one);
    expect(resolveEntityId('madarch', one, all)).toBe(one);
    expect(resolveEntityId('madarch', 'madarch-abcdef0100', all)).toBe(one);
  });

  test('an ambiguous prefix is refused with its candidates, never guessed', () => {
    let refusal: unknown;
    try { resolveEntityId('madarch', 'madarch-ab', all); } catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(EntityIdRefusal);
    const held = refusal as EntityIdRefusal;
    expect(held.status).toBe(409);
    // Both candidates, in code-point order, each a whole id a person can paste back.
    expect(held.candidates).toEqual([`madarch-${one.replaceAll('-', '')}`, `madarch-${two.replaceAll('-', '')}`, `madarch-${other.replaceAll('-', '')}`].sort());
    expect(held.message).toContain('ambiguous prefix:');
    for (const candidate of held.candidates) expect(held.message).toContain(candidate);
  });

  test('a reference that names nothing is a not-found, and a reference that is not one is refused', () => {
    expect(() => resolveEntityId('madarch', 'madarch-ffff', all)).toThrow(/entity not found/u);
    expect(() => resolveEntityId('madarch', 'madarch-xyz', all)).toThrow(/expected an entity id/u);
    expect(() => resolveEntityId('madarch', '', all)).toThrow(/expected an entity id/u);
  });

  test('the id a person is shown resolves to the entity it was shown for', () => {
    for (const uid of all) expect(resolveEntityId('madarch', entityId('madarch', uid, all), all)).toBe(uid);
  });
});
