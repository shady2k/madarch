/**
 * A person's request, kept verbatim (Q1.5, docs/vision/tracker-decisions-2026-11-08.md): the words a person wrote to ask
 * for something are recorded once, byte for byte, on the operation that created the item, and are never changed; the
 * item's own declared fields hold the editable interpretation beside them, and a clarification is another operation that
 * carries words of its own.
 *
 * The record is read back from the graph, not kept a second time: the item's first existence assertion names the
 * operation that created it (`StoredAssertion.operationUid`), that operation states the words the person wrote, and the
 * assertions state who wrote them and when. An interpretation's edit is another operation of its own, so it cannot touch
 * the words the request stands on; the writer refuses a second statement of one operation's words and their withdrawal
 * (`write.ts`, IMMUTABLE_OPERATION_WORDS), and this reader refuses a record that no longer holds what it was written with rather
 * than showing it as the person's request.
 *
 * Words are kept as the UTF-8 bytes they are. Text the encoding cannot carry exactly — an unpaired surrogate, which a
 * driver would silently replace, and U+0000, which PostgreSQL text cannot store — is refused before it is written, because
 * a request stored as something the person did not write is not their request. The record a caller receives carries the
 * words, their digest and their length; the buffer itself stays in this module, so the record is JSON as it is.
 */
import { createHash } from 'node:crypto';
import type { SqlExecutor } from '../sql-driver.js';
import type { GraphContract } from './contract.js';
import { withSpan } from '../obs/trace.js';
import { readKindAssertions } from './records.js';
import type { StoredAssertion } from './assertion-read.js';

const WHERE = `${import.meta.path}:1`;

/** Words that cannot be stored byte for byte, and a record that no longer holds what it was written with. */
export class RequestRefusal extends Error {
  /** The refusal as a caller states it in its own place, without this module's. */
  constructor(readonly reason: string) {
    super(`${WHERE}: ${reason}`);
  }
}

/** One utterance of a person as a reader sees it: what was said, who said it, when, and on which operation. */
export interface PersonRequest {
  /** The words exactly as they were written. */
  readonly text: string;
  /** The sha-256 of their UTF-8 bytes: a reader of the same words computes the same value, and a different one if they moved. */
  readonly digest: string;
  /** How many bytes those words are, so a reader can say how much was written without the buffer leaving this module. */
  readonly byteLength: number;
  /** Who wrote them: the principal the store recorded on the words. */
  readonly author: string;
  /** When the store recorded them, in ISO-8601. */
  readonly at: string;
  /** The operation that recorded them: where the conversation they were said in is anchored. */
  readonly operation: string;
}

/** Everything the graph holds of a person's words about one entity: the request that made it, and the clarifications added later. */
export interface PersonWords {
  /** The words of the operation that created the entity, and none when it was created without words. */
  readonly request?: PersonRequest;
  /** The words of every later operation that wrote the entity, in the order the store recorded them. */
  readonly clarifications: readonly PersonRequest[];
}

const unpaired = (index: number): string => `the words hold an unpaired surrogate at character ${index}, which UTF-8 cannot store as written; send the text whole`;

/**
 * The UTF-8 bytes of a person's words, refused when they are not a sequence of code points the store keeps exactly: an
 * unpaired surrogate has no UTF-8 byte sequence of its own and every encoder replaces it with U+FFFD, and a U+0000 has no
 * place in PostgreSQL text at all.
 */
export function requestBytes(text: string): Uint8Array {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    const next = text.charCodeAt(index + 1);
    if (unit === 0) throw new RequestRefusal(`the words hold a NUL character at position ${index}, which PostgreSQL text cannot store; send the text without it`);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new RequestRefusal(unpaired(index));
      index++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new RequestRefusal(unpaired(index));
    }
  }
  return new TextEncoder().encode(text);
}

