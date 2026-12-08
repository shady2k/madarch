import type { DatabaseOwner } from './database-owner.js';

export interface PinnedTextRevision {
  readonly domain: string;
  readonly pins: string;
  readonly revision: string;
}

export interface PinnedTextMember {
  readonly uid: string;
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  readonly blob: string;
  readonly content: string;
}

/** Installs the rebuildable projection, never graph facts. */
export async function preparePinnedTextIndex(owner: DatabaseOwner): Promise<void> {
  await owner.transaction('write', async tx => {
    await tx.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await tx.query(`CREATE TABLE IF NOT EXISTS pinned_text_blob (
      repository text NOT NULL, blob text NOT NULL, content text NOT NULL,
      PRIMARY KEY (repository, blob))`);
    await tx.query(`CREATE INDEX IF NOT EXISTS pinned_text_blob_trgm ON pinned_text_blob USING gin
      (casefold(content COLLATE pg_catalog.pg_unicode_fast) gin_trgm_ops)`);
    await tx.query(`CREATE TABLE IF NOT EXISTS pinned_text_publication (
      domain text NOT NULL, pins text NOT NULL, revision text NOT NULL,
      ready boolean NOT NULL DEFAULT false, PRIMARY KEY (domain, pins, revision))`);
    await tx.query(`CREATE TABLE IF NOT EXISTS pinned_text_member (
      domain text NOT NULL, pins text NOT NULL, revision text NOT NULL, uid text NOT NULL,
      repository text NOT NULL, commit_id text NOT NULL, path text NOT NULL, blob text NOT NULL,
      PRIMARY KEY (domain, pins, revision, uid),
      FOREIGN KEY (domain, pins, revision) REFERENCES pinned_text_publication ON DELETE CASCADE,
      FOREIGN KEY (repository, blob) REFERENCES pinned_text_blob)`);
  });
}

/** Stages only an unpublished revision; a ready publication cannot be extended. */
export async function stagePinnedText(owner: DatabaseOwner, revision: PinnedTextRevision, members: readonly PinnedTextMember[]): Promise<void> {
  await owner.transaction('write', async tx => {
    await tx.query('INSERT INTO pinned_text_publication(domain,pins,revision) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [revision.domain, revision.pins, revision.revision]);
    const state = await tx.query<{ready: boolean}>('SELECT ready FROM pinned_text_publication WHERE domain=$1 AND pins=$2 AND revision=$3 FOR UPDATE', [revision.domain, revision.pins, revision.revision]);
    if (state.rows[0]?.ready !== false) throw new Error('Cannot change a sealed pinned text publication');
    for (const member of members) {
      await tx.query('INSERT INTO pinned_text_blob(repository,blob,content) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [member.repository, member.blob, member.content]);
      await tx.query(`INSERT INTO pinned_text_member(domain,pins,revision,uid,repository,commit_id,path,blob)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, [revision.domain, revision.pins, revision.revision, member.uid, member.repository, member.commit, member.path, member.blob]);
    }
  });
}

export async function sealPinnedText(owner: DatabaseOwner, revision: PinnedTextRevision): Promise<void> {
  await owner.run(tx => tx.query('UPDATE pinned_text_publication SET ready=true WHERE domain=$1 AND pins=$2 AND revision=$3', [revision.domain, revision.pins, revision.revision]));
}

/** Remove publications not named by the caller and payloads no remaining member references. */
export async function sweepPinnedText(owner: DatabaseOwner, keep: readonly PinnedTextRevision[]): Promise<void> {
  await owner.transaction('write', async tx => {
    await tx.query(`DELETE FROM pinned_text_publication p WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS k(domain text,pins text,revision text)
      WHERE (k.domain,k.pins,k.revision)=(p.domain,p.pins,p.revision))`, [JSON.stringify(keep)]);
    await tx.query(`DELETE FROM pinned_text_blob b WHERE NOT EXISTS (
      SELECT 1 FROM pinned_text_member m WHERE m.repository=b.repository AND m.blob=b.blob)`);
  });
}
