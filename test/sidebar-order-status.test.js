import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sidebarOrderStatus, statusText } from '../public/order-status.js';

test('a new cart never inherits the previous order status', () => {
  for (const status of ['DELIVERED', 'CANCELLED', 'OUT_FOR_DELIVERY']) {
    assert.deepEqual(sidebarOrderStatus(true, { status }), { label: 'Cart status', text: 'Not placed yet' });
  }
});

test('the sidebar tracks confirmed active orders and terminal statuses stay readable in history', () => {
  assert.equal(sidebarOrderStatus(false, undefined), null);
  assert.deepEqual(sidebarOrderStatus(false, { status: 'PLACED' }), { label: 'Active order status', text: 'Placed' });
  assert.deepEqual(sidebarOrderStatus(false, { status: 'OUT_FOR_DELIVERY' }),
    { label: 'Active order status', text: 'Out for delivery' });
  assert.equal(sidebarOrderStatus(false, { status: 'DELIVERED' }), null);
  assert.equal(statusText('DELIVERED'), 'Delivered');
});
