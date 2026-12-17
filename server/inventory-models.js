import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const integer = { type: Number, required: true, validate: Number.isSafeInteger };

// Quantities are integers in each type's base unit: raw spice in grams, packaging in pieces, finished goods in packs.
// valuePaise is the total cost of what is on hand, so the average cost is valuePaise / quantity without float drift.
export const stockTypes = ['raw', 'packaging', 'finished'];
export const baseUnit = { raw: 'g', packaging: 'pcs', finished: 'packs' };

const recipeLine = new Schema({ itemId: { type: String, required: true }, quantity: { ...integer, min: 1 } }, { _id: false });
const stockItemSchema = new Schema({
  id: { type: String, required: true, unique: true },
  type: { type: String, enum: stockTypes, required: true, index: true },
  name: { type: String, required: true }, notes: { type: String, default: '' },
  quantity: { ...integer, min: 0, default: 0 }, valuePaise: { ...integer, min: 0, default: 0 },
  reorderLevel: { ...integer, min: 0, default: 0 },
  netGrams: { type: Number, min: 0, default: null },
  productId: { type: String, default: null }, wholesaleProductId: { type: String, default: null },
  supplierContactId: { type: String, default: null },
  recipe: { type: [recipeLine], default: [] }, recipeLossPercent: { type: Number, min: 0, max: 90, default: 0 },
  needsCost: { type: Boolean, default: false }, active: { type: Boolean, default: true },
  lastUnitCostPaise: { type: Number, min: 0, default: 0 },
  // Ids of the most recent movements applied to this item. Guards against applying one movement twice.
  appliedMovements: { type: [String], default: [], select: false },
  createdBy: { type: Schema.Types.ObjectId, ref: 'Team' },
}, { timestamps: true });
stockItemSchema.index({ productId: 1 }, { unique: true, partialFilterExpression: { productId: { $type: 'string' } } });
stockItemSchema.index({ wholesaleProductId: 1 }, { unique: true, partialFilterExpression: { wholesaleProductId: { $type: 'string' } } });
export const StockItem = model('StockItem', stockItemSchema, 'MS_StockItems');

export const movementKinds = ['opening', 'purchase', 'production_in', 'production_out', 'sale', 'sale_reversal', 'adjustment', 'revalue'];
export const adjustmentReasons = ['count', 'damage', 'sample', 'return', 'correction', 'other'];
const movementSchema = new Schema({
  id: { type: String, required: true, unique: true },
  itemId: { type: String, required: true, index: true }, itemName: String, itemType: String,
  kind: { type: String, enum: movementKinds, required: true },
  reason: { type: String, enum: [...adjustmentReasons, null], default: null },
  qtyDelta: integer, valueDeltaPaise: integer,
  balanceAfter: { type: Number, default: null }, valueAfterPaise: { type: Number, default: null },
  date: { type: String, required: true }, note: { type: String, default: '' },
  refType: { type: String, default: null }, refId: { type: String, default: null },
  applied: { type: Boolean, default: false },
  createdBy: { type: Schema.Types.ObjectId, ref: 'Team' },
}, { timestamps: true });
movementSchema.index({ itemId: 1, createdAt: -1 });
movementSchema.index({ kind: 1, date: 1 });
movementSchema.index({ applied: 1, createdAt: 1 });
export const StockMovement = model('StockMovement', movementSchema, 'MS_StockMovements');
