import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';

jest.mock('./services/api', () => ({
  api: {
    getMenu: jest.fn(),
    getOrders: jest.fn(),
    createOrder: jest.fn(),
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
  api.getMenu.mockResolvedValue([{
    id: 1,
    name: 'Roasted tomato soup',
    category: 'Starters',
    description: 'Tomato, basil, sourdough',
    price_cents: 850,
    available: true,
  }]);
  api.getOrders.mockResolvedValue([]);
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
});

test('guests can add a menu item and send the order to the kitchen', async () => {
  render(<App />);

  fireEvent.click(await screen.findByRole('button', { name: /add roasted tomato soup to order/i }));
  expect(screen.getAllByText('Roasted tomato soup')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: /send order to kitchen/i }));

  await waitFor(() => expect(api.createOrder).toHaveBeenCalledWith({
    tableNumber: '1',
    guestName: '',
    items: [{ menuItemId: 1, quantity: 1 }],
  }));
  expect(await screen.findByText('Order #17: New order')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Kitchen 1' })).toBeInTheDocument();
});
