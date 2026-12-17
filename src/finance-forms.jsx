import { useState } from 'react';
import { ArrowLeft, ArrowRight, Plus, Pencil, Printer, Trash2, IndianRupee, XCircle } from 'lucide-react';
import { Dialog } from './components';
import { api, date } from './api';
import { useStore } from './store';
import { cash, ConfirmDelete, dayLabel, FinanceState, PaymentStatus, useFinance } from './finance-ui';
import { indiaToday, toPaise, paymentMethods, channelName } from '../shared/sales';

const blankLine = () => ({ productId: '', quantity: 1, unitPrice: '' });
const newProductOption = '__add_product__';
function MethodSelect({ value, onChange }) {
  return <label>Payment method<select aria-label="Payment method" value={value} onChange={e => onChange(e.target.value)}>{paymentMethods.map(method => <option key={method} value={method}>{method === 'upi' ? 'UPI' : method.charAt(0).toUpperCase() + method.slice(1)}</option>)}</select></label>;
}

function saleFormState(sale) {
  if (!sale) return { date: indiaToday(), channel: 'shop', customerId: '', customerName: '', newCustomerName: '', newCustomerPhone: '', paymentType: 'full', amountPaid: '0', paymentMethod: 'cash', dueDate: '', externalReference: '', notes: '' };
  const initial = sale.payments.filter(p => p.kind === 'initial'), initialPaise = initial.reduce((sum, p) => sum + p.amountPaise, 0);
  const repaidPaise = sale.paidPaise - initialPaise;
  return {
    date: sale.date, channel: sale.channel, customerId: sale.customerId || '', customerName: !sale.customerId && sale.customerName !== 'Walk-in customer' ? sale.customerName || '' : '',
    newCustomerName: '', newCustomerPhone: '', paymentType: initialPaise + repaidPaise >= sale.totalPaise ? 'full' : initialPaise === 0 ? 'credit' : 'partial',
    amountPaid: (initialPaise / 100).toFixed(2), paymentMethod: initial[0]?.method || 'cash', dueDate: sale.dueDate || '', externalReference: sale.externalReference || '', notes: sale.notes || '',
  };
}

