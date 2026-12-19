/**
 * Portable pre-connection isolation guard for S5 disposable PostgreSQL runs.
 * Refuses shared configuration, default DATABASE_URL/PG* variables, missing test marker,
 * forbidden ports (5432, 7823), unknown database names, or non-local addresses.
 */
import { isAbsolute, resolve, sep } from 'node:path';
import {
  S5_ALLOWED_DATABASES,
  S5_ALLOWED_SOCKET_ROOTS,
  S5_FORBIDDEN_PORTS,
  S5_TEST_MARKER_ENV,
  S5_TEST_MARKER_VALUE,
  type S5DatabaseName,
} from './config.js';

export interface S5ConnectionTarget {
  readonly mode: 'unix' | 'loopback';
  /** Unix socket directory (mode === 'unix') or loopback address (mode === 'loopback'). */
  readonly host: string;
  readonly port: number;
  readonly database: S5DatabaseName;
  readonly user: string;
  readonly roleExpectation?: string;
}

export interface S5IsolationOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly target: {
    readonly mode: 'unix' | 'loopback';
    readonly host: string;
    readonly port: number;
    readonly database: string;
    readonly user: string;
    readonly roleExpectation?: string;
  };
  readonly allowedSocketRoots?: readonly string[];
}

export class S5IsolationError extends Error {
  constructor(readonly code: string, message: string) {
    super(`S5_ISOLATION_REFUSED [${code}]: ${message}`);
    this.name = 'S5IsolationError';
  }
}

const FORBIDDEN_ENV_VARS = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'PGHOST',
  'PGHOSTADDR',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGSERVICE',
  'PGSERVICEFILE',
] as const;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);

function isUnderRoot(candidatePath: string, rootPath: string): boolean {
  const normCandidate = resolve(candidatePath);
  const normRoot = resolve(rootPath);
  return normCandidate === normRoot || normCandidate.startsWith(normRoot + sep);
}

function rejectLiveStandMarker(raw: string, label: string): void {
  if (raw.includes(':7823') || raw.includes('192.168.') || raw.includes('madarch_prod')) {
    throw new S5IsolationError('SHARED_CONFIG', `${label} references a forbidden shared or live endpoint: ${raw}`);
  }
}

export function assertS5Isolation(options: S5IsolationOptions): S5ConnectionTarget {
  const { env, target } = options;
  const socketRoots = options.allowedSocketRoots ?? S5_ALLOWED_SOCKET_ROOTS;

  // 1. Explicit test cluster marker must match exactly.
  if (env[S5_TEST_MARKER_ENV] !== S5_TEST_MARKER_VALUE) {
    throw new S5IsolationError(
      'MISSING_MARKER',
      `env ${S5_TEST_MARKER_ENV} must equal "${S5_TEST_MARKER_VALUE}"`,
    );
  }

  // 2. Refuse any ambient DATABASE_URL / PG* variables so default connections can never sneak in.
  for (const key of FORBIDDEN_ENV_VARS) {
    const val = env[key];
    if (val !== undefined && val !== '') {
      throw new S5IsolationError(
        'AMBIENT_DB_ENV',
        `ambient environment variable ${key} must be unset for isolated S5 runs`,
      );
    }
  }

  // 3. Explicit allowlist of database names.
  if (!(S5_ALLOWED_DATABASES as readonly string[]).includes(target.database)) {
    throw new S5IsolationError(
      'UNKNOWN_DATABASE',
      `database "${target.database}" is not in allowlist [${S5_ALLOWED_DATABASES.join(', ')}]`,
    );
  }

  // 4. Dedicated non-default role name required (never superuser "postgres" or empty).
  if (!target.user || target.user === 'postgres' || target.user === 'root') {
    throw new S5IsolationError(
      'FORBIDDEN_ROLE',
      `role "${target.user}" is not permitted; use a dedicated disposable S5 role`,
    );
  }
  rejectLiveStandMarker(target.user, 'user');

  // 5. Explicit port checks (must be valid unprivileged port, never 5432 or 7823).
  if (!Number.isInteger(target.port) || target.port < 1024 || target.port > 65535) {
    throw new S5IsolationError('INVALID_PORT', `port ${String(target.port)} must be an integer in 1024..65535`);
  }
  if ((S5_FORBIDDEN_PORTS as readonly number[]).includes(target.port)) {
    throw new S5IsolationError('FORBIDDEN_PORT', `port ${String(target.port)} is forbidden`);
  }

  // 6. Strict local transport validation.
  rejectLiveStandMarker(target.host, 'host');
  if (!target.host) {
    throw new S5IsolationError('UNKNOWN_HOST', 'host/socket path must be non-empty');
  }

  if (target.mode === 'unix') {
    if (!isAbsolute(target.host)) {
      throw new S5IsolationError('INVALID_SOCKET', `unix socket dir must be an absolute path: ${target.host}`);
    }
    if (!socketRoots.some((root) => isUnderRoot(target.host, root))) {
      throw new S5IsolationError(
        'UNAPPROVED_SOCKET',
        `unix socket dir "${target.host}" must reside under [${socketRoots.join(', ')}]`,
      );
    }
  } else if (target.mode === 'loopback') {
    if (!LOOPBACK_HOSTS.has(target.host)) {
      throw new S5IsolationError(
        'NON_LOCAL_HOST',
        `loopback host "${target.host}" must be one of [127.0.0.1, ::1]`,
      );
    }
  } else {
    throw new S5IsolationError('UNKNOWN_MODE', `unsupported connection mode "${String(target.mode)}"`);
  }

  return {
    mode: target.mode,
    host: target.host,
    port: target.port,
    database: target.database as S5DatabaseName,
    user: target.user,
    ...(target.roleExpectation === undefined ? {} : { roleExpectation: target.roleExpectation }),
  };
}
