import { Router } from 'express';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Product } from './models.js';
import { LedgerCustomer, Sale } from './finance-models.js';
import { ExpenseRecord } from './operations-models.js';
import { createCustomerSchema, customerSchema, daySchema, saleSchema, saleUpdateSchema, paymentSchema, openingSchema, openingUpdateSchema, rangeSchema, pageSchema, monthSchema } from './finance-validation.js';
import { indiaToday, monthBounds, toPaise } from '../shared/sales.js';
import { billMatch, channelFilter, customerBalancePipeline, dueExpression, emptyTotals, escapedRegex, saleGroup, totalsForRange } from './finance-reports.js';

class FinanceError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new FinanceError(status, message); };
const readId = req => z.uuid().parse(req.params.id);
const textQuery = value => z.string().trim().max(100).default('').parse(value);
const range = query => rangeSchema.parse({ from: query.from || indiaToday(), to: query.to || query.from || indiaToday(), channel: query.channel || 'all' });
const reference = (id, day, prefix = 'MS') => `${prefix}-${day.replaceAll('-', '')}-${id.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
const initialPayment = (data, userId) => toPaise(data.amountPaid) ? [{ id: data.id, amountPaise: toPaise(data.amountPaid), date: data.date, method: data.paymentMethod, kind: 'initial', recordedBy: userId }] : [];
const saleView = value => { const item = value.toObject ? value.toObject() : value; return { ...item, outstandingPaise: item.totalPaise - item.paidPaise }; };
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function replaySale(existing, expected, res) {
  if (existing.requestFingerprint !== expected) fail(409, 'This save request was already used for different details. Refresh the register to check the saved record before creating another.');
  return res.json({ sale: saleView(existing), replayed: true });
}
function replayPayment(existing, data, res) {
  const recorded = existing.payments.find(payment => payment.id === data.id);
  if (!recorded) return null;
  if (recorded.kind !== 'repayment' || recorded.amountPaise !== toPaise(data.amount) || recorded.date !== data.date || recorded.method !== data.method || (recorded.note || '') !== data.note) fail(409, 'This payment request was already saved with different details. Refresh the payment history before recording another.');
  return res.json({ sale: saleView(existing), replayed: true });
}

// Builds priced line snapshots. On edit, a product removed from the catalog keeps its saved name and pack size.
async function saleItems(lines, previous = []) {
  const products = await Product.find({ id: { $in: lines.map(item => item.productId) } }).lean();
  const items = lines.map(line => {
    const product = products.find(p => p.id === line.productId) || previous.find(item => item.productId === line.productId);
    if (!product) fail(400, 'One of these products is no longer available. Reload the product list.');
    const unitPricePaise = toPaise(line.unitPrice);
    return { productId: line.productId, name: product.name, weight: product.weight, quantity: line.quantity, unitPricePaise, totalPaise: unitPricePaise * line.quantity };
  });
  const totalPaise = items.reduce((sum, item) => sum + item.totalPaise, 0);
  if (!Number.isSafeInteger(totalPaise) || totalPaise > 1000000000000) fail(400, 'This sale exceeds the supported total.');
  return { items, totalPaise };
}
const owner = req => { if (req.user.role !== 'owner') fail(403, 'Only the owner can delete financial records.'); };
const changedConflict = () => fail(409, 'This record changed while you were editing. Refresh and try again.');
function checkPaymentDates(payments, date) {
  if (payments.some(payment => payment.kind === 'repayment' && payment.date < date)) fail(400, 'A repayment on this record is dated before the new date. Choose an earlier date or remove that repayment first.');
}
async function writeEdit(existing, set, unset) {
  try {
    const sale = await Sale.findOneAndUpdate({ id: existing.id, status: 'completed', updatedAt: existing.updatedAt }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
    return sale || changedConflict();
  } catch (error) {
    if (error.code === 11000) fail(409, 'Another record already uses this channel and order reference.');
    throw error;
  }
}

// Month-by-month sales, udhari and expenses. Bills and shop expenses count by their date; salary and rent by the month they are for.
const shiftMonth = (month, by) => { const [y, m] = month.split('-').map(Number), d = new Date(Date.UTC(y, m - 1 + by, 1)); return d.toISOString().slice(0, 7); };
const expenseMatch = (from, to) => ({ status: 'active', $or: [{ kind: { $in: ['bill', 'expense'] }, date: { $gte: from, $lte: to } }, { kind: { $in: ['salary', 'rent'] }, period: { $gte: from.slice(0, 7), $lte: to.slice(0, 7) } }] });
async function monthlyRows(from, to, start) {
  const expenseMonth = { $cond: [{ $in: ['$kind', ['bill', 'expense']] }, { $substrCP: ['$date', 0, 7] }, '$period'] };
  const [sales, costs] = await Promise.all([
    Sale.aggregate([{ $match: billMatch(from, to, 'all') }, { $group: { _id: { $substrCP: ['$date', 0, 7] }, salesPaise: { $sum: '$totalPaise' }, udhariPaise: { $sum: dueExpression } } }]),
    ExpenseRecord.aggregate([{ $match: expenseMatch(from, to) }, { $group: { _id: { month: expenseMonth, kind: '$kind' }, totalPaise: { $sum: '$totalPaise' } } }]),
  ]);
  const fromMonth = from.slice(0, 7), toMonth = to.slice(0, 7);
  // Without a fixed start (e.g. "All time"), begin at the first month that has records.
  const first = start || [...sales.map(row => row._id), ...costs.map(row => row._id.month)].filter(Boolean).sort()[0] || toMonth;
  const rows = [];
  for (let month = first > fromMonth ? first : fromMonth; month <= toMonth && rows.length < 240; month = shiftMonth(month, 1)) {
    const sale = sales.find(row => row._id === month) || {}, cost = kind => costs.find(row => row._id.month === month && row._id.kind === kind)?.totalPaise || 0;
    const row = { month, salesPaise: sale.salesPaise || 0, udhariPaise: sale.udhariPaise || 0, billPaise: cost('bill'), salaryPaise: cost('salary'), rentPaise: cost('rent'), shopPaise: cost('expense') };
    row.expensePaise = row.billPaise + row.salaryPaise + row.rentPaise + row.shopPaise; row.profitPaise = row.salesPaise - row.expensePaise;
    rows.push(row);
  }
  return rows;
}

async function saveSale(data, res) {
  try { return res.status(201).json({ sale: saleView(await Sale.create(data)) }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await Sale.findOne({ id: data.id }).lean();
    if (existing) return replaySale(existing, data.requestFingerprint, res);
    fail(409, 'A record with this channel and order reference already exists.');
  }
}

export function financeRouter() {
  const router = Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/options', async (req, res) => {
    const [products, customers] = await Promise.all([
      Product.find().sort({ name: 1 }).select('id name price weight active').lean(),
      LedgerCustomer.find().sort({ name: 1 }).select('id name phone').lean(),
    ]);
    res.json({ products, customers });
  });
  router.get('/sales', async (req, res) => {
    const { from, to, channel } = range(req.query);
    const page = pageSchema.parse(req.query.page), limit = 20;
    const payment = z.enum(['all', 'paid', 'partial', 'unpaid', 'due', 'cancelled']).default('all').parse(req.query.payment);
    const search = textQuery(req.query.search);
    const match = { kind: 'sale', date: { $gte: from, $lte: to }, ...channelFilter(channel) };
    if (payment !== 'cancelled') match.status = 'completed'; else match.status = 'cancelled';
    if (payment === 'paid') match.$expr = { $eq: ['$paidPaise', '$totalPaise'] };
    if (payment === 'partial') match.$expr = { $and: [{ $gt: ['$paidPaise', 0] }, { $lt: ['$paidPaise', '$totalPaise'] }] };
    if (payment === 'unpaid') match.paidPaise = 0;
    if (payment === 'due') match.$expr = { $lt: ['$paidPaise', '$totalPaise'] };
    if (search) match.$or = ['reference', 'customerName', 'customerPhone', 'externalReference', 'items.name'].map(key => ({ [key]: { $regex: escapedRegex(search), $options: 'i' } }));
    const [sales, total, summary] = await Promise.all([
      Sale.find(match).sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), Sale.countDocuments(match), totalsForRange(from, to, channel),
    ]);
    res.json({ sales: sales.map(saleView), total, page, pages: Math.max(1, Math.ceil(total / limit)), summary, from, to });
  });
  router.post('/sales', async (req, res) => {
    const data = saleSchema.parse(req.body);
    const requestFingerprint = fingerprint({ kind: 'sale', ...data });
    const existing = await Sale.findOne({ id: data.id }).lean();
    if (existing) return replaySale(existing, requestFingerprint, res);
    const { items, totalPaise } = await saleItems(data.items), paidPaise = toPaise(data.amountPaid);
    if (paidPaise > totalPaise) fail(400, 'Payment cannot exceed the sale total.');
    if (paidPaise < totalPaise && !data.customerId) fail(400, 'Select a saved customer to record udhari.');
    const customer = data.customerId ? await LedgerCustomer.findOne({ id: data.customerId }).lean() : null;
    if (data.customerId && !customer) fail(404, 'Customer not found.');
    return saveSale({
      id: data.id, requestFingerprint, reference: reference(data.id, data.date), kind: 'sale', date: data.date, channel: data.channel,
      customerId: customer?.id, customerName: customer?.name || data.customerName || 'Walk-in customer', customerPhone: customer?.phone || '',
      externalReference: data.externalReference || undefined, items, totalPaise, paidPaise,
      dueDate: paidPaise < totalPaise ? data.dueDate : undefined, notes: data.notes,
      payments: initialPayment(data, req.user._id), createdBy: req.user._id,
    }, res);
  });
  router.get('/sales/:id', async (req, res) => {
    const sale = await Sale.findOne({ id: readId(req) }).lean();
    if (!sale) fail(404, 'Sale not found.');
    res.json({ sale: saleView(sale) });
  });
  router.post('/sales/:id/payments', async (req, res) => {
    const id = readId(req), data = paymentSchema.parse(req.body), amountPaise = toPaise(data.amount);
    const existing = await Sale.findOne({ id }).lean();
    if (!existing) fail(404, 'Sale not found.');
    if (existing.payments.some(payment => payment.id === data.id)) return replayPayment(existing, data, res);
    if (data.date < existing.date) fail(400, 'Payment date cannot be before the original sale or opening balance.');
    const sale = await Sale.findOneAndUpdate({
      id, status: 'completed', 'payments.id': { $ne: data.id },
      $expr: { $lte: [{ $add: ['$paidPaise', amountPaise] }, '$totalPaise'] },
    }, { $inc: { paidPaise: amountPaise }, $push: { payments: { id: data.id, amountPaise, date: data.date, method: data.method, kind: 'repayment', note: data.note, recordedBy: req.user._id, recordedAt: new Date() } } }, { new: true, runValidators: true });
    if (!sale) {
      const latest = await Sale.findOne({ id }).lean();
      if (latest.payments.some(payment => payment.id === data.id)) return replayPayment(latest, data, res);
      fail(409, 'Payment exceeds the remaining balance, or this record is cancelled. Refresh the ledger and check the amount.');
    }
    res.status(201).json({ sale: saleView(sale) });
  });
  router.post('/sales/:id/cancel', async (req, res) => {
    if (req.user.role !== 'owner') fail(403, 'Only the owner can cancel a record.');
    const reason = z.string().trim().min(3).max(500).parse(req.body.reason);
    const sale = await Sale.findOneAndUpdate({ id: readId(req), paidPaise: 0, status: 'completed' }, { $set: { status: 'cancelled', cancelledBy: req.user._id, cancelledAt: new Date(), cancellationReason: reason } }, { new: true });
    if (!sale) fail(409, 'Only an unpaid, active record can be cancelled. Paid records stay in the ledger.');
    res.json({ sale: saleView(sale) });
  });
  // Sales, udhari and monthly reports all read the same record, so one edit updates all three.
  router.put('/sales/:id', async (req, res) => {
    const existing = await Sale.findOne({ id: readId(req) }).lean();
    if (!existing) fail(404, 'Sale not found.');
    if (existing.status !== 'completed') fail(409, 'A cancelled record cannot be edited.');
    const repayments = existing.payments.filter(payment => payment.kind === 'repayment');
    const repaidPaise = repayments.reduce((sum, payment) => sum + payment.amountPaise, 0);
    const meta = { editedBy: req.user._id, editedAt: new Date() };
    if (existing.kind === 'opening_balance') {
      const data = openingUpdateSchema.parse(req.body), totalPaise = toPaise(data.amount);
      if (totalPaise < existing.paidPaise) fail(400, 'The balance cannot be less than the amount already collected on it.');
      checkPaymentDates(existing.payments, data.date);
      const sale = await writeEdit(existing, { date: data.date, totalPaise, notes: data.notes, ...(data.dueDate ? { dueDate: data.dueDate } : {}), ...meta }, data.dueDate ? {} : { dueDate: 1 });
      return res.json({ sale: saleView(sale) });
    }
    const data = saleUpdateSchema.parse(req.body);
    const { items, totalPaise } = await saleItems(data.items, existing.items);
    const initialPaise = toPaise(data.amountPaid), paidPaise = initialPaise + repaidPaise;
    if (paidPaise > totalPaise) fail(400, repaidPaise ? 'Amount received at sale plus repayments already recorded cannot exceed the sale total.' : 'Payment cannot exceed the sale total.');
    if (paidPaise < totalPaise && !data.customerId) fail(400, 'Select a saved customer to record udhari.');
    checkPaymentDates(existing.payments, data.date);
    const customer = data.customerId ? await LedgerCustomer.findOne({ id: data.customerId }).lean() : null;
    if (data.customerId && !customer) fail(404, 'Customer not found.');
    const initial = existing.payments.find(payment => payment.kind === 'initial');
    const payments = [...(initialPaise ? [{ id: initial?.id || existing.id, amountPaise: initialPaise, date: data.date, method: data.paymentMethod, kind: 'initial', recordedBy: initial?.recordedBy || req.user._id, recordedAt: initial?.recordedAt || new Date() }] : []), ...repayments];
    const set = { date: data.date, channel: data.channel, customerName: customer?.name || data.customerName || 'Walk-in customer', customerPhone: customer?.phone || '', items, totalPaise, paidPaise, notes: data.notes, payments, ...meta }, unset = {};
    if (customer) set.customerId = customer.id; else unset.customerId = 1;
    if (data.externalReference) set.externalReference = data.externalReference; else unset.externalReference = 1;
    if (paidPaise < totalPaise && data.dueDate) set.dueDate = data.dueDate; else unset.dueDate = 1;
    res.json({ sale: saleView(await writeEdit(existing, set, unset)) });
  });
  router.delete('/sales/:id', async (req, res) => {
    owner(req);
    const sale = await Sale.findOneAndDelete({ id: readId(req) });
    if (!sale) fail(404, 'Sale not found.');
    res.json({ ok: true });
  });
  router.delete('/sales/:id/payments/:paymentId', async (req, res) => {
    owner(req);
    const id = readId(req), paymentId = z.uuid().parse(req.params.paymentId);
    const existing = await Sale.findOne({ id }).lean();
    if (!existing) fail(404, 'Sale not found.');
    if (existing.status !== 'completed') fail(409, 'Payments on a cancelled record cannot be changed.');
    const payment = existing.payments.find(item => item.id === paymentId);
    if (!payment) fail(404, 'Payment not found.');
    if (payment.kind === 'initial') fail(400, 'Edit the sale to change the amount received at the time of sale.');
    if (!existing.customerId) fail(400, 'Link this sale to a saved customer before removing a repayment.');
    const sale = await Sale.findOneAndUpdate({ id, 'payments.id': paymentId, paidPaise: existing.paidPaise },
      { $pull: { payments: { id: paymentId } }, $inc: { paidPaise: -payment.amountPaise }, $set: { editedBy: req.user._id, editedAt: new Date() } }, { new: true });
    if (!sale) changedConflict();
    res.json({ sale: saleView(sale) });
  });

  router.get('/customers', async (req, res) => {
    const search = textQuery(req.query.search), page = pageSchema.parse(req.query.page), limit = 20;
    const status = z.enum(['all', 'due', 'overdue', 'settled']).default('all').parse(req.query.status);
    const match = search ? { $or: ['name', 'phone', 'email'].map(key => ({ [key]: { $regex: escapedRegex(search), $options: 'i' } })) } : {};
    const pipeline = [{ $match: match }, ...customerBalancePipeline()];
    if (status === 'due') pipeline.push({ $match: { outstandingPaise: { $gt: 0 } } });
    if (status === 'overdue') pipeline.push({ $match: { overduePaise: { $gt: 0 } } });
    if (status === 'settled') pipeline.push({ $match: { outstandingPaise: 0 } });
    const [result] = await LedgerCustomer.aggregate([...pipeline, { $facet: {
      customers: [{ $sort: { outstandingPaise: -1, name: 1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
      summary: [{ $group: { _id: null, customers: { $sum: 1 }, outstandingPaise: { $sum: '$outstandingPaise' }, overduePaise: { $sum: '$overduePaise' }, withDue: { $sum: { $cond: [{ $gt: ['$outstandingPaise', 0] }, 1, 0] } } } }],
    } }]);
    const summary = result.summary[0] || { customers: 0, outstandingPaise: 0, overduePaise: 0, withDue: 0 };
    res.json({ customers: result.customers, summary, page, total: summary.customers, pages: Math.max(1, Math.ceil(summary.customers / limit)) });
  });
  router.post('/customers', async (req, res) => {
    const data = createCustomerSchema.parse(req.body);
    const customer = await LedgerCustomer.findOneAndUpdate({ id: data.id }, { $setOnInsert: { ...data, createdBy: req.user._id } }, { upsert: true, new: true, runValidators: true });
    res.status(201).json({ customer });
  });
  router.put('/customers/:id', async (req, res) => {
    const customer = await LedgerCustomer.findOneAndUpdate({ id: readId(req) }, { $set: customerSchema.parse(req.body) }, { new: true, runValidators: true });
    if (!customer) fail(404, 'Customer not found.');
    // Keep the name and phone shown on daily sales in step with the ledger.
    await Sale.updateMany({ customerId: customer.id }, { $set: { customerName: customer.name, customerPhone: customer.phone } });
    res.json({ customer });
  });
  router.delete('/customers/:id', async (req, res) => {
    owner(req);
    const id = readId(req), records = await Sale.countDocuments({ customerId: id });
    if (records) fail(409, `This customer has ${records} sale or udhari record${records === 1 ? '' : 's'}. Delete those records or move them to another customer first.`);
    const customer = await LedgerCustomer.findOneAndDelete({ id });
    if (!customer) fail(404, 'Customer not found.');
    res.json({ ok: true });
  });
  router.get('/customers/:id', async (req, res) => {
    const id = readId(req), page = pageSchema.parse(req.query.page), limit = 15;
    const [customers, sales, total] = await Promise.all([
      LedgerCustomer.aggregate([{ $match: { id } }, ...customerBalancePipeline()]),
      Sale.find({ customerId: id }).sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Sale.countDocuments({ customerId: id }),
    ]);
    if (!customers[0]) fail(404, 'Customer not found.');
    res.json({ customer: customers[0], sales: sales.map(saleView), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  });
  router.post('/customers/:id/opening-balance', async (req, res) => {
    const customer = await LedgerCustomer.findOne({ id: readId(req) }).lean();
    if (!customer) fail(404, 'Customer not found.');
    const data = openingSchema.parse(req.body);
    const requestFingerprint = fingerprint({ kind: 'opening_balance', customerId: customer.id, ...data });
    const existing = await Sale.findOne({ id: data.id }).lean();
    if (existing) return replaySale(existing, requestFingerprint, res);
    return saveSale({ id: data.id, requestFingerprint, reference: reference(data.id, data.date, 'OB'), kind: 'opening_balance', channel: 'shop', date: data.date, customerId: customer.id, customerName: customer.name, customerPhone: customer.phone, items: [], totalPaise: toPaise(data.amount), paidPaise: 0, dueDate: data.dueDate, notes: data.notes, payments: [], createdBy: req.user._id }, res);
  });

  router.get('/reports/monthly', async (req, res) => {
    const month = monthSchema.parse(req.query.month || indiaToday().slice(0, 7));
    const channel = z.enum(['all', 'online', 'shop']).default('all').parse(req.query.channel);
    const year = month.slice(0, 4), from = `${year}-01-01`, to = `${year}-12-31`;
    const [sales, receipts] = await Promise.all([
      Sale.aggregate([{ $match: billMatch(from, to, channel) }, { $group: { _id: '$date', ...saleGroup } }]),
      Sale.aggregate([{ $match: { status: 'completed', ...channelFilter(channel), 'payments.date': { $gte: from, $lte: to } } }, { $unwind: '$payments' }, { $match: { 'payments.date': { $gte: from, $lte: to } } }, { $group: { _id: '$payments.date', collectedPaise: { $sum: '$payments.amountPaise' } } }]),
    ]);
    const dailyMap = new Map();
    for (const row of [...sales, ...receipts]) { const { _id, ...values } = row; dailyMap.set(_id, { ...emptyTotals, ...dailyMap.get(_id), ...values }); }
    const monthly = Array.from({ length: 12 }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`, row = { month: key, ...emptyTotals };
      for (const [day, totals] of dailyMap) if (day.startsWith(key)) for (const field of Object.keys(emptyTotals)) row[field] += totals[field];
      return row;
    });
    const bounds = monthBounds(month), days = Number(bounds.to.slice(-2));
    const daily = Array.from({ length: days }, (_, i) => { const date = `${month}-${String(i + 1).padStart(2, '0')}`; return { date, ...emptyTotals, ...dailyMap.get(date) }; });
    res.json({ month, channel, summary: monthly.find(row => row.month === month), monthly, daily });
  });
  // Business overview: sales, udhari, purchase bills, salary, rent and profit / loss for any period,
  // plus the lists an owner checks daily (overdue customers, payments due, low stock, recent sales).
  router.get('/reports/overview', async (req, res) => {
    const bounds = monthBounds(indiaToday().slice(0, 7)), today = indiaToday();
    const { from, to } = z.object({ from: daySchema, to: daySchema }).refine(v => v.from <= v.to, 'Start date must be before the end date.')
      .parse({ from: req.query.from || bounds.from, to: req.query.to || today });
    const fromMonth = from.slice(0, 7), toMonth = to.slice(0, 7), trendFrom = shiftMonth(toMonth, -11);
    const soon = indiaToday(new Date(Date.now() + 7 * 86400000));
    const [sales, udhari, repaid, expenses, paidOut, rows, trendRows, topProducts, recentSales, dueCustomers, payables, payableTotals, lowStock] = await Promise.all([
      totalsForRange(from, to),
      Sale.aggregate([{ $match: { status: 'completed' } }, { $group: { _id: null, outstandingPaise: { $sum: dueExpression },
        overduePaise: { $sum: { $cond: [{ $and: [{ $gt: [dueExpression, 0] }, { $gt: ['$dueDate', ''] }, { $lt: ['$dueDate', today] }] }, dueExpression, 0] } },
        openingPaise: { $sum: { $cond: [{ $eq: ['$kind', 'opening_balance'] }, dueExpression, 0] } }, customers: { $addToSet: { $cond: [{ $gt: [dueExpression, 0] }, '$customerId', '$$REMOVE'] } } } }]),
      Sale.aggregate([{ $match: { status: 'completed', 'payments.date': { $gte: from, $lte: to } } }, { $unwind: '$payments' }, { $match: { 'payments.kind': 'repayment', 'payments.date': { $gte: from, $lte: to } } }, { $group: { _id: null, paise: { $sum: '$payments.amountPaise' } } }]),
      ExpenseRecord.aggregate([{ $match: expenseMatch(from, to) }, { $group: { _id: '$kind', totalPaise: { $sum: '$totalPaise' }, paidPaise: { $sum: '$paidPaise' }, stockPaise: { $sum: { $ifNull: ['$stockValuePaise', 0] } }, count: { $sum: 1 } } }]),
      ExpenseRecord.aggregate([{ $match: { status: 'active', 'payments.date': { $gte: from, $lte: to } } }, { $unwind: '$payments' }, { $match: { 'payments.date': { $gte: from, $lte: to } } }, { $group: { _id: null, paise: { $sum: '$payments.amountPaise' } } }]),
      monthlyRows(from, to),
      monthlyRows(`${trendFrom}-01`, monthBounds(toMonth).to, trendFrom),
      Sale.aggregate([{ $match: billMatch(from, to, 'all') }, { $unwind: '$items' }, { $group: { _id: '$items.productId', name: { $last: '$items.name' }, weight: { $last: '$items.weight' }, quantity: { $sum: '$items.quantity' }, totalPaise: { $sum: '$items.totalPaise' } } }, { $sort: { totalPaise: -1, quantity: -1 } }, { $limit: 5 }]),
      Sale.find({ kind: 'sale', status: 'completed' }).sort({ date: -1, createdAt: -1 }).limit(6).select('id reference date channel customerId customerName totalPaise paidPaise').lean(),
      LedgerCustomer.aggregate([...customerBalancePipeline(), { $match: { outstandingPaise: { $gt: 0 } } }, { $sort: { overduePaise: -1, outstandingPaise: -1 } }, { $limit: 6 }, { $project: { _id: 0, id: 1, name: 1, phone: 1, outstandingPaise: 1, overduePaise: 1 } }]),
      ExpenseRecord.find({ status: 'active', dueDate: { $lte: soon }, $expr: { $lt: ['$paidPaise', '$totalPaise'] } }).sort({ dueDate: 1 }).limit(6).select('id kind title payeeName period dueDate totalPaise paidPaise').lean(),
      ExpenseRecord.aggregate([{ $match: { status: 'active', $expr: { $lt: ['$paidPaise', '$totalPaise'] } } }, { $group: { _id: null, outstandingPaise: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } }, overduePaise: { $sum: { $cond: [{ $lt: ['$dueDate', today] }, { $subtract: ['$totalPaise', '$paidPaise'] }, 0] } } } }]),
      Product.find({ active: true, stock: { $lt: 10 } }).sort({ stock: 1, name: 1 }).limit(6).select('id name weight stock').lean(),
    ]);
    const kinds = Object.fromEntries(['bill', 'salary', 'rent', 'expense'].map(kind => {
      const row = expenses.find(item => item._id === kind) || { totalPaise: 0, paidPaise: 0, stockPaise: 0, count: 0 };
      return [kind, { totalPaise: row.totalPaise, paidPaise: row.paidPaise, outstandingPaise: row.totalPaise - row.paidPaise, stockPaise: row.stockPaise || 0, count: row.count }];
    }));
    const expensePaise = kinds.bill.totalPaise + kinds.salary.totalPaise + kinds.rent.totalPaise + kinds.expense.totalPaise;
    const balance = udhari[0] || { outstandingPaise: 0, overduePaise: 0, openingPaise: 0, customers: [] };
    res.json({ from, to, sales, expenses: kinds, expensePaise, profitPaise: sales.totalPaise - expensePaise,
      paidOutPaise: paidOut[0]?.paise || 0, cashFlowPaise: sales.collectedPaise - (paidOut[0]?.paise || 0), repaymentsPaise: repaid[0]?.paise || 0,
      udhari: { outstandingPaise: balance.outstandingPaise, overduePaise: balance.overduePaise, openingPaise: balance.openingPaise, customers: balance.customers.length },
      months: rows.reverse(), trend: trendRows,
      topProducts: topProducts.map(({ _id, ...product }) => ({ productId: _id, ...product })), recentSales: recentSales.map(saleView),
      dueCustomers, lowStock,
      payables: { items: payables.map(item => ({ ...item, outstandingPaise: item.totalPaise - item.paidPaise, overdue: item.dueDate < today })), outstandingPaise: payableTotals[0]?.outstandingPaise || 0, overduePaise: payableTotals[0]?.overduePaise || 0 } });
  });
  router.get('/reports/top-products', async (req, res) => {
    const bounds = monthBounds(indiaToday().slice(0, 7));
    const { from, to, channel } = range({ from: req.query.from || bounds.from, to: req.query.to || bounds.to, channel: req.query.channel });
    const sort = z.enum(['revenue', 'quantity']).default('revenue').parse(req.query.sort);
    const products = await Sale.aggregate([
      { $match: billMatch(from, to, channel) }, { $sort: { date: 1, createdAt: 1 } }, { $unwind: '$items' },
      { $group: { _id: '$items.productId', name: { $last: '$items.name' }, weight: { $last: '$items.weight' }, quantity: { $sum: '$items.quantity' }, totalPaise: { $sum: '$items.totalPaise' },
        onlineQuantity: { $sum: { $cond: [{ $eq: ['$channel', 'online'] }, '$items.quantity', 0] } }, shopQuantity: { $sum: { $cond: [{ $eq: ['$channel', 'shop'] }, '$items.quantity', 0] } },
        onlinePaise: { $sum: { $cond: [{ $eq: ['$channel', 'online'] }, '$items.totalPaise', 0] } }, shopPaise: { $sum: { $cond: [{ $eq: ['$channel', 'shop'] }, '$items.totalPaise', 0] } }, sales: { $addToSet: '$id' },
      } }, { $set: { productId: '$_id', saleCount: { $size: '$sales' } } }, { $unset: ['_id', 'sales'] },
      { $sort: sort === 'quantity' ? { quantity: -1, totalPaise: -1, name: 1 } : { totalPaise: -1, quantity: -1, name: 1 } }, { $limit: 50 },
    ]);
    res.json({ products, summary: await totalsForRange(from, to, channel), from, to, sort });
  });
  return router;
}
