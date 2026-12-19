import { describe, expect, test } from 'bun:test';
import { S5_DEFAULT_PORT, S5_TEST_MARKER_ENV, S5_TEST_MARKER_VALUE } from './config.js';
import { assertS5Isolation, S5IsolationError } from './isolation.js';

const VALID_ENV = { [S5_TEST_MARKER_ENV]: S5_TEST_MARKER_VALUE };
const VALID_UNIX = {
  mode: 'unix' as const,
  host: '/work/s5-pg/sock',
  port: S5_DEFAULT_PORT,
  database: 'baseline',
  user: 's5_bench',
};

function expectRefusal(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(S5IsolationError);
  expect((caught as S5IsolationError).code).toBe(code);
}

describe('S5 isolation guard', () => {
  test('accepts disposable unix socket and loopback targets with marker', () => {
    const unix = assertS5Isolation({ env: VALID_ENV, target: VALID_UNIX });
    expect(unix.database).toBe('baseline');
    const loopback = assertS5Isolation({
      env: VALID_ENV,
      target: { mode: 'loopback', host: '127.0.0.1', port: S5_DEFAULT_PORT, database: 'candidate', user: 's5_bench' },
    });
    expect(loopback.database).toBe('candidate');
  });

  test('refuses missing or wrong test marker', () => {
    expectRefusal(() => assertS5Isolation({ env: {}, target: VALID_UNIX }), 'MISSING_MARKER');
    expectRefusal(
      () => assertS5Isolation({ env: { [S5_TEST_MARKER_ENV]: 'wrong' }, target: VALID_UNIX }),
      'MISSING_MARKER',
    );
  });

  test('refuses ambient DATABASE_URL and PG* variables', () => {
    expectRefusal(
      () => assertS5Isolation({ env: { ...VALID_ENV, DATABASE_URL: 'postgres://127.0.0.1:5432/app' }, target: VALID_UNIX }),
      'AMBIENT_DB_ENV',
    );
    expectRefusal(
      () => assertS5Isolation({ env: { ...VALID_ENV, PGHOST: 'localhost' }, target: VALID_UNIX }),
      'AMBIENT_DB_ENV',
    );
    expectRefusal(
      () => assertS5Isolation({ env: { ...VALID_ENV, PGPORT: '55472' }, target: VALID_UNIX }),
      'AMBIENT_DB_ENV',
    );
  });

  test('refuses unknown database names', () => {
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, database: 'postgres' } }), 'UNKNOWN_DATABASE');
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, database: 'madarch' } }), 'UNKNOWN_DATABASE');
  });

  test('refuses superuser/root roles', () => {
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, user: 'postgres' } }), 'FORBIDDEN_ROLE');
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, user: 'root' } }), 'FORBIDDEN_ROLE');
  });

  test('refuses forbidden ports 5432 and 7823', () => {
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, port: 5432 } }), 'FORBIDDEN_PORT');
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, port: 7823 } }), 'FORBIDDEN_PORT');
    expectRefusal(() => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, port: 80 } }), 'INVALID_PORT');
  });

  test('refuses unapproved socket paths and remote/shared hosts', () => {
    expectRefusal(
      () => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, host: '/var/run/postgresql' } }),
      'UNAPPROVED_SOCKET',
    );
    expectRefusal(
      () => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, host: '/work/s5-pg/../other' } }),
      'UNAPPROVED_SOCKET',
    );
    expectRefusal(
      () => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, mode: 'loopback', host: '192.168.0.25' } }),
      'SHARED_CONFIG',
    );
    expectRefusal(
      () => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, mode: 'loopback', host: 'db.internal' } }),
      'NON_LOCAL_HOST',
    );
    expectRefusal(
      () => assertS5Isolation({ env: VALID_ENV, target: { ...VALID_UNIX, host: 'http://localhost:7823' } }),
      'SHARED_CONFIG',
    );
  });
});
