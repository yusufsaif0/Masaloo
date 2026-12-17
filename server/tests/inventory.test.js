import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { createApp } from '../app.js';
import { Team, Product } from '../models.js';
import { WholesaleProduct } from '../wholesale-models.js';
import { StockItem, StockMovement } from '../inventory-models.js';
import { ensureLinkedItems, recoverPendingMovements } from '../inventory-stock.js';
import { ExpenseRecord, BusinessContact } from '../operations-models.js';
import { isolateTestUploads, removeTestDirectory } from '../../scripts/test-support.mjs';

test('inventory core: items, average cost, adjustments, counts, mirrors and recovery', { timeout: 60000 }, async t => {
  const uploads = await isolateTestUploads(), database = `masaloo_test_inventory_${randomUUID().replaceAll('-', '')}`;
  process.env.JWT_SECRET = 'inventory-test-only-secret-at-least-thirty-two-characters';
  process.env.NODE_ENV = 'test';
  await mongoose.connect(`mongodb://127.0.0.1:27017/${database}`, { serverSelectionTimeoutMS: 5000 });
  await Promise.all([Team.init(), Product.init(), WholesaleProduct.init(), StockItem.init(), StockMovement.init(), ExpenseRecord.init(), BusinessContact.init()]);
  const server = createApp().listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, cookies = {};
  const request = async (route, { method = 'GET', body, role = 'owner' } = {}) => {
    const response = await fetch(origin + '/api/admin' + route, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookies[role] ? { Cookie: cookies[role] } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  };
  const inv = (route, options) => request('/inventory' + route, options);
  const item = id => StockItem.findOne({ id }).lean();
  try {
    for (const role of ['owner', 'manager', 'editor']) {
      const user = await Team.create({ name: role, email: `${role}@inventory.test`, passwordHash: 'session-fixture-only', role });
      cookies[role] = 'masaloo_session=' + jwt.sign({}, process.env.JWT_SECRET, { subject: user.id, audience: 'masaloo-team', expiresIn: '1h' });
    }

    await t.test('only owners and managers can open inventory', async () => {
      assert.equal((await inv('/items', { role: 'visitor' })).status, 401);
      assert.equal((await inv('/items', { role: 'editor' })).status, 403);
      assert.equal((await inv('/items', { role: 'manager' })).status, 200);
    });

    const jeera = randomUUID();
    await t.test('opening stock is valued per kg and stored in grams and paise', async () => {
      const created = await inv('/items', { method: 'POST', body: { id: jeera, type: 'raw', name: 'Jeera (whole)', reorderLevel: 5000, openingQuantity: 10000, openingUnitCost: 200 } });
      assert.equal(created.status, 201);
      assert.equal(created.data.item.quantity, 10000); assert.equal(created.data.item.valuePaise, 200000); assert.equal(created.data.item.unitCostPaise, 20000);
      const replay = await inv('/items', { method: 'POST', body: { id: jeera, type: 'raw', name: 'Jeera (whole)', openingQuantity: 10000, openingUnitCost: 200 } });
      assert.equal(replay.data.replayed, true); assert.equal((await item(jeera)).quantity, 10000);
    });

    await t.test('removals leave at average cost, additions update the moving average, retries do not repeat', async () => {
      const damage = { id: randomUUID(), itemId: jeera, change: -2500, reason: 'damage', note: 'Damp sack' };
      assert.equal((await inv('/adjustments', { method: 'POST', body: damage })).status, 201);
      assert.equal((await inv('/adjustments', { method: 'POST', body: damage })).status, 200);
      let current = await item(jeera);
      assert.equal(current.quantity, 7500); assert.equal(current.valuePaise, 150000);
      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: jeera, change: 500, reason: 'return', unitCost: 300 } });
      current = await item(jeera);
      assert.equal(current.quantity, 8000); assert.equal(current.valuePaise, 165000);
      const changed = await inv('/adjustments', { method: 'POST', body: { ...damage, change: -100 } });
      assert.equal(changed.status, 409);
    });

    await t.test('stock never goes below zero, including two removals at once', async () => {
      const tooMuch = await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: jeera, change: -9000, reason: 'damage' } });
      assert.equal(tooMuch.status, 409); assert.match(tooMuch.data.error, /Only 8 kg of Jeera/); assert.equal(tooMuch.data.details.available, 8000);
      const results = await Promise.all([1, 2].map(() => inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: jeera, change: -5000, reason: 'sample' } })));
      assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
      const current = await item(jeera);
      assert.equal(current.quantity, 3000);
      assert.equal(await StockMovement.countDocuments({ itemId: jeera, applied: false }), 0);
      const total = (await StockMovement.find({ itemId: jeera, applied: true }).lean()).reduce((sum, movement) => sum + movement.qtyDelta, 0);
      assert.equal(total, current.quantity);
    });

    await t.test('a stock count records only the differences', async () => {
      const pouch = randomUUID();
      await inv('/items', { method: 'POST', body: { id: pouch, type: 'packaging', name: '100 g pouch', openingQuantity: 500, openingUnitCost: 1.5 } });
      const count = await inv('/counts', { method: 'POST', body: { id: randomUUID(), counts: [{ itemId: jeera, counted: 2800 }, { itemId: pouch, counted: 500 }] } });
      assert.equal(count.status, 201); assert.equal(count.data.changed, 1);
      assert.equal((await item(jeera)).quantity, 2800); assert.equal((await item(pouch)).valuePaise, 75000);
      const listed = await inv('/items?type=raw&view=low');
      assert.deepEqual(listed.data.items.map(entry => entry.id), [jeera]);
      const detail = await inv(`/items/${jeera}`);
      assert.equal(detail.data.movements[0].reason, 'count'); assert.equal(detail.data.movements[0].balanceAfter, 2800);
    });

    await t.test('products and wholesale spices are linked, and edits on either side stay in step', async () => {
      await Product.create({ id: 'haldi-100', name: 'Haldi Powder', weight: '100 g', price: 120, stock: 40, active: true });
      await WholesaleProduct.create({ id: 'ws-ajwain', name: 'Ajwain', stockKg: null });
      await ensureLinkedItems(); await ensureLinkedItems();
      const haldi = await StockItem.findOne({ productId: 'haldi-100' }).lean();
      assert.equal(haldi.quantity, 40); assert.equal(haldi.netGrams, 100); assert.equal(haldi.needsCost, true);
      assert.equal(await StockItem.countDocuments({ productId: 'haldi-100' }), 1);
      const ajwain = await StockItem.findOne({ wholesaleProductId: 'ws-ajwain' }).lean();
      assert.equal(ajwain.quantity, 0); assert.equal((await WholesaleProduct.findOne({ id: 'ws-ajwain' })).stockKg, null);

      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: haldi.id, change: -4, reason: 'sample' } });
      assert.equal((await Product.findOne({ id: 'haldi-100' })).stock, 36);
      const edit = await request('/products/haldi-100', { method: 'PUT', body: { name: 'Haldi Powder', subtitle: '', description: 'Turmeric', category: 'Everyday essentials', price: 120, weight: '100 g', stock: 30, image: '/images/haldi.webp', badge: '', featured: false, active: true } });
      assert.equal(edit.status, 200);
      const after = await item(haldi.id);
      assert.equal(after.quantity, 30);
      assert.equal((await StockMovement.findOne({ itemId: haldi.id }).sort({ createdAt: -1 })).note, 'Changed in the Products editor');

      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: ajwain.id, change: 12500, reason: 'correction', unitCost: 180 } });
      assert.equal((await WholesaleProduct.findOne({ id: 'ws-ajwain' })).stockKg, 12);
      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: ajwain.id, change: -12500, reason: 'damage' } });
      assert.equal((await WholesaleProduct.findOne({ id: 'ws-ajwain' })).stockKg, 0);
    });

    await t.test('setting the cost of uncosted opening stock', async () => {
      const haldi = await StockItem.findOne({ productId: 'haldi-100' }).lean();
      const priced = await inv(`/items/${haldi.id}/cost`, { method: 'POST', body: { id: randomUUID(), unitCost: 55 } });
      assert.equal(priced.status, 200);
      assert.equal(priced.data.item.valuePaise, 30 * 5500); assert.equal(priced.data.item.needsCost, false); assert.equal(priced.data.item.unitCostPaise, 5500);
      const removed = await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: haldi.id, change: -10, reason: 'damage' } });
      assert.equal(removed.data.movement.valueDeltaPaise, -55000);
    });

    await t.test('only the owner can delete, and only items without history', async () => {
      const blank = randomUUID();
      await inv('/items', { method: 'POST', body: { id: blank, type: 'packaging', name: 'Label' } });
      assert.equal((await inv(`/items/${blank}`, { method: 'DELETE', role: 'manager' })).status, 403);
      assert.equal((await inv(`/items/${jeera}`, { method: 'DELETE' })).status, 409);
      assert.equal((await inv(`/items/${blank}`, { method: 'DELETE' })).status, 200);
    });

    await t.test('stock in: a purchase bill adds items at cost; cancelling or deleting takes them back out', async () => {
      const turmeric = randomUUID(), pouch = randomUUID();
      await inv('/items', { method: 'POST', body: { id: turmeric, type: 'raw', name: 'Haldi (whole)', openingQuantity: 10000, openingUnitCost: 100 } });
      await inv('/items', { method: 'POST', body: { id: pouch, type: 'packaging', name: 'Zip pouch' } });
      const ops = (route, options) => request('/operations' + route, options);
      const bill = { id: randomUUID(), kind: 'bill', title: 'Stock purchase', payeeName: 'Ramesh Traders', date: '2026-01-10', dueDate: '2026-01-25', total: 1650, amountPaid: 0, reviewed: true,
        stockLines: [{ itemId: turmeric, quantity: 10000, rate: 130 }, { itemId: pouch, quantity: 200, rate: 1.5 }] };
      assert.equal((await ops('/records', { method: 'POST', body: { ...bill, stockLines: [] } })).status, 400, 'a bill without stock still needs its photo');
      assert.equal((await ops('/records', { method: 'POST', body: { ...bill, id: randomUUID(), total: 1000 } })).status, 400, 'items cannot exceed the bill total');
      assert.equal((await ops('/records', { method: 'POST', body: { ...bill, id: randomUUID(), kind: 'salary', period: '2026-01' } })).status, 400);
      const saved = await ops('/records', { method: 'POST', body: bill });
      assert.equal(saved.status, 201);
      assert.equal(saved.data.record.stockValuePaise, 130000 + 30000); assert.equal(saved.data.record.stockState, 'applied');
      assert.equal((await ops('/records', { method: 'POST', body: bill })).data.replayed, true);
      let haldi = await item(turmeric);
      assert.equal(haldi.quantity, 20000); assert.equal(haldi.valuePaise, 100000 + 130000);
      assert.equal((await item(pouch)).quantity, 200);
      const movement = await StockMovement.findOne({ itemId: turmeric, kind: 'purchase' }).lean();
      assert.equal(movement.refId, bill.id); assert.equal(movement.note, 'Ramesh Traders');
      assert.equal((await ops(`/records/${bill.id}`, { method: 'PUT', body: { title: 'Stock purchase', payeeName: 'Ramesh Traders', billNumber: '', date: '2026-01-10', dueDate: '2026-01-25', total: 1500, notes: '', ocrText: '', reviewed: true } })).status, 400);
      const overview = await request('/finance/reports/overview?from=2026-01-01&to=2026-01-31');
      assert.equal(overview.data.expenses.bill.stockPaise, 160000);

      // Cancelling the unpaid bill takes the stock back out at its billed value.
      assert.equal((await ops(`/records/${bill.id}/cancel`, { method: 'POST', body: { reason: 'Wrong supplier' } })).status, 200);
      haldi = await item(turmeric);
      assert.equal(haldi.quantity, 10000); assert.equal(haldi.valuePaise, 100000);
      assert.equal((await item(pouch)).quantity, 0);
      assert.equal((await ExpenseRecord.findOne({ id: bill.id })).stockState, 'reversed');

      // Deleting is refused while part of the stock has been used, and works once it is back.
      const second = { ...bill, id: randomUUID(), amountPaid: 1650, stockLines: [{ itemId: pouch, quantity: 100, rate: 2 }], total: 200 };
      assert.equal((await ops('/records', { method: 'POST', body: { ...second, amountPaid: 200 } })).status, 201);
      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: pouch, change: -30, reason: 'damage' } });
      const refused = await ops(`/records/${second.id}`, { method: 'DELETE' });
      assert.equal(refused.status, 409); assert.match(refused.data.error, /already been used or sold/);
      assert.equal((await ExpenseRecord.findOne({ id: second.id })).stockState, 'applied');
      assert.equal((await item(pouch)).quantity, 70);
      await inv('/adjustments', { method: 'POST', body: { id: randomUUID(), itemId: pouch, change: 30, reason: 'correction' } });
      assert.equal((await ops(`/records/${second.id}`, { method: 'DELETE' })).status, 200);
      assert.equal((await item(pouch)).quantity, 0);
      assert.equal(await ExpenseRecord.exists({ id: second.id }), null);
    });

    await t.test('supplier dues: part-paid stock, paying later across bills, oldest due first', async () => {
      const ops = (route, options) => request('/operations' + route, options);
      const chilli = randomUUID();
      await inv('/items', { method: 'POST', body: { id: chilli, type: 'raw', name: 'Lal mirch (whole)' } });
      const supplierId = randomUUID();
      await ops('/contacts', { method: 'POST', body: { id: supplierId, type: 'supplier', name: 'Guntur Spice Co', phone: '9876500000' } });
      // ₹50,000 of chilli, ₹20,000 paid now, rest due in 15 days. Then a second bill of ₹10,000 fully on credit.
      const first = { id: randomUUID(), kind: 'bill', title: 'Stock purchase', payeeName: 'Guntur Spice Co', contactId: supplierId, billNumber: 'G-1', date: '2026-02-01', dueDate: '2026-02-15', total: 50000, amountPaid: 20000, paymentMethod: 'bank', reviewed: true, stockLines: [{ itemId: chilli, quantity: 200000, rate: 250 }] };
      const second = { ...first, id: randomUUID(), billNumber: 'G-2', date: '2026-02-10', dueDate: '2026-03-10', total: 10000, amountPaid: 0, stockLines: [{ itemId: chilli, quantity: 40000, rate: 250 }] };
      assert.equal((await ops('/records', { method: 'POST', body: first })).status, 201);
      assert.equal((await ops('/records', { method: 'POST', body: second })).status, 201);
      assert.equal((await item(chilli)).quantity, 240000);

      const list = await ops('/suppliers');
      const guntur = list.data.suppliers.find(entry => entry.name === 'Guntur Spice Co');
      assert.equal(guntur.key, `c:${supplierId}`); assert.equal(guntur.outstandingPaise, 4000000); assert.equal(guntur.unpaidBills, 2);
      assert.equal(guntur.overduePaise, 4000000); assert.equal(guntur.phone, '9876500000');
      assert.ok(list.data.summary.outstandingPaise >= 4000000);
      assert.equal((await inv('/items')).data.summary.supplierDues.outstandingPaise, list.data.summary.outstandingPaise);

      const pay = { id: randomUUID(), supplierKey: guntur.key, amount: 35000, date: '2026-03-01', method: 'upi', note: 'UPI 4821' };
      assert.equal((await ops('/suppliers/pay', { method: 'POST', body: { ...pay, id: randomUUID(), amount: 40000.01 } })).status, 400, 'cannot pay more than owed');
      assert.equal((await ops('/suppliers/pay', { method: 'POST', body: { ...pay, id: randomUUID(), date: '2026-02-05' } })).status, 400, 'G-2 is dated after the payment');
      const paid = await ops('/suppliers/pay', { method: 'POST', body: pay });
      assert.equal(paid.status, 201);
      assert.deepEqual(paid.data.allocations.map(entry => [entry.billNumber, entry.amountPaise]).sort(), [['G-1', 3000000], ['G-2', 500000]]);
      assert.equal(paid.data.supplier.outstandingPaise, 500000);
      const replay = await ops('/suppliers/pay', { method: 'POST', body: pay });
      assert.equal(replay.data.replayed, true); assert.equal(replay.data.supplier.outstandingPaise, 500000);
      assert.equal((await ops('/suppliers/pay', { method: 'POST', body: { ...pay, method: 'cash' } })).status, 409);

      const ledger = await ops(`/suppliers/ledger?key=${encodeURIComponent(guntur.key)}`);
      assert.equal(ledger.data.bills.length, 2); assert.equal(ledger.data.payments.length, 3);
      assert.deepEqual(ledger.data.payOrder, [second.id]);
      assert.equal((await ExpenseRecord.findOne({ id: first.id })).paidPaise, 5000000);

      const rest = await ops('/suppliers/pay', { method: 'POST', body: { ...pay, id: randomUUID(), amount: 5000, date: '2026-03-05', method: 'cash' } });
      assert.equal(rest.data.supplier.outstandingPaise, 0);
      assert.equal((await ops('/suppliers?status=settled')).data.suppliers.some(entry => entry.key === guntur.key), true);
      assert.equal((await ops('/suppliers/pay', { method: 'POST', role: 'editor', body: { ...pay, id: randomUUID() } })).status, 403);
      // Stock is unchanged by payments.
      assert.equal((await item(chilli)).quantity, 240000);
    });

    await t.test('shop expenses are paid on the spot, editable, summarised by category, and reduce profit', async () => {
      const ops = (route, options) => request('/operations' + route, options);
      const before = (await request('/finance/reports/overview?from=2026-04-01&to=2026-04-30')).data;
      const expense = (category, total, date, extra = {}) => ({ id: randomUUID(), kind: 'expense', category, title: category, payeeName: 'Shop expense', date, dueDate: date, total, amountPaid: total, paymentMethod: 'cash', reviewed: true, ...extra });
      assert.equal((await ops('/records', { method: 'POST', body: { ...expense('tea', 40, '2026-04-02'), category: undefined } })).status, 400, 'category is required');
      const tea = expense('tea', 40, '2026-04-02');
      for (const body of [tea, expense('tea', 60, '2026-04-03'), expense('electricity', 1850, '2026-04-05', { payeeName: 'BSES' }), expense('repairs', 500, '2026-05-01')]) assert.equal((await ops('/records', { method: 'POST', body })).status, 201);
      // Two shop expenses on the same day are both kept (no salary-style duplicate check).
      assert.equal((await ops('/records', { method: 'POST', body: expense('tea', 40, '2026-04-02') })).status, 201);

      const edited = await ops(`/records/${tea.id}`, { method: 'PUT', body: { category: 'cleaning', title: 'Cleaning', payeeName: 'Shop expense', billNumber: '', date: '2026-04-02', dueDate: '2026-04-02', total: 120, notes: 'Phenyl', ocrText: '', reviewed: true } });
      assert.equal(edited.status, 200);
      assert.equal(edited.data.record.totalPaise, 12000); assert.equal(edited.data.record.paidPaise, 12000); assert.equal(edited.data.record.outstandingPaise, 0);

      const summary = (await ops('/shop-expenses/summary?from=2026-04-01&to=2026-04-30')).data;
      assert.equal(summary.totalPaise, 12000 + 6000 + 185000 + 4000); assert.equal(summary.count, 4);
      assert.deepEqual(summary.categories.map(row => [row.category, row.totalPaise]), [['electricity', 185000], ['tea', 10000], ['cleaning', 12000]].sort((a, b) => b[1] - a[1]));
      const listed = (await ops('/records?kind=expense&from=2026-04-01&to=2026-04-30')).data;
      assert.equal(listed.total, 4); assert.equal(listed.records[0].date, '2026-04-05');
      assert.equal((await ops('/records?kind=expense&category=electricity&from=2026-04-01&to=2026-04-30')).data.total, 1);

      const after = (await request('/finance/reports/overview?from=2026-04-01&to=2026-04-30')).data;
      assert.equal(after.expenses.expense.totalPaise, 207000); assert.equal(after.expenses.expense.count, 4);
      assert.equal(after.expensePaise - before.expensePaise, 207000);
      assert.equal(before.profitPaise - after.profitPaise, 207000);
      assert.equal(after.months.find(row => row.month === '2026-04').shopPaise, 207000);
      // Paid shop expenses never show as money owed to a supplier.
      assert.equal((await ops('/suppliers?status=all')).data.suppliers.some(entry => entry.name === 'Shop expense'), false);
    });

    await t.test('bills and salary filter by date range', async () => {
      const ops = route => request('/operations' + route);
      assert.equal((await ops('/records?from=2026-01-01&to=2026-01-31&state=cancelled')).data.total, 1);
      assert.equal((await ops('/records?from=2026-02-01&to=2026-02-28&state=cancelled')).data.total, 0);
      assert.equal((await ops('/records?from=2026-02-01&to=2026-01-01')).status, 400);
    });

    await t.test('interrupted stock entries are finished or removed on recovery', async () => {
      const current = await item(jeera);
      await StockMovement.create({ id: 'lost-before-apply', itemId: jeera, kind: 'adjustment', qtyDelta: -100, valueDeltaPaise: -1, date: '2026-01-01', applied: false });
      await StockMovement.create({ id: 'lost-after-apply', itemId: jeera, kind: 'adjustment', qtyDelta: -100, valueDeltaPaise: -1, date: '2026-01-01', applied: false });
      await StockItem.updateOne({ id: jeera }, { $inc: { quantity: -100, valuePaise: -1 }, $push: { appliedMovements: 'lost-after-apply' } });
      assert.equal(await recoverPendingMovements(0), 2);
      assert.equal(await StockMovement.exists({ id: 'lost-before-apply' }), null);
      assert.equal((await StockMovement.findOne({ id: 'lost-after-apply' })).applied, true);
      assert.equal((await item(jeera)).quantity, current.quantity - 100);
    });
  } finally {
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await removeTestDirectory(uploads);
  }
});
