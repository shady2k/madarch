import { randomBytes } from 'node:crypto';
import { withSpan } from '../obs/trace.js';
import { accessRights, type AccessRights } from '../delegated-access.js';
import { pairingWaitPrefix } from '../operations/credentials.js';
import { pairingRequestLifetimeMs, type PairingProposal, type PairingStart } from '../pairing.js';
import type { DatabaseOwner, OuterTransaction } from './database-owner.js';

const sourceWindowMs = 10 * 60_000;
const retention = 24 * 60 * 60_000;
const undecided = 'approved_at IS NULL AND rejected_at IS NULL AND retrieved_at IS NULL';

interface PendingRow {
  id: string;
  proposed_name: string;
  proposed_rights: PairingProposal | null;
  created_at: Date;
  expires_at: Date;
}

interface ClaimRow {
  id: string;
  expires_at: Date;
  rejected_at: Date | null;
  retrieved_at: Date | null;
  approved_by: string | null;
  client_name: string;
  rights: unknown;
  token_expires_at: Date | null;
}

export function pairingAccess<Issued extends object>(
  db: DatabaseOwner, now: () => number, hash: (value: string) => string,
  issue: (tx: OuterTransaction, owner: string, name: string, rights: AccessRights, time: Date, expiry: Date) => Promise<Issued | undefined>,
) {
  return {
    async start(source: string, { name, ...proposal }: PairingStart) {
      const sourceHash = hash(source);
      return withSpan('auth.pairing.start', {}, () => db.transaction('write', async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtext('madarch:pairing'))");
        const current = now();
        const time = new Date(current);
        if (proposal.expiresAt !== undefined && Date.parse(proposal.expiresAt) <= current) return 'invalid-expiry';
        await tx.query('DELETE FROM auth_pairing_requests WHERE expires_at < $1', [new Date(current - retention)]);
        const { rows: [counts] } = await tx.query<{ pending: number; recent: number }>(`
          SELECT count(*) FILTER (WHERE ${undecided} AND expires_at > $1) AS pending,
                 count(*) FILTER (WHERE source_hash = $2 AND created_at > $3) AS recent
          FROM auth_pairing_requests`, [time, sourceHash, new Date(current - sourceWindowMs)]);
        if (counts!.pending >= 100 || counts!.recent >= 5) return 'limited';
        const waitToken = pairingWaitPrefix + randomBytes(32).toString('base64url');
        const expiresAt = new Date(current + pairingRequestLifetimeMs);
        const suggested = Object.keys(proposal).length === 0 ? null : {
          product: proposal.product ?? null, actions: proposal.actions ?? null,
          kinds: proposal.kinds ?? null, expiresAt: proposal.expiresAt ?? null,
        };
        const { rows: [row] } = await tx.query<{ id: string }>(`
          INSERT INTO auth_pairing_requests (secret_hash, proposed_name, proposed_rights, source_hash, created_at, expires_at)
          VALUES ($1, $2, $3::jsonb, $4, $5, $6) RETURNING id`,
        [hash(waitToken), name, suggested === null ? null : JSON.stringify(suggested), sourceHash, time, expiresAt]);
        return { requestId: row!.id, waitToken, expiresAt: expiresAt.toISOString() };
      }));
    },

    async list() {
      const { rows } = await withSpan('auth.pairing.list', {}, () => db.run(tx => tx.query<PendingRow>(`
        SELECT id, proposed_name, proposed_rights, created_at, expires_at FROM auth_pairing_requests
        WHERE ${undecided} AND expires_at > $1 ORDER BY created_at, id`, [new Date(now())])));
      return rows.map(row => ({
        id: row.id, proposedName: row.proposed_name, proposal: row.proposed_rights,
        createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(),
      }));
    },

    async approve(id: string, owner: string, name: string, rights: AccessRights, expiry: string) {
      const time = new Date(now());
      const expires = new Date(expiry);
      if (expires <= time) return 'invalid-expiry';
      const { rows: [row] } = await withSpan('auth.pairing.approve', {}, () => db.run(tx => tx.query<{ id: string; approved_at: Date }>(`
        UPDATE auth_pairing_requests SET approved_at = $2, approved_by = $3, client_name = $4,
          rights = $5::jsonb, token_expires_at = $6
        WHERE id = $1 AND ${undecided} AND expires_at > $2 RETURNING id, approved_at`,
      [id, time, owner, name, JSON.stringify(rights), expires])));
      if (row !== undefined) return { id: row.id, name, rights, approvedAt: row.approved_at.toISOString() };
    },

    async reject(id: string) {
      const { rows: [row] } = await withSpan('auth.pairing.reject', {}, () => db.run(tx => tx.query<{ id: string; rejected_at: Date }>(`
        UPDATE auth_pairing_requests SET rejected_at = $2
        WHERE id = $1 AND ${undecided} AND expires_at > $2 RETURNING id, rejected_at`, [id, new Date(now())])));
      if (row !== undefined) return { id: row.id, rejectedAt: row.rejected_at.toISOString() };
    },

    async claim(waitToken: string) {
      const secretHash = hash(waitToken);
      for (let retries = 0; ; retries += 1) {
        try {
          return await withSpan('auth.pairing.claim', {}, () => db.transaction('write', async tx => {
            const { rows: [row] } = await tx.query<ClaimRow>(`
              SELECT id, expires_at, rejected_at, retrieved_at, approved_by, client_name, rights, token_expires_at
              FROM auth_pairing_requests WHERE secret_hash = $1 FOR UPDATE`, [secretHash]);
            const time = new Date(now());
            if (row === undefined || row.retrieved_at !== null) return 'invalid';
            if (row.rejected_at !== null) return 'rejected';
            if (row.expires_at <= time || (row.token_expires_at !== null && row.token_expires_at <= time)) return 'expired';
            if (row.approved_by === null || row.token_expires_at === null) return { status: 'pending' as const, expiresAt: row.expires_at.toISOString() };
            const issued = await issue(tx, row.approved_by, row.client_name, accessRights.parse(row.rights), time, row.token_expires_at);
            if (issued === undefined) return 'rejected';
            await tx.query('UPDATE auth_pairing_requests SET retrieved_at = $2 WHERE id = $1', [row.id, time]);
            return { ...issued, status: 'approved' as const };
          }, { serializable: true }));
        } catch (error) {
          if (retries >= 2 || !(error instanceof Error && 'code' in error && error.code === '40001')) throw error;
        }
      }
    },
  };
}
