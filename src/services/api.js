import { io } from 'socket.io-client';

const apiBaseUrl = process.env.REACT_APP_API_URL
  || (window.location.port === '3000'
    ? `${window.location.protocol}//${window.location.hostname}:3001`
    : window.location.origin);

async function request(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

export const api = {
  getMenu: () => request('/menu'),
  createMenuItem: (item) => request('/menu', { method: 'POST', body: JSON.stringify(item) }),
  updateMenuItem: (id, changes) => request(`/menu/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  }),
  getOrders: () => request('/orders'),
  createOrder: (order) => request('/orders', { method: 'POST', body: JSON.stringify(order) }),
  updateOrderStatus: (id, status) => request(`/orders/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  }),
  recordPayments: (id, payload) => request(`/orders/${id}/payments`, {
    method: 'POST',
    body: JSON.stringify(payload),
  }),
};

export const socket = io(apiBaseUrl, { autoConnect: true });

export const formatMoney = (cents) => new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
}).format(cents / 100);
