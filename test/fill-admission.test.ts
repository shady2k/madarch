import { test } from 'bun:test';
import { exerciseFillAdmission } from './fill-admission-fixture.js';

test('a confirmed queue job uses the saved steps and their dependency', async () => {
  await exerciseFillAdmission('dirty');
}, 180_000);
