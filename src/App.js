import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { api, formatMoney, socket } from './services/api';
import { downloadBillsPdf } from './services/pdf';
import { appName } from './config/appName';

const categories = ['All', 'Starters', 'Mains', 'Desserts', 'Drinks'];
const staffTabs = [
  { view: 'kitchen', label: 'Kitchen' },
  { view: 'menu', label: 'Menu management' },
  { view: 'bills', label: 'Bill management' },
  { view: 'roles', label: 'Manage roles' },
];
const categoryOrder = { Starters: 0, Mains: 1, Desserts: 2, Drinks: 3 };
const statusLabels = {
  submitted: 'New order',
  preparing: 'Preparing',
  ready: 'Ready for pickup',
  served: 'Served',
  closed: 'Paid & closed',
  cancelled: 'Cancelled',
};

function upsertOrder(orders, updatedOrder) {
  return [updatedOrder, ...orders.filter((order) => order.id !== updatedOrder.id)];
}

function normalizeBillName(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

function mergeBillsByTableAndName(bills) {
  const groups = new Map();
  bills.forEach((bill) => {
    const name = normalizeBillName(bill.guest_name);
    const tableNumber = String(bill.table_number).trim();
    const eligible = bill.status === 'submitted';
    const key = name && eligible ? `table:${tableNumber}\0name:${name}` : `bill:${bill.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bill);
  });

  return [...groups.values()].map((matchingBills) => {
    if (matchingBills.length === 1) return matchingBills[0];
    const keeper = matchingBills[0];
    const items = matchingBills.flatMap((bill) => bill.items || []);
    const payments = matchingBills.flatMap((bill) => bill.payments || []);
    const totalCents = items.reduce((sum, item) => sum + (item.total_cents || 0), 0);
    const paidCents = payments.reduce((sum, payment) => sum + (payment.amount_cents || 0), 0);
    return {
      ...keeper,
      guest_name: normalizeBillName(keeper.guest_name),
      items,
      payments,
      totalCents,
      paidCents,
      dueCents: totalCents - paidCents,
    };
  });
}

function sortMenu(items) {
  return [...items].sort((a, b) => (
    Number(Boolean(a.archived)) - Number(Boolean(b.archived))
    || (categoryOrder[a.category] ?? 4) - (categoryOrder[b.category] ?? 4)
    || a.name.localeCompare(b.name)
  ));
}

function App() {
  useEffect(() => {
    document.title = appName;
  }, []);

  const [view, setView] = useState('order');
  const [menu, setMenu] = useState([]);
  const [managedMenu, setManagedMenu] = useState([]);
  const [orders, setOrders] = useState([]);
  const [archivedOrders, setArchivedOrders] = useState([]);
  const [roles, setRoles] = useState([]);
  const [activeRoleId, setActiveRoleId] = useState(null);
  const [cart, setCart] = useState([]);
  const nextCartLineId = useRef(0);
  const [tableNumber, setTableNumber] = useState('1');
  const [guestName, setGuestName] = useState('');
  const [category, setCategory] = useState('All');
  const [activeOrderId, setActiveOrderId] = useState(
    () => Number(window.localStorage.getItem('restaurant-active-order')) || null,
  );
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [realtimeConnected, setRealtimeConnected] = useState(socket.connected);
  const [submitting, setSubmitting] = useState(false);

  const activeRole = roles.find((role) => role.id === activeRoleId);
  const roleManagersExist = roles.some((role) => role.tabs.includes('Manage roles'));
  const availableStaffTabs = useMemo(() => (
    roles.length === 0
      ? staffTabs
      : activeRole
        ? staffTabs.filter((tab) => activeRole.tabs.includes(tab.label))
        : []
  ), [activeRole, roles]);
  const canManageRoles = roles.length === 0
    || !roleManagersExist
    || Boolean(activeRole?.tabs.includes('Manage roles'));
  const visibleMenu = useMemo(
    () => menu.filter((item) => item.available && (category === 'All' || item.category === category)),
    [menu, category],
  );
  const cartTotal = cart.reduce((total, item) => total + item.priceCents * item.quantity, 0);

  const refresh = useCallback(async () => {
    const [nextMenu, nextManagedMenu, nextOrders, nextArchivedOrders, nextRoles] = await Promise.all([
      api.getMenu(),
      api.getManageMenu(),
      api.getOrders(),
      api.getArchivedOrders(),
      api.getRoles(),
    ]);
    setMenu(sortMenu(nextMenu));
    setManagedMenu(sortMenu(nextManagedMenu));
    setOrders(nextOrders);
    setArchivedOrders(nextArchivedOrders);
    setRoles(nextRoles);
  }, []);

  useEffect(() => {
    refresh()
      .catch((requestError) => setError(requestError.message))
      .finally(() => setLoading(false));

    const onOrderUpdated = (updatedOrder) => {
      if (updatedOrder.archived_at) {
        setOrders((current) => current.filter((order) => order.id !== updatedOrder.id));
        setArchivedOrders((current) => upsertOrder(current, updatedOrder));
      } else {
        setOrders((current) => upsertOrder(current, updatedOrder));
        setArchivedOrders((current) => current.filter((order) => order.id !== updatedOrder.id));
      }
      if (updatedOrder.id === activeOrderId && updatedOrder.status === 'ready') {
        setNotice(`Your order for table ${updatedOrder.table_number} is ready.`);
      }
    };
    const onOrderDeleted = ({ id }) => {
      setOrders((current) => current.filter((order) => order.id !== id));
      setArchivedOrders((current) => current.filter((order) => order.id !== id));
    };
    const onMenuUpdated = () => refresh().catch((requestError) => setError(requestError.message));
    const onConnect = () => {
      setRealtimeConnected(true);
      refresh().catch((requestError) => setError(requestError.message));
    };
    const onDisconnect = () => setRealtimeConnected(false);
    socket.on('order:updated', onOrderUpdated);
    socket.on('order:ready', onOrderUpdated);
    socket.on('order:deleted', onOrderDeleted);
    socket.on('menu:updated', onMenuUpdated);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('order:updated', onOrderUpdated);
      socket.off('order:ready', onOrderUpdated);
      socket.off('order:deleted', onOrderDeleted);
      socket.off('menu:updated', onMenuUpdated);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, [activeOrderId, refresh]);

  useEffect(() => {
    if (view !== 'order' && !availableStaffTabs.some((tab) => tab.view === view)) {
      setView('order');
    }
  }, [availableStaffTabs, view]);

  useEffect(() => {
    if (activeOrderId) window.localStorage.setItem('restaurant-active-order', String(activeOrderId));
  }, [activeOrderId]);

  function showError(message) {
    setError(message);
    setNotice('');
  }

  function addToCart(item) {
    nextCartLineId.current += 1;
    setCart((current) => [...current, {
      cartLineId: nextCartLineId.current,
      menuItemId: item.id,
      name: item.name,
      priceCents: item.price_cents,
      quantity: 1,
    }]);
  }

  function changeQuantity(cartLineId, change) {
    setCart((current) => current
      .map((item) => item.cartLineId === cartLineId
        ? { ...item, quantity: item.quantity + change }
        : item)
      .filter((item) => item.quantity > 0));
  }

  async function placeOrder(event) {
    event.preventDefault();
    setError('');
    const normalizedGuestName = normalizeBillName(guestName);
    setGuestName('');
    setSubmitting(true);
    try {
      const order = await api.createOrder({
        tableNumber,
        guestName: normalizedGuestName,
        items: cart.map((item) => ({ menuItemId: item.menuItemId, quantity: item.quantity })),
      });
      setOrders((current) => upsertOrder(current, order));
      setActiveOrderId(order.id);
      setCart([]);
      setNotice(`Order #${order.id} sent to the kitchen.`);
    } catch (requestError) {
      showError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function updateOrderStatus(order, status) {
    try {
      const updated = await api.updateOrderStatus(order.id, status);
      setOrders((current) => upsertOrder(current, updated));
      setError('');
      if (status === 'ready') setNotice(`Order #${order.id} is ready.`);
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function archiveOrder(order, archived) {
    try {
      const updated = await api.updateOrderArchive(order.id, archived);
      if (archived) {
        setOrders((current) => current.filter((entry) => entry.id !== updated.id));
        setArchivedOrders((current) => upsertOrder(current, updated));
      } else {
        setOrders((current) => upsertOrder(current, updated));
        setArchivedOrders((current) => current.filter((entry) => entry.id !== updated.id));
      }
      setError('');
      setNotice(archived ? `Bill #${order.id} archived.` : `Bill #${order.id} restored.`);
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function archivePaidOrders() {
    try {
      const result = await api.archivePaidOrders();
      const archivedIds = new Set(result.orders.map((order) => order.id));
      setOrders((current) => current.filter((order) => !archivedIds.has(order.id)));
      setArchivedOrders((current) => [
        ...result.orders,
        ...current.filter((order) => !archivedIds.has(order.id)),
      ]);
      setError('');
      setNotice(result.count === 1 ? 'Archived 1 paid bill.' : `Archived ${result.count} paid bills.`);
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function permanentlyRemoveArchivedOrders(payload) {
    const result = await api.removeArchivedOrders(payload);
    const removedIds = new Set(payload.all ? archivedOrders.map((order) => order.id) : payload.ids);
    setArchivedOrders((current) => current.filter((order) => !removedIds.has(order.id)));
    setError('');
    setNotice(result.count === 1 ? 'Permanently removed 1 archived bill.' : `Permanently removed ${result.count} archived bills.`);
  }

  async function removeServedOrders(payload) {
    try {
      const result = await api.removeServedOrders(payload);
      const removedIds = new Set(result.ids);
      const removedAt = new Date().toISOString();
      setOrders((current) => current.map((order) => removedIds.has(order.id)
        ? { ...order, kitchen_removed_at: removedAt }
        : order));
      setError('');
      setNotice(result.count === 1 ? 'Permanently removed 1 served order.' : `Permanently removed ${result.count} served orders.`);
      return true;
    } catch (requestError) {
      showError(requestError.message);
      return false;
    }
  }

  async function updateMenuItem(item, changes) {
    try {
      const updated = await api.updateMenuItem(item.id, changes);
      setMenu((current) => sortMenu(updated.archived
        ? current.filter((entry) => entry.id !== updated.id)
        : [...current.filter((entry) => entry.id !== updated.id), updated]));
      setManagedMenu((current) => sortMenu(current.map((entry) => entry.id === updated.id ? updated : entry)));
      setError('');
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function archiveMenuItem(item) {
    try {
      const archived = await api.archiveMenuItem(item.id);
      setMenu((current) => current.filter((entry) => entry.id !== archived.id));
      setManagedMenu((current) => sortMenu(current.map((entry) => entry.id === archived.id ? archived : entry)));
      setError('');
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function permanentlyRemoveMenuItem(item) {
    try {
      await api.permanentlyRemoveMenuItem(item.id);
      setMenu((current) => current.filter((entry) => entry.id !== item.id));
      setManagedMenu((current) => current.filter((entry) => entry.id !== item.id));
      setError('');
      setNotice(`${item.name} was permanently removed.`);
    } catch (requestError) {
      showError(requestError.message);
    }
  }

  async function createMenuItem(item) {
    const created = await api.createMenuItem(item);
    setMenu((current) => sortMenu([...current, created]));
    setManagedMenu((current) => sortMenu([...current, created]));
  }

  async function signIn(credentials) {
    const role = await api.login(credentials);
    setActiveRoleId(role.id);
    setView('order');
    setNotice(`Signed in as ${role.user}.`);
    setError('');
  }

  function signOut() {
    setActiveRoleId(null);
    setView('order');
    setNotice('You have signed out.');
  }

  async function createRole(role) {
    const created = await api.createRole(role);
    setRoles((current) => [...current, created]);
    if (roles.length === 0) setActiveRoleId(created.id);
  }

  async function updateRole(roleId, changes) {
    const updated = await api.updateRole(roleId, changes);
    setRoles((current) => current.map((role) => role.id === updated.id ? updated : role));
  }

  async function deleteRole(roleId) {
    await api.deleteRole(roleId);
    setRoles((current) => current.filter((role) => role.id !== roleId));
    if (activeRoleId === roleId) setActiveRoleId(null);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label={`${appName} home`}>
          <span className="brand-mark">{appName.charAt(0).toUpperCase()}</span>
          <span><strong>{appName}</strong></span>
        </a>
        <div className="topbar-actions">
          {activeRole && <span className="signed-in-user">{activeRole.user} · {activeRole.role}</span>}
          {activeRole && <button className="text-button" onClick={signOut}>Sign out</button>}
          <div className="service-status"><span className={`status-dot ${realtimeConnected ? 'online' : ''}`} />{realtimeConnected ? 'Live service' : 'Reconnecting'}</div>
        </div>
      </header>

      <main className="page">
        <div className="page-heading">
          <div>
            <h1>{appName}</h1>
            <p className="muted">Fresh from our kitchen, made for your table.</p>
          </div>
          <div className="date-chip">{new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date())}<span> · </span>Today&apos;s menu</div>
        </div>

        <nav className="view-tabs" aria-label="Restaurant views">
          <button className={view === 'order' ? 'active' : ''} onClick={() => setView('order')}>Order menu</button>
          {availableStaffTabs.map(({ view: tabView, label }) => (
            <button key={tabView} className={view === tabView ? 'active' : ''} onClick={() => setView(tabView)}>
              {label}
              {tabView === 'kitchen' && <span className="tab-count">{orders.filter((order) => ['submitted', 'preparing'].includes(order.status)).length}</span>}
              {tabView === 'bills' && <span className="tab-count">{orders.filter((order) => !['closed', 'cancelled'].includes(order.status)).length}</span>}
            </button>
          ))}
        </nav>

        {roles.length > 0 && !activeRole && (
          <LoginForm onLogin={signIn} />
        )}
        {error && <div className="alert error" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="alert success" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss notification">×</button></div>}
        {loading ? <div className="loading-panel">Connecting to the restaurant service…</div> : (
          <>
            {view === 'order' && (
              <section className="order-layout">
                <div className="menu-column">
                  <div className="section-title">
                    <div><p className="eyebrow">MADE FRESH DAILY</p><h2>Today&apos;s menu</h2></div>
                    <span className="item-count">{visibleMenu.length} dishes</span>
                  </div>
                  <div className="category-list" role="tablist" aria-label="Menu categories">
                    {categories.map((name) => (
                      <button key={name} className={category === name ? 'selected' : ''} onClick={() => setCategory(name)}>{name}</button>
                    ))}
                  </div>
                  <div className="menu-grid">
                    {visibleMenu.map((item, index) => (
                      <article className="menu-card" key={item.id}>
                        <div className={`dish-art art-${index % 4}`} aria-hidden="true"><span>{['✳', '◒', '❋', '✿'][index % 4]}</span></div>
                        <div className="dish-body">
                          <div className="dish-meta"><span>{item.category}</span><strong>{formatMoney(item.price_cents)}</strong></div>
                          <h3>{item.name}</h3>
                          <p>{item.description}</p>
                          <button className="add-button" onClick={() => addToCart(item)} aria-label={`Add ${item.name} to order`}>Add to order <span>＋</span></button>
                        </div>
                      </article>
                    ))}
                    {visibleMenu.length === 0 && <div className="empty-panel">No dishes in this category are available right now.</div>}
                  </div>
                </div>

                <aside className="cart-panel">
                  <div className="cart-heading"><div><p className="eyebrow">YOUR TABLE</p><h2>Your order</h2></div><span className="cart-icon">♧</span></div>
                  <form onSubmit={placeOrder}>
                    <label className="field-label" htmlFor="table-number">Table number</label>
                    <select id="table-number" value={tableNumber} onChange={(event) => setTableNumber(event.target.value)}>
                      {Array.from({ length: 20 }, (_, index) => String(index + 1)).map((table) => <option key={table} value={table}>Table {table}</option>)}
                    </select>
                    <label className="field-label" htmlFor="guest-name">Name</label>
                    <input id="guest-name" value={guestName} onChange={(event) => setGuestName(event.target.value)} placeholder="Name for your order" maxLength={60} required />
                    <div className="cart-items">
                      {cart.length === 0 ? <div className="cart-empty"><span>♧</span><p>Your order is waiting for something delicious.</p></div> : cart.map((item) => (
                        <div className="cart-row" key={item.cartLineId}>
                          <div><strong>{item.name}</strong><small>{formatMoney(item.priceCents)} each</small></div>
                          <div className="quantity-control">
                            <button type="button" onClick={() => changeQuantity(item.cartLineId, -1)} aria-label={`Remove one ${item.name}`}>−</button>
                            <span>{item.quantity}</span>
                            <button type="button" onClick={() => changeQuantity(item.cartLineId, 1)} aria-label={`Add one ${item.name}`}>+</button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="cart-total"><span>Subtotal</span><strong>{formatMoney(cartTotal)}</strong></div>
                    <p className="fine-print">Taxes, if applicable, are not included in this demo subtotal.</p>
                    <button className="primary-button full-width" type="submit" disabled={!cart.length || submitting}>{submitting ? 'Sending order…' : 'Send order to kitchen'} <span>→</span></button>
                  </form>
                </aside>
              </section>
            )}

            {view === 'kitchen' && (
              <KitchenView orders={orders} onStatusChange={updateOrderStatus} onRemove={removeServedOrders} />
            )}

            {view === 'menu' && (
              <MenuManagementView
                menu={managedMenu}
                onMenuUpdate={updateMenuItem}
                onMenuCreate={createMenuItem}
                onMenuArchive={archiveMenuItem}
                onMenuPermanentRemove={permanentlyRemoveMenuItem}
              />
            )}

            {view === 'bills' && (
              <BillManagementView
                orders={orders}
                archivedOrders={archivedOrders}
                onOrderStatusChange={updateOrderStatus}
                onArchiveOrder={archiveOrder}
                onArchivePaidOrders={archivePaidOrders}
                onPermanentRemove={permanentlyRemoveArchivedOrders}
                onPayment={(orderId, payload) => api.recordPayments(orderId, payload).then(({ order }) => {
                  setOrders((current) => upsertOrder(current, order));
                  setError('');
                }).catch((requestError) => showError(requestError.message))}
                onError={showError}
              />
            )}

            {view === 'roles' && canManageRoles && (
              <RoleManagementView
                roles={roles}
                onCreate={createRole}
                onUpdate={updateRole}
                onDelete={deleteRole}
              />
            )}
          </>
        )}
      </main>
      <footer className="footer"><span>{appName.toUpperCase()}</span><span>Good food, shared well.</span></footer>
    </div>
  );
}

function LoginForm({ onLogin }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      await onLogin({ user, password });
      setPassword('');
    } catch (requestError) {
      setFormError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="staff-login-form" onSubmit={submit}>
      <div>
        <p className="eyebrow">STAFF ACCESS</p>
        <h2>Sign in to your workspace</h2>
      </div>
      <label>User name<input value={user} onChange={(event) => setUser(event.target.value)} autoComplete="username" required /></label>
      <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
      <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      {formError && <p className="form-error" role="alert">{formError}</p>}
    </form>
  );
}

function RoleManagementView({ roles, onCreate, onUpdate, onDelete }) {
  const [adding, setAdding] = useState(false);
  const [editingRole, setEditingRole] = useState(null);
  const [formError, setFormError] = useState('');
  const [busyRoleId, setBusyRoleId] = useState(null);

  async function saveRole(role) {
    setFormError('');
    try {
      if (editingRole) await onUpdate(editingRole.id, role);
      else await onCreate(role);
      setAdding(false);
      setEditingRole(null);
    } catch (requestError) {
      setFormError(requestError.message);
    }
  }

  async function removeRole(roleId) {
    setBusyRoleId(roleId);
    setFormError('');
    try {
      await onDelete(roleId);
    } catch (requestError) {
      setFormError(requestError.message);
    } finally {
      setBusyRoleId(null);
    }
  }

  return (
    <section className="workspace manage-workspace">
      <div className="section-title">
        <div><p className="eyebrow">STAFF WORKSPACE</p><h2>Manage roles</h2></div>
        <span className="item-count">{roles.length} roles</span>
      </div>
      <section className="manage-panel roles-management-panel">
        <div className="panel-heading">
          <div><h3>Staff accounts</h3><p>Choose which staff tabs each account can access. Order menu is always available.</p></div>
          {!adding && !editingRole && <button className="secondary-button" onClick={() => { setFormError(''); setAdding(true); }}>＋ Add role</button>}
        </div>
        {formError && <p className="form-error" role="alert">{formError}</p>}
        {(adding || editingRole) && (
          <RoleForm
            key={editingRole?.id || 'new-role'}
            role={editingRole}
            onSave={saveRole}
            onCancel={() => { setAdding(false); setEditingRole(null); setFormError(''); }}
          />
        )}
        {roles.length === 0 ? (
          <div className="empty-panel">No roles yet. Add the first staff account to begin.</div>
        ) : (
          <div className="role-list">
            {roles.map((role) => (
              <article className="role-row" key={role.id}>
                <div className="role-info">
                  <strong>{role.user} <span>· {role.role}</span></strong>
                  <span>{role.tabs.length ? role.tabs.join(', ') : 'No staff tabs assigned'}</span>
                </div>
                <div className="admin-menu-actions">
                  <button className="text-button" onClick={() => { setFormError(''); setAdding(false); setEditingRole(role); }}>Edit</button>
                  <button className="archive-button" disabled={busyRoleId === role.id} onClick={() => removeRole(role.id)}>
                    {busyRoleId === role.id ? 'Deleting…' : 'Delete'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  );
}

function RoleForm({ role, onSave, onCancel }) {
  const [user, setUser] = useState(role?.user || '');
  const [password, setPassword] = useState('');
  const [roleName, setRoleName] = useState(role?.role || '');
  const [tabs, setTabs] = useState(role?.tabs || staffTabs.map((tab) => tab.label));

  function submit(event) {
    event.preventDefault();
    const changes = { user: user.trim(), role: roleName.trim(), tabs };
    if (password) changes.password = password;
    onSave(changes);
  }

  function toggleTab(tab, checked) {
    setTabs((current) => checked
      ? [...current, tab]
      : current.filter((entry) => entry !== tab));
  }

  return (
    <form className="role-edit-form" onSubmit={submit}>
      <label>User<input value={user} onChange={(event) => setUser(event.target.value)} maxLength={80} required /></label>
      <label>{role ? 'New password (optional)' : 'Password'}
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          required={!role}
        />
      </label>
      <label>Role<input value={roleName} onChange={(event) => setRoleName(event.target.value)} maxLength={80} required /></label>
      <fieldset className="role-tab-options">
        <legend>App tabs</legend>
        {staffTabs.map(({ label }) => (
          <label key={label}>
            <input type="checkbox" checked={tabs.includes(label)} onChange={(event) => toggleTab(label, event.target.checked)} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="role-form-actions">
        <button className="primary-button" type="submit">{role ? 'Save role' : 'Create role'}</button>
        <button className="text-button" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function KitchenView({ orders, onStatusChange, onRemove }) {
  const [activeStatus, setActiveStatus] = useState('submitted');
  const [selectedIds, setSelectedIds] = useState([]);
  const [removal, setRemoval] = useState(null);
  const [removing, setRemoving] = useState(false);
  const statusTabs = [
    { status: 'submitted', label: 'New order' },
    { status: 'preparing', label: 'Preparing' },
    { status: 'ready', label: 'Ready for pickup' },
    { status: 'served', label: 'Served' },
  ];
  const kitchenOrders = orders.filter((order) => !order.kitchen_removed_at
    && statusTabs.some(({ status }) => status === order.status));
  const visibleOrders = kitchenOrders.filter((order) => order.status === activeStatus);

  function toggleSelected(orderId) {
    setSelectedIds((current) => current.includes(orderId)
      ? current.filter((id) => id !== orderId)
      : [...current, orderId]);
  }

  async function confirmRemoval() {
    if (!removal) return;
    setRemoving(true);
    const removed = await onRemove(removal.all ? { all: true } : { ids: removal.ids });
    setRemoving(false);
    if (removed) {
      setRemoval(null);
      setSelectedIds([]);
    }
  }

  return (
    <section className="workspace">
      <div className="section-title">
        <div><p className="eyebrow">LIVE ORDER QUEUE</p><h2>Kitchen display</h2></div>
        <span className="item-count">{kitchenOrders.length} active orders</span>
      </div>
      <div className="kitchen-status-tabs" role="tablist" aria-label="Kitchen order statuses">
        {statusTabs.map(({ status, label }) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={activeStatus === status}
            className={activeStatus === status ? 'active' : ''}
            onClick={() => setActiveStatus(status)}
          >
            {label}<span className="tab-count">{kitchenOrders.filter((order) => order.status === status).length}</span>
          </button>
        ))}
      </div>
      {activeStatus === 'served' && visibleOrders.length > 0 && (
        <div className="served-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={selectedIds.length === 0}
            onClick={() => setRemoval({ all: false, ids: selectedIds })}
          >
            Remove selected ({selectedIds.length})
          </button>
          <button type="button" className="danger-button" onClick={() => setRemoval({ all: true })}>
            Remove all served
          </button>
        </div>
      )}
      {visibleOrders.length === 0 ? <div className="empty-panel large">No {statusLabels[activeStatus].toLowerCase()} orders.</div> : (
        <div className="kitchen-grid">
          {visibleOrders.map((order) => {
            const nextStatus = { submitted: 'preparing', preparing: 'ready', ready: 'served' }[order.status];
            const actionLabel = { submitted: 'Start preparing', preparing: 'Mark ready', ready: 'Mark served' }[order.status];
            return (
              <article className={`ticket-card ${order.status}`} key={order.id}>
                {order.status === 'served' && (
                  <label className="served-select">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(order.id)}
                      onChange={() => toggleSelected(order.id)}
                    />
                    Select order #{order.id}
                  </label>
                )}
                <div className="ticket-top"><span className={`order-status ${order.status}`}>{statusLabels[order.status]}</span><span className="ticket-time">{new Date(order.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></div>
                <div className="ticket-table">Table {order.table_number}<span>Order #{order.id}</span></div>
                {order.guest_name && <p className="ticket-guest">Name: {order.guest_name}</p>}
                <ul className="ticket-items">{order.items.map((item) => <li key={item.id}><strong>{item.quantity}×</strong><span>{item.item_name}{item.notes && <small>{item.notes}</small>}</span></li>)}</ul>
                {nextStatus && <button className="primary-button full-width" onClick={() => onStatusChange(order, nextStatus)}>{actionLabel} <span>→</span></button>}
                {['submitted', 'preparing'].includes(order.status) && <button className="text-button" onClick={() => onStatusChange(order, 'cancelled')}>Cancel order</button>}
              </article>
            );
          })}
        </div>
      )}
      {removal && (
        <div className="removal-dialog-backdrop" role="presentation">
          <div className="removal-dialog" role="dialog" aria-modal="true" aria-labelledby="removal-title">
            <h3 id="removal-title">Permanently remove served orders?</h3>
            <p>This cannot be undone. Served order cards will be permanently removed; bills and payment records will remain in the database.</p>
            <div className="removal-dialog-actions">
              <button type="button" className="secondary-button" disabled={removing} onClick={() => setRemoval(null)}>Cancel</button>
              <button type="button" className="danger-button" disabled={removing} onClick={confirmRemoval}>
                {removing ? 'Removing…' : 'Continue'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function MenuManagementView({ menu, onMenuUpdate, onMenuCreate, onMenuArchive, onMenuPermanentRemove }) {
  const [newItem, setNewItem] = useState({ name: '', category: 'Mains', description: '', price: '' });
  const [formError, setFormError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);

  async function submitNewItem(event) {
    event.preventDefault();
    const priceCents = Math.round(Number(newItem.price) * 100);
    if (!newItem.name.trim() || !newItem.category.trim() || !Number.isSafeInteger(priceCents) || priceCents <= 0) {
      setFormError('Enter an item name and a valid price greater than zero.');
      return;
    }
    try {
      await onMenuCreate({
        name: newItem.name.trim(),
        category: newItem.category,
        description: newItem.description.trim(),
        priceCents,
      });
      setNewItem({ name: '', category: 'Mains', description: '', price: '' });
      setFormError('');
    } catch (error) {
      setFormError(error.message);
    }
  }

  return (
    <section className="workspace manage-workspace">
      <div className="section-title">
        <div><p className="eyebrow">STAFF WORKSPACE</p><h2>Menu management</h2></div>
        <span className="item-count">{menu.filter((item) => !item.archived).length} active dishes</span>
      </div>
      <section className="manage-panel menu-management-panel">
          <div className="panel-heading"><div><h3>Today&apos;s menu</h3><p>Changes are visible to guests right away. Removed dishes are archived for order history.</p></div><button className="secondary-button" onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? 'Close' : '＋ Add dish'}</button></div>
          {menuOpen && (
            <form className="add-item-form" onSubmit={submitNewItem}>
              <label>Dish name<input value={newItem.name} onChange={(event) => setNewItem({ ...newItem, name: event.target.value })} maxLength={80} required /></label>
              <label>Category<select value={newItem.category} onChange={(event) => setNewItem({ ...newItem, category: event.target.value })}>{categories.filter((item) => item !== 'All').map((item) => <option key={item}>{item}</option>)}</select></label>
              <label>Description<input value={newItem.description} onChange={(event) => setNewItem({ ...newItem, description: event.target.value })} maxLength={180} /></label>
              <label>Price (USD)<input type="number" min="0.01" step="0.01" value={newItem.price} onChange={(event) => setNewItem({ ...newItem, price: event.target.value })} required /></label>
              {formError && <p className="form-error">{formError}</p>}
              <button className="primary-button" type="submit">Add to menu</button>
            </form>
          )}
          <div className="admin-menu-list">
            {menu.map((item) => (
              <MenuAdminRow
                item={item}
                key={item.id}
                onUpdate={onMenuUpdate}
                onArchive={onMenuArchive}
                onPermanentRemove={onMenuPermanentRemove}
              />
            ))}
          </div>
      </section>
    </section>
  );
}

function BillManagementView({
  orders,
  archivedOrders,
  onOrderStatusChange,
  onArchiveOrder,
  onArchivePaidOrders,
  onPermanentRemove,
  onPayment,
  onError,
}) {
  const activeOrders = mergeBillsByTableAndName(
    orders.filter((order) => !['closed', 'cancelled'].includes(order.status)),
  );
  const paidClosedOrders = mergeBillsByTableAndName(
    orders.filter((order) => order.status === 'closed' && order.dueCents === 0),
  );
  const [billTab, setBillTab] = useState('open');
  const [archivingAll, setArchivingAll] = useState(false);
  const [pendingArchiveId, setPendingArchiveId] = useState(null);
  const [selectedArchivedIds, setSelectedArchivedIds] = useState([]);
  const [selectedPrintIds, setSelectedPrintIds] = useState([]);
  const [removal, setRemoval] = useState(null);
  const [removing, setRemoving] = useState(false);
  const allBills = useMemo(() => {
    const bills = new Map();
    [...orders, ...archivedOrders].forEach((order) => bills.set(order.id, order));
    return mergeBillsByTableAndName([...bills.values()]);
  }, [orders, archivedOrders]);

  useEffect(() => {
    setSelectedArchivedIds((current) => current.filter((id) => archivedOrders.some((order) => order.id === id)));
  }, [archivedOrders]);

  useEffect(() => {
    setSelectedPrintIds((current) => current.filter((id) => allBills.some((order) => order.id === id)));
  }, [allBills]);

  async function archiveAllPaidOrders() {
    setArchivingAll(true);
    await onArchivePaidOrders();
    setArchivingAll(false);
  }

  async function setOrderArchived(order, archived) {
    setPendingArchiveId(order.id);
    await onArchiveOrder(order, archived);
    setPendingArchiveId(null);
  }

  function toggleSelectedArchived(id) {
    setSelectedArchivedIds((current) => (
      current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id]
    ));
  }

  function toggleSelectedPrint(id) {
    setSelectedPrintIds((current) => (
      current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id]
    ));
  }

  function printBills(selectedOnly = false) {
    const bills = selectedOnly
      ? allBills.filter((order) => selectedPrintIds.includes(order.id))
      : allBills;
    try {
      downloadBillsPdf(bills);
    } catch (error) {
      onError(error.message || 'Could not create the PDF.');
    }
  }

  async function confirmPermanentRemoval() {
    setRemoving(true);
    try {
      await onPermanentRemove(removal);
      setSelectedArchivedIds([]);
      setRemoval(null);
    } catch (requestError) {
      onError(requestError.message);
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section className="workspace manage-workspace">
      <div className="section-title">
        <div><p className="eyebrow">STAFF WORKSPACE</p><h2>Bill management</h2></div>
        <span className="item-count">{activeOrders.length} open bills</span>
      </div>
      <div className="bill-subtabs" role="tablist" aria-label="Bill management sections">
        <button
          id="bill-tab-open"
          className={billTab === 'open' ? 'active' : ''}
          role="tab"
          aria-selected={billTab === 'open'}
          aria-controls="bill-panel-open"
          onClick={() => setBillTab('open')}
        >
          Open Bills <span className="tab-count">{activeOrders.length}</span>
        </button>
        <button
          id="bill-tab-archive"
          className={billTab === 'archive' ? 'active' : ''}
          role="tab"
          aria-selected={billTab === 'archive'}
          aria-controls="bill-panel-archive"
          onClick={() => setBillTab('archive')}
        >
          Archive bills <span className="tab-count">{paidClosedOrders.length + archivedOrders.length}</span>
        </button>
        <button
          id="bill-tab-print"
          className={billTab === 'print' ? 'active' : ''}
          role="tab"
          aria-selected={billTab === 'print'}
          aria-controls="bill-panel-print"
          onClick={() => setBillTab('print')}
        >
          Print bills <span className="tab-count">{allBills.length}</span>
        </button>
      </div>
      {billTab === 'open' ? (
        <section id="bill-panel-open" className="manage-panel bills-panel" role="tabpanel" aria-labelledby="bill-tab-open">
          <div className="panel-heading"><div><h3>Open bills</h3><p>Record payments taken at the table or terminal.</p></div></div>
          {activeOrders.length === 0 ? <div className="empty-panel">No open bills right now.</div> : (
            <div className="bill-list">
              {activeOrders.map((order) => (
                <BillCard key={order.id} order={order} onPayment={onPayment} onError={onError} onClose={() => onOrderStatusChange(order, 'closed')} />
              ))}
            </div>
          )}
          <p className="fine-print bill-disclaimer">Payments are recorded here after being taken at the table or terminal. No card is charged.</p>
        </section>
      ) : billTab === 'archive' ? (
        <div id="bill-panel-archive" role="tabpanel" aria-labelledby="bill-tab-archive">
          <section className="manage-panel bill-cleanup-panel">
            <div className="panel-heading">
              <div><h3>Paid bills ready to archive</h3><p>Only closed, fully paid bills can be archived. Archived bills remain available below.</p></div>
              <button
                className="secondary-button"
                disabled={archivingAll || paidClosedOrders.length === 0}
                onClick={archiveAllPaidOrders}
              >
                {archivingAll ? 'Archiving…' : `Archive all (${paidClosedOrders.length})`}
              </button>
            </div>
            {paidClosedOrders.length === 0 ? (
              <div className="empty-panel">No closed, fully paid bills to archive.</div>
            ) : (
              <div className="archived-bill-list">
                {paidClosedOrders.map((order) => (
                  <BillHistoryRow
                    key={order.id}
                    order={order}
                    actionLabel="Archive"
                    busy={pendingArchiveId === order.id}
                    onAction={() => setOrderArchived(order, true)}
                  />
                ))}
              </div>
            )}
          </section>
          <section className="manage-panel archived-bills-panel">
            <div className="panel-heading">
              <div><h3>Archived bill history</h3><p>{archivedOrders.length} archived bills · records can be permanently removed</p></div>
              {archivedOrders.length > 0 && (
                <div className="permanent-removal-actions">
                  <button
                    className="danger-button"
                    disabled={removing}
                    onClick={() => setRemoval({ all: true })}
                  >
                    Remove all permanently
                  </button>
                  <button
                    className="danger-button"
                    disabled={removing || selectedArchivedIds.length === 0}
                    onClick={() => setRemoval({ all: false, ids: selectedArchivedIds })}
                  >
                    Remove selected permanently ({selectedArchivedIds.length})
                  </button>
                </div>
              )}
            </div>
            {archivedOrders.length === 0 ? (
              <div className="empty-panel">Archived bills will appear here.</div>
            ) : (
              <div className="archived-bill-list">
                {archivedOrders.map((order) => (
                  <BillHistoryRow
                    key={order.id}
                    order={order}
                    actionLabel="Restore"
                    busy={pendingArchiveId === order.id}
                    onAction={() => setOrderArchived(order, false)}
                    selectable
                    selected={selectedArchivedIds.includes(order.id)}
                    onSelect={() => toggleSelectedArchived(order.id)}
                    onPermanentRemove={() => setRemoval({ all: false, ids: [order.id] })}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        <section id="bill-panel-print" className="manage-panel print-bills-panel" role="tabpanel" aria-labelledby="bill-tab-print">
          <div className="panel-heading">
            <div><h3>Print bills</h3><p>Download bills from any status as PDF files.</p></div>
            <div className="print-bill-actions">
              <button className="secondary-button" disabled={allBills.length === 0} onClick={() => printBills(false)}>Print all ({allBills.length})</button>
              <button className="primary-button" disabled={selectedPrintIds.length === 0} onClick={() => printBills(true)}>Print selected ({selectedPrintIds.length})</button>
            </div>
          </div>
          {allBills.length === 0 ? (
            <div className="empty-panel">No bills available to print.</div>
          ) : (
            <div className="archived-bill-list">
              {allBills.map((order) => (
                <div className="archived-bill-row selectable print-bill-row" key={order.id}>
                  <label className="archived-bill-select">
                    <input type="checkbox" checked={selectedPrintIds.includes(order.id)} onChange={() => toggleSelectedPrint(order.id)} aria-label={`Select bill #${order.id} for printing`} />
                  </label>
                  <div><strong>Table {order.table_number} · Bill #{order.id}</strong>{order.guest_name && <span>Name: {order.guest_name}</span>}<span>{statusLabels[order.status] || order.status}</span></div>
                  <strong>{formatMoney(order.totalCents)}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {removal && (
        <div className="removal-dialog-backdrop" role="presentation">
          <div className="removal-dialog" role="dialog" aria-modal="true" aria-labelledby="permanent-bill-removal-title">
            <h3 id="permanent-bill-removal-title">Permanently remove archived bills?</h3>
            <p>This cannot be undone. The bills and all related orders, items, payments, and payment allocations will be permanently removed.</p>
            <div className="removal-dialog-actions">
              <button type="button" className="secondary-button" disabled={removing} onClick={() => setRemoval(null)}>Cancel</button>
              <button type="button" className="danger-button" disabled={removing} onClick={confirmPermanentRemoval}>
                {removing ? 'Removing…' : 'Continue'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function BillHistoryRow({ order, actionLabel, busy, onAction, selectable = false, selected = false, onSelect, onPermanentRemove }) {
  return (
    <div className={`archived-bill-row ${selectable ? 'selectable' : ''}`}>
      {selectable && (
        <label className="archived-bill-select">
          <input type="checkbox" checked={selected} onChange={onSelect} aria-label={`Select bill #${order.id}`} />
        </label>
      )}
      <div>
        <strong>Table {order.table_number} · Bill #{order.id}</strong>
        {order.guest_name && <span>Name: {order.guest_name}</span>}
        <span>Order from {new Date(order.created_at).toLocaleDateString()}</span>
      </div>
      <strong>{formatMoney(order.totalCents)}</strong>
      {selectable ? (
        <div className="archived-bill-actions">
          <button className="secondary-button" disabled={busy} onClick={onAction}>{busy ? 'Saving…' : actionLabel}</button>
          <button className="danger-button" onClick={onPermanentRemove}>Remove permanently</button>
        </div>
      ) : (
        <button className="secondary-button" disabled={busy} onClick={onAction}>{busy ? 'Saving…' : actionLabel}</button>
      )}
    </div>
  );
}

function MenuAdminRow({ item, onUpdate, onArchive, onPermanentRemove }) {
  const [editing, setEditing] = useState(false);
  const [confirmPermanentRemoval, setConfirmPermanentRemoval] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [draft, setDraft] = useState({
    name: item.name,
    category: item.category,
    description: item.description,
    price: (item.price_cents / 100).toFixed(2),
  });

  async function save(event) {
    event.preventDefault();
    const priceCents = Math.round(Number(draft.price) * 100);
    if (!draft.name.trim() || !Number.isSafeInteger(priceCents) || priceCents <= 0) return;
    await onUpdate(item, {
      name: draft.name.trim(),
      category: draft.category,
      description: draft.description.trim(),
      priceCents,
    });
    setEditing(false);
  }

  async function permanentlyRemove() {
    setRemoving(true);
    await onPermanentRemove(item);
    setRemoving(false);
    setConfirmPermanentRemoval(false);
  }

  if (editing) {
    return (
      <form className="menu-edit-form" onSubmit={save}>
        <input aria-label="Dish name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required maxLength={80} />
        <select aria-label="Dish category" value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}>{categories.filter((name) => name !== 'All').map((name) => <option key={name}>{name}</option>)}</select>
        <input aria-label="Dish description" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} maxLength={180} />
        <input aria-label="Dish price in USD" type="number" min="0.01" step="0.01" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} required />
        <div><button className="secondary-button" type="submit">Save changes</button><button className="text-button" type="button" onClick={() => setEditing(false)}>Cancel</button></div>
      </form>
    );
  }

  return (
    <div className={`admin-menu-row ${item.available ? '' : 'unavailable'} ${item.archived ? 'archived' : ''}`}>
      <div className="admin-menu-info"><strong>{item.name}</strong><span>{item.category} · {formatMoney(item.price_cents)}{item.archived ? ' · Archived' : ''}</span></div>
      <div className="admin-menu-actions">
        {item.archived ? (
          <>
            <button className="secondary-button" onClick={() => onUpdate(item, { archived: false })}>Restore</button>
            <button className="danger-button" onClick={() => setConfirmPermanentRemoval(true)}>Delete permanently</button>
          </>
        ) : (
          <>
            <button className="text-button" onClick={() => setEditing(true)}>Edit</button>
            <button className={`availability-toggle ${item.available ? 'available' : ''}`} onClick={() => onUpdate(item, { available: !item.available })}>{item.available ? 'Available' : 'Sold out'}</button>
            <button className="archive-button" aria-label={`Remove ${item.name} from the menu`} onClick={() => onArchive(item)}>Remove</button>
            <button className="danger-button" onClick={() => setConfirmPermanentRemoval(true)}>Delete permanently</button>
          </>
        )}
      </div>
      {confirmPermanentRemoval && (
        <div className="removal-dialog-backdrop" role="presentation">
          <div className="removal-dialog" role="dialog" aria-modal="true" aria-labelledby={`permanent-dish-removal-${item.id}`}>
            <h3 id={`permanent-dish-removal-${item.id}`}>Permanently remove {item.name}?</h3>
            <p>This cannot be undone. The dish will be permanently deleted from the menu.</p>
            <div className="removal-dialog-actions">
              <button type="button" className="secondary-button" disabled={removing} onClick={() => setConfirmPermanentRemoval(false)}>Cancel</button>
              <button type="button" className="danger-button" disabled={removing} onClick={permanentlyRemove}>{removing ? 'Removing…' : 'Delete permanently'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BillCard({ order, onPayment, onError, onClose }) {
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState('');
  const [splitCount, setSplitCount] = useState('2');
  const [selectedItems, setSelectedItems] = useState([]);
  const [busy, setBusy] = useState(false);

  const remainingItems = order.items.filter((item) => item.total_cents > item.paid_cents);
  const selectedTotal = remainingItems
    .filter((item) => selectedItems.includes(item.id))
    .reduce((sum, item) => sum + item.total_cents - item.paid_cents, 0);

  async function record(payments) {
    setBusy(true);
    try {
      await onPayment(order.id, { method, payments });
      setAmount('');
      setSelectedItems([]);
    } catch (error) {
      onError(error.message);
    } finally {
      setBusy(false);
    }
  }

  function evenShares(total, people) {
    const base = Math.floor(total / people);
    const remainder = total % people;
    return Array.from({ length: people }, (_, index) => ({ amountCents: base + (index < remainder ? 1 : 0) }));
  }

  return (
    <article className="bill-card">
      <div className="bill-heading"><div><strong>Table {order.table_number}</strong>{order.guest_name && <span className="bill-guest">Name: {order.guest_name}</span>}<span>Order #{order.id} · {statusLabels[order.status]}</span></div><strong>{formatMoney(order.dueCents)}<small> due</small></strong></div>
      <div className="bill-lines">
        {order.items.map((item) => (
          <label className="bill-line" key={item.id}>
            <span>{item.quantity}× {item.item_name}<small>{formatMoney(item.total_cents - item.paid_cents)} remaining</small></span>
            {item.total_cents > item.paid_cents && <input type="checkbox" checked={selectedItems.includes(item.id)} onChange={(event) => setSelectedItems((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} aria-label={`Select ${item.item_name} for payment`} />}
          </label>
        ))}
      </div>
      <div className="bill-totals"><span>Total {formatMoney(order.totalCents)}</span><span>Paid {formatMoney(order.paidCents)}</span></div>
      {order.dueCents > 0 ? (
        <div className="bill-actions">
          <label className="field-label" htmlFor={`method-${order.id}`}>Payment recorded as</label>
          <select id={`method-${order.id}`} value={method} onChange={(event) => setMethod(event.target.value)}>
            <option value="cash">Cash</option><option value="card_terminal">Card on external terminal</option><option value="other">Other external payment</option>
          </select>
          <button className="primary-button full-width" disabled={busy} onClick={() => record([{ amountCents: order.dueCents }])}>Pay all items in ticket · {formatMoney(order.dueCents)}</button>
          <div className="split-tools">
            <div className="split-row">
              <label htmlFor={`split-${order.id}`}>Split evenly</label>
              <input id={`split-${order.id}`} type="number" min="2" max="20" value={splitCount} onChange={(event) => setSplitCount(event.target.value)} />
              <button className="secondary-button" disabled={busy || !Number.isInteger(Number(splitCount)) || Number(splitCount) < 2 || Number(splitCount) > 20} onClick={() => record(evenShares(order.dueCents, Number(splitCount)))}>Record {splitCount || 0} shares</button>
            </div>
            <div className="split-row amount-row">
              <label htmlFor={`amount-${order.id}`}>Custom amount</label>
              <input id={`amount-${order.id}`} type="number" min="0.01" max={(order.dueCents / 100).toFixed(2)} step="0.01" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <button className="secondary-button" disabled={busy || !amount || Number(amount) <= 0 || Math.round(Number(amount) * 100) > order.dueCents} onClick={() => record([{ amountCents: Math.round(Number(amount) * 100) }])}>Record amount</button>
            </div>
            <button className="secondary-button" disabled={busy || !selectedItems.length} onClick={() => record([{ itemIds: selectedItems }])}>Pay selected items in ticket · {formatMoney(selectedTotal)}</button>
          </div>
        </div>
      ) : <div className="paid-message">✓ Fully paid</div>}
      {order.payments.length > 0 && <details className="payment-history"><summary>Payment history ({order.payments.length})</summary>{order.payments.map((payment) => <div key={payment.id}><span>{new Date(payment.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {payment.method.replace('_', ' ')}</span><strong>{formatMoney(payment.amount_cents)}</strong></div>)}</details>}
      {order.status === 'served' && order.dueCents === 0 && <button className="text-button close-order" onClick={onClose}>Close paid order</button>}
    </article>
  );
}

export default App;
