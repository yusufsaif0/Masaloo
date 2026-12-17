import { z } from 'zod';
import { BusinessContact, ExpenseRecord } from './operations-models.js';
import { paymentSchema } from './finance-validation.js';
import { escapedRegex } from './finance-reports.js';
import { indiaToday, toPaise } from '../shared/sales.js';

// Supplier dues: what the business still owes each vendor across its purchase bills.
// A supplier is the linked business contact when there is one, otherwise the payee name (case and spacing ignored).
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const supplierKeyOf = bill => bill.contactId ? `c:${bill.contactId}` : `n:${bill.payeeName.trim().toLowerCase()}`;
const keyExpression = { $cond: [{ $gt: [{ $ifNull: ['$contactId', ''] }, ''] }, { $concat: ['c:', '$contactId'] }, { $concat: ['n:', { $toLower: { $trim: { input: '$payeeName' } } }] }] };
const due = { $subtract: ['$totalPaise', '$paidPaise'] };
const billsOf = key => ({ kind: 'bill', status: 'active', $expr: { $eq: [keyExpression, key] } });
const keySchema = z.string().min(3).max(220).regex(/^[cn]:/, 'Unknown supplier.');
export const supplierPaymentSchema = paymentSchema.extend({ supplierKey: keySchema });
// Oldest due date first, so the payment clears the bills that fall due earliest.
const payOrder = (a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt));
const allocationPrefix = paymentId => `${paymentId}:`;

async function summarise(match = {}) {
  const today = indiaToday();
  const rows = await ExpenseRecord.aggregate([
    { $match: { kind: 'bill', status: 'active' } }, { $sort: { date: 1, createdAt: 1 } },
    { $group: { _id: keyExpression, name: { $last: '$payeeName' }, contactId: { $max: '$contactId' }, bills: { $sum: 1 },
      totalPaise: { $sum: '$totalPaise' }, paidPaise: { $sum: '$paidPaise' }, outstandingPaise: { $sum: due },
      unpaidBills: { $sum: { $cond: [{ $gt: [due, 0] }, 1, 0] } },
      overduePaise: { $sum: { $cond: [{ $and: [{ $gt: [due, 0] }, { $lt: ['$dueDate', today] }] }, due, 0] } },
      nextDueDate: { $min: { $cond: [{ $gt: [due, 0] }, '$dueDate', null] } }, lastBillDate: { $max: '$date' } } },
    { $match: match },
  ]);
  const contacts = await BusinessContact.find({ id: { $in: rows.map(row => row.contactId).filter(Boolean) } }).select('id name phone -_id').lean();
  return rows.map(({ _id, ...row }) => { const contact = contacts.find(entry => entry.id === row.contactId); return { key: _id, ...row, name: contact?.name || row.name, phone: contact?.phone || '' }; });
}

