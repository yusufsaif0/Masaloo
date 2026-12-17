import { Product } from './models.js';
import { WholesaleProduct } from './wholesale-models.js';
import { StockItem, StockMovement } from './inventory-models.js';
import { indiaToday } from '../shared/sales.js';

export class StockError extends Error { constructor(status, message, details) { super(message); this.status = status; this.details = details; } }
const fail = (status, message, details) => { throw new StockError(status, message, details); };

export function formatQuantity(type, quantity) {
  if (type === 'raw') return Math.abs(quantity) >= 1000 ? `${+(quantity / 1000).toFixed(3)} kg` : `${quantity} g`;
  return `${quantity} ${type === 'packaging' ? 'pcs' : quantity === 1 ? 'pack' : 'packs'}`;
}
const shortage = (item, needed) => fail(409, `Only ${formatQuantity(item.type, item.quantity)} of ${item.name} left, but ${formatQuantity(item.type, needed)} is needed. Make packs or count stock first.`, { itemId: item.id, available: item.quantity, needed });

// Keeps the storefront and wholesale stock figures equal to the inventory ledger.
async function mirror(item) {
  if (item.productId) await Product.updateOne({ id: item.productId }, { $set: { stock: item.quantity } });
  // A wholesale spice whose availability was never entered stays "confirm availability" (null) until stock arrives.
  if (item.wholesaleProductId) await WholesaleProduct.updateOne({ id: item.wholesaleProductId }, [{ $set: { stockKg: item.quantity > 0 ? Math.floor(item.quantity / 1000) : { $cond: [{ $eq: [{ $ifNull: ['$stockKg', null] }, null] }, null, 0] } } }]);
}

// Value change for a quantity change. Stock taken out leaves at the moving average cost; stock added uses the
// given value, or the average (last known) cost when none is given, e.g. for a count that finds extra stock.
// exactValue reverses an earlier entry at its own value (e.g. a deleted purchase bill), never below zero.
function valueFor(item, qtyDelta, valueDeltaPaise, exactValue) {
  if (qtyDelta < 0 && item.quantity + qtyDelta === 0) return -item.valuePaise;
  if (qtyDelta < 0 && exactValue && valueDeltaPaise !== undefined) return -Math.min(item.valuePaise, Math.abs(valueDeltaPaise));
  if (qtyDelta < 0) return -Math.round(item.valuePaise * -qtyDelta / item.quantity);
  if (valueDeltaPaise !== undefined) return valueDeltaPaise;
  const unit = item.quantity ? item.valuePaise / item.quantity : item.lastUnitCostPaise || 0;
  return Math.round(unit * qtyDelta);
}

/**
 * Applies one stock change safely without database transactions.
 * The movement is written first (applied: false), then the item is changed with an optimistic check on its
 * current quantity and value, and a guard that this movement id was not applied before. A retry with the same
 * id returns the saved movement. recoverPendingMovements() finishes or removes a movement left by a crash.
 *
 * input: { id, itemId, kind, qtyDelta | setTo, valueDeltaPaise?, exactValue?, reason?, note?, date?, refType?, refId?, userId?, allowZero? }
 */
export async function applyMovement(input) {
  const saved = await StockMovement.findOne({ id: input.id }).lean();
  if (saved) {
    if (saved.itemId !== input.itemId || saved.kind !== input.kind || (input.qtyDelta !== undefined && saved.qtyDelta !== input.qtyDelta)) fail(409, 'This stock entry was already saved with different details. Refresh to see the saved entry.');
    if (!saved.applied) await settle(saved);
    return { movement: await StockMovement.findOne({ id: input.id }).lean(), replayed: true };
  }
  let created = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const item = await StockItem.findOne({ id: input.itemId }).lean();
    if (!item) fail(404, 'Stock item not found.');
    const qtyDelta = input.setTo !== undefined ? input.setTo - item.quantity : input.qtyDelta;
    if (!Number.isSafeInteger(qtyDelta)) fail(400, 'Enter a whole quantity.');
    if (qtyDelta === 0 && !input.allowZero) { if (created) await StockMovement.deleteOne({ id: input.id, applied: false }); return { movement: null, unchanged: true }; }
    if (item.quantity + qtyDelta < 0) { if (created) await StockMovement.deleteOne({ id: input.id, applied: false }); shortage(item, -qtyDelta); }
    const valueDeltaPaise = input.valueFor ? input.valueFor(item) : input.kind === 'revalue' ? input.valueDeltaPaise : valueFor(item, qtyDelta, input.valueDeltaPaise, input.exactValue);
    if (!Number.isSafeInteger(valueDeltaPaise) || item.valuePaise + valueDeltaPaise < 0) fail(400, 'This entry would make the stock value negative.');
    const doc = { itemId: item.id, itemName: item.name, itemType: item.type, kind: input.kind, reason: input.reason || null, qtyDelta, valueDeltaPaise,
      date: input.date || indiaToday(), note: input.note || '', refType: input.refType || null, refId: input.refId || null, createdBy: input.userId };
    if (!created) {
      try { await StockMovement.create({ id: input.id, ...doc, applied: false }); created = true; }
      catch (error) { if (error.code === 11000) return applyMovement(input); throw error; }
    } else await StockMovement.updateOne({ id: input.id, applied: false }, { $set: doc });
    const unitCost = input.kind === 'revalue' && item.quantity ? (item.valuePaise + valueDeltaPaise) / item.quantity : qtyDelta > 0 && valueDeltaPaise > 0 ? valueDeltaPaise / qtyDelta : null;
    const updated = await StockItem.findOneAndUpdate(
      { id: item.id, quantity: item.quantity, valuePaise: item.valuePaise, appliedMovements: { $ne: input.id } },
      { $inc: { quantity: qtyDelta, valuePaise: valueDeltaPaise }, $push: { appliedMovements: { $each: [input.id], $slice: -500 } },
        ...(unitCost !== null ? { $set: { lastUnitCostPaise: unitCost, ...(valueDeltaPaise > 0 ? { needsCost: false } : {}) } } : {}) },
      { new: true, runValidators: true },
    ).lean();
    if (updated) {
      await StockMovement.updateOne({ id: input.id }, { $set: { applied: true, balanceAfter: updated.quantity, valueAfterPaise: updated.valuePaise } });
      await mirror(updated);
      return { movement: await StockMovement.findOne({ id: input.id }).lean(), item: updated };
    }
  }
  if (created) await StockMovement.deleteOne({ id: input.id, applied: false });
  fail(409, 'This stock item is being updated by someone else. Please try again.');
}

