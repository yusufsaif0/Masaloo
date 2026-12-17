import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Archive, Boxes, ClipboardCheck, IndianRupee, Leaf, Minus, Package, PackageOpen, Pencil, Plus, Search, SlidersHorizontal, TriangleAlert, Truck, Wallet } from 'lucide-react';
import { api } from './api';
import { Dialog } from './components';
import { useStore } from './store';
import { indiaToday } from '../shared/sales';
import { cash, dayLabel, Pager, query } from './finance-ui';
import './finance.css';
import './inventory.css';

const endpoint = '/admin/inventory';
export const typeLabel = { raw: 'Raw spice', packaging: 'Packaging', finished: 'Packed goods' };
const typeIcon = { raw: Leaf, packaging: PackageOpen, finished: Package };
const reasonLabel = { count: 'Stock count', damage: 'Damaged / spoiled', sample: 'Sample / free', return: 'Customer return', correction: 'Correction', other: 'Other' };
const kindLabel = { opening: 'Opening stock', purchase: 'Stock in', production_in: 'Made', production_out: 'Used in making', sale: 'Sold', sale_reversal: 'Sale reversed', adjustment: 'Adjusted', revalue: 'Cost updated' };
const costUnit = type => type === 'raw' ? 'kg' : type === 'packaging' ? 'piece' : 'pack';

/** "12.5 kg", "850 g", "40 pcs", "1 pack". Raw spice quantities are stored in grams. */
export function formatQuantity(type, quantity) {
  if (type === 'raw') return Math.abs(quantity) >= 1000 ? `${+(quantity / 1000).toFixed(3)} kg` : `${quantity} g`;
  return `${quantity} ${type === 'packaging' ? 'pcs' : Math.abs(quantity) === 1 ? 'pack' : 'packs'}`;
}
const signed = (type, quantity) => `${quantity > 0 ? '+' : quantity < 0 ? '−' : ''}${formatQuantity(type, Math.abs(quantity))}`;

function useInventory(route, revision) {
  const [version, setVersion] = useState(0), [state, setState] = useState({ loading: true, data: null, error: '' });
  const refresh = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setState(value => ({ ...value, loading: true, error: '' }));
    api(endpoint + route, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ loading: false, data, error: '' }); })
      .catch(error => { if (!controller.signal.aborted) setState(value => ({ loading: false, data: value.data, error: error.message })); });
    return () => controller.abort();
  }, [route, revision, version]);
  return { ...state, refresh };
}
function ErrorMessage({ error }) { return error ? <p className="form-error" role="alert">{error}</p> : null; }

/** Quantity entry with large +/- buttons. Raw spice can be typed in kg or g; the value returned is always base units. */
function QuantityField({ type, label, value, onChange, allowNegative = false, autoFocus = false }) {
  const [unit, setUnit] = useState(type === 'raw' ? 'kg' : 'unit');
  const factor = type === 'raw' && unit === 'kg' ? 1000 : 1;
  const [text, setText] = useState(value ? String(value / factor) : '');
  useEffect(() => { setUnit(type === 'raw' ? 'kg' : 'unit'); }, [type]);
  const update = (nextText, nextFactor = factor) => {
    setText(nextText);
    const number = Number(nextText);
    onChange(nextText.trim() === '' || !Number.isFinite(number) ? null : Math.round(number * nextFactor));
  };
  const step = delta => { const current = Number(text) || 0, next = +(current + delta).toFixed(3); update(String(allowNegative ? next : Math.max(0, next))); };
  const steps = type === 'raw' ? (unit === 'kg' ? [1, 5, 10] : [100, 250, 500]) : [1, 10, 50];
  return <div className="inventory-quantity">
    <span className="inventory-field-label">{label}</span>
    <div className="inventory-quantity-row">
      <button type="button" className="inventory-step" aria-label="Decrease" onClick={() => step(-steps[0])}><Minus size={18} /></button>
      <input aria-label={label} inputMode="decimal" autoFocus={autoFocus} value={text} placeholder="0" onChange={event => update(event.target.value.replace(/[^\d.-]/g, ''))} />
      <button type="button" className="inventory-step" aria-label="Increase" onClick={() => step(steps[0])}><Plus size={18} /></button>
      {type === 'raw' ? <div className="inventory-unit-toggle" role="group" aria-label="Unit">{['kg', 'g'].map(option => <button type="button" key={option} className={unit === option ? 'active' : ''} aria-pressed={unit === option} onClick={() => { const nextFactor = option === 'kg' ? 1000 : 1; setUnit(option); update(text, nextFactor); }}>{option}</button>)}</div> : <span className="inventory-unit">{type === 'packaging' ? 'pcs' : 'packs'}</span>}
    </div>
    <div className="inventory-chips" aria-label="Quick add">{steps.map(amount => <button type="button" key={amount} onClick={() => step(amount)}>+{amount}{type === 'raw' ? ` ${unit}` : ''}</button>)}</div>
  </div>;
}

