const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const { createApplication } = require('./app');

let application;
let directory;
let dbPath;
let baseUrl;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'restaurant-test-'));
  dbPath = path.join(directory, 'test.sqlite');
  application = await createApplication({ dbPath });
  const address = await application.listen(0);
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await application.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

async function request(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

test('menu updates apply to new orders while existing order prices stay unchanged', async () => {
  const { data: menu } = await request('/api/menu');
  const item = menu[0];
  const { status: createdStatus, data: order } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '4', items: [{ menuItemId: item.id, quantity: 2 }] },
  });
  assert.equal(createdStatus, 201);
  assert.equal(order.totalCents, item.price_cents * 2);

  const update = await request(`/api/menu/${item.id}`, {
    method: 'PATCH',
    body: { name: 'Updated dish', priceCents: item.price_cents + 100 },
  });
  assert.equal(update.status, 200);
  const { data: orders } = await request('/api/orders');
  assert.equal(orders[0].items[0].item_name, item.name);
  assert.equal(orders[0].items[0].unit_price_cents, item.price_cents);
  assert.equal(orders[0].totalCents, item.price_cents * 2);
});

test('menu and order data survive a service restart', async () => {
  const { data: createdItem } = await request('/api/menu', {
    method: 'POST',
    body: { name: 'Seasonal tart', category: 'Desserts', description: 'Fruit of the day', priceCents: 725 },
  });
  await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '6', items: [{ menuItemId: createdItem.id, quantity: 1 }] },
  });

  await application.close();
  application = await createApplication({ dbPath });
  const address = await application.listen(0);
  baseUrl = `http://127.0.0.1:${address.port}`;

  const { data: menu } = await request('/api/menu');
  const { data: orders } = await request('/api/orders');
  assert.ok(menu.some((item) => item.id === createdItem.id && item.name === 'Seasonal tart'));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].items[0].item_name, 'Seasonal tart');
});

test('orders enforce kitchen status transitions and record split payments atomically', async () => {
  const { data: menu } = await request('/api/menu');
  const { data: order } = await request('/api/orders', {
    method: 'POST',
    body: {
      tableNumber: '8',
      items: [{ menuItemId: menu[0].id, quantity: 2 }],
    },
  });
  const invalidTransition = await request(`/api/orders/${order.id}/status`, {
    method: 'PATCH',
    body: { status: 'ready' },
  });
  assert.equal(invalidTransition.status, 409);

  await request(`/api/orders/${order.id}/status`, { method: 'PATCH', body: { status: 'preparing' } });
  const ready = await request(`/api/orders/${order.id}/status`, {
    method: 'PATCH',
    body: { status: 'ready' },
  });
  assert.equal(ready.data.status, 'ready');

  const served = await request(`/api/orders/${order.id}/status`, {
    method: 'PATCH',
    body: { status: 'served' },
  });
  assert.equal(served.data.status, 'served');
  const closeUnpaid = await request(`/api/orders/${order.id}/status`, {
    method: 'PATCH',
    body: { status: 'closed' },
  });
  assert.equal(closeUnpaid.status, 409);

  const split = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    body: {
      method: 'card_terminal',
      payments: [
        { amountCents: Math.floor(order.totalCents / 2) },
        { amountCents: order.totalCents - Math.floor(order.totalCents / 2) },
      ],
    },
  });
  assert.equal(split.status, 201);
  assert.equal(split.data.order.dueCents, 0);
  assert.equal(split.data.payments.length, 2);

  const closePaid = await request(`/api/orders/${order.id}/status`, {
    method: 'PATCH',
    body: { status: 'closed' },
  });
  assert.equal(closePaid.data.status, 'closed');
});

test('sold-out menu items cannot be ordered and item-based payments cannot be duplicated', async () => {
  const { data: menu } = await request('/api/menu');
  await request(`/api/menu/${menu[0].id}`, {
    method: 'PATCH',
    body: { available: false },
  });
  const unavailableOrder = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  assert.equal(unavailableOrder.status, 409);

  const { data: order } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', items: [{ menuItemId: menu[1].id, quantity: 1 }] },
  });
  const itemId = order.items[0].id;
  const payment = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    body: { method: 'cash', payments: [{ itemIds: [itemId] }] },
  });
  assert.equal(payment.status, 201);
  assert.equal(payment.data.order.dueCents, 0);

  const duplicate = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    body: { method: 'cash', payments: [{ itemIds: [itemId] }] },
  });
  assert.equal(duplicate.status, 409);
});
