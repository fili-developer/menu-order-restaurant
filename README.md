# Juniper Restaurant Ordering MVP

A responsive restaurant ordering demo with a guest menu, live kitchen queue, menu administration, and bill-splitting tools.

## Requirements

- Node.js 20 or newer
- npm

## Run locally

```sh
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The Express API and Socket.IO server run on port `3001`; the SQLite database (via `sql.js`) is created at `data/restaurant.sqlite`.

Useful commands:

```sh
npm test -- --watchAll=false
npm run test:server
npm run build
```

To use a different API origin for the frontend, set `REACT_APP_API_URL`. Set `REACT_APP_APP_NAME` to customize the restaurant app name (default: `Juniper Table & Kitchen`). Set `REACT_APP_INITIAL_LANGUAGE` to `en` or `es` to choose the initial UI language (default: `es`). To use another database file, set `DB_PATH`. The API listens on `PORT` (default `3001`); set `CLIENT_ORIGIN` when the browser app is hosted on another origin.

## Included workflows

- Update menu item names, categories, descriptions, prices, and availability; add dishes as the menu changes; archive and restore dishes without removing past order history.
- Submit guest orders with a table number and optional name.
- Send orders and status changes to connected kitchen displays in real time.
- Manage dishes and open bills in separate staff tabs, with Open Bills and Archive bills sub-tabs for bill management.
- Advance orders through submitted, preparing, ready, served, and closed states.
- Record a full payment, custom amount, equal split, or selected-item payment.
- Archive closed, fully paid bills in bulk while retaining a restorable history.
- Preserve the menu item name and price as they were when an order was submitted.
- Persist menu, order, and payment records in SQLite.

Payment methods in this MVP are **records of payments taken outside the app**. The app does not collect card details or charge a payment method. Prices are hard-coded to USD and are pre-tax; tax, service charges, and discounts are not configured.

## Production build

Build the React app, then run the API server with `NODE_ENV=production`; the server serves the generated frontend from `build/` as well as the API and live updates. Use HTTPS and a persistent writable volume for the SQLite database.

## Not production-ready yet

- Staff authentication and role-based authorization are not implemented. The staff and kitchen views are accessible without login.
- Payment-provider charging, refunds, signed provider webhooks, and reconciliation are not implemented.
- SMS or push notifications are not implemented. Ready notices are live in-app updates while the guest page is open.
- Durable notification queues/outbox processing and request idempotency keys for network retries are not implemented.
- Menu scheduling/effective dates, tax rules, service charges, discounts, and multi-location support are not implemented.
- SQLite is suitable for a single-instance MVP, not a horizontally scaled or high-volume deployment. Production scale should use PostgreSQL and a managed deployment.
- POS, receipt printer, and kitchen hardware integrations need vendor documentation and access before they can be built and verified.
