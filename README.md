# Smart Money Tracker Pro — Backend

App-control & public-content backend with an admin panel, following the same
pattern as the PassPad backend (Node.js + Express + libsql/Turso).

## What this backend does — and never does

**It NEVER receives, stores or handles user financial records.** The app is
local-first: income, expenses, accounts, budgets, savings and debts live only
in the on-device sqflite database.

It only manages:

- **App config** — app name, support email, default currency/decimals,
  feature flags (backup / recurring / debts / PDF reports), maintenance mode
  (kill switch) + message, version info, Play Store URL.
- **Default categories** served to the app (`GET /api/categories`).
- **Announcements** (with optional scheduling windows).
- **FAQs** shown in the app's Support screen.
- **Support inbox** — messages users send from the app's support form.
- **Legal pages** — Privacy Policy / Terms, editable in admin, served to the
  app and publicly at `/privacy` and `/terms`.
- **Admin account** (bcrypt + JWT) and an **admin activity log**.
- **JSON export** of all backend content.

## Run locally

```bash
npm install
node server.js            # http://localhost:8080  (admin at /admin)
```

On first run it creates `smartmoney.db` (local SQLite via libsql), seeds the
admin account, default config, the 25 default categories, 5 FAQs and the
legal pages. If `ADMIN_PASSWORD` is not set, a password is generated and
written to `ADMIN-LOGIN.txt` (mode 600) — sign in and change it in
Admin → Account.

## Environment

| Variable | Purpose |
|---|---|
| `PORT` | Port (default 8080) |
| `ADMIN_EMAIL` | Admin login email (default info@adbiyas.com) |
| `ADMIN_PASSWORD` | Optional initial admin password |
| `JWT_SECRET` | Optional fixed JWT secret (random per boot if unset) |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Use Turso instead of the local file DB |

## API summary

Public (app): `GET /api/config`, `GET /api/announcements`, `GET /api/faqs`,
`GET /api/categories`, `GET /api/legal/:key`, `POST /api/support`,
`GET /privacy`, `GET /terms`, `GET /health`.

Admin (JWT, `/admin/api/*`): login, dashboard, config get/put, categories
CRUD, announcements CRUD, FAQs CRUD, support list/status/delete, legal
get/put, change-password, JSON export.
