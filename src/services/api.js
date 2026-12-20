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
  getManageMenu: () => request('/menu/manage'),
  createMenuItem: (item) => request('/menu', { method: 'POST', body: JSON.stringify(item) }),
  updateMenuItem: (id, changes) => request(`/menu/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  }),
  archiveMenuItem: (id) => request(`/menu/${id}`, { method: 'DELETE' }),
  permanentlyRemoveMenuItem: (id) => request(`/menu/${id}/permanent`, { method: 'DELETE' }),
  getOrders: () => request('/orders'),
  getArchivedOrders: () => request('/orders/archived'),
  getRoles: () => request('/roles'),
  login: (credentials) => request('/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  }),
  createRole: (role) => request('/roles', { method: 'POST', body: JSON.stringify(role) }),
  updateRole: (id, role) => request(`/roles/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(role),
  }),
  deleteRole: (id) => request(`/roles/${id}`, { method: 'DELETE' }),
  archivePaidOrders: () => request('/orders/archive-paid', { method: 'POST' }),
  removeServedOrders: (payload) => request('/orders/served', {
    method: 'DELETE',
    body: JSON.stringify(payload),
  }),
  updateOrderArchive: (id, archived) => request(`/orders/${id}/archive`, {
    method: 'PATCH',
    body: JSON.stringify({ archived }),
  }),
  removeArchivedOrders: (payload) => request('/orders/archived', {
    method: 'DELETE',
    body: JSON.stringify(payload),
  }),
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
