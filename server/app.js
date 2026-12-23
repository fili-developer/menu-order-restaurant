const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const initSqlJs = require('sql.js');
const { Server } = require('socket.io');

const initialMenu = [
  //['', 'Starters', '', 0],
  ['Tacos Pastor', 'Mains', 'Pastor', 2000],
  ['Tacos Asada, Chorizo, Combinado', 'Mains', 'Asada, Chorizo, Combinado', 2300],
  ['Lonches Pastor', 'Mains', 'Pastor', 8000],
  ['Lonches Asada', 'Mains', 'Asada', 8000],
  ['Lonches Chorizo', 'Mains', 'Chorizo', 8000],
  ['Lonches Combinado', 'Mains', 'Combinado', 8000],
  ['Lonches Agregar queso', 'Mains', 'Queso', 8000],
  ['Jericalla, Flan, Gelatina o arroz con leche', 'Desserts', '', 4500],
  ['Agua o tepache chico', 'Drinks', '', 3300],
  ['Agua o tepache grande', 'Drinks', '', 6000],
  ['Refresco', 'Drinks', '', 3300],
  ['Cerveza', 'Drinks', '', 5000]
];

const transitions = {
  submitted: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['served'],
  served: ['closed'],
  closed: [],
  cancelled: [],
};
const manageableTabs = ['Kitchen', 'Menu management', 'Bill management', 'Manage roles'];
const passwordHashLength = 64;

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, passwordHashLength).toString('hex');
}

function publicRole(role) {
  return {
    id: role.id,
    user: role.user,
    role: role.role,
    tabs: JSON.parse(role.tabs),
  };
}

