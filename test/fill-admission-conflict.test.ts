import { test } from 'bun:test';
import { exerciseFillAdmission } from './fill-admission-fixture.js';

test('stale confirmations queue nothing and a missing producer stops a claimed fill before any step', async () => {
  await exerciseFillAdmission('drift');
}, 180_000);
