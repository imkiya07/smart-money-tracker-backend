'use strict';
/*
 * Smart Money Tracker Pro backend — app control & public content ONLY.
 *
 * The Smart Money Tracker Pro app is local-first: every financial record
 * (income, expenses, accounts, budgets, savings, debts) is stored ONLY in
 * the on-device sqflite database. This server NEVER receives, stores or
 * handles user financial data.
 *
 * It only manages: app config (currency defaults, feature flags,
 * maintenance mode / kill switch), default categories served to the app,
 * announcements, FAQs, support messages, legal pages (Privacy / Terms),
 * an admin activity log, and the admin account.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@libsql/client');

const PORT = process.env.PORT || 8080;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'info@adbiyas.com').toLowerCase();
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

/* ---------------- Database ---------------- */
const useTurso = Boolean(process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN);
const db = createClient(
  useTurso
    ? { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN }
    : { url: 'file:' + path.join(__dirname, 'smartmoney.db') }
);

const DEFAULT_INCOME_CATEGORIES = [
  'Salary', 'Business', 'Freelancing', 'Investment Returns',
  'Rental Income', 'Gift', 'Commission', 'Other Income',
  'Bonus', 'Interest', 'Refund', 'Sold Items', 'Remittance Received',
  'Allowance', 'Pension', 'Cashback & Rewards', 'Dividends', 'Insurance Payout',
];
const DEFAULT_EXPENSE_CATEGORIES = [
  'Food', 'Grocery', 'Transportation', 'Housing', 'Rent', 'Electricity',
  'Internet', 'Shopping', 'Healthcare', 'Education', 'Entertainment',
  'Travel', 'Insurance', 'Utilities', 'Family', 'Personal Care', 'Other',
  'Phone Bill', 'Subscriptions', 'Ads & Marketing', 'Domain & Hosting',
  'Bank Fees', 'Tax', 'Loan Payment', 'Charity & Zakat', 'Remittance Sent',
  'Dining Out', 'Clothing', 'Home Maintenance', 'Kids', 'Savings & Investment',
  'Fuel', 'Parking', 'Rideshare', 'Pharmacy', 'Gym & Fitness', 'Water Bill',
  'Gas Bill', 'Barber & Salon', 'Books', 'Games', 'Hobbies', 'Childcare',
  'Pets', 'Car Maintenance', 'Gifts Given',
];

const DEFAULT_CONFIG = {
  app_name: 'Smart Money Tracker Pro',
  support_email: 'info@adbiyas.com',
  default_currency: 'USD',
  default_decimals: '2',
  maintenance_mode: 'false',
  maintenance_message: 'Smart Money Tracker Pro is temporarily under maintenance. Your data is safe on your device.',
  feature_backup: 'true',
  feature_recurring: 'true',
  feature_debts: 'true',
  feature_pdf_reports: 'true',
  min_supported_version: '1.0.0',
  latest_version: '1.0.0',
  play_store_url: 'https://play.google.com/store/apps/details?id=com.adbiyas.smartmoney',
};

const DEFAULT_PRIVACY = `Smart Money Tracker Pro — Privacy Policy

Operator: Adbiyas Inc, Queens, New York, USA. Contact: info@adbiyas.com.

YOUR FINANCIAL DATA STAYS ON YOUR DEVICE.
All income, expense, account, budget, savings-goal and debt records you enter
in Smart Money Tracker Pro are stored only in the app's local database on
your device. We do not collect, transmit, sell or have access to your
financial records, amounts, categories or notes. Uninstalling the app deletes
this local data unless you exported a backup file yourself.

WHAT THE APP'S BACKEND DOES HANDLE
- App configuration and announcements delivered to the app.
- Support messages: if you contact support through the app, we receive the
  name, email address and message you type, solely to reply to you.
- No analytics trackers, no advertising SDKs, no account registration.

BACKUPS
Backup/export files are created by you, on your device, and shared only
where you choose to send them. Keep them safe: anyone with the file can read
your records.

CHANGES
We may update this policy; the current version is always available in the app
and on this page.`;

const DEFAULT_TERMS = `Smart Money Tracker Pro — Terms of Service

Operator: Adbiyas Inc, Queens, New York, USA.

Smart Money Tracker Pro is a personal finance record-keeping tool. It is not
a bank, does not hold or move real money, and does not provide financial,
tax or investment advice. All balances, budgets, savings progress and debt
figures are calculated from records you enter; you are responsible for the
accuracy of your entries and for keeping your own backups.

The app is provided "as is" without warranties. To the maximum extent
permitted by law, Adbiyas Inc is not liable for losses arising from use of
the app, including data loss on your device.

By using the app you agree to these terms.`;

