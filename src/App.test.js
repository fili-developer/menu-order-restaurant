import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { I18nProvider } from './locales';

function renderEnglishApp() {
  return render(
    <I18nProvider initialLanguage="en">
      <App />
    </I18nProvider>,
  );
}

jest.mock('./services/api', () => ({
  api: {
    getMenu: jest.fn(),
    getManageMenu: jest.fn(),
    getOrders: jest.fn(),
    getArchivedOrders: jest.fn(),
    getRoles: jest.fn(),
    login: jest.fn(),
    createRole: jest.fn(),
    updateRole: jest.fn(),
    deleteRole: jest.fn(),
    createOrder: jest.fn(),
    updateOrderStatus: jest.fn(),
    archiveMenuItem: jest.fn(),
    archivePaidOrders: jest.fn(),
    removeServedOrders: jest.fn(),
    removeArchivedOrders: jest.fn(),
    updateMenuItem: jest.fn(),
    updateOrderArchive: jest.fn(),
  },
  socket: {
    connected: true,
    on: jest.fn(),
    off: jest.fn(),
  },
  formatMoney: (cents) => `$${(cents / 100).toFixed(2)}`,
}));

const { api, socket } = require('./services/api');

beforeEach(() => {
  const socketHandlers = {};
  window.localStorage.clear();
  socket.on.mockReset().mockImplementation((event, handler) => {
    socketHandlers[event] = handler;
  });
  socket.off.mockReset();
  const menuItem = {
    id: 1,
    name: 'Roasted tomato soup',
    category: 'Starters',
    description: 'Tomato, basil, sourdough',
    price_cents: 850,
    available: true,
    archived: false,
  };
  api.getMenu.mockResolvedValue([menuItem]);
  api.getManageMenu.mockResolvedValue([menuItem]);
  api.getOrders.mockResolvedValue([]);
  api.getArchivedOrders.mockResolvedValue([]);
  api.getRoles.mockResolvedValue([]);
  api.login.mockResolvedValue({ id: 1, user: 'staff', role: 'staff', tabs: ['Kitchen'] });
  api.createRole.mockImplementation(async (role) => ({ id: 2, ...role, tabs: role.tabs }));
  api.updateRole.mockImplementation(async (id, changes) => ({ id, ...changes }));
  api.deleteRole.mockResolvedValue({ id: 2 });
  const createdOrder = {
    id: 17,
    table_number: '4',
    status: 'submitted',
    items: [{ id: 8, item_name: 'Roasted tomato soup', quantity: 1 }],
    totalCents: 850,
    paidCents: 0,
    dueCents: 850,
    payments: [],
  };
  api.createOrder.mockImplementation(async () => {
    api.getOrders.mockResolvedValue([createdOrder]);
    socketHandlers['order:updated'](createdOrder);
    return createdOrder;
  });
  api.archiveMenuItem.mockImplementation(async () => ({ ...menuItem, archived: true }));
  api.archivePaidOrders.mockResolvedValue({ count: 0, orders: [] });
  api.removeArchivedOrders.mockResolvedValue({ count: 0, ids: [] });
  api.updateMenuItem.mockImplementation(async (_id, changes) => ({ ...menuItem, ...changes }));
  api.updateOrderArchive.mockImplementation(async (_id, archived) => ({ archived_at: archived ? '2026-01-01' : null }));
});