// Completes a movement whose item update succeeded but whose record was not marked, or removes one that never applied.
async function settle(movement) {
  const item = await StockItem.findOne({ id: movement.itemId }).select('+appliedMovements').lean();
  if (item?.appliedMovements.includes(movement.id)) {
    await StockMovement.updateOne({ id: movement.id }, { $set: { applied: true } });
    await mirror(item);
  } else await StockMovement.deleteOne({ id: movement.id, applied: false });
}
export async function recoverPendingMovements(olderThanMs = 60000) {
  const pending = await StockMovement.find({ applied: false, createdAt: { $lt: new Date(Date.now() - olderThanMs) } }).lean();
  for (const movement of pending) await settle(movement);
  return pending.length;
}

/** Applies several movements as a group. If one fails, the ones already applied are reversed, then the error is raised. */
export async function applyGroup(entries) {
  const done = [];
  try {
    for (const entry of entries) { const result = await applyMovement(entry); if (result.movement) done.push(result.movement); }
    return done;
  } catch (error) {
    for (const movement of done.reverse()) {
      await applyMovement({ id: `${movement.id}:undo`, itemId: movement.itemId, kind: movement.kind === 'revalue' ? 'revalue' : 'adjustment', reason: 'correction',
        qtyDelta: -movement.qtyDelta, valueDeltaPaise: -movement.valueDeltaPaise, note: 'Automatic undo of an incomplete entry', date: movement.date, allowZero: true }).catch(() => {});
    }
    throw error;
  }
}

/** Every retail product and wholesale raw spice has a stock item. Existing stock becomes opening stock with no cost yet. */
export async function ensureLinkedItems() {
  const [products, wholesale, linked] = await Promise.all([
    Product.find().select('id name weight stock').lean(),
    WholesaleProduct.find().select('id name stockKg').lean(),
    StockItem.find({ $or: [{ productId: { $type: 'string' } }, { wholesaleProductId: { $type: 'string' } }] }).select('productId wholesaleProductId').lean(),
  ]);
  const hasProduct = new Set(linked.map(item => item.productId)), hasWholesale = new Set(linked.map(item => item.wholesaleProductId));
  for (const product of products.filter(product => !hasProduct.has(product.id))) await createLinkedItem({ type: 'finished', product });
  for (const product of wholesale.filter(product => !hasWholesale.has(product.id))) await createLinkedItem({ type: 'raw', wholesale: product });
}
const gramsFromWeight = weight => { const match = /^\s*(\d+(?:\.\d+)?)\s*(kg|g)\b/i.exec(weight || ''); return match ? Math.round(Number(match[1]) * (match[2].toLowerCase() === 'kg' ? 1000 : 1)) : null; };
export async function createLinkedItem({ type, product, wholesale, userId }) {
  const id = type === 'finished' ? `fin-${product.id}` : `raw-${wholesale.id}`;
  const quantity = type === 'finished' ? product.stock || 0 : (wholesale.stockKg || 0) * 1000;
  try {
    await StockItem.create(type === 'finished'
      ? { id, type, name: `${product.name}${product.weight ? ` ${product.weight}` : ''}`, productId: product.id, netGrams: gramsFromWeight(product.weight), reorderLevel: 10, needsCost: quantity > 0, createdBy: userId }
      : { id, type, name: wholesale.name, wholesaleProductId: wholesale.id, needsCost: quantity > 0, createdBy: userId });
  } catch (error) { if (error.code !== 11000) throw error; return StockItem.findOne({ $or: [{ id }, type === 'finished' ? { productId: product.id } : { wholesaleProductId: wholesale.id }] }).lean(); }
  if (quantity > 0) await applyMovement({ id: `${id}:opening`, itemId: id, kind: 'opening', qtyDelta: quantity, valueDeltaPaise: 0, note: 'Stock on hand when inventory started', userId });
  return StockItem.findOne({ id }).lean();
}

/**
 * A stock figure typed in the Products or Wholesale editor is recorded as an adjustment, so the ledger stays complete.
 * A product without a stock item yet gets one, with its current stock as opening stock.
 */
export async function syncEditedStock({ product, wholesale, userId, requestId }) {
  const item = await StockItem.findOne(product ? { productId: product.id } : { wholesaleProductId: wholesale.id }).lean();
  if (!item) return createLinkedItem({ type: product ? 'finished' : 'raw', product, wholesale, userId });
  let target;
  if (product) target = product.stock;
  else if (wholesale.stockKg === null || wholesale.stockKg === undefined) return item;
  else target = Math.floor(item.quantity / 1000) === wholesale.stockKg ? item.quantity : wholesale.stockKg * 1000;
  await applyMovement({ id: requestId, itemId: item.id, kind: 'adjustment', reason: 'correction', setTo: target, note: product ? 'Changed in the Products editor' : 'Changed in the Wholesale editor', userId });
  return item;
}
export async function archiveLinkedItem(filter) { await StockItem.updateOne(filter, { $set: { active: false } }); }
