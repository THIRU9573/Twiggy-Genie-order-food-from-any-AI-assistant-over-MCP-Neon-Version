import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advancesOrderStatus, followOrderUpdates, sidebarOrderStatus, statusText } from '../public/order-status.js';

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

test('manual tracking and stream snapshots cannot regress a known order status', () => {
  assert.equal(advancesOrderStatus('OUT_FOR_DELIVERY', 'DELIVERED'), true);
  assert.equal(advancesOrderStatus('DELIVERED', 'OUT_FOR_DELIVERY'), false);
  assert.equal(advancesOrderStatus('PREPARING', 'ACCEPTED'), false);
  assert.equal(advancesOrderStatus('PREPARING', 'PREPARING'), false);
  assert.equal(advancesOrderStatus('PREPARING', 'CANCELLED'), true);
  assert.equal(advancesOrderStatus('CANCELLED', 'DELIVERED'), false);
});

test('an order stream ending before delivery falls back to a current status lookup', async () => {
  const order = status => ({ order_id: 'simulated-order', status });
  const updates = [];
  const delays = [];
  const statuses = ['OUT_FOR_DELIVERY', 'DELIVERED'];
  await followOrderUpdates({
    order: order('PREPARING'),
    signal: new AbortController().signal,
    subscribe: async receive => receive(order('OUT_FOR_DELIVERY')),
    readStatus: async () => order(statuses.shift()),
    onOrder: next => updates.push(next.status),
    onUnavailable: () => assert.fail('Unexpected network error'),
    wait: async delay => delays.push(delay)
  });
  assert.deepEqual(updates, ['OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  assert.deepEqual(delays, [4000]);
  assert.equal(statuses.length, 0);
});

test('a late poll cannot overwrite a manually reconciled order after its stream is aborted', async () => {
  const order = { order_id: 'simulated-order', status: 'OUT_FOR_DELIVERY' };
  const controller = new AbortController();
  await followOrderUpdates({
    order, signal: controller.signal,
    subscribe: async () => {},
    readStatus: async () => {
      controller.abort();
      return order;
    },
    onOrder: () => assert.fail('Aborted tracking must ignore buffered responses'),
    onUnavailable: () => assert.fail('Abort is not a connection failure'),
    wait: async () => assert.fail('Aborted tracking must stop polling')
  });
});