export default function Inventory({ revision, onNavigate = () => {} }) {
  const { notify, user } = useStore();
  const [filters, setFilters] = useState({ type: 'all', view: 'active', search: '' });
  const report = useInventory('/items?' + query(filters), revision);
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  const saved = message => { setDialog(null); report.refresh(); notify(message); };
  const data = report.data, summary = data?.summary;
  const chips = [['all', 'All'], ['raw', 'Raw spices'], ['packaging', 'Packaging'], ['finished', 'Packed goods']];
  return <div className="inventory-module">
    <div className="inventory-head">
      <p className="inventory-intro">Every kg of spice, every pouch and every pack in one place. Stock changes are recorded with who, when and why.</p>
    <div className="inventory-actionbar" role="toolbar" aria-label="Stock actions">
        <button className="inventory-action primary" onClick={() => setDialog({ kind: 'stock-in' })}><Truck size={20} /><span>Stock in</span></button>
        <button className="inventory-action" onClick={() => setDialog({ kind: 'adjust' })}><SlidersHorizontal size={20} /><span>Add / remove</span></button>
        <button className="inventory-action" onClick={() => setDialog({ kind: 'count' })}><ClipboardCheck size={20} /><span>Count stock</span></button>
        <button className="inventory-action" onClick={() => setDialog({ kind: 'item' })}><Plus size={20} /><span>New item</span></button>
      </div>
    </div>
    {summary && <div className="inventory-summary">
      <article className="inventory-summary-main"><span><IndianRupee size={14} />Stock value</span><strong>{cash(summary.totalValuePaise)}</strong><small>At average purchase cost</small></article>
      {['raw', 'packaging', 'finished'].map(type => { const Icon = typeIcon[type]; return <button key={type} className={filters.type === type ? 'active' : ''} onClick={() => setFilters(value => ({ ...value, type: value.type === type ? 'all' : type, view: 'active' }))}>
        <span><Icon size={14} />{typeLabel[type]}</span><strong>{type === 'raw' ? formatQuantity('raw', summary.raw.quantity) : `${summary[type].count} items`}</strong><small>{cash(summary[type].valuePaise)}{summary[type].low ? ` · ${summary[type].low} low` : ''}</small>
      </button>; })}
    </div>}
    {summary?.supplierDues?.outstandingPaise > 0 && <button className="inventory-dues" onClick={() => onNavigate('suppliers')}>
      <Wallet size={18} /><span><strong>You owe suppliers {cash(summary.supplierDues.outstandingPaise)}</strong><small>{summary.supplierDues.overduePaise ? `${cash(summary.supplierDues.overduePaise)} overdue · ` : ''}Tap to see bills and pay</small></span><ArrowRight size={16} />
    </button>}
    {summary && summary.raw.needsCost + summary.packaging.needsCost + summary.finished.needsCost > 0 && <p className="inventory-banner"><TriangleAlert size={16} /><span>{summary.raw.needsCost + summary.packaging.needsCost + summary.finished.needsCost} items have stock with no cost yet. Open each one and choose <strong>Set cost</strong> so profit is correct.</span></p>}
    <div className="inventory-toolbar">
      <label className="inventory-search"><Search size={16} /><input type="search" aria-label="Search stock" placeholder="Search haldi, pouch, garam masala…" maxLength={100} value={filters.search} onChange={event => setFilters(value => ({ ...value, search: event.target.value }))} /></label>
      <div className="inventory-filter-chips" role="group" aria-label="Filter stock">
        {chips.map(([key, label]) => <button key={key} className={filters.type === key && filters.view === 'active' ? 'active' : ''} aria-pressed={filters.type === key && filters.view === 'active'} onClick={() => setFilters(value => ({ ...value, type: key, view: 'active' }))}>{label}</button>)}
        <button className={filters.view === 'low' ? 'active' : ''} aria-pressed={filters.view === 'low'} onClick={() => setFilters(value => ({ ...value, view: value.view === 'low' ? 'active' : 'low' }))}><TriangleAlert size={13} />Low stock</button>
        <button className={filters.view === 'archived' ? 'active' : ''} aria-pressed={filters.view === 'archived'} onClick={() => setFilters(value => ({ ...value, view: value.view === 'archived' ? 'active' : 'archived' }))}><Archive size={13} />Archived</button>
      </div>
    </div>
    {report.error && <div className="notice error" role="alert"><p>{report.error}</p><button className="text-link" onClick={report.refresh}>Try again</button></div>}
    {!data && report.loading && <div className="finance-loading" role="status">Loading your stock…</div>}
    {data && (data.items.length ? <div className="inventory-grid" aria-busy={report.loading}>{data.items.map(item => { const Icon = typeIcon[item.type]; return <button key={item.id} className={`inventory-card${item.low ? ' is-low' : ''}${item.out ? ' is-out' : ''}`} onClick={() => setDialog({ kind: 'detail', item })}>
      <span className="inventory-card-top"><span className="inventory-card-type"><Icon size={13} />{typeLabel[item.type]}</span>{item.out ? <span className="inventory-badge out">Out of stock</span> : item.low ? <span className="inventory-badge low">Low</span> : null}</span>
      <strong className="inventory-card-name">{item.name}</strong>
      <span className="inventory-card-qty">{formatQuantity(item.type, item.quantity)}</span>
      <span className="inventory-card-meta">{item.needsCost ? <em>Cost not set</em> : <>{cash(item.valuePaise)} · {cash(item.unitCostPaise)}/{costUnit(item.type)}</>}</span>
      {item.reorderLevel > 0 && <span className="inventory-card-meta">Reorder at {formatQuantity(item.type, item.reorderLevel)}</span>}
    </button>; })}</div> : <div className="empty-state"><Boxes size={38} strokeWidth={1.2} /><h2>{filters.search || filters.view !== 'active' || filters.type !== 'all' ? 'Nothing matches.' : 'No stock items yet.'}</h2><p>{filters.search || filters.view !== 'active' || filters.type !== 'all' ? 'Clear the search or choose another filter.' : 'Add your raw spices, pouches and packs to begin.'}</p></div>)}
    {dialog?.kind === 'item' && <ItemForm item={dialog.item} options={data?.options} onClose={close} onSaved={() => saved(dialog.item ? 'Item updated.' : 'Item added to inventory.')} />}
    {dialog?.kind === 'stock-in' && <StockInForm item={dialog.item} onClose={close} onSaved={() => saved('Stock in saved. Stock and supplier bill updated.')} />}
    {dialog?.kind === 'adjust' && <AdjustForm items={data?.items || []} item={dialog.item} onClose={close} onSaved={() => saved('Stock updated.')} />}
    {dialog?.kind === 'count' && <CountForm type={filters.type} onClose={close} onSaved={changed => saved(changed ? `Count saved. ${changed} item${changed === 1 ? '' : 's'} corrected.` : 'Count saved. Everything matched.')} />}
    {dialog?.kind === 'cost' && <CostForm item={dialog.item} onClose={close} onSaved={() => saved('Cost updated.')} />}
    {dialog?.kind === 'detail' && <ItemDetail id={dialog.item.id} revision={report.data} role={user.role}
      onAdjust={item => setDialog({ kind: 'adjust', item })} onStockIn={item => setDialog({ kind: 'stock-in', item })} onEdit={item => setDialog({ kind: 'item', item })} onCost={item => setDialog({ kind: 'cost', item })} onClose={close} />}
  </div>;
}

