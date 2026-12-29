import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../src/server.js';

const profile = { diet: 'veg', city: 'Bengaluru', address: 'Test delivery address', allergens: ['peanut'], budget: 500 };

function request(app, path, { body, token } = {}) {
  return fetch(new URL(path, app.url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

async function json(app, path, options, status = 200) {
  const response = await request(app, path, options);
  assert.equal(response.status, status, path);
  return response.json();
}

async function testToken(app, overrides = {}) {
  const { token } = await json(app, '/api/eval/token', { body: { ...profile, ...overrides } }, 201);
  return token;
}

async function chat(app, token, message) {
  const response = await request(app, '/api/chat', { body: { message }, token });
  assert.equal(response.status, 200);
  const events = (await response.text()).split('\n')
    .filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  const replies = events.filter(event => event.type === 'reply');
  assert.equal(replies.length, 1);
  return replies[0];
}

test('simultaneous checkout requests cannot place two orders from one cart', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app);
  await json(app, '/api/cart', { token, body: { dish_id: 'D0001' } });
  const preview = await json(app, '/api/orders/preview', { token, body: {} });
  const checkout = { token, body: { confirmation_id: preview.confirmation_id } };
  const responses = await Promise.all([
    request(app, '/api/orders', checkout),
    request(app, '/api/orders', checkout)
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const placed = await responses.find(response => response.status === 201).json();
  const error = await responses.find(response => response.status === 409).json();
  assert.match(error.error, /confirmation ID/i);
  const order = await json(app, `/api/orders/${placed.order_id}`, { token });
  assert.equal(order.total, preview.total);
  assert.equal((await json(app, '/api/cart', { token })).items.length, 0);
});

test('a restart preserves the account, cart limits, confirmation and order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-restart-'));
  const options = { port: 0, dbPath: join(directory, 'twiggy.sqlite'), now: () => 100000 };
  let app;
  try {
    app = await start(options);
    const token = await testToken(app);
    await json(app, '/api/cart', { token, body: { dish_id: 'D0001', max_total: 400 } });
    const preview = await json(app, '/api/orders/preview', { token, body: {} });
    await app.close();
    app = undefined;

    app = await start(options);
    assert.deepEqual(await json(app, '/api/profile', { token }), { ...profile, email: null });
    const denied = await json(app, '/api/cart', {
      token, body: { dish_id: 'D0001', mode: 'set', quantity: 2 }
    }, 400);
    assert.match(denied.error, /budget/i);
    const order = await json(app, '/api/orders', { token, body: { confirmation_id: preview.confirmation_id } }, 201);
    await app.close();
    app = undefined;

    app = await start({ ...options, now: () => 221000 });
    const restored = await json(app, `/api/orders/${order.order_id}`, { token });
    assert.equal(restored.status, 'DELIVERED');
    assert.equal(restored.address, profile.address);
    assert.equal(restored.total, preview.total);
  } finally {
    try { await app?.close(); }
    finally { await rm(directory, { recursive: true }); }
  }
});

test('registered-only mode disables evaluation tokens and still accepts normal sign-in', async t => {
  const app = await start({ port: 0, dbPath: ':memory:', enableEval: false });
  t.after(app.close);
  assert.equal((await json(app, '/api/options')).demo, false);
  assert.equal((await request(app, '/api/eval/token', { body: profile })).status, 404);
  const credentials = { email: 'registered@example.test', password: 'a-test-password' };
  await json(app, '/api/signup', { body: { ...credentials, profile } }, 201);
  const duplicate = await json(app, '/api/signup', { body: { ...credentials, profile } }, 409);
  assert.match(duplicate.error, /registered/i);
  const { token } = await json(app, '/api/login', { body: credentials });
  assert.equal((await json(app, '/api/profile', { token })).address, profile.address);
  assert.equal((await request(app, '/api/profile')).status, 401);
});