export function registerSupplierDues(router) {
  router.get('/suppliers', async (req, res) => {
    const status = z.enum(['due', 'overdue', 'settled', 'all']).default('due').parse(req.query.status);
    const search = z.string().trim().max(100).default('').parse(req.query.search);
    const all = await summarise();
    let suppliers = all.filter(row => status === 'all' || (status === 'due' ? row.outstandingPaise > 0 : status === 'overdue' ? row.overduePaise > 0 : row.outstandingPaise === 0));
    if (search) suppliers = suppliers.filter(row => new RegExp(escapedRegex(search), 'i').test(row.name));
    suppliers.sort((a, b) => b.overduePaise - a.overduePaise || b.outstandingPaise - a.outstandingPaise || a.name.localeCompare(b.name));
    const summary = all.reduce((sum, row) => ({ outstandingPaise: sum.outstandingPaise + row.outstandingPaise, overduePaise: sum.overduePaise + row.overduePaise, withDue: sum.withDue + (row.outstandingPaise > 0 ? 1 : 0), suppliers: sum.suppliers + 1 }), { outstandingPaise: 0, overduePaise: 0, withDue: 0, suppliers: 0 });
    res.json({ suppliers, summary });
  });

  router.get('/suppliers/ledger', async (req, res) => {
    const key = keySchema.parse(req.query.key);
    const [supplier] = await summarise({ _id: key });
    if (!supplier) fail(404, 'No bills found for this supplier.');
    const today = indiaToday();
    const bills = (await ExpenseRecord.find(billsOf(key)).select('-imageHash -requestFingerprint -ocrText').lean())
      .map(bill => ({ ...bill, outstandingPaise: bill.totalPaise - bill.paidPaise, overdue: bill.paidPaise < bill.totalPaise && bill.dueDate < today }));
    const payments = bills.flatMap(bill => bill.payments.map(payment => ({ ...payment, billId: bill.id, billTitle: bill.title, billNumber: bill.billNumber || '' })))
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.recordedAt).localeCompare(String(a.recordedAt)));
    res.json({ supplier, bills: bills.sort((a, b) => b.date.localeCompare(a.date)), payOrder: bills.filter(bill => bill.outstandingPaise > 0).sort(payOrder).map(bill => bill.id), payments });
  });

  /**
   * Pays a supplier any amount up to what is owed. The amount is split across unpaid bills, oldest due date first,
   * and saved as one payment on each bill it touches (id "<paymentId>:<billId>"). Repeating the request with the same id
   * continues where it stopped, and never pays twice.
   */
  router.post('/suppliers/pay', async (req, res) => {
    const data = supplierPaymentSchema.parse(req.body), amountPaise = toPaise(data.amount), prefix = allocationPrefix(data.id);
    const touched = () => ExpenseRecord.find({ 'payments.id': { $regex: `^${escapedRegex(prefix)}` } }).lean();
    const allocated = records => records.flatMap(record => record.payments.filter(payment => payment.id.startsWith(prefix)).map(payment => ({ ...payment, record })));
    const earlier = allocated(await touched());
    if (earlier.some(entry => entry.date !== data.date || entry.method !== data.method || supplierKeyOf(entry.record) !== data.supplierKey)) fail(409, 'This payment was already saved with different details. Refresh the supplier ledger before paying again.');
    let remaining = amountPaise - earlier.reduce((sum, entry) => sum + entry.amountPaise, 0);
    if (remaining < 0) fail(409, 'This payment was already saved with a different amount. Refresh the supplier ledger.');
    if (remaining > 0) {
      const open = (await ExpenseRecord.find({ ...billsOf(data.supplierKey), stockState: { $ne: 'reversing' } }).lean()).filter(bill => bill.totalPaise > bill.paidPaise);
      const eligible = open.filter(bill => bill.date <= data.date).sort(payOrder);
      const owed = open.reduce((sum, bill) => sum + bill.totalPaise - bill.paidPaise, 0), payable = eligible.reduce((sum, bill) => sum + bill.totalPaise - bill.paidPaise, 0);
      if (!earlier.length && remaining > owed) fail(400, `You owe this supplier ${(owed / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}. Enter at most that amount.`);
      if (remaining > payable) fail(400, 'Some of these bills are dated after the payment date. Choose a later payment date or a smaller amount.');
      for (const bill of eligible) {
        if (remaining <= 0) break;
        for (let attempt = 0; attempt < 4 && remaining > 0; attempt += 1) {
          const fresh = attempt ? await ExpenseRecord.findOne({ id: bill.id }).lean() : bill;
          const share = Math.min(remaining, fresh.totalPaise - fresh.paidPaise);
          if (share <= 0) break;
          const updated = await ExpenseRecord.findOneAndUpdate(
            { id: bill.id, status: 'active', stockState: { $ne: 'reversing' }, paidPaise: fresh.paidPaise, 'payments.id': { $ne: prefix + bill.id } },
            { $inc: { paidPaise: share }, $push: { payments: { id: prefix + bill.id, amountPaise: share, date: data.date, method: data.method, note: data.note || 'Supplier payment', recordedBy: req.user._id } } },
            { new: true, runValidators: true });
          if (updated) { remaining -= share; break; }
        }
      }
      if (remaining > 0) fail(409, 'Some bills changed while this payment was being saved. Part of it may be recorded: refresh the supplier ledger, then save again with the same details to finish.');
    }
    const allocations = allocated(await touched()).map(entry => ({ billId: entry.record.id, title: entry.record.title, billNumber: entry.record.billNumber || '', date: entry.record.date, amountPaise: entry.amountPaise }));
    const [supplier] = await summarise({ _id: data.supplierKey });
    res.status(earlier.length ? 200 : 201).json({ allocations, supplier, replayed: earlier.length > 0 });
  });
}

/** Total owed to all suppliers, for dashboards. */
export async function supplierDueTotals() {
  const today = indiaToday();
  const [row] = await ExpenseRecord.aggregate([{ $match: { kind: 'bill', status: 'active', $expr: { $lt: ['$paidPaise', '$totalPaise'] } } },
    { $group: { _id: null, outstandingPaise: { $sum: due }, overduePaise: { $sum: { $cond: [{ $lt: ['$dueDate', today] }, due, 0] } } } }]);
  return { outstandingPaise: row?.outstandingPaise || 0, overduePaise: row?.overduePaise || 0 };
}
