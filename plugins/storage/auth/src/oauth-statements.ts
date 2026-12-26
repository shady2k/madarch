export const ACCESS_TTL_SECONDS = 900;
export const OAUTH_DDL = [
  `CREATE TABLE auth_oauth_clients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) > 0), created_at timestamptz NOT NULL DEFAULT clock_timestamp())`,
  `CREATE TABLE auth_oauth_grants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid NOT NULL REFERENCES auth_oauth_clients, principal_id uuid NOT NULL REFERENCES auth_principals, workspace_id text NOT NULL, resource text NOT NULL, actions text[] NOT NULL, types text[] NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz)`,
  `CREATE TABLE auth_oauth_codes (secret_hash text PRIMARY KEY, client_id uuid NOT NULL REFERENCES auth_oauth_clients, principal_id uuid NOT NULL REFERENCES auth_principals, workspace_id text NOT NULL, resource text NOT NULL, actions text[] NOT NULL, types text[] NOT NULL, redirect_uri text NOT NULL, code_challenge text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz)`,
  `CREATE TABLE auth_access_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), secret_hash text NOT NULL UNIQUE, grant_id uuid NOT NULL REFERENCES auth_oauth_grants, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL CHECK (expires_at > created_at), revoked_at timestamptz)`,
  `CREATE TABLE auth_refresh_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), secret_hash text NOT NULL UNIQUE, grant_id uuid NOT NULL REFERENCES auth_oauth_grants, family_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL CHECK (expires_at > created_at), used_at timestamptz, revoked_at timestamptz)`,
  `CREATE INDEX auth_oauth_code_expiry ON auth_oauth_codes(expires_at)`,
  `CREATE INDEX auth_access_expiry ON auth_access_tokens(expires_at)`,
  `CREATE INDEX auth_access_grant ON auth_access_tokens(grant_id)`,
  `CREATE INDEX auth_refresh_expiry ON auth_refresh_tokens(expires_at)`,
  `CREATE INDEX auth_refresh_family ON auth_refresh_tokens(family_id)`,
  `CREATE INDEX auth_refresh_grant ON auth_refresh_tokens(grant_id)`,
];
export const REGISTER_CLIENT = `INSERT INTO auth_oauth_clients(name, redirect_uris) VALUES ($1, $2) RETURNING id, name, redirect_uris AS "redirectUris", created_at AS "createdAt"`;
export const FIND_CLIENT = `SELECT id, name, redirect_uris AS "redirectUris", created_at AS "createdAt" FROM auth_oauth_clients WHERE id = $1::uuid`;
export const CREATE_CODE = `INSERT INTO auth_oauth_codes(secret_hash, client_id, principal_id, workspace_id, resource, actions, types, redirect_uri, code_challenge, expires_at) SELECT $1, id, $3::uuid, $4, $5, $6, $7, $8, $9, clock_timestamp() + interval '5 minutes' FROM auth_oauth_clients WHERE id = $2::uuid AND $8 = ANY(redirect_uris) RETURNING secret_hash`;
export const CONSUME_CODE = `UPDATE auth_oauth_codes SET consumed_at = clock_timestamp() WHERE secret_hash = $1 AND client_id = $2::uuid AND redirect_uri = $3 AND resource = $4 AND code_challenge = $5 AND consumed_at IS NULL AND expires_at > clock_timestamp() RETURNING client_id, principal_id, workspace_id, resource, actions, types`;
export const INSERT_GRANT = `INSERT INTO auth_oauth_grants(client_id, principal_id, workspace_id, resource, actions, types) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`;
export const INSERT_ACCESS = `INSERT INTO auth_access_tokens(secret_hash, grant_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '15 minutes')`;
export const INSERT_REFRESH = `INSERT INTO auth_refresh_tokens(secret_hash, grant_id, family_id, expires_at) VALUES ($1, $2, COALESCE($3::uuid, gen_random_uuid()), clock_timestamp() + interval '30 days')`;
export const FIND_ACCESS = `SELECT g.id, g.principal_id, g.workspace_id, g.actions, g.types, a.expires_at, g.resource FROM auth_access_tokens a JOIN auth_oauth_grants g ON g.id = a.grant_id WHERE a.secret_hash = $1 AND a.revoked_at IS NULL AND g.revoked_at IS NULL AND a.expires_at > clock_timestamp()`;
export const LOCK_REFRESH = `SELECT r.id, r.grant_id, r.family_id, r.used_at, r.revoked_at, (r.expires_at <= clock_timestamp()) AS expired, g.client_id, g.resource, g.actions, g.types, g.revoked_at AS grant_revoked_at FROM auth_refresh_tokens r JOIN auth_oauth_grants g ON g.id = r.grant_id WHERE r.secret_hash = $1 FOR UPDATE OF r, g`;
export const MARK_REFRESH_USED = `UPDATE auth_refresh_tokens SET used_at = clock_timestamp() WHERE id = $1`;
export const NARROW_GRANT = `UPDATE auth_oauth_grants SET actions = $2, types = $3 WHERE id = $1`;
export const REVOKE_REFRESH_FAMILY = `UPDATE auth_refresh_tokens SET revoked_at = COALESCE(revoked_at, clock_timestamp()) WHERE family_id = $1`;
export const REVOKE_GRANT = `UPDATE auth_oauth_grants SET revoked_at = COALESCE(revoked_at, clock_timestamp()) WHERE id = $1 AND revoked_at IS NULL RETURNING id`;
export const REVOKE_GRANT_ACCESS = `UPDATE auth_access_tokens SET revoked_at = COALESCE(revoked_at, clock_timestamp()) WHERE grant_id = $1`;
export const REVOKE_GRANT_REFRESH = `UPDATE auth_refresh_tokens SET revoked_at = COALESCE(revoked_at, clock_timestamp()) WHERE grant_id = $1`;
export const FIND_TOKEN_GRANT = `SELECT g.id FROM auth_oauth_grants g WHERE g.client_id = $2::uuid AND (EXISTS (SELECT 1 FROM auth_access_tokens a WHERE a.grant_id = g.id AND a.secret_hash = $1) OR EXISTS (SELECT 1 FROM auth_refresh_tokens r WHERE r.grant_id = g.id AND r.secret_hash = $1)) FOR UPDATE OF g`;

export const INSPECT_ACCESS = `SELECT a.grant_id, a.revoked_at, a.expires_at, g.workspace_id, g.revoked_at AS grant_revoked_at,
  c.id AS client_id, c.name AS client_name
  FROM auth_access_tokens a JOIN auth_oauth_grants g ON g.id = a.grant_id
  JOIN auth_oauth_clients c ON c.id = g.client_id WHERE a.secret_hash = $1`;
