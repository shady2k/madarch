/**
 * The pinned-text cache (ADR 0042, "R3 pinned-text index design"): the one storage adapter that writes and reads the
 * projection the schema module `schemas/pinned-text-index.ts` declares. No graph fact, pin, grant or citation comes
 * from these rows; a rebuild drops and recreates them, and a reader that cannot resolve a publication reports the
 * index as unavailable rather than as an absence of matches.
 *
 * The cache is written in three steps, each idempotent: ask which payloads are missing (so an unchanged
 * `(repository, blob, format)` is never read twice), put those payloads, stage the snapshot's members, then seal the
 * publication. A sealed revision gains no member; a later rebuild seals a new source revision.
 *
 * Search keeps the two predicates apart on purpose. The GIN trigram index over the folded text answers a `LIKE`
 * prefilter, which is only a superset of the matches; the literal `strpos` of the same Unicode fold decides. Two
 * character needles, punctuation and Unicode case folding all go through the same exact predicate.
 */
import { withSpan } from '../obs/trace.js';
import type { DatabaseOwner, OuterTransaction } from './database-owner.js';

/** The most text one blob contributes; a larger blob is excluded by name, never truncated (ADR 0042). The schema's
 * `pinned_text_payload_content_bounded` check stands the same number. */
const PINNED_TEXT_MAX_CONTENT_BYTES = 1024 * 1024;

/** One publication a reader resolves: a context/visibility domain, an exact pin set, and the source revision built. */
export interface PinnedTextPublication {
  readonly domain: string;
  readonly pins: string;
  readonly sourceRevision: string;
}

/** One blob of one repository: the cache key of a payload. `objectFormat` is Git's object format, `indexFormat` ours. */
export interface PinnedTextBlobKey {
  readonly repository: string;
  readonly blob: string;
  readonly objectFormat: string;
  readonly indexFormat: string;
}

/** What a payload holds: bounded text to search, or the terminal reason a blob contributes none. */
export type PinnedTextPayload =
  | { readonly content: string }
  | { readonly outcome: 'excluded'; readonly reason: string };

/** One file of a snapshot: a verified repository/commit/path, and either its payload or a terminal omission reason. */
export type PinnedTextMember =
  | { readonly uid: string; readonly commit: string; readonly path: string; readonly blob: PinnedTextBlobKey }
  | { readonly uid: string; readonly commit: string; readonly path: string; readonly repository: string; readonly omission: string };

/** One file the index found: the tuple a preview resolves through exact read, and where the needle starts. */
export interface PinnedTextMatch {
  readonly uid: string;
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  readonly blob: string;
  /** The 1-based position of the folded needle inside the folded content. */
  readonly position: number;
}

export interface PinnedTextSearch {
  readonly matches: readonly PinnedTextMatch[];
  /** The rows that exact verification kept, before the page — the contract's `total`. */
  readonly total: number;
  /** The rows the trigram prefilter kept: it is a superset, and the distance between the two is what the index bought. */
  readonly candidates: number;
}

/** The Unicode fold both the graph's search and this cache use. */
const fold = (value: string): string => `casefold(${value} COLLATE pg_catalog.pg_unicode_fast)`;

/** The LIKE prefilter's pattern, with `%`, `_` and the escape character itself escaped (ADR 0042, "Store and match"). */
const prefilterPattern = (value: string): string =>
  `'%' || replace(replace(replace(${value}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`;

/** The search's scope and predicates, shared by the count and the page so both describe one query. */
function searchSql(): string {
  return `WITH needle AS (SELECT ${fold('$2::text')} AS folded),
    scoped AS (
      SELECT m.uid, m.repository_uid, m.commit_id, m.path, m.blob_id,
             ${fold('p.content')} AS folded
      FROM pinned_text_snapshot_member m
      JOIN pinned_text_payload p
        ON p.repository_uid = m.repository_uid AND p.blob_id = m.blob_id
       AND p.object_format = m.object_format AND p.index_format = m.index_format
      WHERE m.source_revision = $1::text
    ), candidates AS (
      SELECT scoped.*, strpos(scoped.folded, (SELECT folded FROM needle)) AS position
      FROM scoped
      WHERE scoped.folded LIKE ${prefilterPattern('(SELECT folded FROM needle)')}
    )
    SELECT * FROM candidates`;
}

