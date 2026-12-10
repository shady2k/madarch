/**
 * A person's request, kept verbatim (Q1.5, docs/vision/tracker-decisions-2026-11-08.md): the words a person wrote to ask
 * for something are recorded once, byte for byte, on the operation that created the item, and are never changed; the
 * item's own declared fields hold the editable interpretation beside them, and a clarification is another operation
 * appended later.
 *
 * The record is read back from the graph, not kept a second time: the item's first existence assertion names the
 * operation that created it (`StoredAssertion.operationUid`), that operation states the words the person wrote, and the
 * assertions state who wrote them and when. An interpretation's edit is another operation of its own, so it cannot touch
 * the words the request stands on.
 *
 * Words are kept as the UTF-8 bytes they are. Text the encoding cannot carry exactly — an unpaired surrogate, which a
 * driver would silently replace — is refused before it is written, because a request stored as something the person did
 * not write is not their request.
 */
import { createHash } from 'node:crypto';
import type { SqlExecutor } from '../sql-driver.js';
import { withSpan } from '../obs/trace.js';
import { loadAssertions, type StoredAssertion } from './assertion-read.js';

const WHERE = `${import.meta.path}:1`;

/** Words that cannot be stored byte for byte, and a record that no longer holds what it was written with. */
export class RequestRefusal extends Error {
  /** The refusal as a caller states it in its own place, without this module's. */
  constructor(readonly reason: string) {
    super(`${WHERE}: ${reason}`);
  }
}

/** The person's request as a reader sees it: what was said, who said it, when, and on which operation. */
export interface PersonRequest {
  /** The words exactly as they were written. */
  readonly text: string;
  /** The UTF-8 bytes of those words, so a reader compares bytes rather than encodings. */
  readonly bytes: Uint8Array;
  /** The sha-256 of `bytes`: the digest of the words as they stand, which a reader of the same bytes computes again. */
  readonly digest: string;
  /** Who wrote them: the principal the store recorded on the words. */
  readonly author: string;
  /** When the store recorded them, in ISO-8601. */
  readonly at: string;
  /** The operation that recorded them: where the conversation they were said in is anchored. */
  readonly operation: string;
}

const unpaired = (index: number): string => `the words hold an unpaired surrogate at character ${index}, which UTF-8 cannot store as written; send the text whole`;

/**
 * The UTF-8 bytes of a person's words, refused when they are not a sequence of code points: an unpaired surrogate has no
 * UTF-8 byte sequence of its own, and every encoder replaces it with U+FFFD, so keeping it as written is impossible.
 */
export function requestBytes(text: string): Uint8Array {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    const next = text.charCodeAt(index + 1);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new RequestRefusal(unpaired(index));
      index++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new RequestRefusal(unpaired(index));
    }
  }
  return new TextEncoder().encode(text);
}

/** The record of one person's words: the words, their bytes, their digest, who wrote them and when. */
export function personRequest(text: string, author: string, at: string, operation: string): PersonRequest {
  const bytes = requestBytes(text);
  return { text, bytes, digest: createHash('sha256').update(bytes).digest('hex'), author, at, operation };
}

/** The rows in the order the store recorded them: the first is the one the record was written with. */
function byRecording(left: StoredAssertion, right: StoredAssertion): number {
  return left.recordedSequence < right.recordedSequence ? -1 : left.recordedSequence > right.recordedSequence ? 1 : 0;
}

/**
 * The person's original request that created the item `kind`/`uid`, or undefined when it was created without words by a
 * plugin, an agent or a migration. An item the store does not hold, or whose creating operation stated no words, has no
 * request; a record whose words were changed after they were written is refused rather than shown as the request.
 */
export async function originalRequestOf(tx: SqlExecutor, kind: string, uid: string): Promise<PersonRequest | undefined> {
  return await withSpan('graph.request.read', { 'graph.kind': kind }, async () => {
    const subject = (await tx.query<{ id: string }>(
      'SELECT n.id::text AS id FROM node n JOIN entity e ON e.id = n.entity_id WHERE n.uid = $1::uuid AND e.name = $2', [uid, kind],
    )).rows[0];
    if (subject === undefined) return undefined;
    const created = (await loadAssertions(tx, 'vertex', kind, ['$exists'], [Number(subject.id)]))
      .filter((row) => row.property === '$exists' && row.operation === 'assert').sort(byRecording)[0];
    if (created === undefined) return undefined;
    const operation = (await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid = $1::uuid', [created.operationUid])).rows[0];
    if (operation === undefined) return undefined;
    const said = (await loadAssertions(tx, 'vertex', 'system.operation', ['words'], [Number(operation.id)]))
      .filter((row): row is StoredAssertion & { value: string } => row.property === 'words' && row.operation === 'assert' && typeof row.value === 'string').sort(byRecording);
    if (said.length === 0) return undefined;
    if (new Set(said.map((row) => row.value)).size > 1) throw new RequestRefusal(`the words of operation ${created.operationUid} were changed after they were recorded; the original request cannot be read`);
    return personRequest(said[0]!.value, said[0]!.author, said[0]!.recordedAt, created.operationUid);
  });
}
