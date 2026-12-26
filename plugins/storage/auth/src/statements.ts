export const DDL = [
  `CREATE TABLE auth_principals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), local_owner boolean NOT NULL)`,
  `CREATE UNIQUE INDEX auth_local_owner ON auth_principals(local_owner) WHERE local_owner`,
  `CREATE TABLE auth_login_codes (secret_hash text PRIMARY KEY, principal_id uuid NOT NULL REFERENCES auth_principals,
    expires_at timestamptz NOT NULL)`,
  `CREATE TABLE auth_browser_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), secret_hash text NOT NULL UNIQUE,
    principal_id uuid NOT NULL REFERENCES auth_principals, expires_at timestamptz NOT NULL)`,
  `CREATE TABLE auth_delegated_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), secret_hash text NOT NULL UNIQUE,
    principal_id uuid NOT NULL REFERENCES auth_principals, workspace_id text NOT NULL, name text NOT NULL,
    actions text[] NOT NULL, types text[] NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at), last_used_at timestamptz, revoked_at timestamptz)`,
  `CREATE TABLE auth_pairing_requests (code_hash text PRIMARY KEY, claim_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL, decision text CHECK (decision IN ('approved','rejected')),
    principal_id uuid REFERENCES auth_principals, workspace_id text, name text, actions text[], types text[],
    token_expires_at timestamptz, retrieved_at timestamptz)`,
  `CREATE INDEX auth_login_expiry ON auth_login_codes(expires_at)`,
  `CREATE INDEX auth_session_expiry ON auth_browser_sessions(expires_at)`,
  `CREATE INDEX auth_token_expiry ON auth_delegated_tokens(expires_at)`,
  `CREATE INDEX auth_pair_expiry ON auth_pairing_requests(expires_at)`,
  `CREATE INDEX auth_token_workspace ON auth_delegated_tokens(workspace_id, created_at, id)`,
];
const OWNER = `INSERT INTO auth_principals(local_owner) VALUES (true)
  ON CONFLICT (local_owner) WHERE local_owner DO UPDATE SET local_owner = true RETURNING id`;
export const LOGIN_CODE = `WITH owner AS (${OWNER}) INSERT INTO auth_login_codes
  SELECT $1, id, clock_timestamp() + interval '5 minutes' FROM owner`;
export const LOCAL_SESSION = `WITH owner AS (${OWNER}) INSERT INTO auth_browser_sessions(secret_hash, principal_id, expires_at)
  SELECT $1, id, clock_timestamp() + interval '24 hours' FROM owner`;
export const LOGIN = `WITH used AS (DELETE FROM auth_login_codes WHERE secret_hash = $1
  AND expires_at > clock_timestamp() RETURNING principal_id)
  INSERT INTO auth_browser_sessions(secret_hash, principal_id, expires_at)
  SELECT $2, principal_id, clock_timestamp() + interval '24 hours' FROM used RETURNING id`;
export const LOGOUT = `DELETE FROM auth_browser_sessions WHERE secret_hash = $1`;
export const SESSION = `SELECT id, principal_id, expires_at FROM auth_browser_sessions
  WHERE secret_hash = $1 AND expires_at > clock_timestamp()`;
const LIVE_TOKEN = `secret_hash = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp()`;
export const CLIENT = `WITH touched AS (
  UPDATE auth_delegated_tokens SET last_used_at = clock_timestamp() WHERE ${LIVE_TOKEN}
  AND COALESCE(last_used_at, '-infinity') < statement_timestamp() - interval '1 minute' RETURNING id
) SELECT id, principal_id, workspace_id, name, actions, types, expires_at, agent_id, adapter FROM auth_delegated_tokens WHERE ${LIVE_TOKEN}`;
const TOKEN = `INSERT INTO auth_delegated_tokens(secret_hash, principal_id, workspace_id, name, actions, types, expires_at)`;
const EXPIRY = `COALESCE($7::timestamptz, clock_timestamp() + interval '30 days')`;
export const ISSUE = `${TOKEN} VALUES ($1,$2,$3,$4,$5,$6,${EXPIRY}) RETURNING id`;
export const LIST = `SELECT id, principal_id AS "principalId", workspace_id AS "workspaceId", name, actions, types,
  created_at AS "createdAt", expires_at AS "expiresAt", last_used_at AS "lastUsedAt", revoked_at AS "revokedAt",
  adapter, agent_id AS "agentId"
  FROM auth_delegated_tokens WHERE workspace_id = $1 ORDER BY created_at, id`;
