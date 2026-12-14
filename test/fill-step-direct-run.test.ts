import { test } from 'bun:test';
import { exerciseFillAdmission } from './fill-admission-fixture.js';

test('a run pressed without a digest saves and displays the same dependency plan', async () => {
  await exerciseFillAdmission('without-digest');
});
