import { Router } from 'express';
import { z } from 'zod';
import { Product } from './models.js';
import { WholesaleProduct } from './wholesale-models.js';
import { BusinessContact } from './operations-models.js';
import { StockItem, StockMovement, stockTypes } from './inventory-models.js';
import { applyMovement, StockError } from './inventory-stock.js';
import { adjustSchema, costSchema, countSchema, createItemSchema, itemSchema } from './inventory-validation.js';
import { escapedRegex } from './finance-reports.js';
import { pageSchema } from './finance-validation.js';
import { supplierDueTotals } from './supplier-dues.js';
import { toPaise } from '../shared/sales.js';

const fail = (status, message) => { throw new StockError(status, message); };
// Unit costs are entered per kg for raw spice and per piece/pack otherwise. Quantities are in base units.
const perUnit = type => type === 'raw' ? 1000 : 1;
const valueOf = (type, quantity, unitCost) => Math.round(toPaise(unitCost) * quantity / perUnit(type));
export const itemView = item => ({
  ...item, appliedMovements: undefined,
  unitCostPaise: item.quantity ? Math.round(item.valuePaise * perUnit(item.type) / item.quantity) : Math.round((item.lastUnitCostPaise || 0) * perUnit(item.type)),
  low: item.active && item.quantity <= item.reorderLevel && item.reorderLevel > 0, out: item.quantity === 0,
});
const sameLink = async (data, id) => {
  if (data.type !== 'finished') data.productId = null;
  if (data.type !== 'raw') data.wholesaleProductId = null;
  if (data.productId && !await Product.exists({ id: data.productId })) fail(400, 'That shop product no longer exists.');
  if (data.wholesaleProductId && !await WholesaleProduct.exists({ id: data.wholesaleProductId })) fail(400, 'That wholesale spice no longer exists.');
  for (const key of ['productId', 'wholesaleProductId']) {
    if (data[key] && await StockItem.exists({ [key]: data[key], id: { $ne: id } })) fail(409, 'Another stock item is already linked to that product.');
  }
};

