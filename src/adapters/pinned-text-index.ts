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

/**
 * One publication a reader resolves: a context/visibility domain, an exact pin set, and the source revision built.
 *
 * `requestedAt` is the moment a reader's search asked for this revision, kept by the queue job. It is what the
 * publication's own timestamps record, so ordering two publications compares two request moments of the same
 * precision — never a request reading against a later reading of the server's clock, whose microseconds would make a
 * publication sealed *before* a request look newer than it.
 */
export interface PinnedTextPublication {
  readonly domain: string;
  readonly pins: string;
  readonly sourceRevision: string;
  readonly requestedAt?: Date;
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

/** The row the search's single statement answers: the two counts over the revision and the page's matches. */
interface RawPinnedTextMatch {
  readonly uid: string;
  readonly repository_uid: string;
  readonly commit_id: string;
  readonly path: string;
  readonly blob_id: string;
  readonly position: number;
  readonly line_start: number | null;
  readonly line_end: number | null;
  readonly preview: string | null;
}

/** One file the index found: the tuple a preview resolves through exact read, and where the needle starts. */
export interface PinnedTextMatch {
  readonly uid: string;
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  readonly blob: string;
  /** The 1-based position of the folded needle inside the folded content. */
  readonly position: number;
  /** The inclusive line bounds of the match, counted on the same fold (folding preserves newlines). */
  readonly lineStart: number;
  readonly lineEnd: number;
  /** The original text's own line at `lineStart`, clipped: a preview, never evidence. */
  readonly preview: string;
}

export interface PinnedTextSearch {
  readonly matches: readonly PinnedTextMatch[];
  /** The rows that exact verification kept, before the page — the contract's `total`. */
  readonly total: number;
  /**
   * The rows the trigram prefilter kept. PostgreSQL rechecks the index's predicate on the heap, so this set is already
   * the exact answer and `candidates` equals `total`; the port still reports it, because the contract's count is the
   * prefilter's own and a reader reconciles the two.
   */
  readonly candidates: number;
}

/** The Unicode fold both the graph's search and this cache use. */
const fold = (value: string): string => `casefold(${value} COLLATE pg_catalog.pg_unicode_fast)`;

/** The LIKE prefilter's pattern, with `%`, `_` and the escape character itself escaped (ADR 0042, "Store and match"). */
const prefilterPattern = (value: string): string =>
  `'%' || replace(replace(replace(${value}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`;

/**
 * The search: one statement, so the fold, the `LIKE` prefilter and the `strpos` decision run over the revision once.
 *
 * `prefiltered` is the trigram index's answer, rechecked by PostgreSQL on the heap; `ranked` counts that set and numbers
 * its verified matches in the page's own order; the outer aggregate turns them into the counts and the page, and answers
 * one row even when the revision holds no match at all.
 */
function searchSql(restricted: boolean): string {
  // The prefix of a verified match, counted once: `strpos` answers 0 for a candidate the recheck refused, and such a
  // row has no line to name.
  const before = 'left(folded, greatest(position - 1, 0))';
  const needleText = 'substr(folded, position, length((SELECT folded FROM needle)))';
  const newlines = (value: string) => `length(${value}) - length(replace(${value}, chr(10), ''))`;
  const lineOf = `1 + ${newlines(before)}`;
  return `WITH needle AS (SELECT ${fold('$2::text')} AS folded),
    scoped AS (
      SELECT m.uid, m.repository_uid, m.commit_id, m.path, m.blob_id, p.content,
             ${fold('p.content')} AS folded
      FROM pinned_text_snapshot_member m
      JOIN pinned_text_payload p
        ON p.repository_uid = m.repository_uid AND p.blob_id = m.blob_id
       AND p.object_format = m.object_format AND p.index_format = m.index_format
      ${restricted ? `JOIN jsonb_to_recordset($4::jsonb) AS a(uid text, path text, blob_id text, commit_id text)
        ON a.uid = m.uid AND a.path = m.path AND a.blob_id = m.blob_id AND a.commit_id = m.commit_id` : ''}
      WHERE m.source_revision = $1::text
    ), prefiltered AS (
      SELECT scoped.*, strpos(scoped.folded, (SELECT folded FROM needle)) AS position
      FROM scoped
      WHERE scoped.folded LIKE ${prefilterPattern('(SELECT folded FROM needle)')}
    ), located AS (
      SELECT prefiltered.*,
             CASE WHEN position > 0 THEN ${lineOf} END AS line_start,
             CASE WHEN position > 0 THEN ${lineOf} + ${newlines(needleText)} END AS line_end,
             CASE WHEN position > 0 THEN left(split_part(content, chr(10), ${lineOf}), 240) END AS preview
      FROM prefiltered
    ), ranked AS (
      SELECT located.*,
             count(*) OVER () AS candidates,
             count(*) FILTER (WHERE position > 0) OVER () AS total,
             count(*) FILTER (WHERE position > 0)
               OVER (ORDER BY uid COLLATE "C" ROWS UNBOUNDED PRECEDING) AS match_rank
      FROM located
    )
    SELECT count(*)::int AS candidates,
           coalesce(max(total), 0)::int AS total,
           coalesce(jsonb_agg(jsonb_build_object('uid', uid, 'repository_uid', repository_uid, 'commit_id', commit_id,
                                                 'path', path, 'blob_id', blob_id, 'position', position,
                                                 'line_start', line_start, 'line_end', line_end, 'preview', preview)
                              ORDER BY uid COLLATE "C") FILTER (WHERE match_rank <= $3::int), '[]'::jsonb) AS matches
    FROM ranked`;
}

/** One domain's seals exclude each other, whichever process runs them: its readers resolve one publication at a time. */
async function lockDomain(transaction: OuterTransaction, domain: string): Promise<void> {
  await withSpan('db.pinned-text.lockDomain', { 'db.system': 'postgres' }, async () =>
    await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pinned-text-domain:${domain}`]));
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

/** The composite identity of a payload, as one string: the key two inputs of a plan are deduplicated by. */
export function payloadKeyOf(blob: PinnedTextBlobKey): string {
  return [blob.repository, blob.blob, blob.objectFormat, blob.indexFormat].join('\u0000');
}

/**
 * The blobs of `blobs` whose payload this cache does not hold yet: the caller reads exactly these, so an unchanged
 * `(repository, blob, format)` costs no second read on a refresh. Two paths of one snapshot on one blob are one key, so
 * the plan names that blob once.
 */
async function missingPinnedTextPayloads(owner: DatabaseOwner, blobs: readonly PinnedTextBlobKey[]): Promise<readonly PinnedTextBlobKey[]> {
  if (blobs.length === 0) return [];
  const seen = new Set<string>();
  const unique = blobs.filter((blob) => {
    const key = payloadKeyOf(blob);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return await withSpan('db.pinned-text.missingPayloads', { 'db.system': 'postgres', 'pinned-text.blobs': unique.length }, async () => {
    const held = await owner.run(async (transaction) => await transaction.query<{ repository_uid: string; blob_id: string; object_format: string; index_format: string }>(
      `SELECT b.repository_uid, b.blob_id, b.object_format, b.index_format
       FROM pinned_text_payload b
       JOIN jsonb_to_recordset($1::jsonb) AS k(repository_uid text, blob_id text, object_format text, index_format text)
         ON k.repository_uid = b.repository_uid AND k.blob_id = b.blob_id
        AND k.object_format = b.object_format AND k.index_format = b.index_format`,
      [JSON.stringify(unique.map(blob => ({ repository_uid: blob.repository, blob_id: blob.blob, object_format: blob.objectFormat, index_format: blob.indexFormat })))],
    ));
    const known = new Set(held.rows.map(row => [row.repository_uid, row.blob_id, row.object_format, row.index_format].join('\u0000')));
    return unique.filter(blob => !known.has(payloadKeyOf(blob)));
  });
}

/**
 * Records many blobs' texts or terminal exclusions in one statement: a cold build writes its batch once, not once per
 * blob. An existing row stands, because a payload is immutable.
 */
async function putPinnedTextPayloads(owner: DatabaseOwner, entries: readonly { readonly blob: PinnedTextBlobKey; readonly payload: PinnedTextPayload }[]): Promise<void> {
  if (entries.length === 0) return;
  const rows = entries.map(({ blob, payload }) => {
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
      return { ...key, outcome: 'indexed', content: payload.content, reason: null };
    }
    if (payload.reason === '') throw new Error(`the blob ${key.blob} of repository ${key.repository} records an exclusion without a reason`);
    return { ...key, outcome: 'excluded', content: null, reason: payload.reason };
  });
  await withSpan('db.pinned-text.putPayloads', { 'db.system': 'postgres', 'pinned-text.blobs': rows.length }, async () => await owner.run(async (transaction) => await transaction.query(
    `INSERT INTO pinned_text_payload (repository_uid, blob_id, object_format, index_format, outcome, content, reason)
     SELECT r.repository, r.blob, r.object_format, r.index_format, r.outcome, r.content, r.reason
     FROM jsonb_to_recordset($1::jsonb) AS r(repository text, blob text, object_format text, index_format text,
                                            outcome text, content text, reason text)
     ON CONFLICT (repository_uid, blob_id, object_format, index_format) DO NOTHING`,
    [JSON.stringify(rows.map(row => ({ repository: row.repository, blob: row.blob, object_format: row.objectFormat,
      index_format: row.indexFormat, outcome: row.outcome, content: row.content, reason: row.reason })))],
  )));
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

/** Stages one snapshot's members under its publication; a sealed revision refuses them. One statement stages them all. */
async function stagePinnedText(owner: DatabaseOwner, publication: PinnedTextPublication, members: readonly PinnedTextMember[]): Promise<void> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  // Every row is checked before one statement writes them: a snapshot with a nameless file fails whole, not halfway.
  const rows = members.map((member) => {
    const uid = requireText(member.uid, 'file uid');
    const commit = requireText(member.commit, 'commit');
    const path = requireText(member.path, 'path');
    if ('omission' in member) {
      return {
        uid, commit_id: commit, path,
        repository_uid: requireText(member.repository, 'repository identity'),
        blob_id: null, object_format: null, index_format: null,
        omission: requireText(member.omission, 'omission reason'),
      };
    }
    const key = blobKeyOf(member);
    return {
      uid, commit_id: commit, path,
      repository_uid: key.repository, blob_id: key.blob,
      object_format: key.objectFormat, index_format: key.indexFormat,
      omission: null,
    };
  });
  await withSpan('db.pinned-text.stage', { 'db.system': 'postgres', 'pinned-text.members': rows.length }, async () =>
    await owner.transaction('write', async (transaction) => {
      await lockRevision(transaction, revision);
      await transaction.query(
        `INSERT INTO pinned_text_publication (domain, pins, source_revision, state, created_at)
         VALUES ($1, $2, $3, 'staging', coalesce($4::timestamptz, clock_timestamp()))
         ON CONFLICT (domain, pins, source_revision) DO NOTHING`,
        [domain, pins, revision, publication.requestedAt?.toISOString() ?? null],
      );
      const held = await transaction.query<{ state: string }>(
        'SELECT state FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
        [domain, pins, revision],
      );
      if (held.rows[0]?.state !== 'staging') throw new Error(`the source revision ${revision} is sealed: a rebuilt snapshot seals a new revision`);
      const conflicts = await transaction.query<{ uid: string }>(
        `SELECT r.uid FROM jsonb_to_recordset($2::jsonb) AS r(uid text, repository_uid text, commit_id text, path text,
          blob_id text, object_format text, index_format text, omission text)
         JOIN pinned_text_snapshot_member m ON m.source_revision = $1 AND m.uid = r.uid
         WHERE (m.repository_uid, m.commit_id, m.path, m.blob_id, m.object_format, m.index_format, m.omission)
           IS DISTINCT FROM (r.repository_uid, r.commit_id, r.path, r.blob_id, r.object_format, r.index_format, r.omission)
         LIMIT 1`,
        [revision, JSON.stringify(rows)],
      );
      if (conflicts.rows.length > 0) throw new Error(`conflicting pinned text membership for uid ${conflicts.rows[0]!.uid} in revision ${revision}`);
      // One INSERT for the snapshot, as the payload plan above already reads its keys: a rewrite of a 2 000-file snapshot
      // is one statement, not 2 000 round trips under the revision's lock.
      await transaction.query(
        `INSERT INTO pinned_text_snapshot_member
           (source_revision, uid, repository_uid, commit_id, path, blob_id, object_format, index_format, omission)
         SELECT $1::text, r.uid, r.repository_uid, r.commit_id, r.path, r.blob_id, r.object_format, r.index_format, r.omission
         FROM jsonb_to_recordset($2::jsonb) AS r(uid text, repository_uid text, commit_id text, path text,
                                                 blob_id text, object_format text, index_format text, omission text)
         ON CONFLICT (source_revision, uid) DO NOTHING`,
        [revision, JSON.stringify(rows)],
      );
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
        `UPDATE pinned_text_publication SET state = 'ready', ready_at = coalesce($4::timestamptz, clock_timestamp())
         WHERE domain = $1 AND pins = $2 AND source_revision = $3 AND state = 'staging'
         RETURNING source_revision`,
        [domain, pins, revision, publication.requestedAt?.toISOString() ?? null],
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
 * superseded, then the members of the revisions no publication names and the payloads no member references. A payload
 * shared by two repositories or two revisions survives until neither names it.
 *
 * The window is measured from the moment a row became collectable, not from its birthday: a staging row from its
 * `created_at`, a superseded ready row from the `ready_at` of the seal that superseded it, and an orphaned payload from
 * its own `created_at` (a payload is written before the staging that names it, so a sweep must not take it for an
 * orphan while its build is in flight).
 *
 * Supersession is per domain (ADR 0042, "R3 pinned-text index design"): the pin set is part of a publication's identity
 * so a reader resolves exactly its own, but a domain - one context/visibility, one reader population - is served by the
 * newest ready publication in it. The reason is that a pin set changes whenever a pin moves or a repository is unlinked
 * (`repoA@c1` to `repoA@c2`, `pins-a,pins-b` to `pins-a`), the readers then ask under the new set, and a rule that only
 * supersedes an identical pin set would keep the abandoned set's publications, members and payloads (up to 1 MiB each)
 * forever. A publication that a newer seal replaced is rebuildable exactly as the ADR says an older view is, and the
 * read gate of step 2 reports an unresolvable publication as unavailable coverage rather than as stale text.
 */
async function sweepPinnedText(owner: DatabaseOwner, options: { readonly retainSeconds?: number } = {}): Promise<void> {
  const retainSeconds = options.retainSeconds ?? 900;
  if (!Number.isFinite(retainSeconds) || retainSeconds < 0) {
    throw new Error(`pinned text retention must be a finite number of seconds at least zero, not ${String(retainSeconds)}`);
  }
  await withSpan('db.pinned-text.sweep', { 'db.system': 'postgres', 'pinned-text.retainSeconds': retainSeconds }, async () =>
    await owner.transaction('write', async (transaction) => {
      await transaction.query(
        `DELETE FROM pinned_text_publication WHERE state = 'staging'
           AND created_at < clock_timestamp() - make_interval(secs => $1::double precision)`,
        [retainSeconds],
      );
      await transaction.query(
        `DELETE FROM pinned_text_publication p
         WHERE p.state = 'ready'
           AND EXISTS (SELECT 1 FROM pinned_text_publication newer
                        WHERE newer.domain = p.domain AND newer.state = 'ready'
                          AND (newer.ready_at > p.ready_at
                               OR (newer.ready_at = p.ready_at AND newer.source_revision > p.source_revision))
                          AND newer.ready_at <= clock_timestamp() - make_interval(secs => $1::double precision))`,
        [retainSeconds],
      );
      await transaction.query(
        `DELETE FROM pinned_text_snapshot_member m
         WHERE NOT EXISTS (SELECT 1 FROM pinned_text_publication p WHERE p.source_revision = m.source_revision)`,
      );
      await transaction.query(
        `DELETE FROM pinned_text_payload b
         WHERE b.created_at <= clock_timestamp() - make_interval(secs => $1::double precision)
           AND NOT EXISTS (SELECT 1 FROM pinned_text_snapshot_member m
                            WHERE m.repository_uid = b.repository_uid AND m.blob_id = b.blob_id
                              AND m.object_format = b.object_format AND m.index_format = b.index_format)`,
        [retainSeconds],
      );
    }));
}

/**
 * Searches one sealed publication's text for `needle`, as written: no case sensitivity of its own, no word
 * boundaries, no lexemes. The trigram index narrows candidates and the literal `strpos` of the same fold decides.
 */
/** The distinct terminal reasons one revision's members recorded, as a read of the same snapshot sees them. */
async function memberOmissionsIn(transaction: OuterTransaction, revision: string, uids?: readonly string[]): Promise<readonly string[]> {
  return await withSpan('db.pinned-text.memberOmissions', { 'db.system': 'postgres' }, async () => {
    const held = await transaction.query<{ omission: string }>(
      `SELECT DISTINCT omission COLLATE "C" AS omission FROM pinned_text_snapshot_member
      WHERE source_revision = $1::text AND omission IS NOT NULL${uids === undefined ? '' : ' AND uid = ANY($2::text[])'} ORDER BY omission`,
      [requireText(revision, 'source revision'), ...(uids === undefined ? [] : [uids])],
    );
    return held.rows.map(row => row.omission);
  });
}

/**
 * Runs a caller's read-only work in one snapshot of the store: a build rechecks the membership it was asked for before it
 * writes anything, and that check is the caller's own read (the graph's selectors), not a statement of this adapter.
 */
async function snapshotOfWork<T>(owner: DatabaseOwner, work: (transaction: OuterTransaction) => Promise<T>): Promise<T> {
  return await owner.transaction('snapshot', async transaction => await withSpan('db.pinned-text.snapshot', { 'db.system': 'postgres' }, async () => await work(transaction)));
}

/** One file the reader may be served: the exact tuple the publication's member must equal (ADR 0042, read gate). */
export interface PinnedTextAdmissible {
  readonly uid: string;
  readonly path: string;
  readonly blob: string;
  readonly commit: string;
}

/** One publication's state, as a read of the same snapshot sees it. */
export type PinnedTextState = 'absent' | 'staging' | 'ready';

async function stateOfIn(transaction: OuterTransaction, publication: PinnedTextPublication): Promise<PinnedTextState> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  const state = await withSpan('db.pinned-text.state', { 'db.system': 'postgres' }, async () => {
    const held = await transaction.query<{ state: string }>(
      'SELECT state FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
      [domain, pins, revision],
    );
    return held.rows[0]?.state;
  });
  return state === 'ready' ? 'ready' : state === 'staging' ? 'staging' : 'absent';
}

/**
 * Searches one sealed publication in the caller's own transaction, so the graph's read snapshot and the index are read
 * as one view: a publication sealed after that snapshot began is not seen, and a cursor can never resolve rows the
 * snapshot does not hold.
 */
async function searchPinnedTextIn(
  transaction: OuterTransaction, publication: PinnedTextPublication, needle: string, limit: number,
  admissible?: readonly PinnedTextAdmissible[],
): Promise<PinnedTextSearch> {
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  if (needle === '') throw new Error('an empty needle is not a search of the pinned text');
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`a pinned-text page holds at least one match, not ${String(limit)}`);
  if (await stateOfIn(transaction, publication) !== 'ready') {
    throw new Error(`the pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is not sealed: its coverage is unavailable, not empty`);
  }
  const restricted = admissible !== undefined;
  const found = await withSpan('db.pinned-text.match', { 'db.system': 'postgres', 'pinned-text.admissible': admissible?.length ?? -1 }, async () =>
    await transaction.query<{ candidates: number; total: number; matches: readonly RawPinnedTextMatch[] }>(
      searchSql(restricted),
      restricted
        ? [revision, needle, limit, JSON.stringify(admissible!.map(entry => ({ uid: entry.uid, path: entry.path, blob_id: entry.blob, commit_id: entry.commit })))]
        : [revision, needle, limit],
    ));
  const row = found.rows[0];
  return {
    candidates: row?.candidates ?? 0,
    total: row?.total ?? 0,
    matches: (row?.matches ?? []).map(match => ({
      uid: match.uid, repository: match.repository_uid, commit: match.commit_id,
      path: match.path, blob: match.blob_id, position: match.position,
      lineStart: match.line_start ?? 1, lineEnd: match.line_end ?? 1, preview: match.preview ?? '',
    })),
  };
}

async function searchPinnedText(owner: DatabaseOwner, publication: PinnedTextPublication, needle: string, limit: number): Promise<PinnedTextSearch> {
  return await withSpan('db.pinned-text.search', { 'db.system': 'postgres' }, async () =>
    await owner.transaction('snapshot', async transaction => await searchPinnedTextIn(transaction, publication, needle, limit)));
}

/**
 * The outcome the cache holds for each of `blobs`, by payload key: `'indexed'` for a payload whose text is stored, or the
 * terminal reason an earlier build excluded it. A build stages from this rather than only from what it read in this pass,
 * so a payload shared with an earlier revision is staged without a second read.
 */
async function payloadOutcomes(owner: DatabaseOwner, blobs: readonly PinnedTextBlobKey[]): Promise<ReadonlyMap<string, 'indexed' | string>> {
  if (blobs.length === 0) return new Map();
  const unique = [...new Map(blobs.map(blob => [payloadKeyOf(blob), blob])).values()];
  const held = await withSpan('db.pinned-text.payloadOutcomes', { 'db.system': 'postgres', 'pinned-text.blobs': unique.length }, async () => await owner.run(async (transaction) => await transaction.query<{ repository_uid: string; blob_id: string; object_format: string; index_format: string; outcome: string; reason: string | null }>(
    `SELECT b.repository_uid, b.blob_id, b.object_format, b.index_format, b.outcome, b.reason
     FROM pinned_text_payload b
     JOIN jsonb_to_recordset($1::jsonb) AS k(repository_uid text, blob_id text, object_format text, index_format text)
       ON k.repository_uid = b.repository_uid AND k.blob_id = b.blob_id
      AND k.object_format = b.object_format AND k.index_format = b.index_format`,
    [JSON.stringify(unique.map(blob => ({ repository_uid: blob.repository, blob_id: blob.blob, object_format: blob.objectFormat, index_format: blob.indexFormat })))],
  )));
  return new Map(held.rows.map(row => [
    [row.repository_uid, row.blob_id, row.object_format, row.index_format].join('\u0000'),
    row.outcome === 'indexed' ? 'indexed' as const : row.reason ?? 'PINNED_TEXT_SOURCE_UNAVAILABLE',
  ]));
}

/**
 * Seals a staged publication unless a newer ready publication in the same domain already serves that reader
 * population: a job that a later revision overtook while it read must not replace what a reader can already resolve
 * (ADR 0042, "Build and publish": a stale job cannot replace a newer ready publication). The superseded staging row and
 * its members are dropped, because nothing will seal them.
 */
async function sealUnlessSuperseded(owner: DatabaseOwner, publication: PinnedTextPublication, requestedAt: Date): Promise<'sealed' | 'superseded'> {
  if (!Number.isFinite(requestedAt.getTime())) throw new Error(`a seal must name the moment its revision was requested, not ${String(requestedAt)}`);
  const domain = requireText(publication.domain, 'domain');
  const pins = requireText(publication.pins, 'pin set');
  const revision = requireText(publication.sourceRevision, 'source revision');
  return await withSpan('db.pinned-text.sealFenced', { 'db.system': 'postgres' }, async () =>
    await owner.transaction('write', async (transaction) => {
      // The domain, not only the revision, is serialized: two builds of one reader population must not decide in
      // parallel which of their revisions a reader can resolve (ADR 0042, "Build and publish").
      await lockDomain(transaction, domain);
      await lockRevision(transaction, revision);
      const held = await transaction.query<{ state: string; created_at: string }>(
        'SELECT state, created_at::text AS created_at FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3',
        [domain, pins, revision],
      );
      const row = held.rows[0];
      if (row === undefined) throw new Error(`no pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is staged`);
      if (row.state === 'ready') return 'sealed' as const;
      // A publication requested after this revision may serve a newer scope: this job cannot prove it is the newer one,
      // so it drops its staging rather than sealing a revision a reader may never ask for. Both moments are request
      // readings of the same precision, so a publication asked for at the same instant is not "newer" than this one.
      const newer = await transaction.query(
        `SELECT 1 FROM pinned_text_publication p
          WHERE p.domain = $1 AND p.state = 'ready' AND p.source_revision <> $2 AND p.ready_at > $3::timestamptz`,
        [domain, revision, requestedAt.toISOString()],
      );
      if (newer.rows.length > 0) {
        await transaction.query('DELETE FROM pinned_text_publication WHERE domain = $1 AND pins = $2 AND source_revision = $3', [domain, pins, revision]);
        return 'superseded' as const;
      }
      const sealed = await transaction.query(
        `UPDATE pinned_text_publication SET state = 'ready', ready_at = coalesce($4::timestamptz, clock_timestamp())
         WHERE domain = $1 AND pins = $2 AND source_revision = $3 AND state = 'staging'
         RETURNING source_revision`,
        [domain, pins, revision, publication.requestedAt?.toISOString() ?? null],
      );
      if (sealed.rows.length === 0) throw new Error(`the pinned text publication of domain ${domain} / pins ${pins} / revision ${revision} is already sealed`);
      return 'sealed' as const;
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
  /** The outcome this cache already holds for these blobs, by payload key: its text or its terminal reason. */
  payloadOutcomes,
  /** A caller's read in one snapshot of the store. */
  snapshot: snapshotOfWork,
  putPayload: putPinnedTextPayload,
  /** Many payloads in one statement: a build writes its read batch once. */
  putPayloads: putPinnedTextPayloads,
  stage: stagePinnedText,
  seal: sealPinnedText,
  /** Seals a staged revision unless a newer ready publication already serves its domain. */
  sealUnlessSuperseded,
  sweep: sweepPinnedText,
  search: searchPinnedText,
  /** The same search in the caller's snapshot, so a graph read and the index it resolves are one view. */
  searchIn: searchPinnedTextIn,
  stateIn: stateOfIn,
  /** The terminal reasons a revision's members recorded (binary, over the bound, policy, unreadable). */
  memberOmissionsIn,
} as const;
