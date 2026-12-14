import { withSpan } from '../obs/trace.js';
import { createHash, randomBytes } from 'node:crypto';
import { accessRights, type AccessRights, type DelegatedPrincipal } from '../delegated-access.js';
import { delegatedTokenPrefix } from '../operations/credentials.js';
import type { DatabaseOwner, OuterTransaction } from './database-owner.js';
import { pairingAccess } from './pairing.js';

const projection = 'id, client_name, rights, delegated_by, created_at, expires_at, revoked_at, last_used_at';

interface AccessRow {
  id: string;
  client_name: string;
  rights: unknown;
  delegated_by: string | null;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  last_used_at: Date | null;
}

function metadata(row: AccessRow) {
  return {
    id: row.id, name: row.client_name, rights: accessRights.parse(row.rights), delegatedBy: row.delegated_by,
    createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(),
    revokedAt: row.revoked_at?.toISOString() ?? null, lastUsedAt: row.last_used_at?.toISOString() ?? null,
  };
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function issueDelegatedAccess(tx: OuterTransaction, owner: string, name: string, rights: AccessRights, time: Date, expires: Date) {
  if (expires <= time) return undefined;
  const token = delegatedTokenPrefix + randomBytes(32).toString('base64url');
  const result = await withSpan('auth.delegation.insert', {}, () => tx.query<AccessRow>(`
    INSERT INTO auth_delegated_tokens (client_name, secret_hash, rights, delegated_by, created_at, expires_at)
    SELECT $1, $2, $3::jsonb, id, $5, $6 FROM auth_principals WHERE id = $4 AND local_owner AND kind = 'person'
    RETURNING ${projection}`, [name, hash(token), JSON.stringify(rights), owner, time, expires]));
  const row = result.rows[0];
  return row === undefined ? undefined : { token, access: metadata(row) };
}

export function delegatedAccess(db: DatabaseOwner, now: () => number) {
  return {
    now,
    pairing: pairingAccess(db, now, hash, issueDelegatedAccess),
    async create(owner: string, name: string, rights: AccessRights, expiresAt: string) {
      return withSpan('auth.delegation.create', {}, () => db.run(tx =>
        issueDelegatedAccess(tx, owner, name, rights, new Date(now()), new Date(expiresAt))));
    },
    async list(owner: string) {
      const result = await withSpan('auth.delegation.list', {}, () => db.run(tx => tx.query<AccessRow>(`
        SELECT ${projection} FROM auth_delegated_tokens WHERE delegated_by = $1 AND EXISTS (SELECT 1 FROM auth_principals WHERE id = $1 AND local_owner) ORDER BY created_at DESC, id`, [owner])));
      return result.rows.map(metadata);
    },
    async revoke(owner: string, id: string) {
      const result = await withSpan('auth.delegation.revoke', {}, () => db.run(tx => tx.query<AccessRow>(`
        UPDATE auth_delegated_tokens SET revoked_at = COALESCE(revoked_at, $3) WHERE id = $1 AND delegated_by = $2 AND EXISTS (SELECT 1 FROM auth_principals WHERE id = $2 AND local_owner)
        RETURNING ${projection}`, [id, owner, new Date(now())])));
      return result.rows[0] === undefined ? undefined : metadata(result.rows[0]);
    },
    async authenticate(token: string): Promise<DelegatedPrincipal | undefined> {
      // Local ownership is the installation's current rights model. Reading it alongside the grant
      // means an installation that removes the owner's authority immediately stops accepting its grants.
      const time = new Date(now());
      const result = await withSpan('auth.delegation.authenticate', {}, () => db.run(tx => tx.query<{
        id: string; delegated_by: string; client_name: string; rights: unknown;
      }>(`
        UPDATE auth_delegated_tokens AS token SET last_used_at = GREATEST(token.last_used_at, $2)
        FROM auth_principals AS person
        WHERE token.secret_hash = $1 AND token.revoked_at IS NULL AND token.expires_at > $2
          AND person.id = token.delegated_by AND person.kind = 'person' AND person.local_owner
        RETURNING token.id, token.delegated_by, token.client_name, token.rights`, [hash(token), time])));
      const row = result.rows[0];
      if (row === undefined) return undefined;
      const rights = accessRights.safeParse(row.rights);
      if (!rights.success) return undefined;
      return { tokenId: row.id, ownerId: row.delegated_by, clientName: row.client_name, rights: rights.data };
    },
  };
}

export type DelegatedAccess = ReturnType<typeof delegatedAccess>;