export function inventoryRouter() {
  const router = Router();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/items', async (req, res) => {
    const type = z.enum(['all', ...stockTypes]).default('all').parse(req.query.type);
    const view = z.enum(['active', 'low', 'archived']).default('active').parse(req.query.view);
    const search = z.string().trim().max(100).default('').parse(req.query.search);
    const match = { active: view !== 'archived', ...(type !== 'all' ? { type } : {}) };
    if (view === 'low') match.$expr = { $lte: ['$quantity', '$reorderLevel'] };
    if (search) match.name = { $regex: escapedRegex(search), $options: 'i' };
    const [items, totals, products, wholesale, suppliers, supplierDues] = await Promise.all([
      StockItem.find(match).sort({ type: 1, name: 1 }).limit(1000).lean(),
      StockItem.aggregate([{ $match: { active: true } }, { $group: { _id: '$type', valuePaise: { $sum: '$valuePaise' }, quantity: { $sum: '$quantity' }, count: { $sum: 1 },
        low: { $sum: { $cond: [{ $and: [{ $gt: ['$reorderLevel', 0] }, { $lte: ['$quantity', '$reorderLevel'] }] }, 1, 0] } }, needsCost: { $sum: { $cond: ['$needsCost', 1, 0] } } } }]),
      Product.find().sort({ name: 1 }).select('id name weight -_id').lean(),
      WholesaleProduct.find().sort({ name: 1 }).select('id name -_id').lean(),
      BusinessContact.find({ type: 'supplier', active: true }).sort({ name: 1 }).select('id name -_id').lean(),
      supplierDueTotals(),
    ]);
    const summary = Object.fromEntries(stockTypes.map(kind => { const row = totals.find(total => total._id === kind) || {}; return [kind, { valuePaise: row.valuePaise || 0, quantity: row.quantity || 0, count: row.count || 0, low: row.low || 0, needsCost: row.needsCost || 0 }]; }));
    summary.totalValuePaise = stockTypes.reduce((sum, kind) => sum + summary[kind].valuePaise, 0);
    summary.supplierDues = supplierDues;
    res.json({ items: items.map(itemView), summary, options: { products, wholesale, suppliers } });
  });

  router.post('/items', async (req, res) => {
    const data = createItemSchema.parse(req.body);
    const existing = await StockItem.findOne({ id: data.id }).lean();
    if (existing) return res.json({ item: itemView(existing), replayed: true });
    await sameLink(data, data.id);
    const { id, openingQuantity, openingUnitCost, date, ...fields } = data;
    try { await StockItem.create({ id, ...fields, createdBy: req.user._id }); }
    catch (error) { if (error.code === 11000) fail(409, 'Another stock item is already linked to that product.'); throw error; }
    if (openingQuantity > 0) await applyMovement({ id: `${id}:opening`, itemId: id, kind: 'opening', qtyDelta: openingQuantity, valueDeltaPaise: valueOf(data.type, openingQuantity, openingUnitCost), date, note: 'Opening stock', userId: req.user._id });
    if (openingQuantity > 0 && !openingUnitCost) await StockItem.updateOne({ id }, { $set: { needsCost: true } });
    res.status(201).json({ item: itemView(await StockItem.findOne({ id }).lean()) });
  });

  router.put('/items/:id', async (req, res) => {
    const id = z.string().min(1).max(200).parse(req.params.id), data = itemSchema.parse(req.body);
    const existing = await StockItem.findOne({ id }).lean();
    if (!existing) fail(404, 'Stock item not found.');
    if (existing.type !== data.type && existing.quantity > 0) fail(400, 'Bring the stock to zero before changing the item type.');
    await sameLink(data, id);
    const item = await StockItem.findOneAndUpdate({ id }, { $set: data }, { new: true, runValidators: true }).lean();
    res.json({ item: itemView(item) });
  });

  router.get('/items/:id', async (req, res) => {
    const id = z.string().min(1).max(200).parse(req.params.id), page = pageSchema.parse(req.query.page), limit = 30;
    const item = await StockItem.findOne({ id }).lean();
    if (!item) fail(404, 'Stock item not found.');
    const match = { itemId: id, applied: true };
    const [movements, total] = await Promise.all([
      StockMovement.find(match).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('createdBy', 'name').lean(),
      StockMovement.countDocuments(match),
    ]);
    res.json({ item: itemView(item), movements: movements.map(movement => ({ ...movement, createdBy: movement.createdBy?.name || '' })), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  });

  router.delete('/items/:id', async (req, res) => {
    if (req.user.role !== 'owner') fail(403, 'Only the owner can delete stock items.');
    const id = z.string().min(1).max(200).parse(req.params.id);
    if (await StockMovement.exists({ itemId: id })) fail(409, 'This item has stock history. Archive it instead, so past records stay correct.');
    const item = await StockItem.findOneAndDelete({ id, quantity: 0 });
    if (!item) fail(404, 'Stock item not found.');
    res.json({ ok: true });
  });

  // Add or remove stock with a reason (damage, sample, return, correction...). Removals are valued at the average cost.
  router.post('/adjustments', async (req, res) => {
    const data = adjustSchema.parse(req.body);
    const item = await StockItem.findOne({ id: data.itemId }).lean();
    if (!item) fail(404, 'Stock item not found.');
    const valueDeltaPaise = data.change > 0 && data.unitCost !== undefined ? valueOf(item.type, data.change, data.unitCost) : undefined;
    const result = await applyMovement({ id: data.id, itemId: item.id, kind: 'adjustment', reason: data.reason, qtyDelta: data.change, valueDeltaPaise, note: data.note, date: data.date, userId: req.user._id });
    res.status(result.replayed ? 200 : 201).json({ movement: result.movement, item: itemView(await StockItem.findOne({ id: item.id }).lean()) });
  });

  // A physical stock count: each counted figure replaces the system quantity and the difference is recorded.
  router.post('/counts', async (req, res) => {
    const data = countSchema.parse(req.body), results = [];
    for (const count of data.counts) {
      const result = await applyMovement({ id: `${data.id}:${count.itemId}`, itemId: count.itemId, kind: 'adjustment', reason: 'count', setTo: count.counted, note: data.note, date: data.date, userId: req.user._id });
      if (result.movement) results.push(result.movement);
    }
    res.status(201).json({ movements: results, changed: results.length });
  });

  // Sets the cost of what is on hand, e.g. for opening stock that was entered without a price.
  router.post('/items/:id/cost', async (req, res) => {
    const id = z.string().min(1).max(200).parse(req.params.id), data = costSchema.parse(req.body);
    const item = await StockItem.findOne({ id }).lean();
    if (!item) fail(404, 'Stock item not found.');
    if (!item.quantity) {
      await StockItem.updateOne({ id }, { $set: { lastUnitCostPaise: toPaise(data.unitCost) / perUnit(item.type), needsCost: false } });
      return res.json({ item: itemView(await StockItem.findOne({ id }).lean()) });
    }
    await applyMovement({ id: data.id, itemId: id, kind: 'revalue', qtyDelta: 0, allowZero: true, valueFor: current => valueOf(current.type, current.quantity, data.unitCost) - current.valuePaise, note: data.note || 'Cost updated', userId: req.user._id });
    await StockItem.updateOne({ id }, { $set: { needsCost: false } });
    res.json({ item: itemView(await StockItem.findOne({ id }).lean()) });
  });

  router.get('/movements', async (req, res) => {
    const page = pageSchema.parse(req.query.page), limit = 40;
    const kind = z.string().max(40).default('').parse(req.query.kind);
    const match = { applied: true, ...(kind ? { kind } : {}) };
    const [movements, total] = await Promise.all([
      StockMovement.find(match).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('createdBy', 'name').lean(),
      StockMovement.countDocuments(match),
    ]);
    res.json({ movements: movements.map(movement => ({ ...movement, createdBy: movement.createdBy?.name || '' })), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  });
  return router;
}
