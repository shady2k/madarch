/**
 * The pinned-text cache's relations (ADR 0042, "R3 pinned-text index design").
 *
 * The owner authorised this cache on 2026-12-08 19:48 MSK (ALX-3262): one rebuildable projection of the text Git
 * holds for the graph's pins, so a fill can search pinned source without a Git walk. Nothing here is a graph fact
 * or the source of an authorization decision — the projection is dropped and rebuilt without touching facts, pins,
 * grants or the original bytes.
 *
 * The architecture check's "one table — one source" rule names this module and these three relations as the owner's
 * exception (`AUTHORISED_TABLE_SOURCES` in `scripts/check/architecture/gates.ts`), not as debt in
 * `.architecture/violations.json`: a fourth table made here fails the check like any other.
 *
 * Three logical relations (ADR 0042, "Store and match"):
 * 1. `pinned_text_payload` — the immutable payload or outcome of one blob, keyed by repository identity, blob object
 *    format and id, and index format. A changed text is a new row; an unreadable, binary or oversized blob is a row
 *    of its own that carries its terminal reason instead of text.
 * 2. `pinned_text_snapshot_member` — one snapshot's membership, keyed by source revision and canonical file UID,
 *    carrying the verified repository/commit/path and either a payload reference or a terminal omission reason. A
 *    sealed (ready) revision cannot gain members: a rebuilt snapshot is a new source revision.
 * 3. `pinned_text_publication` — the header a reader resolves, keyed by context/visibility domain, exact pin set and
 *    source revision, staged while its members arrive and ready once it is sealed. A ready header is immutable.
 *
 * The folded expression `casefold(content COLLATE pg_catalog.pg_unicode_fast)` is the same Unicode fold the graph's
 * own search applies (`src/graph/graphql-read.ts`): the GIN trigram index over it is the candidate prefilter, and the
 * adapter verifies candidates with the literal `strpos` of the same fold (ADR 0042: no `tsvector` for code search).
 */
