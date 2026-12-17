import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BusinessContact, ExpenseRecord } from './operations-models.js';
import { contactSchema, createContactSchema, expenseSchema, expenseUpdateSchema, paymentSchema } from './operations-validation.js';
import { pageSchema, monthSchema, daySchema } from './finance-validation.js';
import { StockItem } from './inventory-models.js';
import { applyGroup, StockError } from './inventory-stock.js';
import { registerSupplierDues } from './supplier-dues.js';
import { indiaToday, toPaise } from '../shared/sales.js';
import { escapedRegex } from './finance-reports.js';
import { createImageStorage } from './image-storage.js';
import { prepareBillImage, readBill } from './bill-ocr.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fieldSize: 80000 } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const id = req => z.uuid().parse(req.params.id);
const searchText = value => z.string().trim().max(100).default('').parse(value);
const view = value => {
  const record = value.toObject ? value.toObject() : value;
  const { imageName, imageHash, requestFingerprint, ...rest } = record;
  return { ...rest, outstandingPaise: record.totalPaise - record.paidPaise,
    overdue: record.status === 'active' && record.paidPaise < record.totalPaise && record.dueDate < indiaToday(),
    imageUrl: imageName ? `/api/admin/operations/records/${record.id}/image` : null };
};
const normal = value => value.toLocaleLowerCase('en-IN').replace(/\s+/g, ' ').trim();
const periodKeyFor = data => ['salary', 'rent'].includes(data.kind) ? `${data.kind}:${normal(data.payeeName)}:${data.kind === 'rent' ? normal(data.title) + ':' : ''}${data.period}` : undefined;
const ownerOnly = req => { if (req.user.role !== 'owner') fail(403, 'Only the owner can delete payment records.'); };
function replay(existing, expected, res) {
  if (existing.requestFingerprint !== expected) fail(409, 'This save request was already used with different details. Check the saved record before creating another.');
  return res.json({ record: view(existing), replayed: true });
}
// ---- Stock bought on purchase bills ----
const perUnit = type => type === 'raw' ? 1000 : 1;
async function buildStockLines(lines) {
  if (!lines.length) return { stockLines: undefined, stockValuePaise: 0 };
  const items = await StockItem.find({ id: { $in: lines.map(line => line.itemId) } }).lean();
  const stockLines = lines.map(line => {
    const item = items.find(entry => entry.id === line.itemId);
    if (!item || !item.active) fail(400, 'One of the items is no longer in inventory. Refresh and try again.');
    return { itemId: item.id, name: item.name, type: item.type, quantity: line.quantity, totalPaise: Math.round(toPaise(line.rate) * line.quantity / perUnit(item.type)) };
  });
  return { stockLines, stockValuePaise: stockLines.reduce((sum, line) => sum + line.totalPaise, 0) };
}
const stockNote = record => `${record.payeeName}${record.billNumber ? ` · bill ${record.billNumber}` : ''}`;
async function applyBillStock(record, userId) {
  if (!record.stockLines?.length || !['pending', 'applied'].includes(record.stockState)) return;
  await applyGroup(record.stockLines.map(line => ({ id: `${record.id}:${line.itemId}`, itemId: line.itemId, kind: 'purchase', qtyDelta: line.quantity, valueDeltaPaise: line.totalPaise,
    date: record.date, note: stockNote(record), refType: 'bill', refId: record.id, userId })));
  await ExpenseRecord.updateOne({ id: record.id, stockState: 'pending' }, { $set: { stockState: 'applied' } });
}
// Takes a bill's stock back out at its purchase value. Refused if that stock has already been used or sold.
async function reverseBillStock(record, userId) {
  try {
    await applyGroup(record.stockLines.map(line => ({ id: `${record.id}:${line.itemId}:reverse${record.stockReversals || 0}`, itemId: line.itemId, kind: 'purchase', qtyDelta: -line.quantity, valueDeltaPaise: line.totalPaise, exactValue: true,
      date: indiaToday(), note: `Bill ${record.pendingAction === 'delete' ? 'deleted' : 'cancelled'} · ${stockNote(record)}`, refType: 'bill', refId: record.id, userId })));
  } catch (error) {
    await ExpenseRecord.updateOne({ id: record.id, stockState: 'reversing' }, { $set: { stockState: 'applied', pendingAction: null } });
    if (error instanceof StockError && error.status === 409) fail(409, `Part of this bill's stock has already been used or sold. ${error.message.replace(' Make packs or count stock first.', '')} Correct the stock first, or keep the bill.`);
    throw error;
  }
}
async function finishPendingAction(record, bills) {
  if (record.pendingAction === 'delete') {
    await ExpenseRecord.deleteOne({ id: record.id });
    if (record.imageName) await bills.removeImage(record.imageName).catch(() => {});
    return null;
  }
  return ExpenseRecord.findOneAndUpdate({ id: record.id }, { $set: { stockState: 'reversed', pendingAction: null, status: 'cancelled', cancelledAt: new Date() }, $unset: { periodKey: 1 } }, { new: true });
}
async function startReversal(record, action, extra = {}) {
  const updated = await ExpenseRecord.findOneAndUpdate({ id: record.id, stockState: { $in: ['pending', 'applied'] }, ...(action === 'cancel' ? { status: 'active', paidPaise: 0 } : {}) },
    { $set: { stockState: 'reversing', pendingAction: action, ...extra }, $inc: { stockReversals: 1 } }, { new: true }).lean();
  if (!updated) fail(409, action === 'cancel' ? 'Only an active, fully unpaid record can be cancelled.' : 'This record changed. Refresh and try again.');
  return updated;
}
/** On startup: finish stock for bills interrupted by a restart. */
export async function recoverBillStock({ storage, olderThanMs = 60000 } = {}) {
  const bills = createImageStorage(path.join(storage.directory, 'private-bills'));
  const stale = { updatedAt: { $lt: new Date(Date.now() - olderThanMs) } };
  for (const record of await ExpenseRecord.find({ stockState: 'pending', ...stale }).lean()) await applyBillStock(record);
  for (const record of await ExpenseRecord.find({ stockState: 'reversing', ...stale }).lean()) {
    await applyBillStock({ ...record, stockState: 'pending' }).catch(() => {});
    await reverseBillStock(record).then(() => finishPendingAction(record, bills)).catch(() => {});
  }
}

