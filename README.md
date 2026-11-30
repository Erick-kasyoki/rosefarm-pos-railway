# RoseFarm POS on Railway

Sales, stock, customers, suppliers, expenses, reports and roles, with **M-Pesa payments (Daraja STK push, sandbox ready)** and **live screens**. Everything runs on Railway: **one web service + one Postgres database**. Nothing on Netlify.

```
server/server.mjs   Node web server: serves public/ and the API at /api   -> Railway service
server/api.mjs      the API (all routes, rules, roles, M-Pesa)
server/lib/mpesa.mjs   Safaricom Daraja client
server/lib/events.mjs  live updates (Server-Sent Events over Postgres NOTIFY)
public/             front end (index.html + assets)
database/*.sql      schema + upgrades + starter products (embedded by `npm run gen-sql`)
railway.json        build/start/health-check settings for Railway
```

Tables, the first admin and the optional starter products are created automatically when the server starts.

## Deploy (about 10 minutes)

**1. Put the code on GitHub.** Create a repository and upload this folder's contents (`package.json` and `railway.json` must be at the top level, not inside a sub-folder).

**2. Create the project on Railway.** railway.com > *New Project* > *Deploy from GitHub repo* > pick the repo. The first deploy will fail or show "database not connected" until steps 3 and 4 are done. That is expected.

**3. Add the database.** In the project: *+ New* > *Database* > *Add PostgreSQL*.

**4. Set the variables.** Click your **web service** (not Postgres) > *Variables* > add:

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}`  (a reference: if your database service is named differently, use its name) |
| `SESSION_SECRET` | any random string, 32+ characters |
| `ADMIN_PASSWORD` | password for your first admin login, 8+ characters |
| `SEED_SHOP` | `1` to load the starter products (optional, only applies on the very first run) |
| `APP_TIMEZONE` | `Africa/Nairobi` (optional, this is the default) |

Railway redeploys automatically when you save variables.

**5. Get your web address.** Web service > *Settings* > *Networking* > *Generate Domain*. (You can add your own domain there too.)

**6. Open the site**, sign in as `admin` with your `ADMIN_PASSWORD`, then create managers and cashiers under **Users**.

## What's new in 2.2 (menus and sub-pages)

The sidebar items **Purchase, Suppliers, Expenses** and **M-Pesa** now open sub-menus (also shown as tabs at the top of each page). The database upgrades itself on the next start (schema version 11); nothing is deleted. Legacy sale-return totals are restored from their return items when available.

| Menu | Pages |
|---|---|
| **Purchase** | Purchase overview, New purchase, Purchase orders (view, receive goods into stock, record payment, cancel, delete), Purchase returns |
| **Suppliers** | Supply overview, Add new supply, All supplies, Supply categories, Issue supplies, Receive supplies, Supply requests, Supplier directory (the old supplier list) |
| **Expenses** | Expenses overview, All expenses, Expense approval, Payment tracking, Outstanding expenses, Expense analytics, Recurring expenses |
| **M-Pesa** | Payment overview, Export, Update, Delete, Edit |
| **Users** | Update, Activate / Deactivate (single or selected), Delete (single or selected), Import and Export CSV |
| **Activity Log** | Admin-only history of sign-ins and important changes |

Rules worth knowing:
- **Supplies** (packaging, cleaning products, feed ...) are tracked separately from the products you sell. Purchases, however, receive into **product** stock.
- **Expense approval:** an expense recorded by a *manager* waits for an *admin* to approve it, and only approved expenses count in profit and loss and the dashboard. An admin's own expenses are approved automatically. Existing expenses were approved and marked as paid in full by the upgrade.
- **M-Pesa Update** asks Safaricom for the latest result of a waiting payment. **Edit** changes the phone, code or note only. Only an admin can delete a payment that was received, and deleting a payment never deletes the sale.
- **Users import** columns: `username, full_name, role, password, active`. Existing usernames are updated; new users need a password.

## M-Pesa (STK push) <a id="mpesa"></a>

At checkout the cashier chooses **M-Pesa**, types the customer's number and presses **Send M-Pesa request**. The customer gets the PIN prompt on their phone; the POS waits, and **the sale is recorded automatically the moment Safaricom confirms payment** (receipt shows the M-Pesa code). If the customer cancels, enters a wrong PIN or does not answer, nothing is recorded and the cart stays. Managers see every request under **M-Pesa** in the menu.

Without the M-Pesa variables below, nothing changes: M-Pesa is just recorded by hand like before.

### Try it in the sandbox (test money, 10 minutes)

1. Create a free account at **developer.safaricom.co.ke**, then *My Apps > Add a new app* and tick **Lipa Na M-Pesa Sandbox**. Copy the app's **Consumer Key** and **Consumer Secret**.
2. In Railway, web service > *Variables*, add `MPESA_CONSUMER_KEY` and `MPESA_CONSUMER_SECRET`. That is all: `MPESA_ENV` defaults to `sandbox`, and the sandbox shortcode (174379) and Safaricom's public test passkey are built in. Railway supplies your web address (`RAILWAY_PUBLIC_DOMAIN`) so Safaricom knows where to send the result. Generate your domain first (Settings > Networking).
3. After the redeploy, *Settings* in the POS shows **M-Pesa: Connected (sandbox)** and the checkout shows a **SANDBOX / TEST MODE** note.
4. Sell something, choose M-Pesa, and use Safaricom's test number **254708374149**. In the sandbox no phone really rings: Safaricom simulates the customer and calls your POS back a few seconds later.

### Go live later
Apply for **Go Live** in the Safaricom developer portal (you need a Paybill or Till). Then set `MPESA_ENV=production`, the production `MPESA_CONSUMER_KEY` / `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, `MPESA_PASSKEY` (and for a Till: `MPESA_TXN_TYPE=CustomerBuyGoodsOnline` and `MPESA_PARTY_B`). Test with a small real amount first.

