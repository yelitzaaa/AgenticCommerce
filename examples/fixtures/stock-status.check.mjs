import assert from 'node:assert/strict';
import test from 'node:test';
import { stockStatus } from './stock-status.mjs';

test('stock status distinguishes back orders, availability, and unknown values', () => {
  assert.equal(stockStatus('backorder'), 'Available on back order');
  assert.equal(stockStatus(true), 'In stock');
  for (const status of [false, null, undefined, 0, 1, '', 'true', 'unknown', {}, []]) {
    assert.equal(stockStatus(status), 'Out of stock');
  }
});