async function initDb() {
  await db.batch([
    `CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(name, kind)
    )`,
    `CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      starts_at TEXT,
      ends_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS faqs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      answer TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS support_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS legal_pages (
      page_key TEXT PRIMARY KEY,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ]);

  // Seed the admin from ADMIN_PASSWORD env when it is set (unchanged behaviour).
  // When it is NOT set, no admin is seeded: the owner claims the account once
  // via the one-time /admin/setup flow (see below). If an admin row already
  // exists (e.g. claimed earlier), nothing changes here.
  if (process.env.ADMIN_PASSWORD) {
    const existing = await db.execute({ sql: 'SELECT id FROM admins WHERE email = ?', args: [ADMIN_EMAIL] });
    if (existing.rows.length === 0) {
      const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 10);
      await db.execute({ sql: 'INSERT INTO admins (email, password_hash) VALUES (?, ?)', args: [ADMIN_EMAIL, hash] });
      console.log('[setup] Admin account created from ADMIN_PASSWORD env');
    }
  }

  // Seed config defaults
  for (const [k, v] of Object.entries(DEFAULT_CONFIG)) {
    await db.execute({ sql: 'INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)', args: [k, v] });
  }
  // Seed categories
  let i = 0;
  for (const name of DEFAULT_INCOME_CATEGORIES) {
    await db.execute({ sql: 'INSERT OR IGNORE INTO categories (name, kind, sort_order) VALUES (?, ?, ?)', args: [name, 'income', i++] });
  }
  i = 0;
  for (const name of DEFAULT_EXPENSE_CATEGORIES) {
    await db.execute({ sql: 'INSERT OR IGNORE INTO categories (name, kind, sort_order) VALUES (?, ?, ?)', args: [name, 'expense', i++] });
  }
  // Seed FAQs
  const faqCount = await db.execute('SELECT COUNT(*) AS c FROM faqs');
  if (Number(faqCount.rows[0].c) === 0) {
    const faqs = [
      ['Where is my financial data stored?', 'All of your financial records are stored only on your device, in the app\'s local database. They are never uploaded to any server. Use Settings → Backup in the app to export a copy you control.'],
      ['Do transfers count as income or expenses?', 'No. Transfers move money between your own accounts and are recorded as a linked debit + credit pair. They change account balances only.'],
      ['How do recurring transactions work?', 'Due recurring items (salary, rent, bills, subscriptions) are generated when you open the app. Each scheduled date is generated at most once, so there are no duplicates.'],
      ['Which currencies are supported?', 'USD, BDT, INR, EUR, GBP, CAD and AUD as a display currency. The app does not convert between currencies.'],
      ['How do I restore a backup?', 'In the app: Settings → Restore from backup, pick your exported JSON backup file, and confirm. Restoring replaces all current data in the app.'],
    ];
    for (let j = 0; j < faqs.length; j++) {
      await db.execute({ sql: 'INSERT INTO faqs (question, answer, sort_order) VALUES (?, ?, ?)', args: [faqs[j][0], faqs[j][1], j] });
    }
  }
  // Seed legal pages
  await db.execute({ sql: 'INSERT OR IGNORE INTO legal_pages (page_key, content) VALUES (?, ?)', args: ['privacy', DEFAULT_PRIVACY] });
  await db.execute({ sql: 'INSERT OR IGNORE INTO legal_pages (page_key, content) VALUES (?, ?)', args: ['terms', DEFAULT_TERMS] });
}

/* ---------------- Helpers ---------------- */
async function getConfigMap() {
  const r = await db.execute('SELECT key, value FROM config');
  const out = {};
  for (const row of r.rows) out[row.key] = row.value;
  return out;
}

async function logActivity(action, detail) {
  try {
    await db.execute({ sql: 'INSERT INTO activity_log (action, detail) VALUES (?, ?)', args: [action, String(detail || '').slice(0, 500)] });
    await db.execute('DELETE FROM activity_log WHERE id NOT IN (SELECT id FROM activity_log ORDER BY id DESC LIMIT 200)');
  } catch (_) {}
}

function requireAdmin(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    req.admin = jwt.verify(token, JWT_SECRET);
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function bool(v) { return v === true || v === 'true' || v === 1 || v === '1'; }

/* ---------------- App ---------------- */
const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => res.json({ ok: true, app: 'smart-money-tracker-pro' }));

/* ----- Public API (used by the app) ----- */
app.get('/api/config', async (req, res) => {
  const c = await getConfigMap();
  res.json({
    app_name: c.app_name,
    support_email: c.support_email,
    default_currency: c.default_currency,
    default_decimals: Number(c.default_decimals || 2),
    maintenance_mode: bool(c.maintenance_mode),
    maintenance_message: c.maintenance_message,
    features: {
      backup: bool(c.feature_backup),
      recurring: bool(c.feature_recurring),
      debts: bool(c.feature_debts),
      pdf_reports: bool(c.feature_pdf_reports),
    },
    min_supported_version: c.min_supported_version,
    latest_version: c.latest_version,
    play_store_url: c.play_store_url,
  });
});

app.get('/api/announcements', async (req, res) => {
  const now = new Date().toISOString();
  const r = await db.execute({
    sql: `SELECT id, title, body, created_at FROM announcements
          WHERE active = 1
            AND (starts_at IS NULL OR starts_at <= ?)
            AND (ends_at IS NULL OR ends_at >= ?)
          ORDER BY id DESC`,
    args: [now, now],
  });
  res.json(r.rows);
});

app.get('/api/faqs', async (req, res) => {
  const r = await db.execute('SELECT id, question, answer FROM faqs ORDER BY sort_order ASC, id ASC');
  res.json(r.rows);
});

app.get('/api/categories', async (req, res) => {
  const r = await db.execute('SELECT name, kind FROM categories WHERE active = 1 ORDER BY kind, sort_order, name');
  const out = { income: [], expense: [] };
  for (const row of r.rows) {
    if (out[row.kind]) out[row.kind].push(row.name);
  }
  res.json(out);
});

app.get('/api/legal/:key', async (req, res) => {
  const key = req.params.key === 'terms' ? 'terms' : 'privacy';
  const r = await db.execute({ sql: 'SELECT content, updated_at FROM legal_pages WHERE page_key = ?', args: [key] });
  if (r.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ page: key, content: r.rows[0].content, updated_at: r.rows[0].updated_at });
});

app.get('/privacy', async (req, res) => {
  const r = await db.execute({ sql: 'SELECT content FROM legal_pages WHERE page_key = ?', args: ['privacy'] });
  res.type('text/plain').send(r.rows.length ? r.rows[0].content : DEFAULT_PRIVACY);
});

app.get('/terms', async (req, res) => {
  const r = await db.execute({ sql: 'SELECT content FROM legal_pages WHERE page_key = ?', args: ['terms'] });
  res.type('text/plain').send(r.rows.length ? r.rows[0].content : DEFAULT_TERMS);
});

app.post('/api/support', async (req, res) => {
  const { name, email, message } = req.body || {};
  if (!name || !email || !message || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: 'Name, a valid email and a message are required.' });
  }
  await db.execute({
    sql: 'INSERT INTO support_messages (name, email, message) VALUES (?, ?, ?)',
    args: [String(name).slice(0, 120), String(email).slice(0, 160), String(message).slice(0, 5000)],
  });
  res.status(201).json({ ok: true });
});

/* ----- One-time admin setup (claim flow) -----
 * Open ONLY while no usable admin credential exists: ADMIN_PASSWORD env is
 * unset AND the admins table is empty. The owner opens /admin/setup once,
 * chooses a password (stored only as a bcrypt hash), and setup then closes
 * permanently. If ADMIN_PASSWORD is set, setup is disabled entirely. */
async function adminSetupOpen() {
  if (process.env.ADMIN_PASSWORD) return false;
  const r = await db.execute('SELECT COUNT(*) AS c FROM admins');
  return Number(r.rows[0].c) === 0;
}

app.get('/admin/setup', async (req, res) => {
  if (!(await adminSetupOpen())) {
    return res.status(404).type('text/plain').send('Setup already completed.');
  }
  res.type('html').send(SETUP_HTML.split('__ADMIN_EMAIL__').join(ADMIN_EMAIL));
});

app.post('/admin/setup', async (req, res) => {
  if (!(await adminSetupOpen())) {
    return res.status(404).json({ error: 'Setup already completed' });
  }
  const { password, confirm_password } = req.body || {};
  if (!password || String(password).length < 10) {
    return res.status(400).json({ error: 'Password must be at least 10 characters' });
  }
  if (String(password) !== String(confirm_password || '')) {
    return res.status(400).json({ error: 'Passwords do not match' });
  }
  try {
    const hash = await bcrypt.hash(String(password), 10);
    await db.execute({ sql: 'INSERT INTO admins (email, password_hash) VALUES (?, ?)', args: [ADMIN_EMAIL, hash] });
  } catch (_) {
    return res.status(409).json({ error: 'Setup already completed' });
  }
  await logActivity('admin_setup', ADMIN_EMAIL);
  res.json({ ok: true, email: ADMIN_EMAIL });
});

/* ----- Admin auth ----- */
app.post('/admin/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const r = await db.execute({ sql: 'SELECT * FROM admins WHERE email = ?', args: [String(email).toLowerCase()] });
  if (r.rows.length === 0) return res.status(401).json({ error: 'Invalid email or password' });
  const ok = await bcrypt.compare(String(password), r.rows[0].password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
  const token = jwt.sign({ email: r.rows[0].email }, JWT_SECRET, { expiresIn: '12h' });
  await logActivity('login', r.rows[0].email);
  res.json({ token, email: r.rows[0].email });
});

app.get('/admin/api/dashboard', requireAdmin, async (req, res) => {
  const counts = {};
  for (const t of ['announcements', 'faqs', 'categories', 'support_messages']) {
    const r = await db.execute(`SELECT COUNT(*) AS c FROM ${t}`);
    counts[t] = Number(r.rows[0].c);
  }
  const open = await db.execute("SELECT COUNT(*) AS c FROM support_messages WHERE status = 'open'");
  counts.support_open = Number(open.rows[0].c);
  const config = await getConfigMap();
  const activity = await db.execute('SELECT action, detail, created_at FROM activity_log ORDER BY id DESC LIMIT 20');
  res.json({ counts, config, activity: activity.rows });
});

/* ----- Admin: config ----- */
app.get('/admin/api/config', requireAdmin, async (req, res) => {
  res.json(await getConfigMap());
});

app.put('/admin/api/config', requireAdmin, async (req, res) => {
  const allowed = Object.keys(DEFAULT_CONFIG);
  const body = req.body || {};
  for (const k of allowed) {
    if (body[k] !== undefined) {
      await db.execute({
        sql: 'INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        args: [k, String(body[k]).slice(0, 2000)],
      });
    }
  }
  await logActivity('config_update', Object.keys(body).join(','));
  res.json({ ok: true });
});

/* ----- Admin: categories ----- */
app.get('/admin/api/categories', requireAdmin, async (req, res) => {
  const r = await db.execute('SELECT * FROM categories ORDER BY kind, sort_order, name');
  res.json(r.rows);
});

app.post('/admin/api/categories', requireAdmin, async (req, res) => {
  const { name, kind } = req.body || {};
  if (!name || !['income', 'expense'].includes(kind)) {
    return res.status(400).json({ error: 'Name and kind (income|expense) are required' });
  }
  try {
    const r = await db.execute({
      sql: 'INSERT INTO categories (name, kind) VALUES (?, ?)',
      args: [String(name).slice(0, 80), kind],
    });
    await logActivity('category_add', `${kind}: ${name}`);
    res.status(201).json({ ok: true, id: Number(r.lastInsertRowid) });
  } catch (e) {
    res.status(400).json({ error: 'Category already exists' });
  }
});

app.put('/admin/api/categories/:id', requireAdmin, async (req, res) => {
  const { name, active, sort_order } = req.body || {};
  const cur = await db.execute({ sql: 'SELECT * FROM categories WHERE id = ?', args: [req.params.id] });
  if (cur.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const c = cur.rows[0];
  await db.execute({
    sql: 'UPDATE categories SET name = ?, active = ?, sort_order = ? WHERE id = ?',
    args: [
      name !== undefined ? String(name).slice(0, 80) : c.name,
      active !== undefined ? (bool(active) ? 1 : 0) : c.active,
      sort_order !== undefined ? Number(sort_order) : c.sort_order,
      req.params.id,
    ],
  });
  await logActivity('category_update', `#${req.params.id}`);
  res.json({ ok: true });
});

app.delete('/admin/api/categories/:id', requireAdmin, async (req, res) => {
  await db.execute({ sql: 'DELETE FROM categories WHERE id = ?', args: [req.params.id] });
  await logActivity('category_delete', `#${req.params.id}`);
  res.json({ ok: true });
});

/* ----- Admin: announcements ----- */
app.get('/admin/api/announcements', requireAdmin, async (req, res) => {
  const r = await db.execute('SELECT * FROM announcements ORDER BY id DESC');
  res.json(r.rows);
});

app.post('/admin/api/announcements', requireAdmin, async (req, res) => {
  const { title, body, active, starts_at, ends_at } = req.body || {};
  if (!title) return res.status(400).json({ error: 'Title is required' });
  const r = await db.execute({
    sql: 'INSERT INTO announcements (title, body, active, starts_at, ends_at) VALUES (?, ?, ?, ?, ?)',
    args: [String(title).slice(0, 200), String(body || '').slice(0, 5000), bool(active === undefined ? true : active) ? 1 : 0, starts_at || null, ends_at || null],
  });
  await logActivity('announcement_add', title);
  res.status(201).json({ ok: true, id: Number(r.lastInsertRowid) });
});

app.put('/admin/api/announcements/:id', requireAdmin, async (req, res) => {
  const { title, body, active, starts_at, ends_at } = req.body || {};
  const cur = await db.execute({ sql: 'SELECT * FROM announcements WHERE id = ?', args: [req.params.id] });
  if (cur.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const a = cur.rows[0];
  await db.execute({
    sql: `UPDATE announcements SET title = ?, body = ?, active = ?, starts_at = ?, ends_at = ?,
          updated_at = datetime('now') WHERE id = ?`,
    args: [
      title !== undefined ? String(title).slice(0, 200) : a.title,
      body !== undefined ? String(body).slice(0, 5000) : a.body,
      active !== undefined ? (bool(active) ? 1 : 0) : a.active,
      starts_at !== undefined ? (starts_at || null) : a.starts_at,
      ends_at !== undefined ? (ends_at || null) : a.ends_at,
      req.params.id,
    ],
  });
  await logActivity('announcement_update', `#${req.params.id}`);
  res.json({ ok: true });
});

app.delete('/admin/api/announcements/:id', requireAdmin, async (req, res) => {
  await db.execute({ sql: 'DELETE FROM announcements WHERE id = ?', args: [req.params.id] });
  await logActivity('announcement_delete', `#${req.params.id}`);
  res.json({ ok: true });
});

/* ----- Admin: FAQs ----- */
app.get('/admin/api/faqs', requireAdmin, async (req, res) => {
  const r = await db.execute('SELECT * FROM faqs ORDER BY sort_order, id');
  res.json(r.rows);
});

app.post('/admin/api/faqs', requireAdmin, async (req, res) => {
  const { question, answer, sort_order } = req.body || {};
  if (!question) return res.status(400).json({ error: 'Question is required' });
  const r = await db.execute({
    sql: 'INSERT INTO faqs (question, answer, sort_order) VALUES (?, ?, ?)',
    args: [String(question).slice(0, 300), String(answer || '').slice(0, 5000), Number(sort_order || 0)],
  });
  await logActivity('faq_add', question);
  res.status(201).json({ ok: true, id: Number(r.lastInsertRowid) });
});

app.put('/admin/api/faqs/:id', requireAdmin, async (req, res) => {
  const { question, answer, sort_order } = req.body || {};
  const cur = await db.execute({ sql: 'SELECT * FROM faqs WHERE id = ?', args: [req.params.id] });
  if (cur.rows.length === 0) return res.status(404).json({ error: 'Not found' });
  const f = cur.rows[0];
  await db.execute({
    sql: 'UPDATE faqs SET question = ?, answer = ?, sort_order = ? WHERE id = ?',
    args: [
      question !== undefined ? String(question).slice(0, 300) : f.question,
      answer !== undefined ? String(answer).slice(0, 5000) : f.answer,
      sort_order !== undefined ? Number(sort_order) : f.sort_order,
      req.params.id,
    ],
  });
  await logActivity('faq_update', `#${req.params.id}`);
  res.json({ ok: true });
});

app.delete('/admin/api/faqs/:id', requireAdmin, async (req, res) => {
  await db.execute({ sql: 'DELETE FROM faqs WHERE id = ?', args: [req.params.id] });
  await logActivity('faq_delete', `#${req.params.id}`);
  res.json({ ok: true });
});

/* ----- Admin: support inbox ----- */
app.get('/admin/api/support', requireAdmin, async (req, res) => {
  const r = await db.execute('SELECT * FROM support_messages ORDER BY id DESC LIMIT 200');
  res.json(r.rows);
});

app.put('/admin/api/support/:id', requireAdmin, async (req, res) => {
  const { status } = req.body || {};
  if (!['open', 'closed'].includes(status)) return res.status(400).json({ error: 'status must be open|closed' });
  await db.execute({ sql: 'UPDATE support_messages SET status = ? WHERE id = ?', args: [status, req.params.id] });
  await logActivity('support_status', `#${req.params.id} -> ${status}`);
  res.json({ ok: true });
});

app.delete('/admin/api/support/:id', requireAdmin, async (req, res) => {
  await db.execute({ sql: 'DELETE FROM support_messages WHERE id = ?', args: [req.params.id] });
  await logActivity('support_delete', `#${req.params.id}`);
  res.json({ ok: true });
});

/* ----- Admin: legal pages ----- */
app.get('/admin/api/legal/:key', requireAdmin, async (req, res) => {
  const key = req.params.key === 'terms' ? 'terms' : 'privacy';
  const r = await db.execute({ sql: 'SELECT * FROM legal_pages WHERE page_key = ?', args: [key] });
  res.json(r.rows[0] || { page_key: key, content: '' });
});

app.put('/admin/api/legal/:key', requireAdmin, async (req, res) => {
  const key = req.params.key === 'terms' ? 'terms' : 'privacy';
  const { content } = req.body || {};
  await db.execute({
    sql: `INSERT INTO legal_pages (page_key, content, updated_at) VALUES (?, ?, datetime('now'))
          ON CONFLICT(page_key) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`,
    args: [key, String(content || '').slice(0, 60000)],
  });
  await logActivity('legal_update', key);
  res.json({ ok: true });
});

/* ----- Admin: account ----- */
app.post('/admin/api/change-password', requireAdmin, async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password || String(new_password).length < 8) {
    return res.status(400).json({ error: 'Current password and a new password of 8+ characters are required' });
  }
  const r = await db.execute({ sql: 'SELECT * FROM admins WHERE email = ?', args: [req.admin.email] });
  if (r.rows.length === 0) return res.status(404).json({ error: 'Admin not found' });
  const ok = await bcrypt.compare(String(current_password), r.rows[0].password_hash);
  if (!ok) return res.status(401).json({ error: 'Current password is incorrect' });
  const hash = await bcrypt.hash(String(new_password), 10);
  await db.execute({ sql: 'UPDATE admins SET password_hash = ? WHERE email = ?', args: [hash, req.admin.email] });
  await logActivity('password_change', req.admin.email);
  res.json({ ok: true });
});