### Rules and good to know
- M-Pesa takes **whole shillings**. If the total has cents, the POS tells the cashier how much discount makes it whole.
- Cashiers **must** use the prompt (so a payment cannot be typed in without proof). Managers and admins also get **Record manually (already paid)** for when the network is down.
- Safaricom does not sign its callbacks, so the callback address contains a secret token derived from `SESSION_SECRET`, the amount is checked against the sale, and each payment is applied only once. If the amount paid differs, or the stock ran out while the customer was paying, the payment is marked **Check** on the M-Pesa page (no sale is recorded) so a manager can sort it out.
- If a callback never arrives, the POS asks Safaricom for the result itself.
- If the cashier presses *Stop waiting* and the customer pays anyway, the sale is still recorded automatically; look on the M-Pesa page.
- Not for local use without a public address: Safaricom must be able to reach your server. To develop offline, run the included fake Safaricom: `npm run mock:mpesa` (it calls back after 4 s; `MOCK_RESULT=cancel|wrongpin|silent` simulates failures), then start the POS with `MPESA_BASE_URL=http://localhost:4000 MPESA_CONSUMER_KEY=x MPESA_CONSUMER_SECRET=y PUBLIC_URL=http://localhost:3000 npm start`.

## Live screens

The POS updates itself: when any till sells, stock arrives, or a product or price changes, every open **Point of Sale** grid, **Dashboard**, **Sales** list and **M-Pesa** page refreshes within a second or so, without pressing anything. The green **Live** dot in the top bar shows the connection (it reconnects by itself). It uses Server-Sent Events fed by PostgreSQL `LISTEN/NOTIFY`, so it keeps working even if Railway runs more than one copy of the server. Nothing sensitive travels on the stream: it only says "something changed", and the page then fetches the data the normal, logged-in way.

## Moving your existing data from Netlify / Neon

Do this **before** opening the new site for the first time (otherwise the tables already exist; if so, see the note below).

1. Take a backup of the old database (connection string from Netlify > Data & Storage > Database, or your Neon dashboard):
   ```bash
   pg_dump --no-owner --no-privileges -Fc "OLD_DATABASE_URL" -f pos-backup.dump
   ```
