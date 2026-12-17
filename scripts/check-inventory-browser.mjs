import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { chromium } from '@playwright/test';
import { createApp } from '../server/app.js';
import { Team, Product } from '../server/models.js';
import { StockItem, StockMovement } from '../server/inventory-models.js';
import { ExpenseRecord, BusinessContact } from '../server/operations-models.js';
import { isolateTestUploads, removeTestDirectory } from './test-support.mjs';
import { ensureLinkedItems } from '../server/inventory-stock.js';
import { initialProducts } from '../shared/catalog.js';

// Staff flow on a phone: open Inventory, add a raw spice, remove damaged stock, count the shelf, read the history.
const uploads = await isolateTestUploads(), name = `masaloo_test_inventory_ui_${randomUUID().replaceAll('-', '')}`;
await mongoose.connect(`mongodb://127.0.0.1:27017/${name}`, { serverSelectionTimeoutMS: 5000 });
process.env.NODE_ENV = 'test'; process.env.JWT_SECRET = 'inventory-browser-only-secret-at-least-thirty-two-characters';
await Promise.all([Team.init(), Product.init(), StockItem.init(), StockMovement.init(), ExpenseRecord.init(), BusinessContact.init()]);
await Product.insertMany(initialProducts.slice(0, 3));
await ensureLinkedItems();
const server = createApp().listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`; process.env.CLIENT_ORIGIN = base;
let browser, page;
try {
  const owner = await Team.create({ name: 'Inventory Owner', email: 'owner@inventory-browser.test', role: 'owner', passwordHash: 'session-fixture-only' });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'masaloo_session', value: jwt.sign({}, process.env.JWT_SECRET, { subject: owner.id, audience: 'masaloo-team', expiresIn: '1h' }), url: base, httpOnly: true, sameSite: 'Strict' }]);
  page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
  await mkdir('artifacts', { recursive: true });
  const noSideScroll = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'page scrolls sideways');

  await page.goto(base + '/admin');
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.getByRole('button', { name: /Haldi Powder 100 g/ }).waitFor();
  await page.getByText('3 items have stock with no cost yet', { exact: false }).waitFor();
  const bar = page.getByRole('toolbar', { name: 'Stock actions' });
  const box = await bar.boundingBox();
  assert.ok(box && box.y + box.height >= 844 - 2, 'action bar should sit at the bottom of the phone screen');
  await noSideScroll();
  await page.screenshot({ path: 'artifacts/inventory-home-mobile.png' });

  // New raw spice with opening stock and cost.
  await bar.getByRole('button', { name: 'New item' }).click();
  let dialog = page.getByRole('dialog', { name: 'New stock item' });
  await dialog.getByRole('radio', { name: 'Raw spice' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Jeera (whole)');
  await dialog.getByLabel('Warn me when stock falls to').fill('5');
  await dialog.getByLabel('Quantity on hand').fill('12.5');
  await dialog.getByLabel('Cost per kg (₹)').fill('320');
  await page.screenshot({ path: 'artifacts/inventory-new-item-mobile.png' });
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const jeeraCard = page.getByRole('button', { name: /Jeera \(whole\)/ });
  await jeeraCard.getByText('12.5 kg').waitFor();
  const jeera = await StockItem.findOne({ name: 'Jeera (whole)' }).lean();
  assert.equal(jeera.quantity, 12500); assert.equal(jeera.valuePaise, 400000);

  // Remove damaged stock using the quick-add chips and the reason buttons.
  await jeeraCard.click();
  dialog = page.getByRole('dialog', { name: 'Jeera (whole)' });
  await dialog.getByRole('button', { name: 'Add / remove' }).click();
  dialog = page.getByRole('dialog', { name: 'Add or remove stock' });
  await dialog.getByRole('button', { name: '+1 kg' }).click();
  await dialog.getByRole('button', { name: '+1 kg' }).click();
  await dialog.getByText('after 10.5 kg').waitFor();
  await dialog.getByRole('radio', { name: 'Damaged / spoiled' }).click();
  await dialog.getByLabel('Note (optional)').fill('Damp sack');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await jeeraCard.getByText('10.5 kg').waitFor();

  // Shelf count of packed goods: one figure differs.
  await bar.getByRole('button', { name: 'Count stock' }).click();
  dialog = page.getByRole('dialog', { name: 'Count stock' });
  await dialog.getByLabel('Counted Haldi Powder 100 g').fill('78');
  await dialog.getByLabel('Counted Mirch Powder 100 g').fill('65');
  await page.screenshot({ path: 'artifacts/inventory-count-mobile.png' });
  await dialog.getByRole('button', { name: 'Review 1 change' }).click();
  dialog = page.getByRole('dialog', { name: 'Check your count' });
  await dialog.getByText('80 packs → 78 packs').waitFor();
  await dialog.getByRole('button', { name: 'Save count' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await Product.findOne({ id: 'haldi-powder' })).stock, 78);
  assert.equal((await Product.findOne({ id: 'mirch-powder' })).stock, 65);

  // Stock in: 5 kg jeera at ₹300/kg plus ₹50 transport, bought on credit.
  await bar.getByRole('button', { name: 'Stock in' }).click();
  dialog = page.getByRole('dialog', { name: 'Stock in' });
  await dialog.getByLabel('Supplier', { exact: true }).fill('Ramesh Traders');
  await dialog.getByLabel('Item 1').selectOption({ label: 'Jeera (whole)' });
  await dialog.getByLabel('Quantity of Jeera (whole)').fill('5');
  await dialog.getByLabel('Rate for Jeera (whole)').fill('300');
  await dialog.getByLabel('Transport / other charges (₹)').fill('50');
  await dialog.getByRole('radio', { name: 'On credit' }).click();
  await dialog.getByText('₹1,550.00', { exact: true }).waitFor();
  await dialog.getByText('₹1,550.00 will be added to what you owe Ramesh Traders', { exact: false }).waitFor();
  await page.screenshot({ path: 'artifacts/inventory-stock-in-mobile.png' });
  await dialog.getByRole('button', { name: 'Save stock in' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await jeeraCard.getByText('15.5 kg').waitFor();
  const bought = await StockItem.findOne({ name: 'Jeera (whole)' }).lean();
  assert.equal(bought.quantity, 15500); assert.equal(bought.valuePaise, 400000 - 2 * 32000 + 150000);
  const bill = await ExpenseRecord.findOne({ payeeName: 'Ramesh Traders' }).lean();
  assert.equal(bill.totalPaise, 155000); assert.equal(bill.paidPaise, 0); assert.equal(bill.stockValuePaise, 150000); assert.equal(bill.stockState, 'applied');

  // Paying the supplier later: the Inventory banner opens Supplier dues; pay part now, the rest stays owed.
  await page.getByRole('button', { name: /You owe suppliers ₹1,550\.00/ }).click();
  await page.getByRole('button', { name: 'Open Ramesh Traders' }).waitFor();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Pay Ramesh Traders' });
  await dialog.getByLabel('Amount paying now (₹)').fill('1000');
  await dialog.getByText('₹550.00 left').waitFor();
  await dialog.getByText('After this, you will still owe ₹550.00.').waitFor();
  await page.screenshot({ path: 'artifacts/supplier-pay-mobile.png' });
  await dialog.getByRole('button', { name: 'Pay ₹1,000.00' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Open Ramesh Traders' }).getByText('₹550.00').waitFor();
  assert.equal((await ExpenseRecord.findOne({ payeeName: 'Ramesh Traders' }).lean()).paidPaise, 100000);
  await page.getByRole('button', { name: 'Open Ramesh Traders' }).click();
  await page.getByText('Payments made').waitFor();
  await noSideScroll();
  await page.screenshot({ path: 'artifacts/supplier-ledger-mobile.png', fullPage: true });

  // Daily shop expenses: two quick entries, then they show on the dashboard's profit / loss.
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name: 'Shop expenses', exact: true }).click();
  await page.getByRole('radio', { name: 'Tea & snacks' }).click();
  await page.getByLabel('Amount (₹)').fill('60');
  await page.getByRole('button', { name: 'Add ₹60.00' }).click();
  await page.getByText('Tea & snacks · ₹60.00 added.').waitFor();
  await page.getByRole('radio', { name: 'Electricity & water' }).click();
  await page.getByLabel('Amount (₹)').fill('1200');
  await page.getByLabel('Paid to (optional)').fill('BSES');
  await page.getByRole('button', { name: 'Add ₹1,200.00' }).click();
  await page.getByText('Spent in these dates').locator('..').getByText('₹1,260.00').waitFor();
  await page.getByRole('heading', { name: /Today/ }).getByText('₹1,260.00').waitFor();
  await noSideScroll();
  await page.screenshot({ path: 'artifacts/shop-expenses-mobile.png', fullPage: true });
  assert.equal(await ExpenseRecord.countDocuments({ kind: 'expense', paidPaise: { $gt: 0 } }), 2);
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: 'Open Shop expenses' }).getByText('₹1,260.00').waitFor();
  await page.getByRole('button', { name: 'Open Shop expenses' }).click();
  await page.getByRole('heading', { name: 'Add a shop expense' }).waitFor();

  // The purchase appears under Bills & receipts, inside the default last-30-days range, with its items.
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name: 'Bills & receipts', exact: true }).click();
  await page.getByRole('button', { name: /^Bill date: .*\(Last 30 Days\)$/ }).click();
  await page.getByRole('option', { name: 'Last 30 Days', exact: true }).waitFor();
  await page.screenshot({ path: 'artifacts/date-range-picker-mobile.png' });
  await noSideScroll();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'View / pay', exact: true }).first().click();
  dialog = page.getByRole('dialog', { name: 'Record & payment history' });
  await dialog.getByText('Items received').waitFor();
  await dialog.getByText('₹1,500.00 of this bill was added to stock', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Open admin menu' }).click();
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('button', { name: 'Inventory', exact: true }).click();

  // History shows who changed what and why.
  await page.getByRole('button', { name: /Haldi Powder 100 g/ }).click();
  dialog = page.getByRole('dialog', { name: 'Haldi Powder 100 g' });
  await dialog.getByText('Adjusted · Stock count').waitFor();
  await dialog.getByText('Inventory Owner', { exact: false }).first().waitFor();
  await noSideScroll();
  await page.screenshot({ path: 'artifacts/inventory-detail-mobile.png' });
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('button', { name: 'Low stock' }).click();
  await page.getByText('Nothing matches.').waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Low stock' }).click();
  await page.screenshot({ path: 'artifacts/inventory-home-desktop.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: phone inventory flow (new item, remove damaged stock, shelf count, stock in on credit, bill with items, date picker, history), desktop layout, no runtime errors.');
} catch (error) {
  await page?.screenshot({ path: 'artifacts/inventory-failure.png', fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  if (!mongoose.connection.name.startsWith('masaloo_test_inventory_ui_')) throw Error('Refusing cleanup of a non-test database.');
  await mongoose.connection.dropDatabase(); await mongoose.disconnect(); await removeTestDirectory(uploads);
}
