/**
 * The id a person reads and types (Q1.1, docs/vision/tracker-decisions-2026-11-08.md): whatever identity the store gives
 * an entity, a person sees its shortest unambiguous prefix with the product's prefix, as git abbreviates a commit, and
 * types that prefix back to name the entity. One identity, no second surrogate: the machine-local node id of the store
 * never leaves it.
 *
 * This module owns the printing and the reading of that id, nothing else. The identity itself is the store's: a keyless
 * entity's is the 128-bit UUIDv7 `uid.ts`'s `newUid()` makes, and an entity a person creates is still named by `keyUid`
 * over its kind and its natural key, so its identity follows its key — a rename of a title that is the key still changes
 * it. An id made at birth that a rename keeps is a decision about the graph's identity model, not about this rule, and
 * it is not part of what this module states.
 *
 * A reference a person typed names one entity or nothing: a prefix more than one identity shares is refused with the
 * candidates named, never guessed. The prefix is computed over the identities the caller names, withdrawn ones included,
 * whose identity persists, so an abbreviation that was unambiguous never starts naming another entity. Today the authoring
 * request reads one kind's identities, because that is the set it writes among and the displayed id does not name the kind:
 * two kinds can print the same id until T4's product-wide resolver, which is the surface that receives a reference without
 * a kind, passes every identity of the product as that set. This module keeps taking the set as an argument so that
 * resolver needs no change here.
 */
import { byCodePoint } from '../model/order.js';

const WHERE = `${import.meta.path}:1`;

/** What a typed reference could not be: a reference is a hex prefix, and it names one identity. */
export type EntityIdStatus = 400 | 404 | 409;

/**
 * A reference that names no entity, more than one, or is not a reference at all. `reason` is the refusal as a caller
 * states it in its own place; `candidates` are the ids a prefix this short also names, in code-point order.
 */
export class EntityIdRefusal extends Error {
  constructor(readonly status: EntityIdStatus, readonly reason: string, readonly candidates: readonly string[] = []) {
    super(`${WHERE}: ${reason}`);
  }
}

/** The hex digits of an identity: the uid with its hyphens taken out, as a person's reference is compared. */
function hexOf(uid: string): string {
  return uid.replaceAll('-', '').toLowerCase();
}

/**
 * The shortest prefix of `uid` that no other identity of `all` shares. It is a prefix of the uid itself, so a reader
 * lengthening it by hand always narrows the answer, and it never shortens below one digit.
 */
export function shortestUid(uid: string, all: readonly string[]): string {
  const hex = hexOf(uid);
  let length = 1;
  while (length < hex.length && all.some((other) => other !== uid && hexOf(other).startsWith(hex.slice(0, length)))) length++;
  return hex.slice(0, length);
}

/** Compute product-wide abbreviations after sorting identities once. */
export function entityIdMap(prefix: string, all: readonly string[]): Map<string, string> {
  const sorted = [...new Set(all)].map(uid => ({ uid, hex: hexOf(uid) }))
    .sort((a, b) => byCodePoint(a.hex, b.hex) || byCodePoint(a.uid, b.uid));
  const common = (a: string, b: string | undefined): number => {
    if (b === undefined) return 0;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  };
  return new Map(sorted.map((entry, i) => [entry.uid, under(prefix, entry.hex.slice(0,
    Math.min(entry.hex.length, Math.max(1, common(entry.hex, sorted[i - 1]?.hex) + 1, common(entry.hex, sorted[i + 1]?.hex) + 1))))]));
}

/** An id under its product's prefix: the hyphen is part of the form, so a caller that names no product gets none. */
function under(prefix: string, id: string): string {
  return prefix === '' ? id : `${prefix}-${id}`;
}

/** The id a person prints and types for one identity: `<product>-<shortest prefix>`, which `referenceHex` reads back. */
export function entityId(prefix: string, uid: string, all: readonly string[]): string {
  return under(prefix, shortestUid(uid, all));
}

/**
 * The hex digits the reference names, or undefined when it is not a reference: the product's own `product-abc` form and
 * the bare `abc` a person copies from a message are both read, in either case.
 */
export function referenceHex(prefix: string, reference: string): string | undefined {
  // The product's prefix is read in either case, as the whole reference is: `MADARCH-ab` and `madarch-ab` name the same id.
  const product = prefix.toLowerCase();
  const own = product === '' ? reference : reference.toLowerCase().startsWith(`${product}-`) ? reference.slice(product.length + 1) : reference;
  // A full uid carries the same digits as its id, so a person may paste either: the hyphens are not part of the identity.
  const hex = own.replaceAll('-', '').toLowerCase();
  if (hex.length === 0 || ![...hex].every((point) => '0123456789abcdef'.includes(point))) return undefined;
  return hex;
}

/**
 * The one identity `reference` names among `all`, by its full id, its full uid or any prefix of its hex digits. An
 * ambiguous prefix refuses with its candidates instead of picking one (Q1.1), and a reference that names nothing is a
 * not-found, never an empty answer a caller could read as "no such work".
 */
export function resolveEntityId(prefix: string, reference: string, all: readonly string[]): string {
  const hex = referenceHex(prefix, reference);
  if (hex === undefined) throw new EntityIdRefusal(400, 'uid: expected an entity id or its unambiguous prefix');
  const matches = all.filter((uid) => hexOf(uid).startsWith(hex));
  const wanted = [...matches].sort(byCodePoint);
  if (matches.length === 0) throw new EntityIdRefusal(404, `uid ${JSON.stringify(reference)}: entity not found`);
  if (matches.length > 1) {
    const candidates = entityIdsOf(prefix, wanted);
    throw new EntityIdRefusal(409, `uid ${JSON.stringify(reference)}: ambiguous prefix: ${candidates.join(', ')}`, candidates);
  }
  return matches[0]!;
}

/** The ids a refusal names: the whole uid after the product's prefix, so a person can paste one back and resolve it. */
function entityIdsOf(prefix: string, uids: readonly string[]): string[] {
  return uids.map((uid) => under(prefix, hexOf(uid)));
}