import { withSpan } from '../../obs/trace.js';
import type { DatabaseOwner } from '../database-owner.js';
import { createSchemaOnce } from '../schema-stamp.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pinned_text_payload (
    repository_uid text NOT NULL,
    blob_id text NOT NULL,
    object_format text NOT NULL,
    index_format text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('indexed', 'excluded')),
    content text,
    reason text,
    -- When the payload was put down: an orphan is dropped only once it is older than the retention window, so a sweep
    -- that runs between a payload write and the staging that names it does not delete a build in flight.
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (repository_uid, blob_id, object_format, index_format),
    CONSTRAINT pinned_text_payload_outcome_content CHECK ((outcome = 'indexed') = (content IS NOT NULL)),
    -- The bound the adapter names as PINNED_TEXT_MAX_CONTENT_BYTES: 1 MiB, written out so this statement stays one SQL text.
    CONSTRAINT pinned_text_payload_content_bounded CHECK (content IS NULL OR octet_length(content) <= 1048576),
    CONSTRAINT pinned_text_payload_exclusion_reason CHECK ((outcome = 'excluded') = (reason IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS pinned_text_payload_folded ON pinned_text_payload
    USING gin (casefold(content COLLATE pg_catalog.pg_unicode_fast) gin_trgm_ops)`,
  `CREATE OR REPLACE FUNCTION pinned_text_payload_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    RAISE EXCEPTION 'pinned text payload % of repository % is immutable (blob % in index format %): a changed text is a new payload',
      OLD.outcome, OLD.repository_uid, OLD.blob_id, OLD.index_format;
  END $$`,
  `DROP TRIGGER IF EXISTS pinned_text_payload_immutable ON pinned_text_payload`,
  `CREATE TRIGGER pinned_text_payload_immutable BEFORE UPDATE ON pinned_text_payload
    FOR EACH ROW EXECUTE FUNCTION pinned_text_payload_immutable()`,
  `CREATE TABLE IF NOT EXISTS pinned_text_snapshot_member (
    source_revision text NOT NULL,
    uid text NOT NULL,
    repository_uid text NOT NULL,
    commit_id text NOT NULL,
    path text NOT NULL,
    blob_id text,
    object_format text,
    index_format text,
    omission text,
    PRIMARY KEY (source_revision, uid),
    FOREIGN KEY (repository_uid, blob_id, object_format, index_format)
      REFERENCES pinned_text_payload (repository_uid, blob_id, object_format, index_format) ON DELETE RESTRICT,
    CONSTRAINT pinned_text_member_in_one_form CHECK ((omission IS NULL) = (blob_id IS NOT NULL)),
    -- All three parts of the payload key or none: a partial NULL is a row no FK with MATCH SIMPLE checks, so the key
    -- is one form or the other and never "blob without a format".
    CONSTRAINT pinned_text_member_payload_key CHECK ((blob_id IS NULL AND object_format IS NULL AND index_format IS NULL)
      OR (blob_id IS NOT NULL AND object_format IS NOT NULL AND index_format IS NOT NULL)),
    CONSTRAINT pinned_text_member_omission_known CHECK (omission IS NULL OR omission <> '')
  )`,
  // The sweep's `NOT EXISTS` on a payload, the foreign key's own check and a payload deletion all look a member up by
  // its payload key: without this index each of them scans the membership. The rows that name a payload are the only
  // ones the key has, hence the partial predicate.
  `CREATE INDEX IF NOT EXISTS pinned_text_member_payload
    ON pinned_text_snapshot_member (repository_uid, blob_id, object_format, index_format) WHERE blob_id IS NOT NULL`,
  `CREATE OR REPLACE FUNCTION pinned_text_member_unsealed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    -- A sealed revision is immutable from both sides: a row that leaves it (OLD) is as much an extension of what it
    -- was as a row that joins it (NEW). The sweep deletes the publication before its members, so GC still passes.
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      IF EXISTS (SELECT 1 FROM pinned_text_publication p
                  WHERE p.source_revision = OLD.source_revision AND p.state = 'ready') THEN
        RAISE EXCEPTION 'the source revision % is sealed: a rebuilt snapshot seals a new revision', OLD.source_revision;
      END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      IF EXISTS (SELECT 1 FROM pinned_text_publication p
                  WHERE p.source_revision = NEW.source_revision AND p.state = 'ready') THEN
        RAISE EXCEPTION 'the source revision % is sealed: a rebuilt snapshot seals a new revision', NEW.source_revision;
      END IF;
    END IF;
    RETURN COALESCE(NEW, OLD);
  END $$`,
  `DROP TRIGGER IF EXISTS pinned_text_member_unsealed ON pinned_text_snapshot_member`,
  `CREATE TRIGGER pinned_text_member_unsealed BEFORE INSERT OR UPDATE OR DELETE ON pinned_text_snapshot_member
    FOR EACH ROW EXECUTE FUNCTION pinned_text_member_unsealed()`,
  `CREATE TABLE IF NOT EXISTS pinned_text_publication (
    domain text NOT NULL,
    pins text NOT NULL,
    source_revision text NOT NULL,
    state text NOT NULL CHECK (state IN ('staging', 'ready')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ready_at timestamptz,
    PRIMARY KEY (domain, pins, source_revision),
    CONSTRAINT pinned_text_publication_state CHECK ((state = 'ready') = (ready_at IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS pinned_text_publication_revision
    ON pinned_text_publication (source_revision, state)`,
  `CREATE OR REPLACE FUNCTION pinned_text_publication_ready_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF OLD.state = 'ready' THEN
      RAISE EXCEPTION 'the ready pinned text publication of domain % / pins % / revision % is immutable',
        OLD.domain, OLD.pins, OLD.source_revision;
    END IF;
    RETURN NEW;
  END $$`,
  `DROP TRIGGER IF EXISTS pinned_text_publication_ready_immutable ON pinned_text_publication`,
  `CREATE TRIGGER pinned_text_publication_ready_immutable BEFORE UPDATE ON pinned_text_publication
    FOR EACH ROW EXECUTE FUNCTION pinned_text_publication_ready_immutable()`,
] as const;

export const pinnedTextIndexSchema = {
  name: 'pinned-text',
  /** Called only from the central store preparation boundary (`prepare-store.ts`). */
  async prepare(owner: DatabaseOwner): Promise<void> {
    await createSchemaOnce(owner, {
      name: 'pinned-text',
      parts: SCHEMA,
      tables: ['pinned_text_payload', 'pinned_text_snapshot_member', 'pinned_text_publication'],
      create: async (transaction) => await withSpan('schema.prepare', {
        'db.system': 'postgres', 'schema.statements': SCHEMA.length,
        'db.sql.bytes': SCHEMA.reduce((bytes, sql) => bytes + Buffer.byteLength(sql), 0),
        'schema.name': 'pinned-text',
      }, async () => {
        for (const statement of SCHEMA) await transaction.query(statement);
      }),
    });
  },
};