async function createApplication({ dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'restaurant.sqlite') } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const SQL = await initSqlJs();
  const sqlite = fs.existsSync(dbPath)
    ? new SQL.Database(fs.readFileSync(dbPath))
    : new SQL.Database();
  sqlite.run('PRAGMA foreign_keys = ON');

  let transactionDepth = 0;
  function syncDirectory(directoryPath) {
    let directoryDescriptor;
    try {
      directoryDescriptor = fs.openSync(directoryPath, 'r');
      fs.fsyncSync(directoryDescriptor);
    } catch (error) {
      if (!['EINVAL', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
    } finally {
      if (directoryDescriptor !== undefined) fs.closeSync(directoryDescriptor);
    }
  }

  function persist() {
    if (transactionDepth > 0) return;
    const temporaryPath = `${dbPath}.tmp-${process.pid}`;
    let temporaryDescriptor;
    try {
      temporaryDescriptor = fs.openSync(temporaryPath, 'w');
      fs.writeFileSync(temporaryDescriptor, Buffer.from(sqlite.export()));
      fs.fsyncSync(temporaryDescriptor);
      fs.closeSync(temporaryDescriptor);
      temporaryDescriptor = undefined;
      fs.renameSync(temporaryPath, dbPath);
      syncDirectory(path.dirname(dbPath));
    } catch (error) {
      if (temporaryDescriptor !== undefined) fs.closeSync(temporaryDescriptor);
      try {
        fs.unlinkSync(temporaryPath);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') throw cleanupError;
      }
      throw error;
    }
  }

  const db = {
    exec(sql) {
      sqlite.exec(sql);
      persist();
    },
    prepare(sql) {
      return {
        get(...parameters) {
          const statement = sqlite.prepare(sql);
          try {
            statement.bind(parameters);
            return statement.step() ? statement.getAsObject() : undefined;
          } finally {
            statement.free();
          }
        },
        all(...parameters) {
          const statement = sqlite.prepare(sql);
          try {
            statement.bind(parameters);
            const rows = [];
            while (statement.step()) rows.push(statement.getAsObject());
            return rows;
          } finally {
            statement.free();
          }
        },
        run(...parameters) {
          sqlite.run(sql, parameters);
          const changes = sqlite.getRowsModified();
          const result = sqlite.exec('SELECT last_insert_rowid() AS id');
          persist();
          return {
            changes,
            lastInsertRowid: result.length ? Number(result[0].values[0][0]) : 0,
          };
        },
      };
    },
    transaction(callback) {
      return (...parameters) => {
        sqlite.run('BEGIN IMMEDIATE');
        transactionDepth += 1;
        let result;
        try {
          result = callback(...parameters);
          sqlite.run('COMMIT');
        } catch (error) {
          sqlite.run('ROLLBACK');
          transactionDepth -= 1;
          throw error;
        }
        transactionDepth -= 1;
        persist();
        return result;
      };
    },
    close() {
      persist();
      sqlite.close();
    },
  };

  db.exec(`
    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL CHECK (price_cents > 0),
      available INTEGER NOT NULL DEFAULT 1,
      archived INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      table_number TEXT NOT NULL,
      guest_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      kitchen_removed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      notes TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      method TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payment_allocations (
      payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      PRIMARY KEY (payment_id, order_item_id)
    );
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY,
      user TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL,
      tabs TEXT NOT NULL
    );
  `);
  const menuColumns = db.prepare('PRAGMA table_info(menu_items)').all();
  if (!menuColumns.some((column) => column.name === 'archived')) {
    db.exec('ALTER TABLE menu_items ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  }
  const orderColumns = db.prepare('PRAGMA table_info(orders)').all();
  if (!orderColumns.some((column) => column.name === 'archived_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN archived_at TEXT');
  }
  if (!orderColumns.some((column) => column.name === 'kitchen_removed_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN kitchen_removed_at TEXT');
  }

  const menuCount = db.prepare('SELECT COUNT(*) AS count FROM menu_items').get().count;
  if (menuCount === 0) {
    const insertItem = db.prepare(`
      INSERT INTO menu_items (name, category, description, price_cents, available, updated_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `);
    const seedMenu = db.transaction(() => {
      for (const [name, category, description, price] of initialMenu) {
        insertItem.run(name, category, description, price, new Date().toISOString());
      }
    });
    seedMenu();
  }

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: process.env.CLIENT_ORIGIN || 'http://localhost:3000' },
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const allowedOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:3000';
    if (origin === allowedOrigin || origin === 'http://127.0.0.1:3000') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  function getOrder(orderId) {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return null;
    const items = db.prepare(`
      SELECT oi.*,
        oi.unit_price_cents * oi.quantity AS total_cents,
        COALESCE((SELECT SUM(pa.amount_cents)
          FROM payment_allocations pa WHERE pa.order_item_id = oi.id), 0) AS paid_cents
      FROM order_items oi WHERE oi.order_id = ? ORDER BY oi.id
    `).all(orderId);
    const payments = db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id').all(orderId);
    const totalCents = items.reduce((sum, item) => sum + item.total_cents, 0);
    const paidCents = payments.reduce((sum, payment) => sum + payment.amount_cents, 0);
    return { ...order, items, payments, totalCents, paidCents, dueCents: totalCents - paidCents };
  }

  function allOrders(archived = false) {
    const query = archived
      ? 'SELECT id FROM orders WHERE archived_at IS NOT NULL ORDER BY created_at DESC, id DESC'
      : 'SELECT id FROM orders WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC';
    return db.prepare(query)
      .all()
      .map(({ id }) => getOrder(id));
  }

  function normalizeGuestName(name) {
    return typeof name === 'string' ? name.trim().toLowerCase() : '';
  }

  function mergeOrdersByTableAndGuestName() {
    const groups = new Map();
    for (const order of db.prepare('SELECT * FROM orders ORDER BY id').all()) {
      const guestName = normalizeGuestName(order.guest_name);
      const tableNumber = String(order.table_number).trim();
      const key = `${tableNumber}\0${guestName}`;
      db.prepare('UPDATE orders SET guest_name = ?, updated_at = ? WHERE id = ?')
        .run(guestName, order.updated_at, order.id);
      if (guestName && order.status === 'submitted') {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(order);
      }
    }

    for (const matchingOrders of groups.values()) {
      if (matchingOrders.length < 2) continue;
      const keeper = matchingOrders[0];
      for (const duplicate of matchingOrders.slice(1)) {
        db.prepare('UPDATE order_items SET order_id = ? WHERE order_id = ?').run(keeper.id, duplicate.id);
        db.prepare('UPDATE payments SET order_id = ? WHERE order_id = ?').run(keeper.id, duplicate.id);
        db.prepare('DELETE FROM orders WHERE id = ?').run(duplicate.id);
      }

      const statuses = matchingOrders.map((order) => order.status);
      const status = 'submitted';
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, new Date().toISOString(), keeper.id);
    }
  }

  mergeOrdersByTableAndGuestName();

  function sendError(res, status, message) {
    return res.status(status).json({ error: message });
  }

  function validateRole(body, current, requirePassword = false) {
    const user = body.user ?? current?.user;
    const role = body.role ?? current?.role;
    const tabs = body.tabs ?? (current ? JSON.parse(current.tabs) : undefined);
    const password = body.password;

    if (typeof user !== 'string' || !user.trim() || user.trim().length > 80
      || typeof role !== 'string' || !role.trim() || role.trim().length > 80
      || !Array.isArray(tabs) || tabs.some((tab) => !manageableTabs.includes(tab))
      || new Set(tabs).size !== tabs.length
      || (requirePassword && (typeof password !== 'string' || !password))
      || (password !== undefined && (typeof password !== 'string' || password.length > 200))) {
      return null;
    }

    return {
      user: user.trim(),
      role: role.trim(),
      tabs,
      password,
    };
  }

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  app.post('/api/auth/login', (req, res) => {
    const { user, password } = req.body || {};
    if (typeof user !== 'string' || typeof password !== 'string') {
      return sendError(res, 400, 'Enter a user name and password.');
    }
    const account = db.prepare('SELECT * FROM roles WHERE user = ?').get(user.trim());
    if (!account) return sendError(res, 401, 'The user name or password is incorrect.');

    const suppliedHash = Buffer.from(hashPassword(password, account.password_salt), 'hex');
    const storedHash = Buffer.from(account.password_hash, 'hex');
    if (suppliedHash.length !== storedHash.length || !crypto.timingSafeEqual(suppliedHash, storedHash)) {
      return sendError(res, 401, 'The user name or password is incorrect.');
    }
    res.json(publicRole(account));
  });

  app.get('/api/roles', (_req, res) => {
    const roles = db.prepare('SELECT id, user, role, tabs FROM roles ORDER BY user COLLATE NOCASE').all();
    res.json(roles.map(publicRole));
  });

  app.post('/api/roles', (req, res) => {
    const role = validateRole(req.body || {}, null, true);
    if (!role) return sendError(res, 400, 'Provide a user, password, role, and valid tabs.');
    const roleCount = db.prepare('SELECT COUNT(*) AS count FROM roles').get().count;
    if (roleCount === 0 && !role.tabs.includes('Manage roles')) {
      return sendError(res, 400, 'The first role must include Manage roles so roles can be administered.');
    }
    const passwordSalt = crypto.randomBytes(16).toString('hex');
    try {
      const result = db.prepare(`
        INSERT INTO roles (user, password_hash, password_salt, role, tabs)
        VALUES (?, ?, ?, ?, ?)
      `).run(role.user, hashPassword(role.password, passwordSalt), passwordSalt,
        role.role, JSON.stringify(role.tabs));
      const created = db.prepare('SELECT id, user, role, tabs FROM roles WHERE id = ?')
        .get(result.lastInsertRowid);
      res.status(201).json(publicRole(created));
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return sendError(res, 409, 'A role with that user name already exists.');
      }
      throw error;
    }
  });

  app.patch('/api/roles/:id', (req, res) => {
    const id = Number(req.params.id);
    const current = db.prepare('SELECT * FROM roles WHERE id = ?').get(id);
    if (!Number.isSafeInteger(id) || !current) return sendError(res, 404, 'Role not found.');
    const role = validateRole(req.body || {}, current);
    if (!role) return sendError(res, 400, 'Role fields or tabs are invalid.');
    const currentTabs = JSON.parse(current.tabs);
    if (currentTabs.includes('Manage roles') && !role.tabs.includes('Manage roles')) {
      const managers = db.prepare("SELECT COUNT(*) AS count FROM roles WHERE tabs LIKE '%\"Manage roles\"%'").get().count;
      if (managers <= 1) return sendError(res, 409, 'At least one role must retain Manage roles access.');
    }

    const passwordSalt = role.password ? crypto.randomBytes(16).toString('hex') : current.password_salt;
    const passwordHash = role.password ? hashPassword(role.password, passwordSalt) : current.password_hash;
    try {
      db.prepare(`
        UPDATE roles SET user = ?, password_hash = ?, password_salt = ?, role = ?, tabs = ?
        WHERE id = ?
      `).run(role.user, passwordHash, passwordSalt, role.role, JSON.stringify(role.tabs), id);
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return sendError(res, 409, 'A role with that user name already exists.');
      }
      throw error;
    }
    res.json(publicRole(db.prepare('SELECT id, user, role, tabs FROM roles WHERE id = ?').get(id)));
  });

  app.delete('/api/roles/:id', (req, res) => {
    const id = Number(req.params.id);
    const current = db.prepare('SELECT * FROM roles WHERE id = ?').get(id);
    if (!Number.isSafeInteger(id) || !current) return sendError(res, 404, 'Role not found.');
    if (JSON.parse(current.tabs).includes('Manage roles')) {
      const managers = db.prepare("SELECT COUNT(*) AS count FROM roles WHERE tabs LIKE '%\"Manage roles\"%'").get().count;
      if (managers <= 1) return sendError(res, 409, 'At least one role must retain Manage roles access.');
    }
    db.prepare('DELETE FROM roles WHERE id = ?').run(id);
    res.json({ id });
  });

  app.get('/api/menu', (_req, res) => {
    const items = db.prepare('SELECT * FROM menu_items WHERE archived = 0 ORDER BY category, name').all()
      .map((item) => ({ ...item, available: Boolean(item.available), archived: Boolean(item.archived) }));
    res.json(items);
  });

  app.get('/api/menu/manage', (_req, res) => {
    const items = db.prepare('SELECT * FROM menu_items ORDER BY archived, category, name').all()
      .map((item) => ({ ...item, available: Boolean(item.available), archived: Boolean(item.archived) }));
    res.json(items);
  });

  app.post('/api/menu', (req, res) => {
    const { name, category, description = '', priceCents } = req.body || {};
    if (typeof name !== 'string' || !name.trim()
      || typeof category !== 'string' || !category.trim()
      || !Number.isSafeInteger(priceCents) || priceCents <= 0
      || typeof description !== 'string') {
      return sendError(res, 400, 'Provide a name, category, description, and positive price in cents.');
    }
    const result = db.prepare(`
      INSERT INTO menu_items (name, category, description, price_cents, available, updated_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `).run(name.trim(), category.trim(), description.trim(), priceCents, new Date().toISOString());
    const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(result.lastInsertRowid);
    io.emit('menu:updated');
    res.status(201).json({ ...item, available: Boolean(item.available), archived: Boolean(item.archived) });
  });

  app.patch('/api/menu/:id', (req, res) => {
    const id = Number(req.params.id);
    const current = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    if (!Number.isSafeInteger(id) || !current) return sendError(res, 404, 'Menu item not found.');

    const changes = req.body || {};
    const next = {
      name: changes.name ?? current.name,
      category: changes.category ?? current.category,
      description: changes.description ?? current.description,
      priceCents: changes.priceCents ?? current.price_cents,
      available: changes.available ?? Boolean(current.available),
      archived: changes.archived ?? Boolean(current.archived),
    };
    if (typeof next.name !== 'string' || !next.name.trim()
      || typeof next.category !== 'string' || !next.category.trim()
      || typeof next.description !== 'string'
      || !Number.isSafeInteger(next.priceCents) || next.priceCents <= 0
      || typeof next.available !== 'boolean'
      || typeof next.archived !== 'boolean') {
      return sendError(res, 400, 'Menu item fields are invalid.');
    }
    db.prepare(`
      UPDATE menu_items
      SET name = ?, category = ?, description = ?, price_cents = ?, available = ?, archived = ?, updated_at = ?
      WHERE id = ?
    `).run(next.name.trim(), next.category.trim(), next.description.trim(),
      next.priceCents, Number(next.available), Number(next.archived), new Date().toISOString(), id);
    const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    io.emit('menu:updated');
    res.json({ ...item, available: Boolean(item.available), archived: Boolean(item.archived) });
  });

  app.delete('/api/menu/:id', (req, res) => {
    const id = Number(req.params.id);
    const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    if (!Number.isSafeInteger(id) || !item) return sendError(res, 404, 'Menu item not found.');
    db.prepare('UPDATE menu_items SET archived = 1, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
    const archivedItem = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    io.emit('menu:updated');
    res.json({ ...archivedItem, available: Boolean(archivedItem.available), archived: true });
  });

  app.delete('/api/menu/:id/permanent', (req, res) => {
    const id = Number(req.params.id);
    const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    if (!Number.isSafeInteger(id) || !item) return sendError(res, 404, 'Menu item not found.');
    db.prepare('DELETE FROM menu_items WHERE id = ?').run(id);
    io.emit('menu:updated');
    res.json({ id });
  });

  app.get('/api/orders', (_req, res) => res.json(allOrders()));

  app.get('/api/orders/archived', (_req, res) => res.json(allOrders(true)));

  app.post('/api/orders/archive-paid', (_req, res) => {
    const eligibleOrders = allOrders().filter((order) => order.status === 'closed' && order.dueCents === 0);
    if (eligibleOrders.length === 0) return res.json({ count: 0, orders: [] });

    const archivedAt = new Date().toISOString();
    const updateArchive = db.prepare(`
      UPDATE orders SET archived_at = ?, updated_at = ?
      WHERE id = ? AND status = 'closed' AND archived_at IS NULL
    `);
    const archiveOrders = db.transaction(() => {
      for (const order of eligibleOrders) updateArchive.run(archivedAt, archivedAt, order.id);
    });
    archiveOrders();
    const archivedOrders = eligibleOrders.map((order) => getOrder(order.id));
    for (const order of archivedOrders) io.emit('order:updated', order);
    res.json({ count: archivedOrders.length, orders: archivedOrders });
  });

  app.delete('/api/orders/served', (req, res) => {
    const { all = false, ids } = req.body || {};
    if (all !== true && (!Array.isArray(ids) || ids.length === 0)) {
      return sendError(res, 400, 'Choose served orders or request removal of all served orders.');
    }
    if (all !== true && ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
      return sendError(res, 400, 'Order ids must be positive integers.');
    }

    const removeIds = all
      ? db.prepare("SELECT id FROM orders WHERE status = 'served' AND kitchen_removed_at IS NULL").all().map((order) => order.id)
      : [...new Set(ids)];
    if (!all) {
      for (const id of removeIds) {
        const order = db.prepare('SELECT id, status FROM orders WHERE id = ?').get(id);
        if (!order) return sendError(res, 404, `Order #${id} not found.`);
        if (order.status !== 'served') return sendError(res, 409, `Only served orders can be removed. Order #${id} is ${order.status}.`);
      }
    }

    const removedAt = new Date().toISOString();
    const hideFromKitchen = db.prepare(`
      UPDATE orders SET kitchen_removed_at = ?, updated_at = ?
      WHERE id = ? AND status = 'served'
    `);
    const hideOrders = db.transaction(() => {
      for (const id of removeIds) hideFromKitchen.run(removedAt, removedAt, id);
    });
    hideOrders();
    for (const id of removeIds) {
      const updated = getOrder(id);
      io.emit('order:updated', updated);
    }
    res.json({ count: removeIds.length, ids: removeIds, billsPreserved: true });
  });

  app.delete('/api/orders/archived', (req, res) => {
    const { all = false, ids } = req.body || {};
    if (all !== true && (!Array.isArray(ids) || ids.length === 0)) {
      return sendError(res, 400, 'Choose archived bills or request removal of all archived bills.');
    }
    if (all !== true && ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
      return sendError(res, 400, 'Archived bill ids must be positive integers.');
    }

    const removeIds = all
      ? db.prepare('SELECT id FROM orders WHERE archived_at IS NOT NULL').all().map((order) => order.id)
      : [...new Set(ids)];
    if (!all) {
      const nonArchived = removeIds.filter((id) => {
        const order = db.prepare('SELECT archived_at FROM orders WHERE id = ?').get(id);
        return !order || order.archived_at === null;
      });
      if (nonArchived.length > 0) {
        return sendError(res, 409, 'Only archived bills can be permanently removed.');
      }
    }

    const deleteOrder = db.prepare('DELETE FROM orders WHERE id = ? AND archived_at IS NOT NULL');
    const permanentlyRemove = db.transaction(() => {
      for (const id of removeIds) deleteOrder.run(id);
    });
    permanentlyRemove();
    for (const id of removeIds) io.emit('order:deleted', { id });
    res.json({ count: removeIds.length, ids: removeIds });
  });

  app.patch('/api/orders/:id/archive', (req, res) => {
    const id = Number(req.params.id);
    const order = getOrder(id);
    if (!order) return sendError(res, 404, 'Order not found.');
    const { archived } = req.body || {};
    if (typeof archived !== 'boolean') return sendError(res, 400, 'Archived must be true or false.');
    if (archived && (order.status !== 'closed' || order.dueCents !== 0)) {
      return sendError(res, 409, 'Only closed, fully paid bills can be archived.');
    }

    const archivedAt = archived ? (order.archived_at || new Date().toISOString()) : null;
    db.prepare('UPDATE orders SET archived_at = ?, updated_at = ? WHERE id = ?')
      .run(archivedAt, new Date().toISOString(), id);
    const updated = getOrder(id);
    io.emit('order:updated', updated);
    res.json(updated);
  });

  app.post('/api/orders', (req, res) => {
    const { tableNumber, guestName = '', items } = req.body || {};
    const normalizedGuestName = normalizeGuestName(guestName);
    if ((typeof tableNumber !== 'string' && typeof tableNumber !== 'number')
      || !String(tableNumber).trim()
      || typeof guestName !== 'string'
      || !normalizedGuestName
      || !Array.isArray(items) || items.length === 0) {
      return sendError(res, 400, 'A table, guest name, and at least one order item are required.');
    }
    if (items.some((item) => !item || typeof item !== 'object'
      || !Number.isSafeInteger(item.menuItemId)
      || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 50
      || (item.notes !== undefined && typeof item.notes !== 'string'))) {
      return sendError(res, 400, 'Each order item must have a valid menu item, quantity, and optional note.');
    }

    const now = new Date().toISOString();
    try {
      const createOrder = db.transaction(() => {
        mergeOrdersByTableAndGuestName();
        const normalizedTableNumber = String(tableNumber).trim();
        let orderId = db.prepare(`
          SELECT id FROM orders
          WHERE trim(table_number) = ? AND lower(trim(guest_name)) = ?
            AND status = 'submitted'
          ORDER BY id LIMIT 1
        `).get(normalizedTableNumber, normalizedGuestName)?.id;
        if (!orderId) {
          const orderResult = db.prepare(`
            INSERT INTO orders (table_number, guest_name, status, created_at, updated_at)
            VALUES (?, ?, 'submitted', ?, ?)
          `).run(normalizedTableNumber, normalizedGuestName, now, now);
          orderId = Number(orderResult.lastInsertRowid);
        } else {
          db.prepare('UPDATE orders SET guest_name = ?, updated_at = ? WHERE id = ?')
            .run(normalizedGuestName, now, orderId);
        }
        const insertOrderItem = db.prepare(`
          INSERT INTO order_items (order_id, menu_item_id, item_name, unit_price_cents, quantity, notes)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const requestedItem of items) {
          const menuItem = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(requestedItem.menuItemId);
          if (!menuItem || !menuItem.available || menuItem.archived) {
            throw Object.assign(new Error('One or more selected dishes are no longer available.'), { status: 409 });
          }
          insertOrderItem.run(orderId, menuItem.id, menuItem.name,
            menuItem.price_cents, requestedItem.quantity, (requestedItem.notes || '').trim());
        }
        return Number(orderId);
      });
      const id = createOrder();
      const order = getOrder(id);
      io.emit('order:updated', order);
      res.status(201).json(order);
    } catch (error) {
      if (error.status) return sendError(res, error.status, error.message);
      throw error;
    }
  });

  app.patch('/api/orders/:id/status', (req, res) => {
    const id = Number(req.params.id);
    const order = getOrder(id);
    if (!order) return sendError(res, 404, 'Order not found.');
    const { status } = req.body || {};
    if (!transitions[order.status]?.includes(status)) {
      return sendError(res, 409, `Cannot change an order from ${order.status} to ${status}.`);
    }
    if (status === 'cancelled' && order.paidCents > 0) {
      return sendError(res, 409, 'Record a refund before cancelling an order with payments.');
    }
    if (status === 'closed' && order.dueCents !== 0) {
      return sendError(res, 409, 'The bill must be fully paid before closing the order.');
    }
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, new Date().toISOString(), id);
    const updated = getOrder(id);
    io.emit('order:updated', updated);
    if (status === 'ready') io.emit('order:ready', updated);
    res.json(updated);
  });

  app.post('/api/orders/:id/payments', (req, res) => {
    const id = Number(req.params.id);
    const order = getOrder(id);
    if (!order) return sendError(res, 404, 'Order not found.');
    if (order.status === 'cancelled' || order.status === 'closed') {
      return sendError(res, 409, 'This order cannot accept payments.');
    }
    const { method, payments } = req.body || {};
    if (!['cash', 'card_terminal', 'other'].includes(method)) {
      return sendError(res, 400, 'Payment method must be cash, card_terminal, or other.');
    }
    if (!Array.isArray(payments) || payments.length === 0
      || payments.some((payment) => !payment || typeof payment !== 'object')) {
      return sendError(res, 400, 'At least one payment amount is required.');
    }

    try {
      const recordPayments = db.transaction(() => {
        let current = getOrder(id);
        const createdIds = [];
        for (const payment of payments) {
          let allocations;
          let amountCents;
          if (Array.isArray(payment.itemIds)) {
            if (payment.itemIds.length === 0
              || payment.itemIds.some((itemId) => !Number.isSafeInteger(itemId))) {
              throw Object.assign(new Error('Choose at least one valid unpaid item.'), { status: 400 });
            }
            const uniqueIds = [...new Set(payment.itemIds)];
            allocations = uniqueIds.map((itemId) => {
              const item = current.items.find((candidate) => candidate.id === itemId);
              if (!item || item.total_cents <= item.paid_cents) {
                throw Object.assign(new Error('An item is not part of this bill or is already paid.'), { status: 409 });
              }
              return { orderItemId: item.id, amountCents: item.total_cents - item.paid_cents };
            });
            amountCents = allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
          } else {
            amountCents = payment.amountCents;
            if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
              throw Object.assign(new Error('Payment amount must be a positive number of cents.'), { status: 400 });
            }
            let remaining = amountCents;
            allocations = [];
            for (const item of current.items) {
              const itemDue = item.total_cents - item.paid_cents;
              if (itemDue <= 0) continue;
              const allocated = Math.min(itemDue, remaining);
              if (allocated > 0) allocations.push({ orderItemId: item.id, amountCents: allocated });
              remaining -= allocated;
              if (remaining === 0) break;
            }
            if (remaining > 0) {
              throw Object.assign(new Error('Payment exceeds the remaining bill balance.'), { status: 409 });
            }
          }
          if (amountCents > current.dueCents) {
            throw Object.assign(new Error('Payment exceeds the remaining bill balance.'), { status: 409 });
          }
          const result = db.prepare(`
            INSERT INTO payments (order_id, amount_cents, method, created_at)
            VALUES (?, ?, ?, ?)
          `).run(id, amountCents, method, new Date().toISOString());
          const insertAllocation = db.prepare(`
            INSERT INTO payment_allocations (payment_id, order_item_id, amount_cents)
            VALUES (?, ?, ?)
          `);
          for (const allocation of allocations) {
            insertAllocation.run(result.lastInsertRowid, allocation.orderItemId, allocation.amountCents);
          }
          createdIds.push(Number(result.lastInsertRowid));
          current = getOrder(id);
        }
        return createdIds;
      });
      const paymentIds = recordPayments();
      const updated = getOrder(id);
      io.emit('order:updated', updated);
      res.status(201).json({ order: updated, payments: updated.payments.filter((payment) => paymentIds.includes(payment.id)) });
    } catch (error) {
      if (error.status) return sendError(res, error.status, error.message);
      if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
        return sendError(res, 409, 'An item has already been paid.');
      }
      throw error;
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const buildPath = path.join(__dirname, '..', 'build');
    app.use(express.static(buildPath));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(buildPath, 'index.html')));
  }

  app.use((error, _req, res, _next) => {
    console.error(error);
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  return {
    app,
    server,
    io,
    db,
    listen: (port = Number(process.env.PORT) || 3001) => new Promise((resolve) => {
      server.listen(port, () => resolve(server.address()));
    }),
    close: () => new Promise((resolve, reject) => {
      io.close((error) => {
        db.close();
        if (error) reject(error);
        else resolve();
      });
    }),
  };
}

module.exports = { createApplication };