/** One revision's staging and sealing exclude each other, whichever process runs them. */
async function lockRevision(transaction: OuterTransaction, revision: string): Promise<void> {
  await withSpan('db.pinned-text.lockRevision', { 'db.system': 'postgres' }, async () =>
    await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pinned-text:${revision}`]));
}

function requireText(value: string, what: string): string {
  if (value === '') throw new Error(`a pinned-text ${what} must be a non-empty string`);
  return value;
}

function blobKeyOf(member: Extract<PinnedTextMember, { readonly blob: PinnedTextBlobKey }>): PinnedTextBlobKey {
  return {
    repository: requireText(member.blob.repository, 'repository identity'),
    blob: requireText(member.blob.blob, 'blob id'),
    objectFormat: requireText(member.blob.objectFormat, 'object format'),
    indexFormat: requireText(member.blob.indexFormat, 'index format'),
  };
}

/**
 * The blobs of `blobs` whose payload this cache does not hold yet: the caller reads exactly these, so an unchanged
 * `(repository, blob, format)` costs no second read on a refresh.
 */
async function missingPinnedTextPayloads(owner: DatabaseOwner, blobs: readonly PinnedTextBlobKey[]): Promise<readonly PinnedTextBlobKey[]> {
  if (blobs.length === 0) return [];
  return await withSpan('db.pinned-text.missingPayloads', { 'db.system': 'postgres', 'pinned-text.blobs': blobs.length }, async () => {
    const held = await owner.run(async (transaction) => await transaction.query<{ repository_uid: string; blob_id: string; object_format: string; index_format: string }>(
      `SELECT b.repository_uid, b.blob_id, b.object_format, b.index_format
       FROM pinned_text_payload b
       JOIN jsonb_to_recordset($1::jsonb) AS k(repository_uid text, blob_id text, object_format text, index_format text)
         ON k.repository_uid = b.repository_uid AND k.blob_id = b.blob_id
        AND k.object_format = b.object_format AND k.index_format = b.index_format`,
      [JSON.stringify(blobs.map(blob => ({ repository_uid: blob.repository, blob_id: blob.blob, object_format: blob.objectFormat, index_format: blob.indexFormat })))],
    ));
    const known = new Set(held.rows.map(row => [row.repository_uid, row.blob_id, row.object_format, row.index_format].join('\u0000')));
    return blobs.filter(blob => !known.has([blob.repository, blob.blob, blob.objectFormat, blob.indexFormat].join('\u0000')));
  });
}

/** Records one blob's text or its terminal exclusion; an existing row stands, because a payload is immutable. */
async function putPinnedTextPayload(owner: DatabaseOwner, blob: PinnedTextBlobKey, payload: PinnedTextPayload): Promise<void> {
  const key = {
    repository: requireText(blob.repository, 'repository identity'),
    blob: requireText(blob.blob, 'blob id'),
    objectFormat: requireText(blob.objectFormat, 'object format'),
    indexFormat: requireText(blob.indexFormat, 'index format'),
  };
  if ('content' in payload) {
    const bytes = Buffer.byteLength(payload.content, 'utf8');
    if (bytes > PINNED_TEXT_MAX_CONTENT_BYTES) {
      throw new Error(`the blob ${key.blob} of repository ${key.repository} holds ${bytes} bytes of text, above the ${PINNED_TEXT_MAX_CONTENT_BYTES}-byte bound: record the omission rather than a truncated payload`);
    }
  } else if (payload.reason === '') {
    throw new Error(`the blob ${key.blob} of repository ${key.repository} records an exclusion without a reason`);
  }
  await withSpan('db.pinned-text.putPayload', { 'db.system': 'postgres' }, async () => await owner.run(async (transaction) => await transaction.query(
    `INSERT INTO pinned_text_payload (repository_uid, blob_id, object_format, index_format, outcome, content, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (repository_uid, blob_id, object_format, index_format) DO NOTHING`,
    [key.repository, key.blob, key.objectFormat, key.indexFormat,
      'content' in payload ? 'indexed' : 'excluded',
      'content' in payload ? payload.content : null,
      'content' in payload ? null : payload.reason],
  )));
}

/** Stages one snapshot's members under its publication; a sealed revision refuses them. */
async function stagePinnedText(owner: DatabaseOwner, publication: PinnedTextPublication, members: readonly PinnedTextMember[]): Promise<void> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  await withSpan('db.pinned-text.stage', { 'db.system': 'postgres', 'pinned-text.members': members.length }, async () =>
    await owner.transaction('write', async (transaction) => {
      await lockRevision(transaction, revision);
      await transaction.query(
        `INSERT INTO pinned_text_publication (domain, pins, source_revision, state) VALUES ($1, $2, $3, 'staging')
         ON CONFLICT (domain, pins, source_revision) DO NOTHING`,
        [domain, pins, revision],
      );
      const held = await transaction.query<{ state: string }>(
        'SELECT state FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
        [domain, pins, revision],
      );
      if (held.rows[0]?.state !== 'staging') throw new Error(`the source revision ${revision} is sealed: a rebuilt snapshot seals a new revision`);
      for (const member of members) {
        const uid = requireText(member.uid, 'file uid');
        const commit = requireText(member.commit, 'commit');
        const path = requireText(member.path, 'path');
        if ('omission' in member) {
          const repository = requireText(member.repository, 'repository identity');
          const omission = requireText(member.omission, 'omission reason');
          await transaction.query(
            `INSERT INTO pinned_text_snapshot_member (source_revision, uid, repository_uid, commit_id, path, omission)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (source_revision, uid) DO NOTHING`,
            [revision, uid, repository, commit, path, omission],
          );
        } else {
          const key = blobKeyOf(member);
          await transaction.query(
            `INSERT INTO pinned_text_snapshot_member (source_revision, uid, repository_uid, commit_id, path, blob_id, object_format, index_format)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (source_revision, uid) DO NOTHING`,
            [revision, uid, key.repository, commit, path, key.blob, key.objectFormat, key.indexFormat],
          );
        }
      }
    }));
}

/** Seals a staged publication: from here on its members stand and no member is added to that revision. */
async function sealPinnedText(owner: DatabaseOwner, publication: PinnedTextPublication): Promise<void> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  await withSpan('db.pinned-text.seal', { 'db.system': 'postgres' }, async () =>
    await owner.transaction('write', async (transaction) => {
      await lockRevision(transaction, revision);
      const sealed = await transaction.query(
        `UPDATE pinned_text_publication SET state = 'ready', ready_at = clock_timestamp()
         WHERE domain = $1 AND pins = $2 AND source_revision = $3 AND state = 'staging'
         RETURNING source_revision`,
        [domain, pins, revision],
      );
      if (sealed.rows.length === 0) {
        const held = await transaction.query<{ state: string }>(
          'SELECT state FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
          [domain, pins, revision],
        );
        throw new Error(held.rows[0] === undefined
          ? `no pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is staged`
          : `the pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is already sealed`);
      }
    }));
}

/**
 * Expires what the cache may drop: a staging publication its builder abandoned, a ready publication a newer one
 * superseded, both older than `retainSeconds` so a cursor already reading them still resolves; then the members of
 * the revisions no publication names and the payloads no member references. A payload shared by two repositories or
 * two revisions survives until neither names it.
 */
async function sweepPinnedText(owner: DatabaseOwner, options: { readonly retainSeconds?: number } = {}): Promise<void> {
  const retainSeconds = options.retainSeconds ?? 900;
  if (!(retainSeconds >= 0)) throw new Error(`pinned text retention must be a number of seconds at least zero, not ${String(retainSeconds)}`);
  await withSpan('db.pinned-text.sweep', { 'db.system': 'postgres', 'pinned-text.retainSeconds': retainSeconds }, async () =>
    await owner.transaction('write', async (transaction) => {
      const outdated = 'created_at < clock_timestamp() - make_interval(secs => $1::double precision)';
      await transaction.query(
        `DELETE FROM pinned_text_publication WHERE state = 'staging' AND ${outdated}`,
        [retainSeconds],
      );
      await transaction.query(
        `DELETE FROM pinned_text_publication p
         WHERE p.state = 'ready' AND p.${outdated}
           AND EXISTS (SELECT 1 FROM pinned_text_publication newer
                        WHERE newer.domain = p.domain AND newer.pins = p.pins AND newer.state = 'ready'
                          AND (newer.ready_at > p.ready_at
                               OR (newer.ready_at = p.ready_at AND newer.source_revision > p.source_revision)))`,
        [retainSeconds],
      );
      await transaction.query(
        `DELETE FROM pinned_text_snapshot_member m
         WHERE NOT EXISTS (SELECT 1 FROM pinned_text_publication p WHERE p.source_revision = m.source_revision)`,
      );
      await transaction.query(
        `DELETE FROM pinned_text_payload b
         WHERE NOT EXISTS (SELECT 1 FROM pinned_text_snapshot_member m
                            WHERE m.repository_uid = b.repository_uid AND m.blob_id = b.blob_id
                              AND m.object_format = b.object_format AND m.index_format = b.index_format)`,
      );
    }));
}

/**
 * Searches one sealed publication's text for `needle`, as written: no case sensitivity of its own, no word
 * boundaries, no lexemes. The trigram index narrows candidates and the literal `strpos` of the same fold decides.
 */
async function searchPinnedText(owner: DatabaseOwner, publication: PinnedTextPublication, needle: string, limit: number): Promise<PinnedTextSearch> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  if (needle === '') throw new Error('an empty needle is not a search of the pinned text');
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`a pinned-text page holds at least one match, not ${String(limit)}`);
  return await withSpan('db.pinned-text.search', { 'db.system': 'postgres' }, async () =>
    await owner.transaction('snapshot', async (transaction) => {
      const state = await transaction.query<{ state: string }>(
        'SELECT state FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
        [domain, pins, revision],
      );
      if (state.rows[0]?.state !== 'ready') {
        throw new Error(`the pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is not sealed: its coverage is unavailable, not empty`);
      }
      const counted = await transaction.query<{ candidates: number; total: number }>(
        `SELECT count(*)::int AS candidates, count(*) FILTER (WHERE position > 0)::int AS total FROM (${searchSql()}) c`,
        [revision, needle],
      );
      const page = await transaction.query<{ uid: string; repository_uid: string; commit_id: string; path: string; blob_id: string; position: number }>(
        `SELECT uid, repository_uid, commit_id, path, blob_id, position FROM (${searchSql()}) c
         WHERE position > 0 ORDER BY uid COLLATE "C" LIMIT $3::int`,
        [revision, needle, limit],
      );
      return {
        candidates: counted.rows[0]?.candidates ?? 0,
        total: counted.rows[0]?.total ?? 0,
        matches: page.rows.map(row => ({
          uid: row.uid, repository: row.repository_uid, commit: row.commit_id,
          path: row.path, blob: row.blob_id, position: row.position,
        })),
      };
    }));
}

/**
 * The cache's one storage port (ADR 0042, "Store and match": the projection is "owned by a single storage adapter
 * under `src/adapters/`"). Store preparation — the boundary every role passes before serving a page — sweeps what
 * expired; step 2 (ALX-3285) plans, writes and reads the payloads. The storage behaviour of every operation is held
 * by `test/pinned-text-index.test.ts` against the run's PostgreSQL server.
 */
export const pinnedTextIndex = {
  /** The text bound the schema's check stands: a larger blob is an exclusion, never a truncation. */
  maxContentBytes: PINNED_TEXT_MAX_CONTENT_BYTES,
  /** The blobs of `blobs` this cache does not hold: the caller reads exactly these, so nothing is read twice. */
  missingPayloads: missingPinnedTextPayloads,
  putPayload: putPinnedTextPayload,
  stage: stagePinnedText,
  seal: sealPinnedText,
  sweep: sweepPinnedText,
  search: searchPinnedText,
} as const;
