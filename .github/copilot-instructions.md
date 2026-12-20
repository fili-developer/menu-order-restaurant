# Copilot repository instructions

## Commands

Prerequisites: Node.js 20+, npm.

- Install: `npm install`
- Run the React client and API together: `npm run dev` (client: `http://localhost:3000`; API/Socket.IO: port `3001`)
- Run the React client only: `npm start`
- Run the API only: `npm run server`
- Production frontend build: `npm run build`
- Frontend test suite (non-watch): `npm test -- --watchAll=false`
- Run one frontend test file: `npm test -- --watchAll=false --runTestsByPath src/App.test.js`
- Server test suite: `npm run test:server`
- Run one server test by name: `node --test --test-name-pattern="<test name substring>" server/app.test.js`

There is no npm lint script. The React app is subject to `react-scripts`' CRA ESLint configuration from `package.json`; use the relevant `react-scripts` build/test tooling rather than assuming a standalone lint command.

Environment:
- `REACT_APP_API_URL` overrides the frontend API/Socket.IO origin.
- `REACT_APP_APP_NAME` overrides the restaurant name shown in the UI (default `Juniper Table & Kitchen`).
- `DB_PATH` overrides the SQLite file (default `data/restaurant.sqlite`).
- `PORT` changes the API port (default `3001`).
- `CLIENT_ORIGIN` can be used when the browser app is hosted on another origin.
- Production: set `NODE_ENV=production`; the Express server serves `build/` and the API/live-update endpoints.

## Architecture

This is a Create React App restaurant-ordering MVP with an Express + Socket.IO API and `sql.js` SQLite persistence.

- [src/App.js](../src/App.js) owns the single-page guest/staff UI and most application state. It switches among guest ordering and staff kitchen, menu, bill, and role views.
- [src/services/api.js](../src/services/api.js) is the frontend HTTP and Socket.IO boundary. It derives the API origin from `REACT_APP_API_URL`, port `3000` development, or same-origin, and initializes the shared Socket.IO client.
- [src/services/pdf.js](../src/services/pdf.js) contains bill PDF generation; [src/config/appName.js](../src/config/appName.js) resolves the configured application name.
- [server/app.js](../server/app.js) creates the Express/HTTP/Socket.IO application, schema, SQLite-backed data access, REST routes, business rules, and production static serving. [server/index.js](../server/index.js) is the executable entry point.
- SQLite is file-backed through `sql.js`: the server exports the in-memory database and atomically replaces the configured database file after persistence. Tests pass temporary `DB_PATH`-equivalent paths to `createApplication`.
- `/api/*` is the REST surface. Menu/order/payment/role mutations emit Socket.IO events (`menu:updated`, `order:updated`, and `order:ready`) consumed by the React app for live refreshes.
- The database stores menu items, orders and snapshots of ordered items, payments and allocations, and roles. Ordered item names/prices are snapshots so later menu edits do not change existing order history.

## Repository conventions

- Frontend and server code is JavaScript/CommonJS on the server and ES modules/React JSX on the frontend.
- Database/API payload fields do not form a fully uniform casing layer: SQLite columns commonly use `snake_case`, while request objects and many frontend-facing fields use camelCase (for example `priceCents` on writes and `price_cents` in menu rows). Match the existing route/request shape rather than mechanically converting names.
- Preserve order-history invariants: menu changes and archiving must not rewrite an order's item name or unit price snapshot.
- Server status transitions are explicit and centralized (for example submitted -> preparing/cancelled, preparing -> ready/cancelled, ready -> served, served -> closed); API changes should preserve/extend that transition model.
- Socket.IO updates are application refresh signals, not a separate source of truth. Mutation handlers should keep REST responses and emitted state consistent.
- Frontend tests mock [src/services/api.js](../src/services/api.js); account for both mocked REST methods and Socket.IO handler registration when changing `App` effects or mutation flows.
- Server tests use Node's built-in test runner, create a temporary SQLite database per test, start the app on an ephemeral port, and exercise HTTP routes; add cases alongside [server/app.test.js](../server/app.test.js) rather than depending on the repository database.
- Frontend tests live beside their source in [src/App.test.js](../src/App.test.js) and mock API and Socket.IO modules; server tests live in [server/app.test.js](../server/app.test.js).
- Server auth/role concepts are an MVP: role/tab permissions and password handling are implemented in the server, but do not imply broader production authentication or authorization guarantees documented in [README.md](../README.md).