function ItemForm({ item, options = {}, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [value, setValue] = useState(() => item ? { ...item, netGrams: item.netGrams || '', reorderLevel: item.reorderLevel } : { type: 'raw', name: '', notes: '', reorderLevel: 0, netGrams: '', productId: '', wholesaleProductId: '', supplierContactId: '', active: true });
  const [opening, setOpening] = useState({ quantity: null, unitCost: '' });
  const [state, setState] = useState({ busy: false, error: '' });
  const set = (key, next) => setValue(current => ({ ...current, [key]: next }));
  async function submit(event) {
    event.preventDefault(); setState({ busy: true, error: '' });
    const body = { type: value.type, name: value.name, notes: value.notes || '', reorderLevel: value.reorderLevel || 0, netGrams: value.type === 'finished' && value.netGrams ? Number(value.netGrams) : null,
      productId: value.type === 'finished' ? value.productId || null : null, wholesaleProductId: value.type === 'raw' ? value.wholesaleProductId || null : null, supplierContactId: value.supplierContactId || null, active: value.active };
    try {
      await api(`${endpoint}/items${item ? `/${item.id}` : ''}`, { method: item ? 'PUT' : 'POST', body: item ? body : { ...body, id, openingQuantity: opening.quantity || 0, openingUnitCost: Number(opening.unitCost) || 0 } });
      onSaved();
    } catch (error) { setState({ busy: false, error: error.message }); }
  }
  const locked = item && item.quantity > 0;
  return <Dialog title={item ? 'Edit stock item' : 'New stock item'} className="inventory-sheet" onClose={() => !state.busy && onClose()}>
    <form className="finance-form inventory-form" onSubmit={submit}>
      <div className="inventory-segment" role="radiogroup" aria-label="Item type">{['raw', 'packaging', 'finished'].map(type => { const Icon = typeIcon[type]; return <button type="button" role="radio" aria-checked={value.type === type} key={type} disabled={locked && value.type !== type} className={value.type === type ? 'active' : ''} onClick={() => set('type', type)}><Icon size={17} />{typeLabel[type]}</button>; })}</div>
      <p className="inventory-hint">{value.type === 'raw' ? 'Whole or ground spice bought or made in bulk, counted in kg.' : value.type === 'packaging' ? 'Pouches, jars, labels and boxes, counted in pieces.' : 'Finished retail packs ready to sell, counted in packs.'}</p>
      <label>Name<input value={value.name} onChange={event => set('name', event.target.value)} maxLength={120} required placeholder={value.type === 'raw' ? 'e.g. Jeera (whole)' : value.type === 'packaging' ? 'e.g. 100 g zip pouch' : 'e.g. Haldi Powder 100 g'} /></label>
      {value.type === 'finished' && <div className="form-row">
        <label>Shop product<select value={value.productId || ''} onChange={event => set('productId', event.target.value)}><option value="">Not linked</option>{(options.products || []).map(product => <option key={product.id} value={product.id}>{product.name} {product.weight}</option>)}</select></label>
        <label>Net weight per pack (g)<input inputMode="numeric" value={value.netGrams} onChange={event => set('netGrams', event.target.value.replace(/\D/g, ''))} placeholder="100" /></label>
      </div>}
      {value.type === 'raw' && <label>Wholesale spice (shares this stock)<select value={value.wholesaleProductId || ''} onChange={event => set('wholesaleProductId', event.target.value)}><option value="">Not sold wholesale</option>{(options.wholesale || []).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>}
      <QuantityField key={`reorder-${value.type}`} type={value.type} label="Warn me when stock falls to" value={value.reorderLevel} onChange={next => set('reorderLevel', next || 0)} />
      {(options.suppliers || []).length > 0 && <label>Usual supplier (optional)<select value={value.supplierContactId || ''} onChange={event => set('supplierContactId', event.target.value)}><option value="">None</option>{options.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>}
      {!item && <fieldset className="inventory-fieldset"><legend>Stock you have right now (optional)</legend>
        <QuantityField key={`opening-${value.type}`} type={value.type} label="Quantity on hand" value={opening.quantity} onChange={quantity => setOpening(current => ({ ...current, quantity }))} />
        <label>Cost per {costUnit(value.type)} (₹)<input inputMode="decimal" value={opening.unitCost} onChange={event => setOpening(current => ({ ...current, unitCost: event.target.value.replace(/[^\d.]/g, '') }))} placeholder="0.00" /></label>
      </fieldset>}
      <label>Notes (optional)<textarea rows={2} maxLength={1000} value={value.notes || ''} onChange={event => set('notes', event.target.value)} /></label>
      {item && <label className="inventory-check"><input type="checkbox" checked={!value.active} onChange={event => set('active', !event.target.checked)} />Archive this item (hide it from daily lists)</label>}
      <ErrorMessage error={state.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save item'}<ArrowRight size={15} /></button></div>
    </form>
  </Dialog>;
}

function AdjustForm({ items, item: preset, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [itemId, setItemId] = useState(preset?.id || '');
  const [direction, setDirection] = useState('remove');
  const [quantity, setQuantity] = useState(null);
  const [reason, setReason] = useState('damage');
  const [note, setNote] = useState(''), [date, setDate] = useState(indiaToday()), [unitCost, setUnitCost] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const list = useMemo(() => preset && !items.some(entry => entry.id === preset.id) ? [preset, ...items] : items, [items, preset]);
  const item = list.find(entry => entry.id === itemId);
  const reasons = direction === 'remove' ? ['damage', 'sample', 'correction', 'other'] : ['return', 'correction', 'other'];
  useEffect(() => { if (!reasons.includes(reason)) setReason(reasons[0]); }, [direction]); // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(event) {
    event.preventDefault();
    if (!item) return setState({ busy: false, error: 'Choose an item.' });
    if (!quantity || quantity <= 0) return setState({ busy: false, error: 'Enter a quantity greater than zero.' });
    setState({ busy: true, error: '' });
    try {
      await api(`${endpoint}/adjustments`, { method: 'POST', body: { id, itemId, change: direction === 'remove' ? -quantity : quantity, reason, note, date, ...(direction === 'add' && unitCost !== '' ? { unitCost: Number(unitCost) } : {}) } });
      onSaved();
    } catch (error) { setState({ busy: false, error: error.message }); }
  }
  const after = item && quantity ? item.quantity + (direction === 'remove' ? -quantity : quantity) : null;
  return <Dialog title="Add or remove stock" className="inventory-sheet" onClose={() => !state.busy && onClose()}>
    <form className="finance-form inventory-form" onSubmit={submit}>
      <label>Item<select value={itemId} onChange={event => { setItemId(event.target.value); setQuantity(null); }} required autoFocus={!preset}><option value="">Choose an item…</option>{['raw', 'packaging', 'finished'].map(type => <optgroup key={type} label={typeLabel[type]}>{list.filter(entry => entry.type === type).map(entry => <option key={entry.id} value={entry.id}>{entry.name} ({formatQuantity(entry.type, entry.quantity)})</option>)}</optgroup>)}</select></label>
      <div className="inventory-segment two" role="radiogroup" aria-label="Add or remove">
        <button type="button" role="radio" aria-checked={direction === 'remove'} className={direction === 'remove' ? 'active danger' : ''} onClick={() => setDirection('remove')}><Minus size={17} />Remove</button>
        <button type="button" role="radio" aria-checked={direction === 'add'} className={direction === 'add' ? 'active' : ''} onClick={() => setDirection('add')}><Plus size={17} />Add</button>
      </div>
      {item && <QuantityField key={`${item.id}-${item.type}`} type={item.type} label={direction === 'remove' ? 'Quantity to remove' : 'Quantity to add'} value={quantity} onChange={setQuantity} autoFocus={Boolean(preset)} />}
      {item && <p className="inventory-preview">Now <strong>{formatQuantity(item.type, item.quantity)}</strong>{after !== null && <> → after <strong className={after < 0 ? 'negative' : ''}>{formatQuantity(item.type, after)}</strong></>}</p>}
      <div className="inventory-reasons" role="radiogroup" aria-label="Reason">{reasons.map(option => <button type="button" role="radio" aria-checked={reason === option} key={option} className={reason === option ? 'active' : ''} onClick={() => setReason(option)}>{reasonLabel[option]}</button>)}</div>
      {direction === 'add' && item && <label>Cost per {costUnit(item.type)} (₹, optional)<input inputMode="decimal" value={unitCost} onChange={event => setUnitCost(event.target.value.replace(/[^\d.]/g, ''))} placeholder={`Average ${cash(item.unitCostPaise)}`} /></label>}
      <div className="form-row"><label>Date<input type="date" value={date} max={indiaToday()} onChange={event => setDate(event.target.value)} required /></label><label>Note (optional)<input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="What happened?" /></label></div>
      <p className="finance-note">For stock bought from a supplier, use Stock in. Removed stock is counted as a loss at its average cost.</p>
      <ErrorMessage error={state.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy || !item}>{state.busy ? 'Saving…' : 'Save'}<ArrowRight size={15} /></button></div>
    </form>
  </Dialog>;
}

/** Physical stock count. Shows every active item of the chosen type; only figures that differ are saved. */
function CountForm({ type: initialType, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [type, setType] = useState(initialType === 'all' ? 'finished' : initialType);
  const report = useInventory('/items?' + query({ type, view: 'active' }), 0);
  const [counts, setCounts] = useState({}), [confirming, setConfirming] = useState(false), [note, setNote] = useState('');
  const [state, setState] = useState({ busy: false, error: '' });
  const items = report.data?.items || [];
  const changes = items.filter(item => counts[item.id] !== undefined && counts[item.id] !== null && counts[item.id] !== item.quantity);
  async function save() {
    setState({ busy: true, error: '' });
    try { const result = await api(`${endpoint}/counts`, { method: 'POST', body: { id, note, counts: changes.map(item => ({ itemId: item.id, counted: counts[item.id] })) } }); onSaved(result.changed); }
    catch (error) { setState({ busy: false, error: error.message }); }
  }
  const parse = (item, text) => { if (text.trim() === '') return null; const number = Number(text); return Number.isFinite(number) && number >= 0 ? Math.round(number * (item.type === 'raw' ? 1000 : 1)) : null; };
  return <Dialog title={confirming ? 'Check your count' : 'Count stock'} className="inventory-sheet" onClose={() => !state.busy && onClose()}>
    {!confirming ? <div className="inventory-form">
      <div className="inventory-segment" role="radiogroup" aria-label="What are you counting?">{['finished', 'raw', 'packaging'].map(option => <button type="button" role="radio" aria-checked={type === option} key={option} className={type === option ? 'active' : ''} onClick={() => { setType(option); setCounts({}); }}>{typeLabel[option]}</button>)}</div>
      <p className="inventory-hint">Type what is actually on the shelf{type === 'raw' ? ' in kg' : ''}. Leave a row empty to skip it.</p>
      {report.loading && !report.data ? <div className="finance-loading">Loading items…</div> : <ul className="inventory-count-list">{items.map(item => <li key={item.id} className={counts[item.id] !== undefined && counts[item.id] !== null && counts[item.id] !== item.quantity ? 'changed' : ''}>
        <span><strong>{item.name}</strong><small>System: {formatQuantity(item.type, item.quantity)}</small></span>
        <input inputMode="decimal" aria-label={`Counted ${item.name}`} placeholder={item.type === 'raw' ? 'kg' : item.type === 'packaging' ? 'pcs' : 'packs'} onChange={event => { const next = parse(item, event.target.value); setCounts(current => ({ ...current, [item.id]: next })); }} />
      </li>)}{!items.length && <li className="inventory-count-empty">No active {typeLabel[type].toLowerCase()} items.</li>}</ul>}
      <ErrorMessage error={report.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" onClick={onClose}>Cancel</button><button type="button" className="button gold" disabled={!Object.values(counts).some(value => value !== null)} onClick={() => setConfirming(true)}>Review {changes.length ? `${changes.length} change${changes.length === 1 ? '' : 's'}` : 'count'}<ArrowRight size={15} /></button></div>
    </div> : <div className="inventory-form">
      {changes.length ? <ul className="inventory-count-review">{changes.map(item => <li key={item.id}><strong>{item.name}</strong><span>{formatQuantity(item.type, item.quantity)} → {formatQuantity(item.type, counts[item.id])}</span><em className={counts[item.id] < item.quantity ? 'negative' : 'positive'}>{signed(item.type, counts[item.id] - item.quantity)}</em></li>)}</ul> : <p className="inventory-hint">Every counted item matches the system. Nothing will change.</p>}
      <label>Note (optional)<input value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder="e.g. Weekly shelf count" /></label>
      <p className="finance-note">Shortfalls are recorded as stock loss at average cost. Extra stock is added at average cost.</p>
      <ErrorMessage error={state.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={() => setConfirming(false)}>Back</button><button type="button" className="button gold" disabled={state.busy} onClick={changes.length ? save : () => onSaved(0)}>{state.busy ? 'Saving…' : 'Save count'}<ArrowRight size={15} /></button></div>
    </div>}
  </Dialog>;
}

function CostForm({ item, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [unitCost, setUnitCost] = useState(item.unitCostPaise ? String(item.unitCostPaise / 100) : '');
  const [state, setState] = useState({ busy: false, error: '' });
  async function submit(event) {
    event.preventDefault(); setState({ busy: true, error: '' });
    try { await api(`${endpoint}/items/${item.id}/cost`, { method: 'POST', body: { id, unitCost: Number(unitCost) } }); onSaved(); }
    catch (error) { setState({ busy: false, error: error.message }); }
  }
  const value = Math.round(Number(unitCost || 0) * 100 * item.quantity / (item.type === 'raw' ? 1000 : 1));
  return <Dialog title="Set cost" className="inventory-sheet" onClose={() => !state.busy && onClose()}>
    <form className="finance-form inventory-form" onSubmit={submit}>
      <p className="inventory-hint">{item.name}: {formatQuantity(item.type, item.quantity)} on hand. Enter what one {costUnit(item.type)} cost you.</p>
      <label>Cost per {costUnit(item.type)} (₹)<input inputMode="decimal" autoFocus required value={unitCost} onChange={event => setUnitCost(event.target.value.replace(/[^\d.]/g, ''))} placeholder="0.00" /></label>
      <p className="inventory-preview">Stock value becomes <strong>{cash(value)}</strong></p>
      <ErrorMessage error={state.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy || unitCost === ''}>{state.busy ? 'Saving…' : 'Save cost'}<ArrowRight size={15} /></button></div>
    </form>
  </Dialog>;
}

function ItemDetail({ id, revision, onAdjust, onStockIn, onEdit, onCost, onClose }) {
  const [page, setPage] = useState(1);
  const report = useInventory(`/items/${encodeURIComponent(id)}?page=${page}`, revision);
  const item = report.data?.item;
  return <Dialog title={item?.name || 'Stock item'} className="inventory-sheet" onClose={onClose}>
    {report.error && <ErrorMessage error={report.error} />}
    {!item ? <div className="finance-loading">Loading…</div> : <div className="inventory-detail">
      <div className="inventory-detail-head">
        <span className="inventory-card-type">{typeLabel[item.type]}{!item.active && ' · Archived'}</span>
        <strong className="inventory-detail-qty">{formatQuantity(item.type, item.quantity)}</strong>
        <div className="inventory-detail-facts">
          <span><small>Average cost</small>{item.needsCost ? 'Not set' : `${cash(item.unitCostPaise)} / ${costUnit(item.type)}`}</span>
          <span><small>Stock value</small>{cash(item.valuePaise)}</span>
          <span><small>Reorder level</small>{item.reorderLevel ? formatQuantity(item.type, item.reorderLevel) : 'Not set'}</span>
        </div>
        {item.out ? <p className="inventory-banner"><TriangleAlert size={16} />Out of stock.</p> : item.low && <p className="inventory-banner"><TriangleAlert size={16} />Running low. Time to reorder or make more.</p>}
      </div>
      <div className="inventory-detail-actions">
        <button className="button gold" onClick={() => onStockIn(item)}><Truck size={15} />Stock in</button>
        <button className="button outline" onClick={() => onAdjust(item)}><SlidersHorizontal size={15} />Add / remove</button>
        <button className="button outline" onClick={() => onCost(item)}><IndianRupee size={15} />Set cost</button>
        <button className="button outline" onClick={() => onEdit(item)}><Pencil size={15} />Edit</button>
      </div>
      <h3 className="inventory-history-title">History</h3>
      {report.data.movements.length ? <ol className="inventory-history">{report.data.movements.map(movement => <li key={movement.id}>
        <span className={`inventory-delta ${movement.qtyDelta < 0 ? 'negative' : movement.qtyDelta > 0 ? 'positive' : ''}`}>{movement.kind === 'revalue' ? '₹' : signed(item.type, movement.qtyDelta)}</span>
        <span className="inventory-history-copy"><strong>{kindLabel[movement.kind]}{movement.reason && movement.kind === 'adjustment' ? ` · ${reasonLabel[movement.reason]}` : ''}</strong>
          <small>{dayLabel(movement.date)}{movement.createdBy ? ` · ${movement.createdBy}` : ''}{movement.note ? ` · ${movement.note}` : ''}</small></span>
        <span className="inventory-history-after">{movement.balanceAfter !== null && formatQuantity(item.type, movement.balanceAfter)}<small>{movement.valueDeltaPaise ? `${movement.valueDeltaPaise > 0 ? '+' : '−'}${cash(Math.abs(movement.valueDeltaPaise))}` : ''}</small></span>
      </li>)}</ol> : <p className="inventory-hint">No stock changes yet.</p>}
      {report.data.pages > 1 && <Pager data={report.data} onChange={setPage} />}
    </div>}
  </Dialog>;
}

// ---- Stock in: items received from a supplier ----
const perUnit = type => type === 'raw' ? 1000 : 1;
export const lineValuePaise = (item, line) => item && line.quantity && Number(line.rate) > 0 ? Math.round(Math.round(Number(line.rate) * 100) * line.quantity / perUnit(item.type)) : 0;
export const blankStockLine = itemId => ({ key: crypto.randomUUID(), itemId: itemId || '', quantity: null, rate: '' });
/** Loads active stock items once, for item pickers in Stock in and on purchase bills. */
export function useStockItems() {
  const report = useInventory('/items?view=active', 0);
  return { items: report.data?.items || [], options: report.data?.options || {}, loading: report.loading, error: report.error };
}
/** Editable list of items received: item, quantity (kg / pcs / packs) and rate. Used by Stock in and Bills & receipts. */
export function StockLines({ lines, setLines, items }) {
  const update = (key, patch) => setLines(current => current.map(line => line.key === key ? { ...line, ...patch } : line));
  const total = lines.reduce((sum, line) => sum + lineValuePaise(items.find(item => item.id === line.itemId), line), 0);
  return <div className="stock-lines">
    {lines.map((line, index) => { const item = items.find(entry => entry.id === line.itemId); return <div className="stock-line" key={line.key}>
      <div className="stock-line-head"><span>Item {index + 1}</span>{lines.length > 1 && <button type="button" className="text-link" onClick={() => setLines(current => current.filter(entry => entry.key !== line.key))}>Remove</button>}</div>
      <label>Item received<select aria-label={`Item ${index + 1}`} value={line.itemId} required onChange={event => update(line.key, { itemId: event.target.value, quantity: null })}><option value="">Choose an item…</option>{['raw', 'packaging', 'finished'].map(type => <optgroup key={type} label={typeLabel[type]}>{items.filter(entry => entry.type === type).map(entry => <option key={entry.id} value={entry.id} disabled={lines.some(other => other.key !== line.key && other.itemId === entry.id)}>{entry.name}</option>)}</optgroup>)}</select></label>
      {item && <>
        <QuantityField key={`${line.key}-${item.id}`} type={item.type} label={`Quantity of ${item.name}`} value={line.quantity} onChange={quantity => update(line.key, { quantity })} />
        <div className="form-row"><label>Rate per {costUnit(item.type)} (₹)<input aria-label={`Rate for ${item.name}`} inputMode="decimal" required value={line.rate} placeholder={item.unitCostPaise ? `Last ${cash(item.unitCostPaise)}` : '0.00'} onChange={event => update(line.key, { rate: event.target.value.replace(/[^\d.]/g, '') })} /></label>
          <p className="stock-line-total"><span>Amount</span><strong>{cash(lineValuePaise(item, line))}</strong></p></div>
      </>}
    </div>; })}
    <div className="stock-lines-foot"><button type="button" className="button outline" onClick={() => setLines(current => [...current, blankStockLine()])}><Plus size={15} />Add another item</button><p>Items total <strong>{cash(total)}</strong></p></div>
  </div>;
}
export const stockLinesPayload = lines => lines.filter(line => line.itemId).map(line => ({ itemId: line.itemId, quantity: line.quantity, rate: Number(line.rate) }));
export const stockLinesTotal = (lines, items) => lines.reduce((sum, line) => sum + lineValuePaise(items.find(item => item.id === line.itemId), line), 0);
export function stockLinesProblem(lines) {
  const used = lines.filter(line => line.itemId);
  if (!used.length) return 'Choose at least one item.';
  if (used.some(line => !line.quantity || line.quantity <= 0)) return 'Enter a quantity for each item.';
  if (used.some(line => !(Number(line.rate) > 0))) return 'Enter a rate for each item.';
  return '';
}

const lastSupplierKey = 'masaloo.inventory.lastSupplier';
function StockInForm({ item: preset, onClose, onSaved }) {
  const stock = useStockItems();
  const [id] = useState(() => crypto.randomUUID());
  const [lines, setLines] = useState(() => [blankStockLine(preset?.id)]);
  const [supplier, setSupplier] = useState(() => { try { return localStorage.getItem(lastSupplierKey) || ''; } catch { return ''; } });
  const [form, setForm] = useState({ billNumber: '', date: indiaToday(), dueDate: indiaToday(), otherCharges: '', payment: 'full', amountPaid: '', paymentMethod: 'cash', notes: '' });
  const [photo, setPhoto] = useState(null), [state, setState] = useState({ busy: false, error: '' });
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const itemsPaise = stockLinesTotal(lines, stock.items), otherPaise = Math.round((Number(form.otherCharges) || 0) * 100), totalPaise = itemsPaise + otherPaise;
  const paidPaise = form.payment === 'full' ? totalPaise : form.payment === 'credit' ? 0 : Math.round((Number(form.amountPaid) || 0) * 100);
  const suppliers = stock.options.suppliers || [];
  async function submit(event) {
    event.preventDefault();
    const problem = !supplier.trim() ? 'Enter the supplier name.' : stockLinesProblem(lines) || (paidPaise > totalPaise ? 'Amount paid cannot be more than the total.' : '');
    if (problem) return setState({ busy: false, error: problem });
    setState({ busy: true, error: '' });
    const contact = suppliers.find(entry => entry.name.toLowerCase() === supplier.trim().toLowerCase());
    const details = { id, kind: 'bill', title: 'Stock purchase', payeeName: supplier.trim(), ...(contact ? { contactId: contact.id } : {}), billNumber: form.billNumber,
      date: form.date, dueDate: paidPaise >= totalPaise ? form.date : form.dueDate < form.date ? form.date : form.dueDate, total: totalPaise / 100, amountPaid: paidPaise / 100, paymentMethod: form.paymentMethod,
      notes: form.notes, reviewed: true, stockLines: stockLinesPayload(lines) };
    try {
      let body = details;
      if (photo) { body = new FormData(); body.append('details', JSON.stringify(details)); body.append('image', photo); }
      await api('/admin/operations/records', { method: 'POST', body });
      try { localStorage.setItem(lastSupplierKey, supplier.trim()); } catch { /* storage unavailable */ }
      onSaved();
    } catch (error) { setState({ busy: false, error: error.message }); }
  }
  return <Dialog title="Stock in" className="inventory-sheet" onClose={() => !state.busy && onClose()}>
    {stock.loading && !stock.items.length ? <div className="finance-loading">Loading items…</div> : <form className="finance-form inventory-form" onSubmit={submit}>
      <p className="inventory-hint">Record what arrived from a supplier. Stock goes up straight away, at the price you paid.</p>
      <label>Supplier<input list="stock-in-suppliers" value={supplier} maxLength={150} required autoComplete="off" onChange={event => setSupplier(event.target.value)} placeholder="Supplier or shop name" /></label>
      <datalist id="stock-in-suppliers">{suppliers.map(entry => <option key={entry.id} value={entry.name} />)}</datalist>
      <StockLines lines={lines} setLines={setLines} items={stock.items} />
      <div className="form-row"><label>Transport / other charges (₹)<input inputMode="decimal" value={form.otherCharges} placeholder="0.00" onChange={event => set('otherCharges', event.target.value.replace(/[^\d.]/g, ''))} /></label><label>Bill date<input type="date" value={form.date} max={indiaToday()} required onChange={event => set('date', event.target.value)} /></label></div>
      <div className="inventory-preview stock-in-total"><span>Bill total</span><strong>{cash(totalPaise)}</strong></div>
      <div className="inventory-segment" role="radiogroup" aria-label="Payment">{[['full', 'Paid in full'], ['partial', 'Part paid'], ['credit', 'On credit']].map(([key, label]) => <button type="button" role="radio" aria-checked={form.payment === key} key={key} className={form.payment === key ? 'active' : ''} onClick={() => set('payment', key)}>{label}</button>)}</div>
      {form.payment === 'partial' && <label>Amount paid now (₹)<input inputMode="decimal" required value={form.amountPaid} onChange={event => set('amountPaid', event.target.value.replace(/[^\d.]/g, ''))} /></label>}
      <div className="form-row">
        {form.payment !== 'credit' && <label>Paid by<select aria-label="Paid by" value={form.paymentMethod} onChange={event => set('paymentMethod', event.target.value)}>{['cash', 'upi', 'bank', 'card', 'other'].map(method => <option key={method} value={method}>{method.toUpperCase()}</option>)}</select></label>}
        {form.payment !== 'full' && <label>Pay the rest by<input type="date" value={form.dueDate} min={form.date} required onChange={event => set('dueDate', event.target.value)} /></label>}
      </div>
      <div className="form-row"><label>Bill number (optional)<input value={form.billNumber} maxLength={100} onChange={event => set('billNumber', event.target.value)} /></label>
        <label className="stock-in-photo">Bill photo (optional)<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => { const file = event.target.files?.[0]; if (file && file.size > 5 * 1024 * 1024) { setState({ busy: false, error: 'Choose a photo smaller than 5 MB.' }); event.target.value = ''; return; } setPhoto(file || null); }} /></label></div>
      {paidPaise < totalPaise && totalPaise > 0 && <p className="inventory-banner"><Wallet size={16} /><span>{cash(totalPaise - paidPaise)} will be added to what you owe {supplier.trim() || 'this supplier'}. Pay it later from <strong>Supplier dues</strong>.</span></p>}
      <p className="finance-note">Saved as a purchase bill under Bills & receipts.</p>
      <ErrorMessage error={state.error || stock.error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save stock in'}<ArrowRight size={15} /></button></div>
    </form>}
  </Dialog>;
}
