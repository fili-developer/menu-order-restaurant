const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const initSqlJs = require('sql.js');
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

test('orders with normalized matching names are merged into one bill record', async () => {
  const { data: menu } = await request('/api/menu');
  const first = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '1', guestName: '  Ada  ', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  const second = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '1', guestName: 'ADA', items: [{ menuItemId: menu[1].id, quantity: 2 }] },
  });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(second.data.id, first.data.id);
  assert.equal(second.data.guest_name, 'ada');
  assert.equal(second.data.items.length, 2);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 1);

  const otherTable = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '2', guestName: ' Ada ', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  assert.equal(otherTable.status, 201);
  assert.notEqual(otherTable.data.id, first.data.id);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 2);

  await request(`/api/orders/${first.data.id}/status`, { method: 'PATCH', body: { status: 'preparing' } });
  await request(`/api/orders/${first.data.id}/status`, { method: 'PATCH', body: { status: 'ready' } });
  const afterReady = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '1', guestName: 'ADA', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  assert.equal(afterReady.status, 201);
  assert.notEqual(afterReady.data.id, first.data.id);

  const preparingOrder = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', guestName: 'Preparing guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  await request(`/api/orders/${preparingOrder.data.id}/status`, { method: 'PATCH', body: { status: 'preparing' } });
  const afterPreparing = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', guestName: 'Preparing guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  assert.notEqual(afterPreparing.data.id, preparingOrder.data.id);
});

test('menu updates apply to new orders while existing order prices stay unchanged', async () => {
  const { data: menu } = await request('/api/menu');
  const item = menu[0];
  const { status: createdStatus, data: order } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '4', guestName: 'Guest', items: [{ menuItemId: item.id, quantity: 2 }] },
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

test('removing a dish archives it from guest ordering and preserves order history', async () => {
  const { data: menu } = await request('/api/menu');
  const item = menu[0];
  const { data: order } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '2', guestName: 'Guest', items: [{ menuItemId: item.id, quantity: 1 }] },
  });

  const archived = await request(`/api/menu/${item.id}`, { method: 'DELETE' });
  assert.equal(archived.status, 200);
  assert.equal(archived.data.archived, true);

  const { data: guestMenu } = await request('/api/menu');
  assert.equal(guestMenu.some((entry) => entry.id === item.id), false);
  const { data: managedMenu } = await request('/api/menu/manage');
  assert.equal(managedMenu.find((entry) => entry.id === item.id).archived, true);

  const { data: orders } = await request('/api/orders');
  assert.equal(orders[0].id, order.id);
  assert.equal(orders[0].items[0].item_name, item.name);
  assert.equal(orders[0].items[0].unit_price_cents, item.price_cents);

  const unavailableOrder = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '2', guestName: 'Guest', items: [{ menuItemId: item.id, quantity: 1 }] },
  });
  assert.equal(unavailableOrder.status, 409);

  const restored = await request(`/api/menu/${item.id}`, {
    method: 'PATCH',
    body: { archived: false },
  });
  assert.equal(restored.data.archived, false);
  const { data: restoredMenu } = await request('/api/menu');
  assert.equal(restoredMenu.some((entry) => entry.id === item.id), true);
});

test('a dish can be permanently removed while existing order snapshots remain', async () => {
  const { data: menu } = await request('/api/menu');
  const item = menu[0];
  await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '2', guestName: 'Guest', items: [{ menuItemId: item.id, quantity: 1 }] },
  });

  const removed = await request(`/api/menu/${item.id}/permanent`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.id, item.id);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM menu_items WHERE id = ?').get(item.id).count, 0);

  const { data: managedMenu } = await request('/api/menu/manage');
  assert.equal(managedMenu.some((entry) => entry.id === item.id), false);
  const { data: orders } = await request('/api/orders');
  assert.equal(orders[0].items[0].item_name, item.name);
  assert.equal(orders[0].items[0].unit_price_cents, item.price_cents);
});

