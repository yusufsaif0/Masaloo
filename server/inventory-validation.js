import { z } from 'zod';
import { daySchema } from './finance-validation.js';
import { indiaToday } from '../shared/sales.js';
import { adjustmentReasons, stockTypes } from './inventory-models.js';

const pastDay = daySchema.refine(value => value <= indiaToday(), 'Future-dated stock entries are not allowed.');
const quantity = z.coerce.number().int('Enter a whole number.').min(0).max(1000000000);
const money = z.coerce.number().finite().min(0).max(100000000).multipleOf(0.01);
const optionalId = z.string().trim().max(200).nullable().optional().transform(value => value || null);

export const itemSchema = z.object({
  type: z.enum(stockTypes), name: z.string().trim().min(1, 'Enter a name.').max(120), notes: z.string().trim().max(1000).default(''),
  reorderLevel: quantity.default(0), netGrams: z.coerce.number().int().min(1).max(100000).nullable().optional().transform(value => value || null),
  productId: optionalId, wholesaleProductId: optionalId, supplierContactId: optionalId, active: z.boolean().default(true),
});
// Opening stock is in base units (grams / pieces / packs); unit cost is per base unit for packaging and packs, per kg for raw.
export const createItemSchema = itemSchema.extend({ id: z.uuid(), openingQuantity: quantity.default(0), openingUnitCost: money.default(0), date: pastDay.optional() });
export const adjustSchema = z.object({
  id: z.uuid(), itemId: z.string().min(1).max(200), change: z.coerce.number().int().refine(value => value !== 0, 'Enter a quantity to add or remove.').refine(value => Math.abs(value) <= 1000000000),
  reason: z.enum(adjustmentReasons), note: z.string().trim().max(500).default(''), date: pastDay.optional(), unitCost: money.optional(),
});
export const countSchema = z.object({
  id: z.uuid(), date: pastDay.optional(), note: z.string().trim().max(500).default(''),
  counts: z.array(z.object({ itemId: z.string().min(1).max(200), counted: quantity })).min(1, 'Enter at least one count.').max(500),
}).refine(value => new Set(value.counts.map(count => count.itemId)).size === value.counts.length, 'Each item should appear once.');
export const costSchema = z.object({ id: z.uuid(), unitCost: money, note: z.string().trim().max(500).default('') });
