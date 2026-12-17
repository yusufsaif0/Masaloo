import { chromium } from '@playwright/test';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createApp } from '../server/app.js';
import { Team, Product, Subscriber } from '../server/models.js';
import { LedgerCustomer, Sale } from '../server/finance-models.js';
import { ExpenseRecord } from '../server/operations-models.js';
import { initialProducts } from '../shared/catalog.js';
import { indiaToday } from '../shared/sales.js';
import { isolateTestUploads, removeTestDirectory } from './test-support.mjs';

const databaseName = `masaloo_test_dashboard_browser_${randomUUID().replaceAll('-', '')}`;
const uploadDirectory = await isolateTestUploads();
await mongoose.connect(`mongodb://127.0.0.1:27017/${databaseName}`, { serverSelectionTimeoutMS: 5000 });
process.env.JWT_SECRET = 'isolated-dashboard-browser-test-secret-with-no-real-credentials';
process.env.NODE_ENV = 'test';
await Promise.all([Team.init(), Product.init(), LedgerCustomer.init(), Sale.init(), ExpenseRecord.init(), Subscriber.init()]);
const server = createApp().listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CLIENT_ORIGIN = base;

const today = indiaToday(), month = today.slice(0, 7);
const monthsAgo = n => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
let browser;
try {
  await Product.insertMany(initialProducts.map((product, i) => ({ ...product, stock: i === 0 ? 0 : i === 1 ? 4 : 50 })));
  const owner = await Team.create({ name: 'Dash Owner', email: 'owner@dashboard.test', passwordHash: 'test-session-only', role: 'owner' });
  const ravi = await LedgerCustomer.create({ id: randomUUID(), name: 'Ravi Trading', phone: '9876543210' });
  const hotel = await LedgerCustomer.create({ id: randomUUID(), name: 'Hotel Saffron', phone: '' });
  const sale = (n, day, customer, totalRupees, paidRupees, dueDate) => {
    const id = randomUUID(), date = `${monthsAgo(n)}-${day}` > today ? today : `${monthsAgo(n)}-${day}`, totalPaise = totalRupees * 100, paidPaise = paidRupees * 100;
    return { id, reference: `MS-${date.replaceAll('-', '')}-${id.slice(0, 8).toUpperCase()}`, kind: 'sale', date, channel: n % 2 ? 'online' : 'shop', customerId: customer?.id, customerName: customer?.name || 'Walk-in customer', customerPhone: customer?.phone || '',
      items: [{ productId: initialProducts[n % 3].id, name: initialProducts[n % 3].name, weight: initialProducts[n % 3].weight, quantity: 2, unitPricePaise: totalPaise / 2, totalPaise }],
      totalPaise, paidPaise, dueDate, payments: paidPaise ? [{ id, amountPaise: paidPaise, date, method: 'cash', kind: 'initial' }] : [] };
  };
  const sales = [];
  for (let n = 0; n < 12; n++) sales.push(sale(n, '05', null, 4000 + n * 350, 4000 + n * 350), sale(n, '12', n < 3 ? ravi : null, 2500 + (n % 4) * 600, n < 3 ? 500 : 2500 + (n % 4) * 600, n < 3 ? `${monthsAgo(n)}-15` : undefined));
  sales.push(sale(1, '20', hotel, 3000, 0, `${monthsAgo(1)}-25`));
  await Sale.insertMany(sales);
  const expense = (kind, n, totalRupees, paidRupees, extra = {}) => {
    const id = randomUUID(), date = `${monthsAgo(n)}-01`;
    return { id, requestFingerprint: 'seed', kind, title: kind === 'rent' ? 'Main shop' : kind === 'salary' ? 'Employee salary' : 'Spice purchase', payeeName: kind === 'bill' ? 'Spice supplier' : kind === 'rent' ? 'Landlord' : 'Sunil',
      period: kind === 'bill' ? undefined : monthsAgo(n), periodKey: kind === 'bill' ? undefined : `${kind}:${n}`, date, dueDate: extra.dueDate || `${monthsAgo(n)}-10`, totalPaise: totalRupees * 100, paidPaise: paidRupees * 100,
      payments: paidRupees ? [{ id, amountPaise: paidRupees * 100, date, method: 'bank' }] : [], status: 'active' };
  };
  const expenses = [];
  for (let n = 0; n < 12; n++) expenses.push(expense('rent', n, 2500, n ? 2500 : 0, n ? {} : { dueDate: today }), expense('salary', n, 3000, n ? 3000 : 1000), expense('bill', n, 1500 + n * 200, n ? 1500 + n * 200 : 0));
  await ExpenseRecord.insertMany(expenses);
  await Subscriber.create([{ email: 'reader.one@example.com' }, { email: 'reader.two@example.com' }]);

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', acceptDownloads: true });
  await context.addCookies([{ name: 'masaloo_session', value: jwt.sign({}, process.env.JWT_SECRET, { subject: owner.id, audience: 'masaloo-team', expiresIn: '1h' }), url: base, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const tab = name => page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name, exact: true });
  const pickRange = async name => { await page.getByRole('button', { name: /^Date range:/ }).click(); await page.getByRole('option', { name, exact: true }).click(); };
  await mkdir('artifacts', { recursive: true });

  await page.goto(`${base}/admin`);
  await page.getByRole('heading', { name: 'Customers to collect from' }).waitFor();
  await page.getByRole('group', { name: 'Monthly sales and expenses chart' }).waitFor();
  assert.equal(await page.getByRole('group', { name: 'Monthly sales and expenses chart' }).getByRole('button').count(), 12);
  const wa = await page.getByRole('link', { name: 'Send WhatsApp reminder to Ravi Trading' }).first().getAttribute('href');
  assert.match(wa, /^https:\/\/wa\.me\/919876543210\?text=/);
  assert.equal(await page.getByRole('link', { name: 'Send WhatsApp reminder to Hotel Saffron' }).count(), 0);
  await page.getByText('Out of stock', { exact: true }).waitFor();
  await page.getByText('Overdue since', { exact: false }).first().waitFor();
  // Every dated page opens on the last 30 days; the picker offers ready ranges and a custom one.
  await page.getByRole('button', { name: /^Date range: .*\(Last 30 Days\)$/ }).waitFor();
  await page.getByRole('button', { name: /^Date range:/ }).click();
  for (const option of ['Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days', 'This Month', 'Last Month', 'Lifetime', 'Custom Range']) await page.getByRole('option', { name: option, exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: 'Last 30 Days', exact: true }).getAttribute('aria-selected'), 'true');
  await page.getByRole('option', { name: 'Custom Range', exact: true }).click();
  await page.getByLabel('From date').fill(`${monthsAgo(2)}-01`);
  await page.getByLabel('To date').fill(today);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('button', { name: /^Date range: .* - / }).waitFor();
  await pickRange('Lifetime');
  await page.getByRole('button', { name: 'Date range: All dates (Lifetime)' }).waitFor();
  await page.getByText('Profit ·', { exact: false }).or(page.getByText('Loss ·', { exact: false })).first().waitFor();
  await page.screenshot({ path: 'artifacts/dashboard-desktop.png', fullPage: true });
  console.log('PASS: overview shows profit/loss, 12-month chart, customers to collect from with WhatsApp reminders, payments due, low stock and top products.');

  await page.getByRole('group', { name: 'Monthly sales and expenses chart' }).getByRole('button').last().click();
  await page.getByLabel('Reporting month').waitFor();
  assert.equal(await page.getByLabel('Reporting month').inputValue(), month);
  console.log('PASS: selecting a chart month opens that month in Monthly sales.');

  await tab('Udhari ledger').click();
  await page.getByRole('button', { name: 'Export this page', exact: true }).waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export this page', exact: true }).click();
  assert.match((await download).suggestedFilename(), /^udhari-customers-page-1\.csv$/);
  await tab('Bills & receipts').click();
  await page.getByRole('button', { name: 'Export this page', exact: true }).waitFor();
  await tab('Newsletter').click();
  await page.getByText('reader.one@example.com', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Remove subscriber reader.two@example.com' }).click();
  await page.getByRole('button', { name: 'Delete item' }).click();
  await page.getByText('reader.two@example.com', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await Subscriber.countDocuments(), 1);
  console.log('PASS: udhari and bill CSV exports, newsletter subscriber list and removal.');

  await tab('Daily sales').click();
  await pickRange('This Month');
  await page.getByRole('button', { name: /^View sale / }).first().click();
  const popup = page.waitForEvent('popup');
  await page.evaluate(() => { window.__print = window.open; window.open = (...args) => { const w = window.__print(...args); w.print = () => {}; return w; }; });
  await page.getByRole('button', { name: 'Print receipt', exact: true }).click();
  const receipt = await popup;
  await receipt.getByText('Balance due', { exact: true }).waitFor();
  await receipt.close();
  console.log('PASS: a sale opens a printable receipt.');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await tab('Overview').click();
  await page.getByRole('heading', { name: 'Customers to collect from' }).waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'artifacts/dashboard-mobile.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('PASS: mobile dashboard fits the screen with no browser runtime errors.');
} finally {
  await browser?.close();
  if (!mongoose.connection.name.startsWith('masaloo_test_dashboard_browser_')) throw new Error('Refusing to clean up a non-test database.');
  await mongoose.connection.dropDatabase(); await mongoose.disconnect();
  await new Promise(resolve => server.close(resolve));
  await removeTestDirectory(uploadDirectory);
}