/** The record of one person's words: the words, their digest and length, who wrote them and when, and where. */
export function personRequest(text: string, author: string, at: string, operation: string): PersonRequest {
  const bytes = requestBytes(text);
  return { text, digest: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.byteLength, author, at, operation };
}

/** The operation that made an entity's first existence assertion: the one that created it, and none when the history holds none. */
export function creatingOperationOf(assertions: readonly StoredAssertion[]): string | undefined {
  return creatingAssertionOf(assertions)?.operationUid;
}

export function creatingAssertionOf(assertions: readonly StoredAssertion[]): StoredAssertion | undefined {
  return assertions
    .filter((row) => row.property === '$exists' && row.operation === 'assert')
    .sort(byRecording)[0];
}

/** The rows in the order the store recorded them: the first is the one the record was written with. */
function byRecording(left: StoredAssertion, right: StoredAssertion): number {
  return left.recordedSequence < right.recordedSequence ? -1 : left.recordedSequence > right.recordedSequence ? 1 : 0;
}

/** What the caller's own read of the entity already knows: which operation created it and which operations wrote its assertions. */
export interface PersonWordsInput {
  /** The kind whose page is being read, for the span and for the refusal's own words. */
  readonly kind: string;
  /** The operation that made the entity's first existence assertion; none when the caller's history holds none. */
  readonly createdBy: string | undefined;
  /** The operations that stated any of the entity's assertions, as its loaded history names them. */
  readonly operations: readonly string[];
}

/**
 * Reads the words a person wrote about one entity: the request on the operation that created it and the clarifications on
 * every later operation that wrote it, in the order the store recorded them. One statement reads them all, and the node and
 * the entity's existence assertions are the caller's own read, never a second one here.
 *
 * An operation whose words were stated twice or withdrawn is refused: the record no longer holds what the person said, and
 * the request is the words the person wrote, not a repaired copy of them.
 */
export async function personWordsOf(tx: SqlExecutor, input: PersonWordsInput, contract?: GraphContract): Promise<PersonWords> {
  return await withSpan('graph.request.read', { 'graph.kind': input.kind }, async () => {
    const said = [...(await readPersonWords(tx, [...new Set(input.operations)], contract)).values()];
    const request = said.find((held) => held.request.operation === input.createdBy)?.request;
    const clarifications = said
      .filter((held) => held.request.operation !== input.createdBy)
      .sort((left, right) => left.sequence < right.sequence ? -1 : left.sequence > right.sequence ? 1 : 0)
      .map((held) => held.request);
    return { ...(request === undefined ? {} : { request }), clarifications };
  });
}

/** Read authored words for a batch of known operations without re-reading their subjects. */
export async function readPersonWords(tx: SqlExecutor, operations: readonly string[], contract?: GraphContract) {
  const words = new Map<string, { request: PersonRequest; sequence: bigint }>();
  if (operations.length === 0) return words;
  const records = await readKindAssertions(tx, 'vertex', 'system.operation', ['words'], { subjectUids: [...operations], ...(contract === undefined ? {} : { contract }) });
  for (const record of records) {
    const rows = record.assertions.filter((row) => row.property === 'words').sort(byRecording);
    if (rows.length === 0) continue;
    if (rows.some((row) => row.operation === 'retract')) {
      throw new RequestRefusal(`the words of operation ${record.uid} were withdrawn after they were recorded; the request cannot be read from a record that no longer stands`);
    }
    const written = rows.filter((row): row is StoredAssertion & { value: string } => row.operation === 'assert' && typeof row.value === 'string');
    if (written.length === 0) continue;
    if (new Set(written.map((row) => row.value)).size > 1) {
      throw new RequestRefusal(`the words of operation ${record.uid} were stated more than once; the request is what was said and is never rewritten`);
    }
    words.set(record.uid, { request: personRequest(written[0]!.value, written[0]!.author, written[0]!.recordedAt, record.uid), sequence: written[0]!.recordedSequence });
  }
  return words;
}
