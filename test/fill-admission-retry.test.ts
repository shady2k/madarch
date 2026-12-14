import { test } from 'bun:test';
import { exerciseFillAdmission } from './fill-admission-fixture.js';

test('a recovered queue claim executes the admitted plan after the catalogue changes', async () => {
  await exerciseFillAdmission('retry');
}, 180_000);
