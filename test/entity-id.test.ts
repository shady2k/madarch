/**
 * The tracker's identity (Q1.1, docs/vision/tracker-decisions-2026-11-08.md): an entity has one identity, shown and read
 * back as its shortest unambiguous prefix. The cases below are the ones the owner's agreement names — two creators that
 * never meet make different ids, a prefix grows when another identity shares it, and a prefix that names two entities is
 * refused with both named — over the identities the store makes today: `newUid()`'s UUIDv7 for a keyless entity, and
 * plain uids for the reading rule itself. An entity a person creates is still named by `keyUid` over its natural key,
 * and `src/graph/entity-id.ts` says so.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { setSystemTime } from 'bun:test';
import { entityId, entityIdMap, EntityIdRefusal, referenceHex, resolveEntityId, shortestUid } from '../src/graph/entity-id.js';
import { isCanonicalUuid, newUid } from '../src/graph/uid.js';

afterEach(() => { setSystemTime(); });

describe('the identity the store makes for a keyless entity', () => {
  test('two creators that never meet make different ids with the clock frozen', () => {
    // Both creators see the same clock, so every id carries the same clock half: the 512 ids are told apart by the random
    // tail alone, never by a counter and never by the clock.
    const at = new Date('2026-12-10T12:00:00.000Z');
    setSystemTime(at);
    const first = Array.from({ length: 256 }, () => newUid());
    setSystemTime(at);
    const second = Array.from({ length: 256 }, () => newUid());
    expect(new Set([...first, ...second]).size).toBe(512);
    expect(new Set([...first, ...second].map((uid) => uid.slice(0, 13))).size).toBe(1);
    for (const uid of [...first, ...second]) expect(isCanonicalUuid(uid)).toBe(true);
  });

  test('every id is a 128-bit UUIDv7: the clock in its first 48 bits, the rest random', () => {
    // `newUid()` is a UUIDv7, not 128 random bits: the version nibble is 7, the variant follows RFC 4122, and the first
    // 48 bits carry the clock. What has to hold of each value is its size, its version and variant, and its distinctness.
    const held = new Set<string>();
    for (let made = 0; made < 1000; made++) {
      const uid = newUid();
      expect(uid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
      expect(uid.replaceAll('-', '')).toHaveLength(32);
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
    // A caller that names no product gets no hyphen: the empty prefix is not a prefix of nothing followed by a dash.
    expect(entityId('', alone, [alone])).toBe('a');
  });

  test('grows until it names this identity alone', () => {
    // The two uids share `a1b2c3d`, so the first must reach its eighth digit; the third shares two more.
    expect(shortestUid(alone, [alone, sharingSeven])).toBe('a1b2c3d4');
    expect(shortestUid(sharingSeven, [alone, sharingSeven])).toBe('a1b2c3d5');
    expect(shortestUid(alone, [alone, sharingNine])).toBe('a1b2c3d40');
    expect(shortestUid(alone, [alone, sharingSeven, sharingNine])).toBe('a1b2c3d40');
    const all = [sharingNine, alone, sharingSeven, alone];
    const ids = entityIdMap('product', all);
    for (const uid of all) expect(ids.get(uid)).toBe(entityId('product', uid, all));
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
    // The product's own prefix is read in either case, as the digits are: a person types a name as they spell it.
    expect(referenceHex('madarch', 'MADARCH-ab')).toBe('ab');
    expect(referenceHex('madarch', 'Madarch-ABCDEF01')).toBe('abcdef01');
    expect(referenceHex('madarch', 'madarch-')).toBeUndefined();
    expect(referenceHex('madarch', 'madarch-xyz')).toBeUndefined();
    expect(referenceHex('', 'ab')).toBe('ab');
  });

  test('a full id, a full uid and a unique prefix all name the same entity', () => {
    expect(resolveEntityId('madarch', 'madarch-abcdef01', all)).toBe(one);
    expect(resolveEntityId('madarch', one, all)).toBe(one);
    expect(resolveEntityId('madarch', 'madarch-abcdef0100', all)).toBe(one);
  });

  test('an ambiguous prefix is refused with every candidate named, and no prefix prints a stray hyphen', () => {
    // A caller that names no product names its candidates by their digits alone.
    let refusal: unknown;
    try { resolveEntityId('', 'ab', all); } catch (error) { refusal = error; }
    expect((refusal as EntityIdRefusal).candidates).toEqual([one.replaceAll('-', ''), two.replaceAll('-', ''), other.replaceAll('-', '')].sort());
    for (const candidate of (refusal as EntityIdRefusal).candidates) {
      expect(candidate).toMatch(/^[0-9a-f]+$/u);
      expect((refusal as EntityIdRefusal).message).toContain(candidate);
    }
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
    // The same round trip over identities the store made, whose shortest prefix is a digit or two, not the hex of a uid.
    const made = Array.from({ length: 200 }, () => newUid());
    for (const uid of made) {
      const id = entityId('madarch', uid, made);
      expect(id.length).toBeLessThan('madarch-'.length + uid.replaceAll('-', '').length);
      expect(resolveEntityId('madarch', id, made)).toBe(uid);
    }
  });
});