export const REVOKE = `UPDATE auth_delegated_tokens SET revoked_at = clock_timestamp()
  WHERE workspace_id = $1 AND (id::text = $2 OR agent_id::text = $2) AND revoked_at IS NULL RETURNING id`;
export const PAIR = `INSERT INTO auth_pairing_requests(code_hash, claim_hash, expires_at)
  VALUES ($1,$2,clock_timestamp() + interval '5 minutes') RETURNING expires_at`;
export const PAIR_NAME = `SELECT name FROM auth_pairing_requests
  WHERE code_hash = $1 AND decision IS NULL AND expires_at > clock_timestamp()`;
const OPEN = `WHERE code_hash = $1 AND decision IS NULL AND expires_at > clock_timestamp()`;
export const APPROVE = `UPDATE auth_pairing_requests SET request_code = NULL, decision = 'approved', principal_id = $2, workspace_id = $3,
  name = $4, actions = $5, types = $6, token_expires_at = ${EXPIRY} ${OPEN} AND (workspace_id IS NULL OR workspace_id = $3) RETURNING code_hash`;
export const REJECT = `UPDATE auth_pairing_requests SET request_code = NULL, decision = 'rejected', principal_id = $2 ${OPEN} AND (workspace_id IS NULL OR workspace_id = $3) RETURNING code_hash`;
export const AGENT_DDL = [
  `ALTER TABLE auth_pairing_requests ADD COLUMN adapter text, ADD COLUMN previous_hash text`,
  `ALTER TABLE auth_delegated_tokens ADD COLUMN adapter text, ADD COLUMN agent_id uuid`,
  `CREATE UNIQUE INDEX auth_active_agent ON auth_delegated_tokens(agent_id) WHERE revoked_at IS NULL`,
];
export const AGENT_PAIR = `INSERT INTO auth_pairing_requests(code_hash, claim_hash, expires_at, adapter, previous_hash, name, workspace_id, request_code, actions, types)
  VALUES ($1,$2,clock_timestamp() + interval '5 minutes',$3,$4,$5,$6,$7,$8,$9) RETURNING expires_at, name, actions, types`;
export const CLAIM = `WITH used AS (UPDATE auth_pairing_requests p SET retrieved_at = clock_timestamp()
  WHERE claim_hash = $1 AND decision = 'approved' AND retrieved_at IS NULL
  AND expires_at > clock_timestamp() AND token_expires_at > clock_timestamp()
  AND (($3::text IS NULL AND adapter IS NULL) OR ($3 = workspace_id AND adapter IS NOT NULL))
  AND (previous_hash IS NULL OR EXISTS (SELECT 1 FROM auth_delegated_tokens t
    WHERE t.secret_hash = p.previous_hash AND t.principal_id = p.principal_id
      AND t.workspace_id = p.workspace_id AND t.adapter = p.adapter AND t.agent_id IS NOT NULL))
  RETURNING principal_id, workspace_id, name, actions, types, token_expires_at, adapter, previous_hash),
prior AS (SELECT t.agent_id FROM auth_delegated_tokens t JOIN used u ON t.secret_hash = u.previous_hash),
rotated AS (UPDATE auth_delegated_tokens t SET revoked_at = clock_timestamp()
  WHERE t.agent_id = (SELECT agent_id FROM prior) AND t.revoked_at IS NULL RETURNING t.agent_id)
INSERT INTO auth_delegated_tokens(secret_hash, principal_id, workspace_id, name, actions, types, expires_at, adapter, agent_id)
SELECT $2, principal_id, workspace_id, name, actions, types, token_expires_at, adapter,
  CASE WHEN adapter IS NOT NULL THEN COALESCE((SELECT agent_id FROM rotated), (SELECT agent_id FROM prior), gen_random_uuid()) END
FROM used RETURNING id`;

export const PAIR_DECISION = `SELECT coalesce(decision, 'pending') AS decision FROM auth_pairing_requests
  WHERE claim_hash = $1 AND workspace_id = $2 AND expires_at > clock_timestamp() AND retrieved_at IS NULL`;

export const PAIR_SNAPSHOT_DDL = `ALTER TABLE auth_pairing_requests ADD COLUMN request_code text`;
export const PAIR_PENDING = `SELECT request_code, adapter, expires_at, name, actions, types FROM auth_pairing_requests
  WHERE workspace_id = $1 AND request_code IS NOT NULL AND decision IS NULL AND expires_at > clock_timestamp()
  ORDER BY expires_at DESC, request_code LIMIT 1`;

export const INSPECT_TOKEN = `SELECT id, name, workspace_id, adapter, revoked_at, expires_at
  FROM auth_delegated_tokens WHERE secret_hash = $1`;