test('declining a preview or changing the cart in another client requires a fresh preview', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app);
  await json(app, '/api/cart', { token, body: { dish_id: 'D0001' } });
  assert.equal((await chat(app, token, 'checkout')).kind, 'preview');
  assert.equal((await chat(app, token, 'no')).kind, 'declined');
  assert.equal((await chat(app, token, 'yes')).kind, 'clarification');
  assert.equal((await chat(app, token, 'checkout')).kind, 'preview');
  await json(app, '/api/cart', { token, body: { dish_id: 'D0001', mode: 'set', quantity: 2 } });
  const stale = await chat(app, token, 'yes');
  assert.equal(stale.kind, 'error');
  assert.match(stale.text, /confirmation ID/i);
  assert.equal((await json(app, '/api/cart', { token })).items[0].quantity, 2);
  assert.equal((await chat(app, token, 'checkout')).kind, 'preview');
  const confirmed = await chat(app, token, 'yes');
  assert.equal(confirmed.kind, 'ordered');
  assert.equal(confirmed.order.items[0].quantity, 2);
});

test('short dish queries and broad recommendations work as a conversation', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app);
  const pizza = await chat(app, token, 'pizza');
  assert.equal(pizza.kind, 'unavailable');
  assert.match(pizza.text, /pizza.*catalog/i);
  assert.equal((await chat(app, token, 'order pizza from Chaat Hub 1')).kind, 'unavailable');

  const affordable = await chat(app, token, 'suggest anything good under 300');
  assert.equal(affordable.kind, 'recommendations');
  const prices = [...affordable.text.matchAll(/₹(\d+)/g)].map(match => Number(match[1]));
  assert.equal(prices.length, 3);
  assert.ok(prices.every(price => price <= 300));
  assert.equal((await json(app, '/api/cart', { token })).items.length, 0);

  const selected = await chat(app, token, 'order option 1');
  assert.equal(selected.kind, 'preview');
  assert.equal(selected.preview.total, prices[0]);
  assert.equal(selected.preview.items[0].veg_type, 'veg');
  assert.ok(!selected.preview.items[0].allergens.includes('peanut'));
  const best = await chat(app, token, 'list best dishes');
  assert.equal(best.kind, 'recommendations');
  assert.equal((best.text.match(/^\d+\./gm) ?? []).length, 3);
  assert.equal((await json(app, '/api/cart', { token })).revision, selected.preview.revision);
});

test('city recommendations show local catalog entries and keep delivery scoped to the profile', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app);
  const browser = await chat(app, token, 'anything in hyderabad');
  assert.equal(browser.kind, 'recommendations');
  assert.match(browser.text, /options in Hyderabad/);
  assert.match(browser.text, /delivery city is Bengaluru/);
  assert.equal(browser.choices, undefined);
  assert.equal((await chat(app, token, 'order option 1')).kind, 'clarification');
  const catalog = await json(app, '/api/restaurants?city=Hyderabad', { token });
  assert.ok(catalog.restaurants.length);
  assert.ok(catalog.restaurants.every(restaurant => restaurant.city === 'Hyderabad'));
  const foreignDish = catalog.restaurants[0].dishes[0];
  await json(app, '/api/cart', { token, body: { dish_id: foreignDish.id } }, 400);
  assert.equal((await json(app, '/api/cart', { token })).items.length, 0);

  const localToken = await testToken(app, { city: 'Hyderabad' });
  assert.equal((await chat(app, localToken, 'anything in hyderabad')).kind, 'recommendations');
  assert.equal((await chat(app, localToken, 'order option 1')).kind, 'preview');
});

test('minimum prices and comma-formatted budgets produce honest catalog recommendations', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app, { city: 'Hyderabad' });
  const unavailable = await chat(app, token, 'suggest dishes above 2500');
  assert.equal(unavailable.kind, 'unavailable');
  assert.match(unavailable.text, /over ₹2,500 per dish in Hyderabad/);
  assert.equal((await json(app, '/api/cart', { token })).items.length, 0);
  const group = await chat(app, token, 'for ten');
  assert.equal(group.kind, 'recommendations');
  assert.equal((await json(app, '/api/cart', { token })).items.length, 0);
  const ranged = await chat(app, token, 'list best dishes above 250 under 300');
  assert.equal(ranged.kind, 'recommendations');
  const prices = [...ranged.text.matchAll(/₹(\d+)/g)].map(match => Number(match[1]));
  assert.ok(prices.length && prices.every(price => price > 250 && price <= 300));
  const formatted = await chat(app, token, 'list best dishes under ₹1,500');
  assert.equal(formatted.kind, 'recommendations');
  assert.equal((await chat(app, token, 'show dishes above 500 under 300')).kind, 'clarification');
  const catalog = await json(app, '/api/restaurants?min_price=250&max_price=300', { token });
  assert.ok(catalog.restaurants.length);
  assert.ok(catalog.restaurants.flatMap(r => r.dishes).every(d => d.price >= 250 && d.price <= 300));
});

