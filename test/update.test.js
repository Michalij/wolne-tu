import test from 'node:test';
import assert from 'node:assert/strict';
import { newer } from '../www/update.js';

test('nowsze wydanie', () => {
  assert.ok(newer('v1.1', '1.0'));
  assert.ok(newer('v1.10', '1.9'));
  assert.ok(!newer('v1.0', '1.0'));
  assert.ok(!newer('v1.9', '1.10'));
});