export function SaleForm({ sale, customerId: presetCustomer, onClose, onSaved }) {
  const options = useFinance('/options');
  const [id] = useState(() => sale?.id || crypto.randomUUID());
  const [customerRequestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState(() => ({ ...saleFormState(sale), ...(!sale && presetCustomer ? { customerId: presetCustomer } : {}) }));
  const [items, setItems] = useState(() => sale ? sale.items.map(item => ({ productId: item.productId, quantity: item.quantity, unitPrice: (item.unitPricePaise / 100).toFixed(2) })) : [blankLine()]);
  const [state, setState] = useState({ busy: false, error: '' });
  const set = (key, value) => setForm(f => ({ ...f, [key]: value }));
  // Repayments recorded after the sale stay in its history when the sale is edited.
  const repaid = sale ? sale.payments.filter(p => p.kind === 'repayment').reduce((sum, p) => sum + p.amountPaise, 0) : 0;
  const lineTotal = line => Number.isFinite(Number(line.unitPrice)) ? toPaise(line.unitPrice) * (Number(line.quantity) || 0) : 0;
  const total = items.reduce((sum, line) => sum + lineTotal(line), 0);
  const paid = form.paymentType === 'full' ? Math.max(0, total - repaid) : form.paymentType === 'credit' ? 0 : toPaise(form.amountPaid);
  const due = Math.max(0, total - repaid - (Number.isFinite(paid) ? paid : 0));
  const savedOnly = sale && options.data ? sale.items.filter(item => !options.data.products.some(p => p.id === item.productId)) : [];
  const updateLine = (index, key, value) => setItems(lines => lines.map((line, i) => {
    if (i !== index) return line;
    if (key === 'productId') {
      if (value === newProductOption) return { ...line, productId: value, productName: '', packSize: '', category: 'Everyday essentials', unitPrice: '' };
      const product = options.data.products.find(p => p.id === value);
      return { ...line, productId: value, productName: '', packSize: '', category: '', unitPrice: String(product?.price || '') };
    }
    return { ...line, [key]: value };
  }));
  async function submit(e) {
    e.preventDefault(); setState({ busy: true, error: '' });
    try {
      if (paid + repaid > total) throw new Error(repaid ? 'Amount received plus repayments already recorded cannot exceed the sale total.' : 'Payment cannot exceed the sale total.');
      if (due && !form.customerId) throw new Error('Select or add a saved customer for udhari.');
      const customProducts = items.filter(line => line.productId === newProductOption).map(line => `${line.productName.trim().toLowerCase()}|${line.packSize.trim().toLowerCase()}`);
      if (new Set(customProducts).size !== customProducts.length) throw new Error('Each product should appear once. Increase its quantity instead.');
      const saleItems = [];
      for (const [index, line] of items.entries()) {
        let productId = line.productId;
        if (productId === newProductOption) {
          const result = await api('/admin/products', { method: 'POST', body: {
            name: line.productName, subtitle: '', description: 'Added from the sales register. Update the image, stock, and details before publishing.',
            category: line.category, price: Number(line.unitPrice), weight: line.packSize, stock: 0,
            image: options.data.products[0]?.image || '/images/haldi.webp', badge: '', featured: false, active: false,
          } });
          productId = result.product.id;
          const savedLine = { ...line, productId, productName: '', packSize: '', category: '' };
          setItems(current => current.map((item, i) => i === index ? savedLine : item));
        }
        saleItems.push({ productId, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice) });
      }
      let customerId = form.customerId;
      if (customerId === 'new') {
        const result = await api('/admin/finance/customers', { method: 'POST', body: { id: customerRequestId, name: form.newCustomerName, phone: form.newCustomerPhone } });
        customerId = result.customer.id;
      }
      const body = { date: form.date, channel: form.channel, customerId: customerId || undefined, customerName: form.customerName, externalReference: form.externalReference, notes: form.notes, items: saleItems, amountPaid: paid / 100, paymentMethod: form.paymentMethod, dueDate: due && form.dueDate ? form.dueDate : undefined };
      await api(`/admin/finance/sales${sale ? `/${sale.id}` : ''}`, { method: sale ? 'PUT' : 'POST', body: sale ? body : { id, ...body } });
      onSaved();
    } catch (e) { setState({ busy: false, error: e.message }); }
  }
  return <Dialog title={sale ? `Edit sale ${sale.reference}` : 'Record a sale'} onClose={() => !state.busy && onClose()} className="finance-sale-dialog"><FinanceState {...options}>{options.data && <form onSubmit={submit} className="finance-form"><p className="muted finance-intro">{sale ? 'Changes here update daily sales, the customer’s udhari ledger and monthly reports together.' : 'Record online orders and counter sales here. Online checkout will connect in a later phase.'}</p><div className="form-row"><label>Sale date<input type="date" max={indiaToday()} required value={form.date} onChange={e => set('date', e.target.value)} /></label><label>Sales channel<select aria-label="Sales channel" value={form.channel} onChange={e => set('channel', e.target.value)}><option value="shop">Offline / shop</option><option value="online">Online</option></select></label></div><label>Customer<select aria-label="Customer" value={form.customerId} onChange={e => set('customerId', e.target.value)}><option value="">Walk-in / no saved customer</option>{options.data.customers.map(c => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>)}<option value="new">+ Add a new customer</option></select></label>{form.customerId === 'new' ? <div className="form-row finance-inline-customer"><label>Customer name<input required maxLength={100} value={form.newCustomerName} onChange={e => set('newCustomerName', e.target.value)} /></label><label>Customer phone<input type="tel" maxLength={25} value={form.newCustomerPhone} onChange={e => set('newCustomerPhone', e.target.value)} /></label></div> : !form.customerId && <label>Buyer name (optional)<input maxLength={100} value={form.customerName} onChange={e => set('customerName', e.target.value)} placeholder="Walk-in customer" /></label>}
    <div className="finance-line-heading"><h3>Products sold</h3><span>Price per pack</span></div><div className="finance-sale-lines">{items.map((line, index) => <div className={`finance-sale-line${line.productId === newProductOption ? ' finance-sale-line-custom' : ''}`} key={index}>
      <label className="finance-product-select">Product {index + 1}<select required aria-label={`Product ${index + 1}`} value={line.productId} onChange={e => updateLine(index, 'productId', e.target.value)}><option value="">Select a spice</option>{options.data.products.map(p => <option value={p.id} key={p.id} disabled={items.some((l, i) => i !== index && l.productId === p.id)}>{p.name} · {p.weight}{!p.active ? ' (hidden)' : ''}</option>)}{savedOnly.map(item => <option value={item.productId} key={item.productId} disabled={items.some((l, i) => i !== index && l.productId === item.productId)}>{item.name} · {item.weight} (saved on this sale)</option>)}<option value={newProductOption}>+ Add a product not listed</option></select></label>
      {line.productId === newProductOption && <>
        <label className="finance-custom-name">New product name<input aria-label={`New product name ${index + 1}`} required maxLength={100} value={line.productName} onChange={e => updateLine(index, 'productName', e.target.value)} /></label>
        <label className="finance-custom-pack">Pack size<input aria-label={`Pack size ${index + 1}`} list={`finance-pack-sizes-${id}-${index}`} required maxLength={30} placeholder="e.g. 100 gm or 1 kg" value={line.packSize} onChange={e => updateLine(index, 'packSize', e.target.value)} /><datalist id={`finance-pack-sizes-${id}-${index}`}><option value="100 g" /><option value="250 g" /><option value="500 g" /><option value="1 kg" /><option value="2 kg" /></datalist></label>
        <label className="finance-custom-category">Category<select aria-label={`Product category ${index + 1}`} required value={line.category} onChange={e => updateLine(index, 'category', e.target.value)}><option value="Everyday essentials">Everyday essentials</option><option value="Signature blends">Signature blends</option><option value="Whole spices">Whole spices</option></select></label>
        <p className="finance-new-product-note">New products are saved hidden with zero stock. Update the image and stock in Products before publishing.</p>
      </>}
      <label className={`finance-product-quantity${line.productId === newProductOption ? ' finance-custom-quantity' : ''}`}>Quantity (packs)<input type="number" aria-label={`Quantity ${index + 1}`} required min={1} max={10000} step={1} value={line.quantity} onChange={e => updateLine(index, 'quantity', e.target.value)} /></label>
      <label className="finance-product-price">Unit price (₹)<input type="number" aria-label={`Unit price ${index + 1}`} required min={line.productId === newProductOption ? '1' : '0.01'} max="1000000000" step="0.01" value={line.unitPrice} onChange={e => updateLine(index, 'unitPrice', e.target.value)} /></label>
      <div className="finance-line-total"><span>{cash(lineTotal(line))}</span><button type="button" className="icon-button danger" disabled={items.length === 1} onClick={() => setItems(lines => lines.filter((_, i) => i !== index))} aria-label={`Remove product ${index + 1}`}><Trash2 size={15} /></button></div>
    </div>)}</div><button className="text-link" type="button" onClick={() => setItems(lines => [...lines, blankLine()])} disabled={items.length >= 50}><Plus size={13} />Add another product</button>
    <div className="finance-bill-total"><span>Sale total</span><strong>{cash(total)}</strong></div>{repaid > 0 && <p className="finance-note">{cash(repaid)} in repayments is already recorded on this sale and stays in its payment history. The payment below is the amount received at the time of sale.</p>}<div className="form-row"><label>{sale ? 'Payment at time of sale' : 'Payment status'}<select aria-label="Payment status" value={form.paymentType} onChange={e => set('paymentType', e.target.value)}><option value="full">Paid in full</option><option value="partial">Part paid / some udhari</option><option value="credit">Full udhari / pay later</option></select></label>{form.paymentType !== 'credit' && <MethodSelect value={form.paymentMethod} onChange={value => set('paymentMethod', value)} />}</div>{form.paymentType === 'partial' && <label>Amount received (₹)<input type="number" required min="0.01" max={Math.max(0, total - repaid) / 100} step="0.01" value={form.amountPaid} onChange={e => set('amountPaid', e.target.value)} /></label>}{due > 0 && <><div className="finance-due-preview"><span>Added to customer’s udhari</span><strong>{cash(due)}</strong></div><label>Due date (optional)<input type="date" min={form.date} value={form.dueDate} onChange={e => set('dueDate', e.target.value)} /></label></>}
    <label>Order / receipt reference (optional)<input maxLength={100} value={form.externalReference} onChange={e => set('externalReference', e.target.value)} placeholder={form.channel === 'online' ? 'Your online order ID' : 'Your shop receipt number'} /></label><label>Notes (optional)<textarea rows={2} maxLength={2000} value={form.notes} onChange={e => set('notes', e.target.value)} /></label><p className="finance-note">This register tracks sales and payments. Available stock is managed in Products.</p>{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button type="button" className="button outline" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy}>{state.busy ? 'Saving…' : sale ? 'Save changes' : 'Save sale'}<ArrowRight size={15} /></button></div></form>}</FinanceState></Dialog>;
}