2. Get the **public** connection string of the new database: Railway > Postgres service > *Variables* > `DATABASE_PUBLIC_URL`.
3. Restore:
   ```bash
   pg_restore --no-owner --no-privileges -d "DATABASE_PUBLIC_URL" pos-backup.dump
   ```
4. Open the new site. Your users, products, sales and passwords all carry over (same table layout).

If the new site was already opened and created empty tables, add `--clean --if-exists` to the `pg_restore` command; it replaces them with your old data.

## Good to know

- The server runs continuously (no cold starts). Railway bills by usage, so check your plan and set a usage limit in *Settings > Usage*.
- **Backups:** Railway's Postgres does not back itself up on the basic setup. Enable *Backups* on the Postgres service (Railway > Postgres > *Backups*) and/or run `pg_dump` against `DATABASE_PUBLIC_URL` regularly.
- Sessions are signed cookies, so redeploys and restarts do not sign anyone out. Signing out everyone at once = change `SESSION_SECRET`.
- Variable changes trigger an automatic redeploy.
- Health check: `/api?route=health` returns `{"ok":true}` when the server can reach the database. Railway uses it to confirm a deploy is healthy.
- The database connection uses Railway's private network (`*.railway.internal`), which is free and fast. A public/external URL also works; TLS is used and, because Railway's public proxy uses a self-signed certificate, the certificate chain is not verified unless you set `PGSSL_VERIFY=1`.
- After editing any `database/*.sql` run `npm run gen-sql`, and bump `SCHEMA_VERSION` in `scripts/gen-sql.mjs` if `migrate.sql` changed.

## Run it locally

```bash
npm install
export DATABASE_URL=postgres://postgres:pw@localhost:5432/pos SESSION_SECRET=<32+ random chars> ADMIN_PASSWORD=<8+ chars>
npm start            # http://localhost:3000
```
(Over plain http locally the session cookie is sent without the `Secure` flag, so login works.)

## Testing

`DATABASE_URL=postgres://... npm test` runs 29 end-to-end checks of the API (login, roles, loose-weight sales, voids, reports, throttling...) and `npm run test:mpesa` runs 20 M-Pesa checks (prompt contents, callbacks, cancel, replay, mismatches, fallbacks) against a built-in fake Safaricom. Both need an **empty, throwaway** database; use a different one for each.

## What changed from the Netlify version

- Netlify Function -> a plain Node server (`server/server.mjs`) that serves both the front end and `/api`.
- Removed `netlify.toml`, `@netlify/database` and the Netlify migrations folder; the database is any PostgreSQL via `DATABASE_URL`.
- Security headers moved from `netlify.toml` into the server (same values).
- Client IP for login throttling is now read from Railway's proxy header.
- M-Pesa sandbox/live STK push and live-updating screens were added (see the sections above).
- Tables/admin are created at server start instead of on the first request.
- The API logic, front end and database layout are unchanged.

## Release 8: what was added

- **Dashboard**: pie, bar, line, scatter and area charts (last 30 days).
- **Sales**: search, filters (dates, payment, status, owing, returns, amount), totals, tracking timeline, view, print receipt, delete, **returns** (restock + refund), **credit sales**, analysis tab, CSV export (list and items), CSV import (history only, stock untouched), clear all (admin).
- **Customers**: overview, all customers, groups, purchase history, payment history, credit and debts (payments clear the oldest credit sale first).
- **Products**: overview, edit, CSV export/import (upsert by SKU), clear all (admin).
- **Categories**: CSV export/import, clear all (admin).
- **Stock**: overview, update (set exact quantity, logged under Adjustments), delete, received log with delete, CSV export/import (set or add), clear all (admin).

Database changes are applied automatically on the next start (schema version 8). To sell on credit choose **Credit** at the Point of Sale and pick a customer. "Clear all" actions ask you to type CLEAR.
Front-end additions live in `public/assets/pos-extra.js`; new API routes are at the end of `server/api.mjs`.
