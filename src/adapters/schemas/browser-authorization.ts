import { withSpan } from '../../obs/trace.js';
import type { OuterTransaction } from '../../history-types.js';
import { createDatabaseOwner } from '../database-owner.js';
import { authorizationStoreOf } from '../browser-authorization.js';

const browserAuthorizationMigration = [`
CREATE TABLE IF NOT EXISTS auth_principals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('person', 'service_account')),
  local_owner boolean NOT NULL DEFAULT false CHECK (NOT local_owner OR kind = 'person'),
  issuer text,
  subject text
)`, `
CREATE UNIQUE INDEX IF NOT EXISTS auth_principals_local_owner
ON auth_principals (local_owner) WHERE local_owner
`, `
CREATE UNIQUE INDEX IF NOT EXISTS auth_principals_oidc
ON auth_principals (issuer, subject) WHERE issuer IS NOT NULL AND subject IS NOT NULL
`, `
CREATE TABLE IF NOT EXISTS auth_login_codes (
  secret_hash text PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES auth_principals(id),
  expires_at timestamptz NOT NULL
)`, `
CREATE TABLE IF NOT EXISTS auth_browser_sessions (
  secret_hash text PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES auth_principals(id),
  expires_at timestamptz NOT NULL
)`, `
CREATE TABLE IF NOT EXISTS auth_access_tokens (
  secret_hash text PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES auth_principals(id),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
)`] as const;

const delegatedAccessMigration = `
CREATE TABLE IF NOT EXISTS auth_delegated_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_name text NOT NULL,
  secret_hash text NOT NULL UNIQUE,
  rights jsonb NOT NULL,
  delegated_by uuid REFERENCES auth_principals(id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz,
  last_used_at timestamptz
)`;

const pairingMigration = [
  `CREATE TABLE IF NOT EXISTS auth_pairing_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    secret_hash text NOT NULL UNIQUE,
    proposed_name text NOT NULL,
    proposed_rights jsonb,
    source_hash text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    approved_at timestamptz,
    approved_by uuid REFERENCES auth_principals(id),
    client_name text,
    rights jsonb,
    token_expires_at timestamptz,
    rejected_at timestamptz,
    retrieved_at timestamptz,
    CHECK (approved_at IS NULL OR (client_name IS NOT NULL AND rights IS NOT NULL AND token_expires_at IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS auth_pairing_requests_source_created
    ON auth_pairing_requests (source_hash, created_at)`,
];

const authorizationRelations = [
  'auth_access_tokens', 'auth_access_tokens_pkey', 'auth_browser_sessions', 'auth_browser_sessions_pkey',
  'auth_delegated_tokens', 'auth_delegated_tokens_pkey', 'auth_delegated_tokens_secret_hash_key',
  'auth_login_codes', 'auth_login_codes_pkey',
  'auth_pairing_requests', 'auth_pairing_requests_pkey', 'auth_pairing_requests_secret_hash_key', 'auth_pairing_requests_source_created',
  'auth_principals', 'auth_principals_local_owner', 'auth_principals_oidc', 'auth_principals_pkey',
];

async function upgradeUnboundAuthorization(tx: OuterTransaction): Promise<void> {
  await withSpan('auth.migrate-unbound', {}, async () => {
    const legacy = await tx.query(`
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = 'public.auth_browser_sessions'::regclass AND attname = 'owner_id' AND NOT attisdropped
    `);
    if (legacy.rows.length === 0) return;
    // The pre-release schema let tests supply their own owner UUID. Those credentials cannot establish an installation identity.
    await tx.query('DELETE FROM auth_login_codes');
    await tx.query('DELETE FROM auth_browser_sessions');
    await tx.query('ALTER TABLE auth_login_codes ADD COLUMN principal_id uuid NOT NULL REFERENCES auth_principals(id)');
    await tx.query('ALTER TABLE auth_browser_sessions RENAME COLUMN owner_id TO principal_id');
    await tx.query(`ALTER TABLE auth_browser_sessions
      DROP COLUMN oidc_issuer, DROP COLUMN oidc_subject,
      ADD FOREIGN KEY (principal_id) REFERENCES auth_principals(id)`);
  });
}

export async function prepareBrowserAuthorization(home: string) {
  const owner = await createDatabaseOwner({ store: authorizationStoreOf(home), database: 'authorization' });
  try {
    await withSpan('auth.prepare', { 'db.system': 'postgres' }, async () => await owner.transaction('write', async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('madarch:browser-authorization'))");
      for (const statement of browserAuthorizationMigration) await tx.query(statement);
      await tx.query(`ALTER TABLE auth_principals ADD COLUMN IF NOT EXISTS display_name text,
        ADD COLUMN IF NOT EXISTS display_name_russian_genitive text`);
      await upgradeUnboundAuthorization(tx);
      await tx.query(delegatedAccessMigration);
      for (const statement of pairingMigration) await tx.query(statement);
      const inventory = await tx.query<{ relname: string }>(`
        SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' ORDER BY c.relname COLLATE "C"
      `);
      const names = inventory.rows.map(({ relname }) => relname);
      if (JSON.stringify(names) !== JSON.stringify(authorizationRelations)) {
        throw new Error(`Unexpected authorization relations: expected ${authorizationRelations.join(', ')}, found ${names.join(', ')}.`);
      }
      await tx.query("INSERT INTO auth_principals (kind, local_owner) VALUES ('person', true) ON CONFLICT (local_owner) WHERE local_owner DO NOTHING");
    }));
    return owner;
  } catch (error) {
    await owner.close().catch(() => undefined);
    throw error;
  }
}