test('guests can add a menu item and send the order to the kitchen', async () => {
  renderEnglishApp();

  fireEvent.click(await screen.findByRole('button', { name: /add roasted tomato soup to order/i }));
  expect(screen.getAllByText('Roasted tomato soup')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } });
  expect(screen.getByLabelText('Name')).toBeRequired();
  fireEvent.click(screen.getByRole('button', { name: /send order to kitchen/i }));

  await waitFor(() => expect(api.createOrder).toHaveBeenCalledWith({
    tableNumber: '1',
    guestName: 'ada',
    items: [{ menuItemId: 1, quantity: 1 }],
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('Order #17 sent to the kitchen.');
  expect(screen.getByLabelText('Name')).toHaveValue('');
  expect(screen.getByLabelText('Table number')).toHaveValue('1');
  expect(screen.queryByRole('heading', { name: 'Order #17: New order' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Kitchen 1' })).toBeInTheDocument();
});

test('repeated menu selections create separate cart entries', async () => {
  renderEnglishApp();

  const addButton = await screen.findByRole('button', { name: /add roasted tomato soup to order/i });
  fireEvent.click(addButton);
  fireEvent.click(addButton);

  const addOneButtons = screen.getAllByRole('button', { name: 'Add one Roasted tomato soup' });
  const rows = addOneButtons.map((button) => button.closest('.cart-row'));
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => within(row).getByText('1'))).toHaveLength(2);

  fireEvent.click(addOneButtons[0]);
  expect(within(rows[0]).getByText('2')).toBeInTheDocument();
  expect(within(rows[1]).getByText('1')).toBeInTheDocument();
});

test('staff can remove a dish from the guest menu and restore it from the archive', async () => {
  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: 'Menu management' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Remove Roasted tomato soup from the menu' }));
  await waitFor(() => expect(api.archiveMenuItem).toHaveBeenCalledWith(1));
  expect(await screen.findByText(/Archived/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(api.updateMenuItem).toHaveBeenCalledWith(1, { archived: false }));
  await waitFor(() => expect(screen.queryByText(/Archived/)).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Remove Roasted tomato soup from the menu' })).toBeInTheDocument();
});

test('menu and bill management are separate views', async () => {
  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: /Bill management/ }));
  expect(await screen.findByRole('heading', { name: 'Bill management' })).toBeInTheDocument();
  expect(screen.getByText('No open bills right now.')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Menu management' }));
  expect(await screen.findByRole('heading', { name: 'Menu management' })).toBeInTheDocument();
  expect(screen.queryByText('No open bills right now.')).not.toBeInTheDocument();
});

test('staff tabs are hidden until sign-in and limited to the assigned role tabs', async () => {
  const kitchenRole = { id: 5, user: 'cook', role: 'chef', tabs: ['Kitchen'] };
  api.getRoles.mockResolvedValue([kitchenRole]);
  api.login.mockResolvedValue(kitchenRole);

  renderEnglishApp();
  expect(await screen.findByRole('heading', { name: 'Sign in to your workspace' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Kitchen 0' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Order menu' })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'cook' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'cook-pass' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

  expect(await screen.findByRole('button', { name: 'Kitchen 0' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Menu management' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Kitchen 0' }));
  expect(await screen.findByRole('heading', { name: 'Kitchen display' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Kitchen 0' })).not.toBeInTheDocument());
});

test('kitchen orders are grouped into status sub-tabs', async () => {
  const makeOrder = (id, status) => ({
    id,
    status,
    table_number: id,
    guest_name: 'Ada',
    created_at: '2026-12-18T12:00:00.000Z',
    items: [{ id, quantity: 1, item_name: `Item ${id}`, notes: '' }],
  });
  api.getOrders.mockResolvedValue([
    makeOrder(1, 'submitted'),
    makeOrder(2, 'preparing'),
    makeOrder(3, 'ready'),
    makeOrder(4, 'served'),
  ]);
  api.removeServedOrders.mockResolvedValue({ count: 1, ids: [4] });

  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: 'Kitchen 2' }));

  expect(await screen.findByRole('heading', { name: 'Kitchen display' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'New order 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Preparing 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Ready for pickup 1' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Served 1' })).toBeInTheDocument();
  expect(screen.getByText('Order #1')).toBeInTheDocument();
  expect(screen.getByText('Name: Ada')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('tab', { name: 'Served 1' }));
  expect(screen.getByText('Order #4')).toBeInTheDocument();
  expect(screen.queryByText('Order #1')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select order #4' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove selected (1)' }));
  expect(screen.getByRole('heading', { name: 'Permanently remove served orders?' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await waitFor(() => expect(api.removeServedOrders).toHaveBeenCalledWith({ ids: [4] }));
});

test('staff can create roles and select which tabs the new role can access', async () => {
  const newRole = {
    id: 2,
    user: 'manager',
    role: 'owner',
    tabs: ['Kitchen', 'Manage roles'],
  };
  api.createRole.mockResolvedValue(newRole);

  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage roles' }));
  fireEvent.click(screen.getByRole('button', { name: '＋ Add role' }));
  fireEvent.change(screen.getByLabelText('User'), { target: { value: 'manager' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secure-pass' } });
  fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'owner' } });
  fireEvent.click(screen.getByLabelText('Menu management'));
  fireEvent.click(screen.getByLabelText('Bill management'));
  fireEvent.click(screen.getByRole('button', { name: 'Create role' }));

  await waitFor(() => expect(api.createRole).toHaveBeenCalledWith({
    user: 'manager',
    password: 'secure-pass',
    role: 'owner',
    tabs: ['Kitchen', 'Manage roles'],
  }));
  expect(await screen.findByText(/manager · owner/)).toBeInTheDocument();
});

test('bill management has separate open and archive sub-tabs', async () => {
  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: /Bill management/ }));

  expect(screen.getByRole('tab', { name: /Open Bills/ })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByText('No open bills right now.')).toBeInTheDocument();
  expect(screen.queryByText('Paid bills ready to archive')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('tab', { name: /Archive bills/ }));
  expect(await screen.findByText('Paid bills ready to archive')).toBeInTheDocument();
  expect(screen.getByText('Archived bill history')).toBeInTheDocument();
  expect(screen.queryByText('No open bills right now.')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('tab', { name: /Open Bills/ }));
  expect(screen.getByText('No open bills right now.')).toBeInTheDocument();
});

test('staff can print all bills or selected bills at any status', async () => {
  const bills = [
    { id: 51, table_number: '1', guest_name: 'Ada', status: 'submitted', created_at: '2026-12-18T10:00:00.000Z', totalCents: 1000, paidCents: 0, dueCents: 1000, items: [], payments: [] },
    { id: 52, table_number: '2', status: 'cancelled', created_at: '2026-12-18T10:00:00.000Z', totalCents: 800, paidCents: 0, dueCents: 800, items: [], payments: [] },
  ];
  api.getOrders.mockResolvedValue(bills);
  api.getArchivedOrders.mockResolvedValue([
    { id: 53, table_number: '3', status: 'closed', created_at: '2026-12-18T10:00:00.000Z', totalCents: 1200, paidCents: 1200, dueCents: 0, items: [], payments: [] },
  ]);
  URL.createObjectURL = jest.fn(() => 'blob:test');
  URL.revokeObjectURL = jest.fn();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: /Bill management/ }));
  fireEvent.click(screen.getByRole('tab', { name: /Print bills/ }));

  expect(await screen.findByText(/New order/)).toBeInTheDocument();
  expect(screen.getByText('Name: Ada')).toBeInTheDocument();
  expect(screen.getByText(/Cancelled/)).toBeInTheDocument();
  expect(screen.getByText(/Paid & closed/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select bill #51 for printing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Print selected (1)' }));
  expect(URL.createObjectURL).toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Print all (3)' }));
  expect(URL.createObjectURL).toHaveBeenCalledTimes(4);
});

test('staff can archive paid bills and restore them from bill history', async () => {
  const paidBill = {
    id: 44,
    table_number: '4',
    status: 'closed',
    archived_at: null,
    created_at: '2026-12-17T10:00:00.000Z',
    totalCents: 1200,
    paidCents: 1200,
    dueCents: 0,
    items: [],
    payments: [],
  };
  const archivedBill = { ...paidBill, archived_at: '2026-12-17T11:00:00.000Z' };
  api.getOrders.mockResolvedValue([paidBill]);
  api.archivePaidOrders.mockResolvedValue({ count: 1, orders: [archivedBill] });
  api.updateOrderArchive.mockResolvedValue(paidBill);

  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: /Bill management/ }));
  fireEvent.click(screen.getByRole('tab', { name: /Archive bills/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Archive all (1)' }));

  await waitFor(() => {
    expect(api.archivePaidOrders).toHaveBeenCalled();
    expect(screen.getByText(/Bill #44/)).toBeInTheDocument();
    expect(screen.getByText(/1 archived bills/)).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(api.updateOrderArchive).toHaveBeenCalledWith(44, false));
  expect(await screen.findByRole('button', { name: 'Archive all (1)' })).toBeInTheDocument();
});

test('staff can permanently remove archived bills only after confirmation', async () => {
  const archivedBill = {
    id: 45,
    table_number: '3',
    status: 'closed',
    archived_at: '2026-12-17T11:00:00.000Z',
    created_at: '2026-12-17T10:00:00.000Z',
    totalCents: 1200,
    paidCents: 1200,
    dueCents: 0,
    items: [],
    payments: [],
  };
  api.getArchivedOrders.mockResolvedValue([archivedBill]);
  api.removeArchivedOrders.mockResolvedValue({ count: 1, ids: [45] });

  renderEnglishApp();
  fireEvent.click(await screen.findByRole('button', { name: /Bill management/ }));
  fireEvent.click(screen.getByRole('tab', { name: /Archive bills/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove all permanently' }));
  expect(await screen.findByRole('heading', { name: 'Permanently remove archived bills?' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

  await waitFor(() => expect(api.removeArchivedOrders).toHaveBeenCalledWith({ all: true }));
  await waitFor(() => expect(screen.queryByText(/Bill #45/)).not.toBeInTheDocument());
});