/* ----- Admin: JSON export ----- */
app.get('/admin/api/export', requireAdmin, async (req, res) => {
  const out = { exported_at: new Date().toISOString(), app: 'smart-money-tracker-pro-backend' };
  for (const t of ['config', 'categories', 'announcements', 'faqs', 'support_messages', 'legal_pages', 'activity_log']) {
    const r = await db.execute(`SELECT * FROM ${t}`);
    out[t] = r.rows;
  }
  await logActivity('export', 'json');
  res.setHeader('Content-Disposition', 'attachment; filename="smart-money-backend-export.json"');
  res.json(out);
});

/* ----- One-time setup page (single-page HTML) ----- */
const SETUP_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Money Tracker Pro — Admin Setup</title>
<style>
  :root{--green:#1B9E57;--navy:#0E2A47;--gray:#F2F4F7}
  *{box-sizing:border-box} body{margin:0;font-family:system-ui,Segoe UI,Roboto,sans-serif;background:var(--gray);color:#17233b}
  header{background:var(--navy);color:#fff;padding:14px 20px}
  header b{font-size:17px}
  .wrap{max-width:520px;margin:0 auto;padding:18px}
  .card{background:#fff;border-radius:14px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  input{width:100%;padding:9px;border:1px solid #ccd4e0;border-radius:8px;margin:5px 0 10px}
  label{font-size:13px;color:#445}
  button{background:var(--green);color:#fff;border:0;padding:9px 16px;border-radius:8px;cursor:pointer}
  .err{color:#c0392b;min-height:20px} .ok{color:var(--green)}
  .note{background:#eef7f1;border:1px solid #bfe6cf;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:12px}
</style></head>
<body>
<header><b>💰 Smart Money Tracker Pro — Admin Setup</b></header>
<div class="wrap">
  <div class="card">
    <h3>Claim the admin account</h3>
    <div class="note">This one-time setup runs only because no admin account exists yet. Choose a password for the admin account below — after this, setup closes permanently and you sign in at <b>/admin</b>.</div>
    <label>Admin email</label><input id="su_email" type="email" value="__ADMIN_EMAIL__" readonly>
    <label>Password (10+ characters)</label><input id="su_pass" type="password" autocomplete="new-password">
    <label>Confirm password</label><input id="su_pass2" type="password" autocomplete="new-password">
    <button id="su_btn">Create admin account</button>
    <div id="su_msg" class="err"></div>
  </div>
</div>
<script>
function $(id){return document.getElementById(id)}
$('su_btn').onclick = async function(){
  var msg = $('su_msg'); msg.textContent = ''; msg.className = 'err';
  try{
    var r = await fetch('/admin/setup', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({password: $('su_pass').value, confirm_password: $('su_pass2').value})});
    var d = await r.json().catch(function(){return {}});
    if(!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    msg.className = 'ok';
    msg.textContent = 'Admin account created. Taking you to the sign-in page…';
    setTimeout(function(){ location.href = '/admin'; }, 1200);
  }catch(e){ msg.textContent = e.message; }
};
</script>
</body></html>`;

/* ----- Admin panel (single-page HTML) ----- */
app.get('/admin', (req, res) => res.type('html').send(ADMIN_HTML));
app.get('/', (req, res) => res.redirect('/admin'));

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Money Tracker Pro — Admin</title>
<style>
  :root{--green:#1B9E57;--navy:#0E2A47;--gray:#F2F4F7}
  *{box-sizing:border-box} body{margin:0;font-family:system-ui,Segoe UI,Roboto,sans-serif;background:var(--gray);color:#17233b}
  header{background:var(--navy);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center}
  header b{font-size:17px} button{background:var(--green);color:#fff;border:0;padding:8px 14px;border-radius:8px;cursor:pointer}
  button.gray{background:#5b6b82} button.red{background:#c0392b} button:disabled{opacity:.5}
  .wrap{max-width:1080px;margin:0 auto;padding:18px}
  .card{background:#fff;border-radius:14px;padding:16px;margin-bottom:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  input,textarea,select{width:100%;padding:9px;border:1px solid #ccd4e0;border-radius:8px;margin:5px 0 10px}
  label{font-size:13px;color:#445} .row{display:flex;gap:10px;flex-wrap:wrap} .row>*{flex:1}
  nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
  nav button{background:#fff;color:var(--navy);border:1px solid #ccd4e0} nav button.on{background:var(--navy);color:#fff}
  table{width:100%;border-collapse:collapse;font-size:14px} td,th{padding:7px;border-bottom:1px solid #e5e9f0;text-align:left;vertical-align:top}
  .stat{display:inline-block;background:var(--gray);border-radius:10px;padding:10px 14px;margin:4px}
  .stat b{font-size:20px;display:block}
  .hidden{display:none} .msg{color:var(--green);min-height:20px} .err{color:#c0392b}
  .note{background:#eef7f1;border:1px solid #bfe6cf;border-radius:10px;padding:10px 12px;font-size:13px}
</style></head>
<body>
<header><b>💰 Smart Money Tracker Pro — Admin</b><span id="who"></span></header>
<div class="wrap">
  <div id="loginCard" class="card">
    <h3>Admin sign in</h3>
    <label>Email</label><input id="li_email" type="email" autocomplete="username">
    <label>Password</label><input id="li_pass" type="password" autocomplete="current-password">
    <button id="li_btn">Sign in</button>
    <div id="li_msg" class="err"></div>
  </div>

  <div id="panel" class="hidden">
    <nav id="tabs">
      <button data-tab="dashboard" class="on">Dashboard</button>
      <button data-tab="config">App Config</button>
      <button data-tab="categories">Default Categories</button>
      <button data-tab="announcements">Announcements</button>
      <button data-tab="faqs">FAQ</button>
      <button data-tab="support">Support Inbox</button>
      <button data-tab="legal">Legal Pages</button>
      <button data-tab="account">Account</button>
    </nav>
    <div class="msg" id="msg"></div>

    <section id="tab-dashboard" class="card">
      <h3>Dashboard</h3>
      <div class="note">This backend controls app content and configuration only. Users' financial records live exclusively on their own devices and are never sent here.</div>
      <div id="dash_stats" style="margin-top:10px"></div>
      <h4>Recent admin activity</h4>
      <div id="dash_activity"></div>
      <p><button class="gray" id="export_btn">Download JSON export</button></p>
    </section>

    <section id="tab-config" class="card hidden">
      <h3>App Config</h3>
      <div class="row">
        <div><label>App name</label><input id="c_app_name"></div>
        <div><label>Support email</label><input id="c_support_email"></div>
      </div>
      <div class="row">
        <div><label>Default currency</label>
          <select id="c_default_currency"><option>USD</option><option>BDT</option><option>INR</option><option>EUR</option><option>GBP</option><option>CAD</option><option>AUD</option></select></div>
        <div><label>Default decimals</label><input id="c_default_decimals" type="number" min="0" max="3"></div>
      </div>
      <div class="row">
        <div><label>Min supported version</label><input id="c_min_supported_version"></div>
        <div><label>Latest version</label><input id="c_latest_version"></div>
      </div>
      <label>Play Store URL</label><input id="c_play_store_url">
      <div class="row">
        <div><label>Maintenance mode</label><select id="c_maintenance_mode"><option value="false">Off</option><option value="true">ON (kill switch)</option></select></div>
        <div><label>Feature: Backup</label><select id="c_feature_backup"><option value="true">On</option><option value="false">Off</option></select></div>
        <div><label>Feature: Recurring</label><select id="c_feature_recurring"><option value="true">On</option><option value="false">Off</option></select></div>
        <div><label>Feature: Debts</label><select id="c_feature_debts"><option value="true">On</option><option value="false">Off</option></select></div>
        <div><label>Feature: PDF reports</label><select id="c_feature_pdf_reports"><option value="true">On</option><option value="false">Off</option></select></div>
      </div>
      <label>Maintenance message</label><textarea id="c_maintenance_message" rows="2"></textarea>
      <button id="config_save">Save config</button>
    </section>

    <section id="tab-categories" class="card hidden">
      <h3>Default Categories (served to the app)</h3>
      <div class="row">
        <div><label>Name</label><input id="cat_name"></div>
        <div><label>Kind</label><select id="cat_kind"><option value="income">Income</option><option value="expense">Expense</option></select></div>
      </div>
      <button id="cat_add">Add category</button>
      <div id="cat_list" style="margin-top:10px"></div>
    </section>

    <section id="tab-announcements" class="card hidden">
      <h3>Announcements</h3>
      <label>Title</label><input id="an_title">
      <label>Body</label><textarea id="an_body" rows="3"></textarea>
      <div class="row">
        <div><label>Starts at (ISO, optional)</label><input id="an_starts" placeholder="2026-01-01T00:00:00Z"></div>
        <div><label>Ends at (ISO, optional)</label><input id="an_ends" placeholder="2026-12-31T00:00:00Z"></div>
      </div>
      <button id="an_add">Publish announcement</button>
      <div id="an_list" style="margin-top:10px"></div>
    </section>

    <section id="tab-faqs" class="card hidden">
      <h3>FAQs</h3>
      <label>Question</label><input id="fq_q">
      <label>Answer</label><textarea id="fq_a" rows="3"></textarea>
      <button id="fq_add">Add FAQ</button>
      <div id="fq_list" style="margin-top:10px"></div>
    </section>

    <section id="tab-support" class="card hidden">
      <h3>Support Inbox</h3>
      <div id="sup_list"></div>
    </section>

    <section id="tab-legal" class="card hidden">
      <h3>Legal Pages</h3>
      <label>Page</label>
      <select id="lg_key"><option value="privacy">Privacy Policy</option><option value="terms">Terms of Service</option></select>
      <label>Content</label><textarea id="lg_content" rows="16"></textarea>
      <button id="lg_load" class="gray">Load</button>
      <button id="lg_save">Save page</button>
    </section>

    <section id="tab-account" class="card hidden">
      <h3>Admin Account</h3>
      <label>Current password</label><input id="pw_cur" type="password">
      <label>New password (8+ characters)</label><input id="pw_new" type="password">
      <button id="pw_btn">Change password</button>
      <p><button class="red" id="logout_btn">Sign out</button></p>
    </section>
  </div>
</div>
<script>
var T = localStorage.getItem('smt_token') || '';
function $(id){return document.getElementById(id)}
function msg(t, err){ var m=$('msg'); m.textContent=t||''; m.className = err?'err':'msg'; if(t) setTimeout(function(){m.textContent=''}, 3500); }
async function api(method, url, body){
  var r = await fetch(url, {method: method, headers: {'Content-Type':'application/json', 'Authorization':'Bearer '+T}, body: body? JSON.stringify(body): undefined});
  if(r.status===401){ logout(); throw new Error('Session expired'); }
  var d = await r.json().catch(function(){return {}});
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
function logout(){ T=''; localStorage.removeItem('smt_token'); $('panel').classList.add('hidden'); $('loginCard').classList.remove('hidden'); $('who').textContent=''; }
function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]}); }

$('li_btn').onclick = async function(){
  try{
    var r = await fetch('/admin/api/login', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({email:$('li_email').value, password:$('li_pass').value})});
    var d = await r.json();
    if(!r.ok) throw new Error(d.error||'Login failed');
    T = d.token; localStorage.setItem('smt_token', T);
    $('who').textContent = d.email;
    $('loginCard').classList.add('hidden'); $('panel').classList.remove('hidden');
    loadDashboard();
  }catch(e){ $('li_msg').textContent = e.message; }
};
$('logout_btn').onclick = logout;

document.querySelectorAll('#tabs button').forEach(function(b){
  b.onclick = function(){
    document.querySelectorAll('#tabs button').forEach(function(x){x.classList.remove('on')});
    b.classList.add('on');
    ['dashboard','config','categories','announcements','faqs','support','legal','account'].forEach(function(t){
      $('tab-'+t).classList.toggle('hidden', t!==b.dataset.tab);
    });
    if(b.dataset.tab==='dashboard') loadDashboard();
    if(b.dataset.tab==='config') loadConfig();
    if(b.dataset.tab==='categories') loadCategories();
    if(b.dataset.tab==='announcements') loadAnnouncements();
    if(b.dataset.tab==='faqs') loadFaqs();
    if(b.dataset.tab==='support') loadSupport();
  };
});

async function loadDashboard(){
  var d = await api('GET','/admin/api/dashboard');
  $('dash_stats').innerHTML =
    '<span class="stat">Announcements<b>'+d.counts.announcements+'</b></span>' +
    '<span class="stat">FAQs<b>'+d.counts.faqs+'</b></span>' +
    '<span class="stat">Categories<b>'+d.counts.categories+'</b></span>' +
    '<span class="stat">Support messages<b>'+d.counts.support_messages+'</b></span>' +
    '<span class="stat">Open support<b>'+d.counts.support_open+'</b></span>' +
    '<span class="stat">Maintenance<b>'+(d.config.maintenance_mode==='true'?'ON':'Off')+'</b></span>';
  $('dash_activity').innerHTML = '<table><tr><th>When</th><th>Action</th><th>Detail</th></tr>' +
    d.activity.map(function(a){return '<tr><td>'+esc(a.created_at)+'</td><td>'+esc(a.action)+'</td><td>'+esc(a.detail)+'</td></tr>'}).join('') + '</table>';
}
$('export_btn').onclick = async function(){
  var r = await fetch('/admin/api/export', {headers:{'Authorization':'Bearer '+T}});
  var blob = await r.blob();
  var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'smart-money-backend-export.json'; a.click();
};

var CFGKEYS = ['app_name','support_email','default_currency','default_decimals','maintenance_mode','maintenance_message','feature_backup','feature_recurring','feature_debts','feature_pdf_reports','min_supported_version','latest_version','play_store_url'];
async function loadConfig(){
  var c = await api('GET','/admin/api/config');
  CFGKEYS.forEach(function(k){ var el=$('c_'+k); if(el) el.value = c[k]||''; });
}
$('config_save').onclick = async function(){
  var body = {}; CFGKEYS.forEach(function(k){ body[k] = $('c_'+k).value; });
  await api('PUT','/admin/api/config', body); msg('Config saved');
};

async function loadCategories(){
  var list = await api('GET','/admin/api/categories');
  $('cat_list').innerHTML = '<table><tr><th>Kind</th><th>Name</th><th>Active</th><th></th></tr>' +
    list.map(function(c){ return '<tr><td>'+esc(c.kind)+'</td><td>'+esc(c.name)+'</td><td>'+(c.active?'Yes':'No')+'</td>' +
      '<td><button class="gray" onclick="toggleCat('+c.id+','+(c.active?0:1)+')">'+(c.active?'Disable':'Enable')+'</button> ' +
      '<button class="red" onclick="delCat('+c.id+')">Delete</button></td></tr>'; }).join('') + '</table>';
}
window.toggleCat = async function(id, active){ await api('PUT','/admin/api/categories/'+id, {active: !!active}); loadCategories(); };
window.delCat = async function(id){ if(confirm('Delete this category?')){ await api('DELETE','/admin/api/categories/'+id); loadCategories(); } };
$('cat_add').onclick = async function(){
  await api('POST','/admin/api/categories', {name: $('cat_name').value, kind: $('cat_kind').value});
  $('cat_name').value=''; loadCategories(); msg('Category added');
};

async function loadAnnouncements(){
  var list = await api('GET','/admin/api/announcements');
  $('an_list').innerHTML = '<table><tr><th>Title</th><th>Active</th><th>Window</th><th></th></tr>' +
    list.map(function(a){ return '<tr><td><b>'+esc(a.title)+'</b><br>'+esc(a.body)+'</td><td>'+(a.active?'Yes':'No')+'</td>' +
      '<td>'+esc(a.starts_at||'')+' → '+esc(a.ends_at||'')+'</td>' +
      '<td><button class="gray" onclick="toggleAn('+a.id+','+(a.active?0:1)+')">'+(a.active?'Disable':'Enable')+'</button> ' +
      '<button class="red" onclick="delAn('+a.id+')">Delete</button></td></tr>'; }).join('') + '</table>';
}
window.toggleAn = async function(id, active){ await api('PUT','/admin/api/announcements/'+id, {active: !!active}); loadAnnouncements(); };
window.delAn = async function(id){ if(confirm('Delete this announcement?')){ await api('DELETE','/admin/api/announcements/'+id); loadAnnouncements(); } };
$('an_add').onclick = async function(){
  await api('POST','/admin/api/announcements', {title: $('an_title').value, body: $('an_body').value, active: true, starts_at: $('an_starts').value||null, ends_at: $('an_ends').value||null});
  $('an_title').value=''; $('an_body').value=''; loadAnnouncements(); msg('Announcement published');
};

async function loadFaqs(){
  var list = await api('GET','/admin/api/faqs');
  $('fq_list').innerHTML = '<table><tr><th>Question</th><th>Answer</th><th></th></tr>' +
    list.map(function(f){ return '<tr><td>'+esc(f.question)+'</td><td>'+esc(f.answer)+'</td>' +
      '<td><button class="red" onclick="delFaq('+f.id+')">Delete</button></td></tr>'; }).join('') + '</table>';
}
window.delFaq = async function(id){ if(confirm('Delete this FAQ?')){ await api('DELETE','/admin/api/faqs/'+id); loadFaqs(); } };
$('fq_add').onclick = async function(){
  await api('POST','/admin/api/faqs', {question: $('fq_q').value, answer: $('fq_a').value});
  $('fq_q').value=''; $('fq_a').value=''; loadFaqs(); msg('FAQ added');
};

async function loadSupport(){
  var list = await api('GET','/admin/api/support');
  if(!list.length){ $('sup_list').innerHTML = '<p>No support messages yet.</p>'; return; }
  $('sup_list').innerHTML = '<table><tr><th>When</th><th>From</th><th>Message</th><th>Status</th><th></th></tr>' +
    list.map(function(m){ return '<tr><td>'+esc(m.created_at)+'</td><td>'+esc(m.name)+'<br>'+esc(m.email)+'</td><td>'+esc(m.message)+'</td><td>'+esc(m.status)+'</td>' +
      '<td><button class="gray" onclick="setSup('+m.id+',\\''+(m.status==='open'?'closed':'open')+'\\')">'+(m.status==='open'?'Close':'Reopen')+'</button> ' +
      '<button class="red" onclick="delSup('+m.id+')">Delete</button></td></tr>'; }).join('') + '</table>';
}
window.setSup = async function(id, status){ await api('PUT','/admin/api/support/'+id, {status: status}); loadSupport(); };
window.delSup = async function(id){ if(confirm('Delete this message?')){ await api('DELETE','/admin/api/support/'+id); loadSupport(); } };

$('lg_load').onclick = async function(){
  var d = await api('GET','/admin/api/legal/'+$('lg_key').value);
  $('lg_content').value = d.content || '';
};
$('lg_save').onclick = async function(){
  await api('PUT','/admin/api/legal/'+$('lg_key').value, {content: $('lg_content').value});
  msg('Legal page saved');
};

$('pw_btn').onclick = async function(){
  try{
    await api('POST','/admin/api/change-password', {current_password: $('pw_cur').value, new_password: $('pw_new').value});
    msg('Password changed'); $('pw_cur').value=''; $('pw_new').value='';
  }catch(e){ msg(e.message, true); }
};

if(T){ $('loginCard').classList.add('hidden'); $('panel').classList.remove('hidden'); loadDashboard().catch(function(){ logout(); }); }
</script>
</body></html>`;

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Smart Money Tracker Pro backend listening on :${PORT} (admin at /admin)`));
  })
  .catch((e) => {
    console.error('DB init failed:', e);
    process.exit(1);
  });