export function CustomerForm({ customer, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [state, setState] = useState({ busy: false, error: '' });
  async function submit(e) {
    e.preventDefault(); const body = { id, ...Object.fromEntries(new FormData(e.currentTarget)) };
    setState({ busy: true, error: '' });
    try { const result = await api(`/admin/finance/customers${customer ? `/${customer.id}` : ''}`, { method: customer ? 'PUT' : 'POST', body }); onSaved(result.customer); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  return <Dialog title={customer ? 'Edit customer' : 'Add a customer'} onClose={() => !state.busy && onClose()}><form className="finance-form" onSubmit={submit}><label>Customer name<input name="name" maxLength={100} required defaultValue={customer?.name || ''} autoComplete="name" /></label><div className="form-row"><label>Phone number<input name="phone" type="tel" maxLength={25} defaultValue={customer?.phone || ''} autoComplete="tel" /></label><label>Email (optional)<input name="email" type="email" maxLength={254} defaultValue={customer?.email || ''} autoComplete="email" /></label></div><label>Address (optional)<textarea name="address" rows={2} maxLength={400} defaultValue={customer?.address || ''} /></label><label>Notes (optional)<textarea name="notes" rows={2} maxLength={1500} defaultValue={customer?.notes || ''} /></label>{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button className="button outline" type="button" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy}>{state.busy ? 'Saving…' : 'Save customer'}<ArrowRight size={15} /></button></div></form></Dialog>;
}

export function OpeningForm({ customer, record, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  const [state, setState] = useState({ busy: false, error: '' });
  const [date, setDate] = useState(record?.date || indiaToday());
  async function submit(e) {
    e.preventDefault(); const data = Object.fromEntries(new FormData(e.currentTarget));
    setState({ busy: true, error: '' });
    try {
      if (record) await api(`/admin/finance/sales/${record.id}`, { method: 'PUT', body: { ...data, dueDate: data.dueDate || undefined } });
      else await api(`/admin/finance/customers/${customer.id}/opening-balance`, { method: 'POST', body: { ...data, id, dueDate: data.dueDate || undefined } });
      onSaved();
    } catch (e) { setState({ busy: false, error: e.message }); }
  }
  const name = customer?.name || record?.customerName;
  return <Dialog title={record ? 'Edit previous udhari' : 'Add previous udhari'} onClose={() => !state.busy && onClose()}><form className="finance-form" onSubmit={submit}><p className="muted finance-intro">{record ? `Correct this old balance for ${name}. ${record.paidPaise ? `${cash(record.paidPaise)} has already been collected on it, so the amount cannot go below that.` : ''}` : `Bring an old unpaid balance for ${name} into the ledger. This will not be counted as a new sale.`}</p><label>Outstanding amount (₹)<input name="amount" type="number" min={record?.paidPaise ? (record.paidPaise / 100).toFixed(2) : '0.01'} max="1000000000" step="0.01" defaultValue={record ? (record.totalPaise / 100).toFixed(2) : undefined} required /></label><div className="form-row"><label>Balance date<input name="date" type="date" max={indiaToday()} value={date} onChange={e => setDate(e.target.value)} required /></label><label>Due date (optional)<input name="dueDate" type="date" min={date} defaultValue={record?.dueDate || ''} /></label></div><label>Notes (optional)<textarea name="notes" rows={3} maxLength={1500} defaultValue={record?.notes || ''} placeholder="Previous bill or notebook reference" /></label>{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button className="button outline" type="button" disabled={state.busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.busy}>{state.busy ? 'Saving…' : record ? 'Save changes' : 'Add balance'}<ArrowRight size={15} /></button></div></form></Dialog>;
}
// One entry point for editing either kind of ledger record.
export function RecordEditor({ sale, onClose, onSaved }) {
  return sale.kind === 'opening_balance' ? <OpeningForm record={sale} onClose={onClose} onSaved={onSaved} /> : <SaleForm sale={sale} onClose={onClose} onSaved={onSaved} />;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Opens a plain printable receipt; the browser's print dialog can also save it as PDF.
function printReceipt(sale) {
  const w = window.open('', '_blank', 'width=420,height=640');
  if (!w) return false;
  const row = (label, value, strong) => `<tr><td>${escapeHtml(label)}</td><td class="r">${strong ? '<b>' : ''}${escapeHtml(value)}${strong ? '</b>' : ''}</td></tr>`;
  const items = sale.items.map(i => `<tr><td>${escapeHtml(i.name)} <small>${escapeHtml(i.weight || '')}</small><br><small>${i.quantity} × ${escapeHtml(cash(i.unitPricePaise))}</small></td><td class="r">${escapeHtml(cash(i.totalPaise))}</td></tr>`).join('');
  const payments = sale.payments.map(p => row(`${p.kind === 'initial' ? 'Paid' : 'Repayment'} · ${dayLabel(p.date)} · ${p.method.toUpperCase()}`, cash(p.amountPaise))).join('');
  w.document.write(`<!doctype html><html><head><title>Receipt ${escapeHtml(sale.reference)}</title><style>body{font:13px/1.5 Arial,sans-serif;color:#111;margin:24px;max-width:360px}h1{font-size:20px;margin:0}p{margin:2px 0;color:#444}table{width:100%;border-collapse:collapse;margin-top:12px}td{padding:5px 0;border-bottom:1px dashed #ccc;vertical-align:top}.r{text-align:right;white-space:nowrap}small{color:#666}.total td{border-top:2px solid #111;font-size:15px}footer{margin-top:18px;text-align:center;color:#666;font-size:11px}</style></head><body>
    <h1>Masaloo</h1><p>Pure spices. Rich taste.</p><hr>
    <p><b>${sale.kind === 'opening_balance' ? 'Previous balance' : 'Receipt'}:</b> ${escapeHtml(sale.reference)}</p><p><b>Date:</b> ${escapeHtml(dayLabel(sale.date))}</p>
    <p><b>Customer:</b> ${escapeHtml(sale.customerName)}${sale.customerPhone ? ` · ${escapeHtml(sale.customerPhone)}` : ''}</p>${sale.externalReference ? `<p><b>Order ref:</b> ${escapeHtml(sale.externalReference)}</p>` : ''}
    <table>${items}<tr class="total"><td><b>Total</b></td><td class="r"><b>${escapeHtml(cash(sale.totalPaise))}</b></td></tr>${payments}${row('Balance due', cash(sale.status === 'cancelled' ? 0 : sale.outstandingPaise), true)}</table>
    ${sale.dueDate && sale.outstandingPaise > 0 ? `<p style="margin-top:10px"><b>Please pay by:</b> ${escapeHtml(dayLabel(sale.dueDate))}</p>` : ''}${sale.status === 'cancelled' ? '<p><b>CANCELLED</b></p>' : ''}
    <footer>Thank you for shopping with us!</footer></body></html>`);
  w.document.close(); w.focus(); w.print();
  return true;
}

export function SaleDetails({ id, onClose, onChanged }) {
  const report = useFinance(`/sales/${id}`);
  const { user, notify } = useStore();
  const [mode, setMode] = useState('details');
  const [paymentId, setPaymentId] = useState(() => crypto.randomUUID());
  const [state, setState] = useState({ busy: false, error: '' });
  const [removePayment, setRemovePayment] = useState(null);
  const sale = report.data?.sale;
  async function submit(e) {
    e.preventDefault(); const form = Object.fromEntries(new FormData(e.currentTarget));
    setState({ busy: true, error: '' });
    try {
      await api(`/admin/finance/sales/${id}/${mode === 'payment' ? 'payments' : 'cancel'}`, { method: 'POST', body: mode === 'payment' ? { ...form, id: paymentId } : form });
      notify(mode === 'payment' ? 'Payment recorded in the ledger.' : 'Unpaid record cancelled.');
      setMode('details'); setState({ busy: false, error: '' }); setPaymentId(crypto.randomUUID()); report.refresh(); onChanged();
    } catch (e) { setState({ busy: false, error: e.message }); }
  }
  const saved = message => { report.refresh(); onChanged(); notify(message); };
  if (sale && mode === 'edit') return <RecordEditor sale={sale} onClose={() => setMode('details')} onSaved={() => { setMode('details'); saved('Record updated. Daily sales, udhari and monthly reports now show the change.'); }} />;
  if (sale && mode === 'delete') return <ConfirmDelete message={`${sale.reference} for ${sale.customerName} (${cash(sale.totalPaise)}) will be removed from daily sales, the udhari ledger and monthly reports, together with its payment history.`} label="Delete record" onClose={() => setMode('details')} onConfirm={async () => { await api(`/admin/finance/sales/${id}`, { method: 'DELETE' }); notify('Record deleted.'); onChanged(); onClose(); }} />;
  if (sale && removePayment) return <ConfirmDelete title="Remove this repayment?" message={`${cash(removePayment.amountPaise)} received on ${dayLabel(removePayment.date)} will be removed. The remaining udhari on this record goes up by the same amount.`} label="Remove repayment" onClose={() => setRemovePayment(null)} onConfirm={async () => { await api(`/admin/finance/sales/${id}/payments/${removePayment.id}`, { method: 'DELETE' }); setRemovePayment(null); saved('Repayment removed.'); }} />;
  const title = mode === 'payment' ? 'Record a repayment' : mode === 'cancel' ? 'Cancel unpaid record' : 'Sale & payment history';
  return <Dialog title={title} className="finance-details-dialog" onClose={() => !state.busy && onClose()}><FinanceState {...report}>{sale && <>{mode === 'details' ? <><div className="finance-detail-meta"><div><p className="eyebrow">{sale.kind === 'opening_balance' ? 'OPENING BALANCE' : channelName(sale.channel)}</p><h3>{sale.customerName}</h3><p>{sale.customerPhone}</p><small>{sale.reference}</small></div><PaymentStatus sale={sale} /></div><div className="finance-detail-dates"><span>{dayLabel(sale.date)}</span>{sale.dueDate && <span>Due {dayLabel(sale.dueDate)}</span>}</div>{sale.items.length > 0 && <div className="table-wrap"><table><thead><tr><th>Product</th><th>Packs</th><th>Price</th><th>Total</th></tr></thead><tbody>{sale.items.map(item => <tr key={item.productId}><td>{item.name}<small className="finance-cell-sub">{item.weight}</small></td><td>{item.quantity}</td><td>{cash(item.unitPricePaise)}</td><td>{cash(item.totalPaise)}</td></tr>)}</tbody></table></div>}<div className="finance-detail-totals"><div><span>Total</span><strong>{cash(sale.totalPaise)}</strong></div><div><span>Collected</span><strong>{cash(sale.paidPaise)}</strong></div><div><span>Remaining udhari</span><strong>{cash(sale.status === 'cancelled' ? 0 : sale.outstandingPaise)}</strong></div></div>{sale.notes && <p className="finance-record-note">{sale.notes}</p>}{sale.externalReference && <p className="finance-note">Order / receipt: {sale.externalReference}</p>}<h3 className="finance-history-title">Payment history</h3>{sale.payments.length ? <div className="finance-payment-history">{sale.payments.map(payment => <div key={payment.id}><IndianRupee size={18} /><div><strong>{cash(payment.amountPaise)}</strong><span>{dayLabel(payment.date)} · {payment.method.toUpperCase()} · {payment.kind === 'initial' ? 'Paid at sale' : 'Repayment'}</span>{payment.note && <p>{payment.note}</p>}</div>{payment.kind === 'repayment' && sale.status === 'completed' && user.role === 'owner' && <button className="icon-button danger" aria-label={`Remove repayment of ${cash(payment.amountPaise)} on ${dayLabel(payment.date)}`} title="Remove repayment" onClick={() => setRemovePayment(payment)}><Trash2 size={14} /></button>}</div>)}</div> : <p className="finance-note">No payments have been recorded.</p>}{sale.status === 'cancelled' && <p className="notice">Cancelled: {sale.cancellationReason}</p>}{sale.editedAt && <p className="finance-note">Last edited {date(sale.editedAt)}</p>}<div className="dialog-buttons"><button className="button outline" onClick={() => { if (!printReceipt(sale)) notify('Allow pop-ups for this site to print the receipt.'); }}><Printer size={14} />Print receipt</button>{user.role === 'owner' && <button className="button outline danger" onClick={() => setMode('delete')}><Trash2 size={14} />Delete</button>}{sale.status === 'completed' && <button className="button outline" onClick={() => setMode('edit')}><Pencil size={14} />Edit</button>}{sale.status === 'completed' && sale.paidPaise === 0 && user.role === 'owner' && <button className="button outline danger" onClick={() => { setMode('cancel'); setState({ busy: false, error: '' }); }}><XCircle size={14} />Cancel record</button>}{sale.status === 'completed' && sale.outstandingPaise > 0 && <button className="button gold" onClick={() => setMode('payment')}>Record repayment<Plus size={15} /></button>}</div></> : <form className="finance-form" onSubmit={submit}><button type="button" className="text-link finance-back" disabled={state.busy} onClick={() => { setMode('details'); setState({ busy: false, error: '' }); }}><ArrowLeft size={13} />Back to history</button><div className="finance-due-preview"><span>{sale.customerName} · Remaining</span><strong>{cash(sale.outstandingPaise)}</strong></div>{mode === 'payment' ? <><label>Payment amount (₹)<input type="number" name="amount" min="0.01" max={sale.outstandingPaise / 100} step="0.01" defaultValue={(sale.outstandingPaise / 100).toFixed(2)} required /></label><div className="form-row"><label>Payment date<input name="date" type="date" min={sale.date} max={indiaToday()} defaultValue={indiaToday()} required /></label><label>Payment method<select name="method" aria-label="Payment method">{paymentMethods.map(method => <option value={method} key={method}>{method.toUpperCase()}</option>)}</select></label></div><label>Payment note (optional)<textarea name="note" rows={2} maxLength={500} /></label></> : <><p className="finance-note">This unpaid record will be excluded from sales totals and customer dues. It will stay in the ledger with your reason.</p><label>Cancellation reason<textarea name="reason" rows={3} minLength={3} maxLength={500} required /></label></>}{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button className="button outline" type="button" disabled={state.busy} onClick={() => setMode('details')}>Back</button><button className={`button ${mode === 'payment' ? 'gold' : 'delete-button'}`} disabled={state.busy}>{state.busy ? 'Saving…' : mode === 'payment' ? 'Save repayment' : 'Cancel unpaid record'}<ArrowRight size={15} /></button></div></form>}</>}</FinanceState></Dialog>;
}