test('a minimum total asks for servings and high-value checkout still requires two approvals', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app, { city: 'Hyderabad' });
  const clarification = await chat(app, token, 'i want to order above 2000 rupees food');
  assert.equal(clarification.kind, 'clarification');
  assert.match(clarification.text, /over ₹2,000.*How many servings/);
  assert.equal((await json(app, '/api/cart', { token })).total, 0);
  const preview = await chat(app, token, 'for 8');
  assert.equal(preview.kind, 'preview');
  assert.equal(preview.preview.items[0].quantity, 8);
  assert.ok(preview.preview.total > 2000);
  assert.equal((await chat(app, token, 'yes')).kind, 'high_total');
  assert.deepEqual((await json(app, '/api/orders', { token })).orders, []);
  assert.equal((await chat(app, token, 'yes')).kind, 'ordered');
});

test('recommendation shorthand and typo recovery still require an order confirmation', async t => {
  const app = await start({ port: 0, dbPath: ':memory:' });
  t.after(app.close);
  const token = await testToken(app, { city: 'Hyderabad' });
  const variants = [['order option1', 1], ['2', 2], ['pick #3', 3], ['the first one', 1], ['choose option two please', 2]];
  for (const [message, number] of variants) {
    const list = await chat(app, token, 'list best dishes');
    assert.deepEqual(list.choices.map(choice => choice.number), [1, 2, 3]);
    if (message === 'order option1') {
      const invalid = await chat(app, token, 'order option9');
      assert.equal(invalid.kind, 'clarification');
      assert.deepEqual(invalid.choices, list.choices);
      assert.equal((await json(app, '/api/cart', { token })).items.length, 0);
    }
    const preview = await chat(app, token, message);
    assert.equal(preview.kind, 'preview', message);
    assert.equal(preview.order, undefined);
    assert.equal(preview.preview.items[0].name, list.choices[number - 1].dish);
  }
  assert.equal((await chat(app, token, 'yes')).kind, 'ordered');
});

test('profile contact information and paginated order history are visible only to the account owner', async t => {
  const app = await start({ port: 0, dbPath: ':memory:', now: () => 100000 });
  t.after(app.close);
  const credentials = { email: 'orderview@example.test', password: 'test-password' };
  const { token } = await json(app, '/api/signup', { body: { ...credentials, profile } }, 201);
  const other = await testToken(app);
  assert.deepEqual(await json(app, '/api/profile', { token }), { ...profile, email: credentials.email });
  assert.equal((await json(app, '/api/profile', { token: other })).email, null);
  assert.equal((await request(app, '/api/orders')).status, 401);
  assert.deepEqual(await json(app, '/api/orders', { token }), { orders: [], next_offset: null });
  async function place(quantity) {
    await json(app, '/api/cart', { token, body: { dish_id: 'D0001', quantity } });
    const preview = await json(app, '/api/orders/preview', { token, body: {} });
    return json(app, '/api/orders', { token, body: { confirmation_id: preview.confirmation_id } }, 201);
  }
  const first = await place(1);
  const second = await place(2);
  await json(app, `/api/orders/${second.order_id}/cancel`, { token, body: {} });
  const page = await json(app, '/api/orders?limit=1', { token });
  assert.equal(page.next_offset, 1);
  assert.equal(page.orders[0].order_id, second.order_id);
  assert.equal(page.orders[0].item_count, 2);
  assert.equal(page.orders[0].status, 'CANCELLED');
  assert.equal(page.orders[0].address, undefined);
  const older = await json(app, '/api/orders?limit=1&offset=1', { token });
  assert.equal(older.orders[0].order_id, first.order_id);
  assert.equal(older.next_offset, null);
  const detail = await json(app, `/api/orders/${first.order_id}`, { token });
  assert.equal(detail.address, profile.address);
  assert.deepEqual(detail.items, first.items);
  assert.equal(detail.total, first.total);
  assert.deepEqual(await json(app, '/api/orders', { token: other }), { orders: [], next_offset: null });
  assert.equal((await request(app, `/api/orders/${first.order_id}`, { token: other })).status, 404);
});
