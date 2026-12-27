import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectMcp, start } from '../src/server.js';

const databaseUrl = process.env.TWIGGY_POSTGRES_TEST_URL;

async function post(app, path, body, token) {
  return fetch(app.url + path, { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` })
  }, body: JSON.stringify(body) });
}

async function chat(app, token, message) {
  const response = await post(app, '/api/chat', { message }, token);
  assert.equal(response.status, 200);
  return (await response.text()).split('\n').filter(line => line.startsWith('data: '))
    .map(line => JSON.parse(line.slice(6))).find(event => event.type === 'reply');
}

test('Postgres shares chat, carts and orders between app instances', { skip: !databaseUrl }, async t => {
  const first = await start({ port: 0, databaseUrl, enableEval: true });
  t.after(first.close);
  const second = await start({ port: 0, databaseUrl, enableEval: true });
  t.after(second.close);
  const registration = await post(first, '/api/eval/token', { city: 'Bengaluru', diet: 'veg' });
  assert.equal(registration.status, 201);
  const { token } = await registration.json();
  const mcp = await connectMcp(second.url, token);
  t.after(() => mcp.close());
  assert.equal((await mcp.listTools()).tools.length, 8);

  const list = await chat(first, token, 'list best dishes');
  assert.equal(list.kind, 'recommendations');
  const preview = await chat(second, token, 'order option1');
  assert.equal(preview.kind, 'preview');
  const ordered = await chat(first, token, 'yes');
  assert.equal(ordered.kind, 'ordered');
  const tracked = await mcp.callTool({ name: 'track_order', arguments: { order_id: ordered.order.order_id } });
  assert.equal(tracked.structuredContent.order_id, ordered.order.order_id);
  assert.equal(typeof tracked.structuredContent.placed_at, 'number');
  const history = await fetch(second.url + '/api/orders', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(history.status, 200);
  assert.equal((await history.json()).orders[0].order_id, ordered.order.order_id);

  assert.equal((await post(first, '/api/cart', { dish_id: 'D0001' }, token)).status, 200);
  const checkout = await (await post(second, '/api/orders/preview', {}, token)).json();
  const body = { confirmation_id: checkout.confirmation_id };
  const responses = await Promise.all([post(first, '/api/orders', body, token), post(second, '/api/orders', body, token)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
});