test('menu and order data survive a service restart', async () => {
  const { data: createdItem } = await request('/api/menu', {
    method: 'POST',
    body: { name: 'Seasonal tart', category: 'Desserts', description: 'Fruit of the day', priceCents: 725 },
  });
  await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '6', guestName: 'Guest', items: [{ menuItemId: createdItem.id, quantity: 1 }] },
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

test('direct writes are persisted before the response completes', async () => {
  const { data: createdItem } = await request('/api/menu', {
    method: 'POST',
    body: { name: 'Disk tart', category: 'Desserts', description: 'Persisted immediately', priceCents: 750 },
  });

  const SQL = await initSqlJs();
  const diskDatabase = new SQL.Database(fs.readFileSync(dbPath));
  try {
    const statement = diskDatabase.prepare('SELECT name FROM menu_items WHERE id = ?');
    statement.bind([createdItem.id]);
    assert.equal(statement.step(), true);
    assert.equal(statement.getAsObject().name, 'Disk tart');
    statement.free();
  } finally {
    diskDatabase.close();
  }
});

test('roles can be managed and staff accounts can sign in without exposing stored passwords', async () => {
  const firstRoleWithoutManagementAccess = await request('/api/roles', {
    method: 'POST',
    body: { user: 'owner', password: 'mypass123', role: 'owner', tabs: ['Kitchen'] },
  });
  assert.equal(firstRoleWithoutManagementAccess.status, 400);

  const created = await request('/api/roles', {
    method: 'POST',
    body: {
      user: 'Fili',
      password: 'mypass123',
      role: 'owner',
      tabs: ['Kitchen', 'Menu management', 'Bill management', 'Manage roles'],
    },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.tabs, ['Kitchen', 'Menu management', 'Bill management', 'Manage roles']);
  assert.equal(Object.hasOwn(created.data, 'password'), false);

  const wrongPassword = await request('/api/auth/login', {
    method: 'POST',
    body: { user: 'Fili', password: 'wrong-password' },
  });
  assert.equal(wrongPassword.status, 401);
  const signedIn = await request('/api/auth/login', {
    method: 'POST',
    body: { user: 'fili', password: 'mypass123' },
  });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.data.id, created.data.id);
  assert.equal(Object.hasOwn(signedIn.data, 'password_hash'), false);

  const otherRole = await request('/api/roles', {
    method: 'POST',
    body: { user: 'cook', password: 'kitchen-pass', role: 'cook', tabs: ['Kitchen'] },
  });
  assert.equal(otherRole.status, 201);
  const duplicate = await request('/api/roles', {
    method: 'POST',
    body: { user: 'COOK', password: 'another-pass', role: 'cook', tabs: [] },
  });
  assert.equal(duplicate.status, 409);

  const updated = await request(`/api/roles/${otherRole.data.id}`, {
    method: 'PATCH',
    body: { user: 'chef', role: 'head chef', tabs: ['Kitchen', 'Bill management'], password: 'new-pass' },
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data.tabs, ['Kitchen', 'Bill management']);
  const updatedLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { user: 'chef', password: 'new-pass' },
  });
  assert.equal(updatedLogin.status, 200);

  const roles = await request('/api/roles');
  assert.equal(roles.data.length, 2);
  assert.ok(roles.data.every((role) => !Object.hasOwn(role, 'password')));
  const removed = await request(`/api/roles/${otherRole.data.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const removeLastManager = await request(`/api/roles/${created.data.id}`, { method: 'DELETE' });
  assert.equal(removeLastManager.status, 409);
  assert.notEqual(
    application.db.prepare('SELECT password_hash FROM roles WHERE id = ?').get(created.data.id).password_hash,
    'mypass123',
  );
});

test('roles and password credentials survive a service restart', async () => {
  const created = await request('/api/roles', {
    method: 'POST',
    body: {
      user: 'manager',
      password: 'private-pass',
      role: 'manager',
      tabs: ['Manage roles'],
    },
  });
  assert.equal(created.status, 201);

  await application.close();
  application = await createApplication({ dbPath });
  const address = await application.listen(0);
  baseUrl = `http://127.0.0.1:${address.port}`;

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { user: 'manager', password: 'private-pass' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.role, 'manager');
});

test('roles reject unrecognized tabs and prevent removing the final role manager', async () => {
  const invalidTabs = await request('/api/roles', {
    method: 'POST',
    body: {
      user: 'manager',
      password: 'password',
      role: 'manager',
      tabs: ['Order menu'],
    },
  });
  assert.equal(invalidTabs.status, 400);

  const manager = await request('/api/roles', {
    method: 'POST',
    body: {
      user: 'manager',
      password: 'password',
      role: 'manager',
      tabs: ['Manage roles'],
    },
  });
  assert.equal(manager.status, 201);
  const removeAccess = await request(`/api/roles/${manager.data.id}`, {
    method: 'PATCH',
    body: { tabs: [] },
  });
  assert.equal(removeAccess.status, 409);
});

test('existing restaurant databases gain the bill archive column on startup', async () => {
  await application.close();
  const SQL = await initSqlJs();
  const legacyDb = new SQL.Database();
  legacyDb.exec(`
    CREATE TABLE menu_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      table_number TEXT NOT NULL,
      guest_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO menu_items (name, category, price_cents, updated_at)
    VALUES ('Legacy dish', 'Mains', 1000, '2026-01-01T00:00:00.000Z');
  `);
  fs.writeFileSync(dbPath, Buffer.from(legacyDb.export()));
  legacyDb.close();

  application = await createApplication({ dbPath });
  const address = await application.listen(0);
  baseUrl = `http://127.0.0.1:${address.port}`;

  const { data: menu } = await request('/api/menu');
  assert.equal(menu.length, 1);
  assert.equal(menu[0].name, 'Legacy dish');
  assert.equal(menu[0].archived, false);
  const archiveColumn = application.db.prepare('PRAGMA table_info(orders)').all()
    .find((column) => column.name === 'archived_at');
  assert.ok(archiveColumn);
});

test('orders enforce kitchen status transitions and record split payments atomically', async () => {
  const { data: menu } = await request('/api/menu');
  const { data: order } = await request('/api/orders', {
    method: 'POST',
    body: {
      tableNumber: '8',
      guestName: 'Guest',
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

test('bulk bill cleanup archives only closed paid bills and allows restoring history', async () => {
  const { data: menu } = await request('/api/menu');
  const { data: paidOrder } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '5', guestName: 'Guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  const { data: openOrder } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '6', guestName: 'Other Guest', items: [{ menuItemId: menu[1].id, quantity: 1 }] },
  });

  for (const status of ['preparing', 'ready', 'served']) {
    await request(`/api/orders/${paidOrder.id}/status`, { method: 'PATCH', body: { status } });
  }
  await request(`/api/orders/${paidOrder.id}/payments`, {
    method: 'POST',
    body: { method: 'cash', payments: [{ amountCents: paidOrder.totalCents }] },
  });
  await request(`/api/orders/${paidOrder.id}/status`, {
    method: 'PATCH',
    body: { status: 'closed' },
  });

  const cleanup = await request('/api/orders/archive-paid', { method: 'POST' });
  assert.equal(cleanup.status, 200);
  assert.equal(cleanup.data.count, 1);
  assert.equal(cleanup.data.orders[0].id, paidOrder.id);
  assert.ok(cleanup.data.orders[0].archived_at);

  const { data: activeOrders } = await request('/api/orders');
  assert.equal(activeOrders.some((order) => order.id === paidOrder.id), false);
  assert.equal(activeOrders.some((order) => order.id === openOrder.id), true);
  const { data: archivedOrders } = await request('/api/orders/archived');
  assert.equal(archivedOrders.length, 1);
  assert.equal(archivedOrders[0].dueCents, 0);

  const notEligible = await request(`/api/orders/${openOrder.id}/archive`, {
    method: 'PATCH',
    body: { archived: true },
  });
  assert.equal(notEligible.status, 409);

  const restored = await request(`/api/orders/${paidOrder.id}/archive`, {
    method: 'PATCH',
    body: { archived: false },
  });
  assert.equal(restored.data.archived_at, null);
  const { data: restoredActiveOrders } = await request('/api/orders');
  assert.equal(restoredActiveOrders.some((order) => order.id === paidOrder.id), true);
});

test('permanent archived bill removal deletes bill records and rejects non-archived bills', async () => {
  const { data: menu } = await request('/api/menu');
  const { data: archivedOrder } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '9', guestName: 'Guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  for (const status of ['preparing', 'ready', 'served']) {
    await request(`/api/orders/${archivedOrder.id}/status`, { method: 'PATCH', body: { status } });
  }
  await request(`/api/orders/${archivedOrder.id}/payments`, {
    method: 'POST',
    body: { method: 'cash', payments: [{ amountCents: archivedOrder.totalCents }] },
  });
  await request(`/api/orders/${archivedOrder.id}/status`, { method: 'PATCH', body: { status: 'closed' } });
  await request(`/api/orders/${archivedOrder.id}/archive`, {
    method: 'PATCH',
    body: { archived: true },
  });

  const rejected = await request('/api/orders/archived', {
    method: 'DELETE',
    body: { all: false, ids: [archivedOrder.id + 1000] },
  });
  assert.equal(rejected.status, 409);

  const removed = await request('/api/orders/archived', {
    method: 'DELETE',
    body: { all: false, ids: [archivedOrder.id] },
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.count, 1);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM orders WHERE id = ?').get(archivedOrder.id).count, 0);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(archivedOrder.id).count, 0);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM payments WHERE order_id = ?').get(archivedOrder.id).count, 0);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM payment_allocations').get().count, 0);
});

test('sold-out menu items cannot be ordered and item-based payments cannot be duplicated', async () => {
  const { data: menu } = await request('/api/menu');
  await request(`/api/menu/${menu[0].id}`, {
    method: 'PATCH',
    body: { available: false },
  });
  const unavailableOrder = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', guestName: 'Guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  assert.equal(unavailableOrder.status, 409);

  const { data: order } = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '3', guestName: 'Guest', items: [{ menuItemId: menu[1].id, quantity: 1 }] },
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

test('served orders can be permanently removed individually or all at once', async () => {
  const { data: menu } = await request('/api/menu');
  const createOrder = async (tableNumber) => {
    const created = await request('/api/orders', {
      method: 'POST',
      body: { tableNumber, guestName: `Guest ${tableNumber}`, items: [{ menuItemId: menu[0].id, quantity: 1 }] },
    });
    for (const status of ['preparing', 'ready', 'served']) {
      await request(`/api/orders/${created.data.id}/status`, {
        method: 'PATCH',
        body: { status },
      });
    }
    return created.data;
  };
  const first = await createOrder('10');
  const second = await createOrder('11');
  await request(`/api/orders/${first.id}/payments`, {
    method: 'POST',
    body: { method: 'cash', payments: [{ itemIds: [first.items[0].id] }] },
  });

  const removed = await request('/api/orders/served', {
    method: 'DELETE',
    body: { ids: [first.id] },
  });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data.ids, [first.id]);
  assert.equal(removed.data.billsPreserved, true);
  assert.ok(application.db.prepare('SELECT kitchen_removed_at FROM orders WHERE id = ?').get(first.id).kitchen_removed_at);
  assert.ok(application.db.prepare('SELECT id FROM orders WHERE id = ?').get(first.id));
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(first.id).count, 1);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM payments WHERE order_id = ?').get(first.id).count, 1);

  const { data: activeOrders } = await request('/api/orders');
  assert.equal(activeOrders.some((order) => order.id === first.id), true);
  assert.equal(activeOrders.some((order) => order.id === second.id), true);

  const removedAll = await request('/api/orders/served', {
    method: 'DELETE',
    body: { all: true },
  });
  assert.equal(removedAll.status, 200);
  assert.deepEqual(removedAll.data.ids, [second.id]);
  assert.equal(application.db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(second.id).count, 1);
});

test('removing a non-served order is rejected', async () => {
  const { data: menu } = await request('/api/menu');
  const created = await request('/api/orders', {
    method: 'POST',
    body: { tableNumber: '12', guestName: 'Guest', items: [{ menuItemId: menu[0].id, quantity: 1 }] },
  });
  const removed = await request('/api/orders/served', {
    method: 'DELETE',
    body: { ids: [created.data.id] },
  });
  assert.equal(removed.status, 409);
});
