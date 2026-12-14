import { createHash, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { cliAccessPrefix } from '../operations/credentials.js';
import { withSpan } from '../obs/trace.js';
import { createDatabaseOwner, type DatabaseOwner } from './database-owner.js';

const codeLifetimeMs = 5 * 60 * 1000;
const renewalWindowMs = 29 * 24 * 60 * 60 * 1000;
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
export const browserSessionMaxAge = sessionLifetimeMs / 1000;

function secret(): string {
  return randomBytes(32).toString('base64url');
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface BrowserPrincipal {
  readonly ownerId: string;
  readonly renew: boolean;
}

export function authorizationStoreOf(home: string): string {
  return join(resolve(home), '.madarch', 'authorization');
}

/** Open the authorization database already prepared by the listener. */
export async function openBrowserAuthorization(home: string) {
  const db = await createDatabaseOwner({ store: authorizationStoreOf(home), database: 'authorization', connectOnly: true });
  return browserAuthorization(db);
}

/** Codes and sessions belong to the installation, outside every product store and reset. */
export function browserAuthorization(db: DatabaseOwner, now = Date.now) {
  return {
    close: () => db.close(),
    async issueCode(): Promise<string> {
      const code = secret();
      const time = now();
      await withSpan('auth.issue-code', {}, async () => await db.transaction('write', async tx => {
        await tx.query('DELETE FROM auth_login_codes WHERE expires_at <= $1', [new Date(time)]);
        await tx.query('DELETE FROM auth_browser_sessions WHERE expires_at <= $1', [new Date(time)]);
        await tx.query(`INSERT INTO auth_login_codes (secret_hash, principal_id, expires_at)
          VALUES ($1, (SELECT id FROM auth_principals WHERE local_owner), $2)`, [
          hash(code), new Date(time + codeLifetimeMs),
        ]);
      }));
      return code;
    },
    async exchange(code: string, audience: 'browser' | 'cli' = 'browser'): Promise<string | undefined> {
      const session = audience === 'cli' ? cliAccessPrefix + secret() : secret();
      const time = now();
      return await withSpan('auth.exchange-code', {}, async () => await db.transaction('write', async tx => {
        const spent = await tx.query<{ principal_id: string }>(
          'DELETE FROM auth_login_codes WHERE secret_hash = $1 AND expires_at > $2 RETURNING principal_id',
          [hash(code), new Date(time)],
        );
        const principal = spent.rows[0];
        if (principal === undefined) return undefined;
        const insert = audience === 'cli'
          ? 'INSERT INTO auth_access_tokens (secret_hash, principal_id, expires_at) VALUES ($1, $2, $3)'
          : 'INSERT INTO auth_browser_sessions (secret_hash, principal_id, expires_at) VALUES ($1, $2, $3)';
        await tx.query(insert, [hash(session), principal.principal_id, new Date(time + sessionLifetimeMs)]);
        return session;
      }));
    },
    /** A browser session of the local owner, without a one-time code: the local one-click sign-in. */
    async localSession(): Promise<string> {
      const session = secret();
      const time = now();
      await withSpan('auth.local-session', {}, async () => await db.transaction('write', async tx => {
        await tx.query('DELETE FROM auth_browser_sessions WHERE expires_at <= $1', [new Date(time)]);
        await tx.query(`INSERT INTO auth_browser_sessions (secret_hash, principal_id, expires_at)
          VALUES ($1, (SELECT id FROM auth_principals WHERE local_owner), $2)`, [
          hash(session), new Date(time + sessionLifetimeMs),
        ]);
      }));
      return session;
    },
    async authenticateBearer(token: string): Promise<string | undefined> {
      const held = await withSpan('auth.read-access-token', {}, () => db.run(tx => tx.query<{ principal_id: string }>(
        'SELECT principal_id FROM auth_access_tokens WHERE secret_hash = $1 AND expires_at > $2 AND revoked_at IS NULL',
        [hash(token), new Date(now())],
      )));
      return held.rows[0]?.principal_id;
    },
    async authenticate(session: string): Promise<BrowserPrincipal | undefined> {
      const time = now();
      const fingerprint = hash(session);
      const held = await withSpan('auth.read-session', {}, () => db.run(tx => tx.query<{ principal_id: string; expires_at: Date }>(
        'SELECT principal_id, expires_at FROM auth_browser_sessions WHERE secret_hash = $1 AND expires_at > $2',
        [fingerprint, new Date(time)],
      )));
      const row = held.rows[0];
      if (row === undefined) return undefined;
      return { ownerId: row.principal_id, renew: row.expires_at.getTime() - time <= renewalWindowMs };
    },
    async renew(session: string): Promise<void> {
      const time = now();
      await withSpan('auth.renew-session', {}, () => db.run(tx => tx.query(
        'UPDATE auth_browser_sessions SET expires_at = $3 WHERE secret_hash = $1 AND expires_at > $2 AND expires_at < $3',
        [hash(session), new Date(time), new Date(time + sessionLifetimeMs)],
      )));
    },
  };
}

export type BrowserAuthorization = ReturnType<typeof browserAuthorization>;