export function operationsRouter({ storage, reader = readBill }) {
  const router = Router(), bills = createImageStorage(path.join(storage.directory, 'private-bills'));
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/contacts', async (req, res) => {
    const type = z.enum(['all', 'customer', 'hotel', 'supplier']).default('all').parse(req.query.type);
    const status = z.enum(['active', 'archived', 'all']).default('active').parse(req.query.status);
    const search = searchText(req.query.search), page = pageSchema.parse(req.query.page), limit = 30;
    const match = { ...(type === 'all' ? {} : { type }), ...(status === 'all' ? {} : { active: status === 'active' }) };
    if (search) match.$or = ['name', 'contactPerson', 'phone', 'email', 'gstNumber'].map(key => ({ [key]: { $regex: escapedRegex(search), $options: 'i' } }));
    const [contacts, total] = await Promise.all([BusinessContact.find(match).sort({ name: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(), BusinessContact.countDocuments(match)]);
    res.json({ contacts, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  });
  router.post('/contacts', async (req, res) => {
    const data = createContactSchema.parse(req.body), hash = fingerprint(data);
    const existing = await BusinessContact.findOne({ id: data.id });
    if (existing) {
      if (existing.requestFingerprint !== hash) fail(409, 'This contact request was already saved with different details.');
      return res.json({ contact: existing, replayed: true });
    }
    try { res.status(201).json({ contact: await BusinessContact.create({ ...data, requestFingerprint: hash, createdBy: req.user._id }) }); }
    catch (error) { if (error.code === 11000) fail(409, 'This contact was already saved. Refresh the directory.'); throw error; }
  });
  router.put('/contacts/:id', async (req, res) => {
    const contact = await BusinessContact.findOneAndUpdate({ id: id(req) }, { $set: contactSchema.parse(req.body) }, { new: true, runValidators: true });
    if (!contact) fail(404, 'Contact not found.');
    res.json({ contact });
  });
  router.delete('/contacts/:id', async (req, res) => {
    const contact = await BusinessContact.findOneAndDelete({ id: id(req) });
    if (!contact) fail(404, 'Contact not found.');
    // Records keep their payee name; only the link to the deleted contact is removed.
    await ExpenseRecord.updateMany({ contactId: contact.id }, { $unset: { contactId: 1 } });
    res.json({ ok: true });
  });

  router.post('/bills/preview', upload.single('image'), async (req, res) => {
    if (!req.file) fail(400, 'Choose a bill image.');
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const result = await reader(req.file.buffer, { signal: controller.signal });
      if (!res.destroyed) res.json({ ...result, imageHash: createHash('sha256').update(req.file.buffer).digest('hex') });
    } finally { res.removeListener('close', cancel); }
  });

  router.get('/records', async (req, res) => {
    const kind = z.enum(['all', 'bill', 'salary', 'rent', 'expense', 'running']).default('all').parse(req.query.kind);
    const category = z.string().max(40).default('').parse(req.query.category);
    const state = z.enum(['all', 'unpaid', 'partial', 'paid', 'overdue', 'cancelled']).default('all').parse(req.query.state);
    const page = pageSchema.parse(req.query.page), limit = 20, search = searchText(req.query.search);
    const match = { status: state === 'cancelled' ? 'cancelled' : 'active' };
    if (kind !== 'all') match.kind = kind === 'running' ? { $in: ['salary', 'rent'] } : kind;
    if (category) match.category = category;
    if (req.query.month) {
      const month = monthSchema.parse(req.query.month);
      match.$and = [{ $or: [
        { kind: { $in: ['bill', 'expense'] }, date: { $gte: `${month}-01`, $lte: `${month}-31` } },
        { kind: { $in: ['salary', 'rent'] }, period: month },
      ] }];
    } else if (req.query.from || req.query.to) {
      // Bills by bill date; salary and rent by the months they are for.
      const from = req.query.from ? daySchema.parse(req.query.from) : '2000-01-01', to = req.query.to ? daySchema.parse(req.query.to) : '2099-12-31';
      if (from > to) fail(400, 'Start date must be before the end date.');
      match.$and = [{ $or: [
        { kind: { $in: ['bill', 'expense'] }, date: { $gte: from, $lte: to } },
        { kind: { $in: ['salary', 'rent'] }, period: { $gte: from.slice(0, 7), $lte: to.slice(0, 7) } },
      ] }];
    }
    if (search) match.$or = ['title', 'payeeName', 'billNumber'].map(key => ({ [key]: { $regex: escapedRegex(search), $options: 'i' } }));
    if (state === 'unpaid') match.paidPaise = 0;
    if (state === 'partial') match.$expr = { $and: [{ $gt: ['$paidPaise', 0] }, { $lt: ['$paidPaise', '$totalPaise'] }] };
    if (state === 'paid') match.$expr = { $eq: ['$paidPaise', '$totalPaise'] };
    if (state === 'overdue') { match.dueDate = { $lt: indiaToday() }; match.$expr = { $lt: ['$paidPaise', '$totalPaise'] }; }
    const [records, total, totals] = await Promise.all([
      ExpenseRecord.find(match).sort(kind === 'expense' ? { date: -1, createdAt: -1, _id: 1 } : { dueDate: 1, createdAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      ExpenseRecord.countDocuments(match),
      ExpenseRecord.aggregate([{ $match: match }, { $group: { _id: null,
        totalPaise: { $sum: '$totalPaise' }, paidPaise: { $sum: '$paidPaise' },
        outstandingPaise: { $sum: { $subtract: ['$totalPaise', '$paidPaise'] } },
        overduePaise: { $sum: { $cond: [{ $lt: ['$dueDate', indiaToday()] }, { $subtract: ['$totalPaise', '$paidPaise'] }, 0] } },
      } }]),
    ]);
    res.json({ records: records.map(view), total, page, pages: Math.max(1, Math.ceil(total / limit)), summary: totals[0] || {} });
  });
  router.post('/records', upload.single('image'), async (req, res) => {
    let body = req.body;
    if (typeof req.body?.details === 'string') { try { body = JSON.parse(req.body.details); } catch { fail(400, 'Invalid bill details. Review the form and try again.'); } }
    const data = expenseSchema.parse(body), imageHash = req.file ? createHash('sha256').update(req.file.buffer).digest('hex') : '';
    const hash = fingerprint({ ...data, imageHash });
    const existing = await ExpenseRecord.findOne({ id: data.id });
    if (existing) { if (existing.stockState === 'pending') await applyBillStock(existing.toObject(), req.user._id); return replay(await ExpenseRecord.findOne({ id: data.id }), hash, res); }
    // A quick stock-in may skip the photo; an ordinary bill keeps its image as proof.
    if (data.kind === 'bill' && !req.file && !data.stockLines.length) fail(400, 'Attach the bill image before saving.');
    const { stockLines, stockValuePaise } = await buildStockLines(data.stockLines);
    if (stockValuePaise > toPaise(data.total)) fail(400, 'The items add up to more than the bill total. Check the quantities, rates and total.');
    if (data.kind !== 'bill' && req.file) fail(400, 'Use Bills & receipts to attach and review a bill image.');
    if (data.contactId && !await BusinessContact.exists({ id: data.contactId, active: true })) fail(400, 'Choose an active contact or enter the payee without linking a contact.');
    let imageName;
    if (req.file) {
      await prepareBillImage(req.file.buffer);
      imageName = `bill-${data.id}-${imageHash.slice(0, 16)}.webp`;
      await bills.writeImage(req.file.buffer, { name: imageName, width: 2400, height: 8000, quality: 92, reuse: true });
    }
    const { total, amountPaid, paymentMethod, reviewed, stockLines: requestedLines, ...fields } = data;
    const totalPaise = toPaise(total), paidPaise = toPaise(amountPaid);
    const periodKey = periodKeyFor(data);
    try {
      const record = await ExpenseRecord.create({ ...fields, requestFingerprint: hash, imageName, imageHash: imageHash || undefined,
        totalPaise, paidPaise, periodKey, status: 'active', createdBy: req.user._id, stockLines, stockValuePaise, stockState: stockLines ? 'pending' : 'none',
        payments: paidPaise ? [{ id: data.id, amountPaise: paidPaise, date: data.date, method: paymentMethod, recordedBy: req.user._id }] : [] });
      if (stockLines) {
        try { await applyBillStock(record.toObject(), req.user._id); }
        catch (error) {
          await ExpenseRecord.deleteOne({ id: record.id });
          if (imageName) await bills.removeImage(imageName).catch(() => {});
          throw error;
        }
      }
      res.status(201).json({ record: view(await ExpenseRecord.findOne({ id: record.id })) });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const latest = await ExpenseRecord.findOne({ id: data.id });
      if (latest) return replay(latest, hash, res);
      fail(409, 'A salary or rent record for this payee and month already exists. Open it to record a payment.');
    }
  });
  router.get('/records/:id', async (req, res) => {
    const record = await ExpenseRecord.findOne({ id: id(req) }).lean();
    if (!record) fail(404, 'Record not found.');
    res.json({ record: view(record) });
  });
  router.get('/records/:id/image', async (req, res) => {
    const record = await ExpenseRecord.findOne({ id: id(req) }).select('imageName').lean();
    if (!record?.imageName) fail(404, 'Bill image not found.');
    let file;
    try { file = await bills.existing(record.imageName); }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code) || error.status === 404) fail(404, 'Bill image not found.'); throw error; }
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(file, error => { if (error && !res.headersSent) res.status(error.status === 404 ? 404 : 503).json({ error: 'Bill image is unavailable.' }); });
  });
  router.post('/records/:id/payments', async (req, res) => {
    const recordId = id(req), data = paymentSchema.parse(req.body), amountPaise = toPaise(data.amount);
    const existing = await ExpenseRecord.findOne({ id: recordId }).lean();
    if (!existing) fail(404, 'Record not found.');
    const replayPayment = record => {
      const payment = record.payments.find(item => item.id === data.id);
      if (!payment) return false;
      if (payment.amountPaise !== amountPaise || payment.date !== data.date || payment.method !== data.method || (payment.note || '') !== data.note)
        fail(409, 'This payment request was saved with different details. Check the payment history.');
      res.json({ record: view(record), replayed: true }); return true;
    };
    if (replayPayment(existing)) return;
    if (data.date < existing.date) fail(400, 'Payment date cannot precede the record date.');
    const record = await ExpenseRecord.findOneAndUpdate({ id: recordId, status: 'active', stockState: { $ne: 'reversing' }, 'payments.id': { $ne: data.id },
      $expr: { $lte: [{ $add: ['$paidPaise', amountPaise] }, '$totalPaise'] } },
    { $inc: { paidPaise: amountPaise }, $push: { payments: { id: data.id, amountPaise, date: data.date, method: data.method, note: data.note, recordedBy: req.user._id } } }, { new: true, runValidators: true });
    if (!record) {
      const latest = await ExpenseRecord.findOne({ id: recordId }).lean();
      if (latest && replayPayment(latest)) return;
      fail(409, 'Payment exceeds the remaining amount or the record is cancelled. Refresh and check the balance.');
    }
    res.status(201).json({ record: view(record) });
  });
  router.post('/records/:id/cancel', async (req, res) => {
    if (req.user.role !== 'owner') fail(403, 'Only the owner can cancel an unpaid record.');
    const reason = z.string().trim().min(3).max(500).parse(req.body.reason);
    const withStock = await ExpenseRecord.findOne({ id: id(req), stockLines: { $exists: true, $ne: [] } }).lean();
    if (withStock && withStock.status === 'active') {
      const started = await startReversal(withStock, 'cancel', { cancellationReason: reason, cancelledBy: req.user._id });
      await applyBillStock({ ...started, stockState: 'pending' }, req.user._id);
      await reverseBillStock(started, req.user._id);
      return res.json({ record: view(await finishPendingAction(started, bills)) });
    }
    const record = await ExpenseRecord.findOneAndUpdate({ id: id(req), status: 'active', paidPaise: 0 },
      { $set: { status: 'cancelled', cancellationReason: reason, cancelledAt: new Date(), cancelledBy: req.user._id }, $unset: { periodKey: 1 } }, { new: true });
    if (!record) fail(409, 'Only an active, fully unpaid record can be cancelled.');
    res.json({ record: view(record) });
  });
  router.put('/records/:id', async (req, res) => {
    const existing = await ExpenseRecord.findOne({ id: id(req) }).lean();
    if (!existing) fail(404, 'Record not found.');
    if (existing.status !== 'active') fail(409, 'A cancelled record cannot be edited.');
    const data = expenseUpdateSchema.parse(req.body), totalPaise = toPaise(data.total);
    if (['salary', 'rent'].includes(existing.kind) && !data.period) fail(400, 'Choose the salary or rent month.');
    if (existing.kind === 'expense' && !data.category) fail(400, 'Choose what the money was spent on.');
    if (existing.kind !== 'expense') delete data.category;
    // A shop expense is paid when it is spent, so editing its amount also changes the payment.
    const paidOnSpot = existing.kind === 'expense';
    if (!paidOnSpot && totalPaise < existing.paidPaise) fail(400, 'The total cannot be less than the amount already paid.');
    if (totalPaise < (existing.stockValuePaise || 0)) fail(400, 'The total cannot be less than the value of the items received on this bill.');
    if (existing.stockState === 'reversing') fail(409, 'This bill is being cancelled. Refresh and try again.');
    // The payment made when the record was created shares its id and follows the record date.
    if (existing.payments.some(payment => payment.id !== existing.id && payment.date < data.date)) fail(400, 'A payment on this record is dated before the new record date.');
    const payments = paidOnSpot
      ? [{ ...(existing.payments[0] || { id: existing.id, method: 'cash', recordedBy: req.user._id }), amountPaise: totalPaise, date: data.date }]
      : existing.payments.map(payment => payment.id === existing.id ? { ...payment, date: data.date } : payment);
    const { total, reviewed, period, ...fields } = data;
    const set = { ...fields, totalPaise, payments, ...(paidOnSpot ? { paidPaise: totalPaise, dueDate: data.date } : {}) }, unset = {};
    if (['bill', 'expense'].includes(existing.kind)) unset.period = 1;
    else { set.period = period; set.periodKey = periodKeyFor({ ...data, kind: existing.kind }); }
    try {
      const record = await ExpenseRecord.findOneAndUpdate({ id: existing.id, status: 'active', updatedAt: existing.updatedAt }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
      if (!record) fail(409, 'This record changed while you were editing. Refresh and try again.');
      res.json({ record: view(record) });
    } catch (error) {
      if (error.code === 11000) fail(409, 'A salary or rent record for this payee and month already exists.');
      throw error;
    }
  });
  router.delete('/records/:id', async (req, res) => {
    ownerOnly(req);
    const withStock = await ExpenseRecord.findOne({ id: id(req), stockState: { $in: ['pending', 'applied', 'reversing'] } }).lean();
    if (withStock) {
      const started = withStock.stockState === 'reversing' ? withStock : await startReversal(withStock, 'delete');
      await applyBillStock({ ...started, stockState: 'pending' }, req.user._id);
      await reverseBillStock({ ...started, pendingAction: 'delete' }, req.user._id);
      await finishPendingAction({ ...started, pendingAction: 'delete' }, bills);
      return res.json({ ok: true });
    }
    const record = await ExpenseRecord.findOneAndDelete({ id: id(req) });
    if (!record) fail(404, 'Record not found.');
    if (record.imageName) await bills.removeImage(record.imageName).catch(() => {});
    res.json({ ok: true });
  });
  registerSupplierDues(router);

  // Shop expenses: totals by category and by day for the chosen dates (cancelled entries excluded).
  router.get('/shop-expenses/summary', async (req, res) => {
    const from = daySchema.parse(req.query.from || indiaToday()), to = daySchema.parse(req.query.to || indiaToday());
    if (from > to) fail(400, 'Start date must be before the end date.');
    const match = { kind: 'expense', status: 'active', date: { $gte: from, $lte: to } };
    const [categories, days] = await Promise.all([
      ExpenseRecord.aggregate([{ $match: match }, { $group: { _id: '$category', totalPaise: { $sum: '$totalPaise' }, count: { $sum: 1 } } }, { $sort: { totalPaise: -1 } }]),
      ExpenseRecord.aggregate([{ $match: match }, { $group: { _id: '$date', totalPaise: { $sum: '$totalPaise' }, count: { $sum: 1 } } }, { $sort: { _id: -1 } }]),
    ]);
    const today = indiaToday();
    res.json({ from, to, totalPaise: categories.reduce((sum, row) => sum + row.totalPaise, 0), count: categories.reduce((sum, row) => sum + row.count, 0),
      todayPaise: days.find(row => row._id === today)?.totalPaise || 0,
      categories: categories.map(({ _id, ...row }) => ({ category: _id, ...row })), days: days.map(({ _id, ...row }) => ({ date: _id, ...row })) });
  });
  return router;
}
