import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarClock, FileText, ImagePlus, Plus, RefreshCw, Wallet } from 'lucide-react';
import { api } from './api';
import { Dialog } from './components';
import { useStore } from './store';
import { indiaToday, paymentMethods, shopExpenseCategories, shopExpenseLabel } from '../shared/sales';
import { cash, ConfirmDelete, dayLabel, DateRangePicker, defaultRange, ExportButton, FinanceState, Pager, query, RowActions } from './finance-ui';
import './finance.css';
import './operations.css';
import './inventory.css';
import { blankStockLine, formatQuantity, StockLines, stockLinesPayload, stockLinesProblem, stockLinesTotal, useStockItems } from './inventory';

const endpoint = '/admin/operations';
const kindLabel = { bill: 'Purchase bill', salary: 'Employee salary', rent: 'Shop rent', expense: 'Shop expense' };
function useOperations(route, revision) {
  const [version, setVersion] = useState(0), [state, setState] = useState({ loading: true, data: null, error: '' });
  const refresh = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setState(value => ({ ...value, loading: true, error: '' }));
    api(endpoint + route, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ loading: false, data, error: '' });
    }).catch(error => { if (!controller.signal.aborted) setState({ loading: false, data: null, error: error.message }); });
    return () => controller.abort();
  }, [route, revision, version]);
  return { ...state, refresh };
}
function ErrorMessage({ error }) { return error ? <p className="form-error" role="alert">{error}</p> : null; }
function Method({ name = 'method', value, onChange }) {
  return <label>Payment method<select aria-label="Payment method" name={name} value={value} onChange={onChange}>{paymentMethods.map(method => <option key={method} value={method}>{method.toUpperCase()}</option>)}</select></label>;
}
function RecordStatus({ record }) {
  const text = record.status === 'cancelled' ? 'Cancelled' : record.paidPaise === record.totalPaise ? 'Paid' : record.overdue ? 'Overdue' : record.paidPaise ? 'Part paid' : 'Unpaid';
  return <span className={`finance-status ${text === 'Paid' ? 'paid' : text === 'Cancelled' ? 'cancelled' : 'due'}`}>{text}</span>;
}
export default function Operations({ mode, revision, link }) {
  if (mode === 'suppliers') return <Suppliers revision={revision} />;
  if (mode === 'shop') return <ShopExpenses revision={revision} link={link} />;
  return mode === 'contacts' ? <Contacts revision={revision} /> : <Records key={mode} mode={mode} revision={revision} />;
}

function Records({ mode, revision }) {
  const billMode = mode === 'bills', { notify, user } = useStore();
  const initialFilters = () => ({ kind: billMode ? 'bill' : 'running', ...defaultRange(), state: 'all', search: '', page: 1 });
  const [filters, setFilters] = useState(initialFilters);
  const report = useOperations('/records?' + query(filters), revision);
  const [form, setForm] = useState(null), [detail, setDetail] = useState(null), [editing, setEditing] = useState(null), [removing, setRemoving] = useState(null);
  const change = (key, value) => setFilters(current => ({ ...current, [key]: value, page: 1 }));
  const saved = () => { setForm(null); report.refresh(); notify('Record saved.'); };
  return <div className="operations-module">
    <div className="operations-intro"><p>{billMode ? 'Attach a bill, read Hindi or English text, then review and correct the details before saving.' : 'Record employee salaries and shop rent, track due dates, and keep a history of partial or full payments.'}</p>
      <div className="operations-actions">{billMode ? <button className="button gold" onClick={() => setForm('bill')}><ImagePlus size={17} />Upload bill</button> : <><button className="button gold" onClick={() => setForm('salary')}><Plus size={16} />Add salary</button><button className="button outline" onClick={() => setForm('rent')}><Plus size={16} />Add rent</button></>}</div>
    </div>
    <p className="finance-note">{billMode ? 'These are outgoing payments. A bill marked as stock also adds the items received to Inventory.' : 'These are outgoing payments. They do not change sales reports, customer udhari, or stock.'}</p>
    <div className="finance-filters operations-filters">
      {!billMode && <label>Record type<select aria-label="Record type" value={filters.kind} onChange={event => change('kind', event.target.value)}><option value="running">Salary + rent</option><option value="salary">Employee salary</option><option value="rent">Shop rent</option></select></label>}
      <DateRangePicker label={billMode ? 'Bill date' : 'Salary / rent month'} value={filters} onChange={range => setFilters(current => ({ ...current, ...range, page: 1 }))} />
      <label>Payment status<select aria-label="Payment status" value={filters.state} onChange={event => change('state', event.target.value)}>{['all', 'unpaid', 'partial', 'paid', 'overdue', 'cancelled'].map(status => <option key={status} value={status}>{status === 'all' ? 'All active records' : status === 'partial' ? 'Part paid' : status[0].toUpperCase() + status.slice(1)}</option>)}</select></label>
      <label>Search records<input type="search" maxLength={100} placeholder="Payee, title or bill number" value={filters.search} onChange={event => change('search', event.target.value)} /></label>
      <button className="text-link" onClick={() => setFilters(initialFilters())}>Clear filters</button>
      {report.data && <ExportButton disabled={report.loading} filename={`${billMode ? 'bills' : 'salary-rent'}-page-${report.data.page}.csv`} label="Export this page" headings={['Type', 'Title', 'Payee', 'Bill number', 'Month', 'Record date', 'Due date', 'Total INR', 'Paid INR', 'Remaining INR', 'Status']} rows={report.data.records.map(r => [kindLabel[r.kind], r.title, r.payeeName, r.billNumber || '', r.period || '', r.date, r.dueDate, (r.totalPaise / 100).toFixed(2), (r.paidPaise / 100).toFixed(2), (r.status === 'cancelled' ? 0 : r.outstandingPaise / 100).toFixed(2), r.status === 'cancelled' ? 'cancelled' : r.paidPaise === r.totalPaise ? 'paid' : r.overdue ? 'overdue' : r.paidPaise ? 'part paid' : 'unpaid'])} />}
    </div>
    <FinanceState {...report}>{report.data && <>
      {filters.state !== 'cancelled' && <div className="finance-stats">{[['Recorded amount', report.data.summary.totalPaise], ['Paid out', report.data.summary.paidPaise], ['Remaining to pay', report.data.summary.outstandingPaise], ['Overdue', report.data.summary.overduePaise]].map(([label, value]) => <article key={label}><span>{label}</span><strong>{cash(value)}</strong><small>Matching the selected filters</small></article>)}</div>}
      {report.data.records.length ? <div className="table-wrap"><table><thead><tr><th>Record / payee</th><th>Due date</th><th>Total</th><th>Paid / remaining</th><th>Status</th><th>Actions</th></tr></thead><tbody>{report.data.records.map(record => <tr key={record.id}><td><strong>{record.title}</strong><small className="finance-cell-sub">{record.payeeName} · {kindLabel[record.kind]}</small>{record.period && <small className="finance-cell-sub">For {record.period}</small>}{record.billNumber && <small className="finance-cell-sub">Bill {record.billNumber}</small>}</td><td>{dayLabel(record.dueDate)}</td><td>{cash(record.totalPaise)}</td><td>{cash(record.paidPaise)}<small className="finance-cell-sub">{record.status === 'cancelled' ? 'Cancelled' : `${cash(record.outstandingPaise)} remaining`}</small></td><td><RecordStatus record={record} /></td><td><RowActions name={record.title} onEdit={record.status === 'active' ? () => setEditing(record) : undefined} onDelete={user.role === 'owner' ? () => setRemoving(record) : undefined}><button className="button outline operations-small" onClick={() => setDetail(record.id)}>View / pay</button></RowActions></td></tr>)}</tbody></table></div> : <div className="empty-state"><CalendarClock size={35} /><h2>No matching records.</h2><p>Add a record or change the filters.</p></div>}
      <Pager data={report.data} onChange={page => change('page', page)} />
    </>}</FinanceState>
    {form && <RecordForm kind={form} onClose={() => setForm(null)} onSaved={saved} />}
    {detail && <RecordDetails id={detail} onClose={() => setDetail(null)} onChanged={report.refresh} />}
    {editing && <RecordForm kind={editing.kind} record={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); report.refresh(); notify('Record updated.'); }} />}
    {removing && <ConfirmDelete message={`${removing.title} for ${removing.payeeName} (${cash(removing.totalPaise)}) will be deleted together with its payment history${removing.imageUrl ? ' and saved bill image' : ''}.`} onClose={() => setRemoving(null)} onConfirm={async () => { await api(`${endpoint}/records/${removing.id}`, { method: 'DELETE' }); setRemoving(null); report.refresh(); notify('Record deleted.'); }} />}
  </div>;
}

function RecordForm({ kind, record, onClose, onSaved }) {
  const bill = kind === 'bill', editing = Boolean(record);
  const [id] = useState(() => crypto.randomUUID()), [file, setFile] = useState(null), [preview, setPreview] = useState('');
  const [form, setForm] = useState(() => record
    ? { title: record.title, payeeName: record.payeeName, billNumber: record.billNumber || '', period: record.period || indiaToday().slice(0, 7), date: record.date, dueDate: record.dueDate, total: (record.totalPaise / 100).toFixed(2), amountPaid: (record.paidPaise / 100).toFixed(2), paymentMethod: 'cash', notes: record.notes || '', ocrText: record.ocrText || '' }
    : { title: kindLabel[kind], payeeName: '', billNumber: '', period: indiaToday().slice(0, 7), date: indiaToday(), dueDate: indiaToday(), total: '', amountPaid: '0', paymentMethod: 'cash', notes: '', ocrText: '' });
  const [reviewed, setReviewed] = useState(false), [reading, setReading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [extraction, setExtraction] = useState(null), controller = useRef(null);
  // Optional: items received on this bill are added to stock at the billed rates.
  const [receiving, setReceiving] = useState(false), [lines, setLines] = useState(() => [blankStockLine()]);
  const change = (key, value) => { setForm(current => ({ ...current, [key]: value })); setReviewed(false); };
  useEffect(() => { if (!file) { setPreview(''); return; } const url = URL.createObjectURL(file); setPreview(url); return () => URL.revokeObjectURL(url); }, [file]);
  useEffect(() => () => controller.current?.abort(), []);
  const close = () => { if (!busy) { controller.current?.abort(); onClose(); } };
  function selectFile(event) {
    const selected = event.target.files?.[0];
    if (!selected) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(selected.type) || selected.size > 5 * 1024 * 1024) { setError('Choose a JPG, PNG or WebP image up to 5 MB.'); event.target.value = ''; return; }
    controller.current?.abort(); setFile(selected); setExtraction(null); setReviewed(false); setError('');
    setForm(current => ({ ...current, total: '', ocrText: '', billNumber: '', payeeName: '' }));
  }
  async function extract() {
    setReading(true); setError(''); controller.current = new AbortController(); const signal = controller.current.signal;
    try {
      const body = new FormData(); body.append('image', file);
      const result = await api(endpoint + '/bills/preview', { method: 'POST', body, signal });
      if (signal.aborted) return;
      setExtraction(result); setReviewed(false);
      setForm(current => ({ ...current, ...result.suggestions, date: result.suggestions.date || current.date, dueDate: result.suggestions.date || current.dueDate, total: String(result.suggestions.total), ocrText: result.text }));
    } catch (failure) { if (!signal.aborted) setError(failure.message + ' You can fill in the fields below and save after review.'); }
    finally { if (!signal.aborted) setReading(false); }
  }
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (editing) {
        const { amountPaid, paymentMethod, ...fields } = form;
        await api(`${endpoint}/records/${record.id}`, { method: 'PUT', body: { ...fields, reviewed, period: bill ? undefined : form.period } });
        return onSaved();
      }
      if (receiving) {
        const problem = stockLinesProblem(lines);
        if (problem) { setError(problem); setBusy(false); return; }
      }
      const details = { ...form, id, kind, reviewed, period: bill ? undefined : form.period, ocrConfidence: extraction?.confidence, ...(receiving ? { stockLines: stockLinesPayload(lines) } : {}) };
      let body = details;
      if (bill) { body = new FormData(); body.append('details', JSON.stringify(details)); body.append('image', file); }
      await api(endpoint + '/records', { method: 'POST', body }); onSaved();
    } catch (failure) { setError(failure.message); setBusy(false); }
  }
  return <Dialog title={editing ? `Edit ${kindLabel[kind].toLowerCase()}` : bill ? 'Review bill before saving' : `Record ${kind === 'salary' ? 'employee salary' : 'shop rent'}`} className={bill && !editing ? 'operations-bill-dialog' : ''} onClose={close}>
    <form onSubmit={submit} className="finance-form">
      {editing && record.imageUrl && <a className="operations-saved-image" href={record.imageUrl} target="_blank" rel="noreferrer"><img src={record.imageUrl} alt="Saved bill" /><span>Open saved bill image</span></a>}
      {bill && !editing && <><p className="muted">Choose an image, read its text, then correct anything that is wrong. Nothing is added to the register until you save.</p>
        <label>Bill image<input type="file" accept="image/jpeg,image/png,image/webp" onChange={selectFile} disabled={reading || busy} required /></label>
        {file && <div className="operations-scan"><div className="operations-image"><a href={preview} target="_blank" rel="noreferrer"><img src={preview} alt="Bill selected for review" /></a><small>Open image to check the original</small></div><div><button className="button outline" type="button" disabled={reading || busy} onClick={extract}>{reading ? <RefreshCw size={16} className="operations-spin" /> : <FileText size={16} />}{reading ? 'Reading Hindi + English…' : 'Read text & amount'}</button><p className="finance-note">Clear, straight photos work best. You can also enter the details manually.</p>{extraction && <p className="finance-note">Reading confidence: {Math.round(extraction.confidence)}%. Always compare the amount with the image.</p>}</div></div>}
        {extraction?.warnings.length > 0 && <div className="notice operations-warning" role="status">{extraction.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
      </>}
      <fieldset disabled={reading || busy} className="operations-fields">
        <label>{kind === 'rent' ? 'Shop / property name' : 'Record title'}<input required maxLength={150} value={form.title} onChange={event => change('title', event.target.value)} /></label>
        <label>{kind === 'salary' ? 'Employee name' : kind === 'rent' ? 'Landlord / payee name' : 'Supplier / payee name'}<input required maxLength={150} value={form.payeeName} onChange={event => change('payeeName', event.target.value)} /></label>
        {bill ? <label>Bill number (optional)<input maxLength={100} value={form.billNumber} onChange={event => change('billNumber', event.target.value)} /></label> : <label>{kind === 'salary' ? 'Salary month' : 'Rent month'}<input type="month" required value={form.period} onChange={event => change('period', event.target.value)} /></label>}
        <div className="form-row"><label>{bill ? 'Bill date' : 'Record date'}<input type="date" required max={indiaToday()} value={form.date} onChange={event => change('date', event.target.value)} /></label><label>Payment due date<input type="date" required min={form.date} value={form.dueDate} onChange={event => change('dueDate', event.target.value)} /></label></div>
        <div className="form-row"><label>Total amount (₹)<input type="number" min={editing && record.paidPaise ? (record.paidPaise / 100).toFixed(2) : '0.01'} max="1000000000" step="0.01" required value={form.total} onChange={event => change('total', event.target.value)} /></label><label>Amount already paid (₹)<input type="number" min="0" max={form.total || 1000000000} step="0.01" required readOnly={editing} value={form.amountPaid} onChange={event => change('amountPaid', event.target.value)} /></label></div>
        {editing && <p className="finance-note">Payments are kept as recorded. Use View / pay to add a payment.</p>}
        {!editing && Number(form.amountPaid) > 0 && <Method value={form.paymentMethod} onChange={event => change('paymentMethod', event.target.value)} />}
        <p className="finance-due-preview">Remaining to pay <strong>{cash(Math.max(0, Math.round((Number(form.total || 0) - Number(form.amountPaid || 0)) * 100)))}</strong></p>
        {bill && !editing && <StockReceived receiving={receiving} setReceiving={setReceiving} lines={lines} setLines={setLines} total={form.total} />}
        {bill && <label>Extracted text — editable<textarea aria-label="Extracted bill text" rows={5} maxLength={20000} value={form.ocrText} onChange={event => change('ocrText', event.target.value)} placeholder="Extracted Hindi / English text will appear here." /></label>}
        <label>Notes (optional)<textarea rows={2} maxLength={2000} value={form.notes} onChange={event => change('notes', event.target.value)} /></label>
        <label className="operations-confirm"><input type="checkbox" checked={reviewed} required onChange={event => setReviewed(event.target.checked)} />I checked the details, total and due date{bill ? ' against the bill image' : ''}.</label>
      </fieldset>
      <ErrorMessage error={error} />
      <div className="dialog-buttons"><button className="button outline" type="button" disabled={busy} onClick={close}>Cancel</button><button className="button gold" disabled={busy || reading || !reviewed || (bill && !editing && !file)}>{busy ? 'Saving…' : editing ? 'Save changes' : bill ? 'Save reviewed bill' : 'Save record'}<ArrowRight size={15} /></button></div>
    </form>
  </Dialog>;
}

function RecordDetails({ id, onClose, onChanged }) {
  const report = useOperations('/records/' + id), { user, notify } = useStore();
  const [mode, setMode] = useState('view'), [paymentId, setPaymentId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const record = report.data?.record;
  async function submit(event) {
    event.preventDefault(); const body = Object.fromEntries(new FormData(event.currentTarget)); setBusy(true); setError('');
    try {
      await api(`${endpoint}/records/${id}/${mode === 'pay' ? 'payments' : 'cancel'}`, { method: 'POST', body: mode === 'pay' ? { ...body, id: paymentId } : body });
      setMode('view'); setPaymentId(crypto.randomUUID()); report.refresh(); onChanged(); notify(mode === 'pay' ? 'Payment recorded.' : 'Unpaid record cancelled.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <Dialog title="Record & payment history" className="finance-details-dialog" onClose={() => !busy && onClose()}><FinanceState {...report}>{record && <>
    <div className="finance-detail-meta"><div><p className="eyebrow">{kindLabel[record.kind]}</p><h3>{record.title}</h3><p>{record.payeeName}{record.period ? ` · ${record.period}` : ''}</p></div><RecordStatus record={record} /></div>
    <p className="finance-note">Recorded {dayLabel(record.date)} · Due {dayLabel(record.dueDate)}{record.billNumber ? ` · Bill ${record.billNumber}` : ''}</p>
    <div className="finance-detail-totals"><div><span>Total</span><strong>{cash(record.totalPaise)}</strong></div><div><span>Paid</span><strong>{cash(record.paidPaise)}</strong></div><div><span>Remaining</span><strong>{cash(record.status === 'cancelled' ? 0 : record.outstandingPaise)}</strong></div></div>
    {record.imageUrl && <a className="operations-saved-image" href={record.imageUrl} target="_blank" rel="noreferrer"><img src={record.imageUrl} alt="Saved bill" /><span>Open saved bill image</span></a>}
    {record.ocrText && <details className="operations-text"><summary>Bill text</summary><pre>{record.ocrText}</pre></details>}
    {record.notes && <p className="finance-record-note">{record.notes}</p>}
    {record.stockLines?.length > 0 && <><h3 className="finance-history-title">Items received</h3><ul className="stock-received-list">{record.stockLines.map(line => <li key={line.itemId}><span><strong>{line.name}</strong><small>{formatQuantity(line.type, line.quantity)}</small></span><span>{cash(line.totalPaise)}</span></li>)}</ul>
      <p className="finance-note">{cash(record.stockValuePaise)} of this bill was added to stock{record.stockState === 'reversed' ? ' and taken back out when the bill was cancelled' : ''}.{record.totalPaise > record.stockValuePaise ? ` Other charges: ${cash(record.totalPaise - record.stockValuePaise)}.` : ''}</p></>}
    <h3 className="finance-history-title">Payment history</h3>{record.payments.length ? <div className="finance-payment-history">{record.payments.map(payment => <div key={payment.id}><Wallet size={18} /><div><strong>{cash(payment.amountPaise)}</strong><span>{dayLabel(payment.date)} · {payment.method.toUpperCase()}</span>{payment.note && <p>{payment.note}</p>}</div></div>)}</div> : <p className="finance-note">No payments recorded yet.</p>}
    {record.status === 'cancelled' && <p className="notice">Cancelled: {record.cancellationReason}</p>}
    {mode === 'view' ? <div className="dialog-buttons">{record.status === 'active' && record.paidPaise === 0 && user.role === 'owner' && <button className="button outline danger" onClick={() => { setMode('cancel'); setError(''); }}>Cancel unpaid record</button>}{record.status === 'active' && record.outstandingPaise > 0 && <button className="button gold" onClick={() => { setMode('pay'); setError(''); }}><Plus size={15} />Record payment</button>}</div> : <form className="finance-form" onSubmit={submit}>
      {mode === 'pay' ? <><label>Payment amount (₹)<input name="amount" type="number" min="0.01" max={record.outstandingPaise / 100} step="0.01" required defaultValue={(record.outstandingPaise / 100).toFixed(2)} /></label><div className="form-row"><label>Payment date<input name="date" type="date" min={record.date} max={indiaToday()} defaultValue={indiaToday()} required /></label><Method /></div><label>Payment note (optional)<textarea name="note" maxLength={500} rows={2} /></label></> : <label>Cancellation reason<textarea name="reason" required minLength={3} maxLength={500} rows={3} /></label>}
      <ErrorMessage error={error} /><div className="dialog-buttons"><button className="button outline" type="button" disabled={busy} onClick={() => setMode('view')}>Back</button><button className="button gold" disabled={busy}>{busy ? 'Saving…' : mode === 'pay' ? 'Save payment' : 'Confirm cancellation'}</button></div>
    </form>}
  </>}</FinanceState></Dialog>;
}

function Contacts({ revision }) {
  const [filters, setFilters] = useState({ type: 'all', status: 'active', search: '', page: 1 }), [edit, setEdit] = useState(null), [removing, setRemoving] = useState(null);
  const report = useOperations('/contacts?' + query(filters), revision), { notify } = useStore();
  const change = (key, value) => setFilters(current => ({ ...current, [key]: value, page: 1 }));
  return <div className="operations-module"><div className="operations-intro"><p>Keep customer, hotel and supplier phone numbers, addresses, GST details, and notes in one directory.</p><button className="button gold" onClick={() => setEdit({})}><Plus size={16} />Add contact</button></div>
    <p className="finance-note">This is your business contact directory. Customer balances and repayments are managed in the Udhari ledger.</p>
    <div className="finance-filters"><label>Contact type<select aria-label="Contact type" value={filters.type} onChange={event => change('type', event.target.value)}>{['all', 'customer', 'hotel', 'supplier'].map(type => <option key={type} value={type}>{type === 'all' ? 'All types' : type[0].toUpperCase() + type.slice(1)}</option>)}</select></label><label>Contact status<select aria-label="Contact status" value={filters.status} onChange={event => change('status', event.target.value)}><option value="active">Active</option><option value="archived">Archived</option><option value="all">All contacts</option></select></label><label>Search contacts<input type="search" maxLength={100} value={filters.search} onChange={event => change('search', event.target.value)} placeholder="Name, phone, email or GST number" /></label></div>
    <FinanceState {...report}>{report.data && <>{report.data.contacts.length ? <div className="table-wrap"><table><thead><tr><th>Name / type</th><th>Contact</th><th>Address / GST</th><th>Actions</th></tr></thead><tbody>{report.data.contacts.map(contact => <tr key={contact.id}><td><strong>{contact.name}</strong><small className="finance-cell-sub">{contact.type}{!contact.active ? ' · Archived' : ''}</small>{contact.contactPerson && <small className="finance-cell-sub">{contact.contactPerson}</small>}</td><td>{contact.phone ? <a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`}>{contact.phone}</a> : '—'}{contact.email && <a className="finance-cell-sub" href={`mailto:${contact.email}`}>{contact.email}</a>}</td><td className="operations-address">{contact.address || '—'}{contact.gstNumber && <small className="finance-cell-sub">GST: {contact.gstNumber}</small>}</td><td><RowActions name={contact.name} onEdit={() => setEdit(contact)} onDelete={() => setRemoving(contact)} /></td></tr>)}</tbody></table></div> : <div className="empty-state"><h2>No matching contacts.</h2><p>Add a customer, hotel or supplier to start your directory.</p></div>}<Pager data={report.data} onChange={page => change('page', page)} /></>}</FinanceState>
    {edit && <ContactForm contact={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); report.refresh(); notify('Contact saved.'); }} />}
    {removing && <ConfirmDelete title="Delete this contact?" message={`${removing.name} will be removed from your business directory. Bills and payments keep the payee name. To keep the contact but hide it, edit it and uncheck “Active contact” instead.`} label="Delete contact" onClose={() => setRemoving(null)} onConfirm={async () => { await api(`${endpoint}/contacts/${removing.id}`, { method: 'DELETE' }); setRemoving(null); report.refresh(); notify('Contact deleted.'); }} />}
  </div>;
}
function ContactForm({ contact, onClose, onSaved }) {
  const [id] = useState(() => contact.id || crypto.randomUUID()), [active, setActive] = useState(contact.active ?? true);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault(); const body = { ...Object.fromEntries(new FormData(event.currentTarget)), id, active }; setBusy(true); setError('');
    try { await api(endpoint + '/contacts' + (contact.id ? '/' + contact.id : ''), { method: contact.id ? 'PUT' : 'POST', body }); onSaved(); }
    catch (failure) { setError(failure.message); setBusy(false); }
  }
  return <Dialog title={contact.id ? 'Edit business contact' : 'Add business contact'} onClose={() => !busy && onClose()}><form className="finance-form" onSubmit={submit}>
    <label>Contact type<select aria-label="Contact type" name="type" defaultValue={contact.type || 'customer'}><option value="customer">Customer</option><option value="hotel">Hotel</option><option value="supplier">Supplier</option></select></label>
    <label>Name / business name<input name="name" required maxLength={150} defaultValue={contact.name || ''} /></label>
    <label>Contact person (optional)<input name="contactPerson" maxLength={100} defaultValue={contact.contactPerson || ''} /></label>
    <div className="form-row"><label>Phone number<input name="phone" type="tel" maxLength={25} defaultValue={contact.phone || ''} /></label><label>Email (optional)<input name="email" type="email" maxLength={254} defaultValue={contact.email || ''} /></label></div>
    <label>Address<textarea name="address" rows={2} maxLength={500} defaultValue={contact.address || ''} /></label><label>GST number (optional)<input name="gstNumber" maxLength={30} defaultValue={contact.gstNumber || ''} /></label><label>Notes (optional)<textarea name="notes" rows={3} maxLength={1500} defaultValue={contact.notes || ''} /></label>
    <label className="operations-confirm"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />Active contact</label><p className="finance-note">Uncheck to archive a contact. Existing records are preserved.</p>
    <ErrorMessage error={error} /><div className="dialog-buttons"><button className="button outline" type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={busy}>{busy ? 'Saving…' : 'Save contact'}</button></div>
  </form></Dialog>;
}

function StockReceived({ receiving, setReceiving, lines, setLines, total }) {
  const stock = useStockItems();
  const itemsPaise = stockLinesTotal(lines, stock.items), totalPaise = Math.round((Number(total) || 0) * 100);
  return <div className="stock-received">
    <label className="operations-confirm"><input type="checkbox" checked={receiving} onChange={event => setReceiving(event.target.checked)} />This bill is for stock. Add the items received to inventory.</label>
    {receiving && <>{stock.error ? <ErrorMessage error={stock.error} /> : <StockLines lines={lines} setLines={setLines} items={stock.items} />}
      {itemsPaise > totalPaise && totalPaise > 0 && <p className="form-error">The items add up to {cash(itemsPaise)}, more than the bill total of {cash(totalPaise)}.</p>}
      {itemsPaise > 0 && itemsPaise < totalPaise && <p className="finance-note">{cash(totalPaise - itemsPaise)} of the total (transport, other charges) stays an expense.</p>}</>}
  </div>;
}

// ---- Supplier dues: what is still owed to each vendor, and paying it in one go ----
function Suppliers({ revision }) {
  const [filters, setFilters] = useState({ status: 'due', search: '' }), [open, setOpen] = useState(null), [paying, setPaying] = useState(null);
  const report = useOperations('/suppliers?' + query(filters), revision), { notify } = useStore();
  const summary = report.data?.summary;
  if (open) return <SupplierLedger supplierKey={open} revision={revision} onBack={() => { setOpen(null); report.refresh(); }} />;
  return <div className="operations-module">
    <div className="operations-intro"><p>Stock bought on credit or part paid shows here. Pay a supplier any amount: it clears their oldest bills first.</p></div>
    {summary && <div className="finance-stats supplier-stats">{[['You owe suppliers', cash(summary.outstandingPaise), `${summary.withDue} supplier${summary.withDue === 1 ? '' : 's'} with unpaid bills`], ['Overdue', cash(summary.overduePaise), 'Past the agreed payment date']].map(([label, value, note]) => <article key={label}><span>{label}</span><strong className={label === 'Overdue' && summary.overduePaise ? 'finance-overdue' : ''}>{value}</strong><small>{note}</small></article>)}</div>}
    <div className="finance-filters"><label>Show<select aria-label="Supplier status" value={filters.status} onChange={event => setFilters(current => ({ ...current, status: event.target.value }))}><option value="due">With money owed</option><option value="overdue">Overdue</option><option value="settled">Fully paid</option><option value="all">All suppliers</option></select></label><label>Search suppliers<input type="search" maxLength={100} value={filters.search} placeholder="Supplier name" onChange={event => setFilters(current => ({ ...current, search: event.target.value }))} /></label></div>
    <FinanceState {...report}>{report.data && (report.data.suppliers.length ? <div className="supplier-grid">{report.data.suppliers.map(supplier => <article key={supplier.key} className={`supplier-card${supplier.overduePaise ? ' is-overdue' : ''}`}>
      <button className="supplier-card-main" onClick={() => setOpen(supplier.key)} aria-label={`Open ${supplier.name}`}>
        <strong>{supplier.name}</strong>
        <span className="supplier-owed">{cash(supplier.outstandingPaise)}</span>
        <small>{supplier.outstandingPaise ? `${supplier.unpaidBills} unpaid bill${supplier.unpaidBills === 1 ? '' : 's'}${supplier.nextDueDate ? ` · next due ${dayLabel(supplier.nextDueDate)}` : ''}` : 'All bills paid'}</small>
        {supplier.overduePaise > 0 && <small className="finance-overdue">{cash(supplier.overduePaise)} overdue</small>}
        <small>Bought {cash(supplier.totalPaise)} · paid {cash(supplier.paidPaise)}</small>
      </button>
      <div className="supplier-card-actions">{supplier.phone && <a className="button outline" href={`tel:${supplier.phone.replace(/[^+\d]/g, '')}`}>Call</a>}{supplier.outstandingPaise > 0 && <button className="button gold" onClick={() => setPaying(supplier)}><Wallet size={15} />Pay</button>}</div>
    </article>)}</div> : <div className="empty-state"><Wallet size={35} /><h2>{filters.status === 'due' ? 'Nothing owed to suppliers.' : 'No suppliers match.'}</h2><p>Stock bought part paid or on credit appears here.</p></div>)}</FinanceState>
    {paying && <SupplierPayForm supplier={paying} onClose={() => setPaying(null)} onSaved={result => { setPaying(null); report.refresh(); notify(`Paid ${cash(result.allocations.reduce((sum, entry) => sum + entry.amountPaise, 0))} to ${paying.name}.`); }} />}
  </div>;
}

function SupplierLedger({ supplierKey, revision, onBack }) {
  const report = useOperations('/suppliers/ledger?' + query({ key: supplierKey }), revision), { notify } = useStore();
  const [paying, setPaying] = useState(false), [detail, setDetail] = useState(null);
  const supplier = report.data?.supplier;
  return <div className="operations-module">
    <button className="text-link finance-back" onClick={onBack}>← All suppliers</button>
    <FinanceState {...report}>{supplier && <>
      <div className="supplier-ledger-head"><div><p className="eyebrow">SUPPLIER LEDGER</p><h2>{supplier.name}</h2>{supplier.phone && <a href={`tel:${supplier.phone.replace(/[^+\d]/g, '')}`}>{supplier.phone}</a>}</div>
        {supplier.outstandingPaise > 0 && <button className="button gold" onClick={() => setPaying(true)}><Wallet size={16} />Pay supplier</button>}</div>
      <div className="finance-ledger-stats">{[['Total bought', supplier.totalPaise], ['Paid so far', supplier.paidPaise], ['Still to pay', supplier.outstandingPaise], ['Overdue', supplier.overduePaise]].map(([label, value]) => <article key={label}><span>{label}</span><strong className={label === 'Overdue' && value ? 'finance-overdue' : ''}>{cash(value)}</strong></article>)}</div>
      <h3 className="finance-history-title">Bills</h3>
      <div className="supplier-bills">{report.data.bills.map(bill => <button key={bill.id} className="supplier-bill" onClick={() => setDetail(bill.id)} aria-label={`Open bill ${bill.billNumber || dayLabel(bill.date)}`}>
        <span><strong>{bill.billNumber ? `Bill ${bill.billNumber}` : bill.title}</strong><small>{dayLabel(bill.date)} · due {dayLabel(bill.dueDate)}{bill.stockLines?.length ? ` · ${bill.stockLines.length} item${bill.stockLines.length === 1 ? '' : 's'}` : ''}</small></span>
        <span className="supplier-bill-amounts"><strong>{cash(bill.totalPaise)}</strong>{bill.outstandingPaise > 0 ? <small className={bill.overdue ? 'finance-overdue' : ''}>{cash(bill.outstandingPaise)} to pay{bill.overdue ? ' · overdue' : ''}</small> : <small className="supplier-paid">Paid</small>}</span>
      </button>)}</div>
      <h3 className="finance-history-title">Payments made</h3>
      {report.data.payments.length ? <div className="finance-payment-history">{report.data.payments.map(payment => <div key={payment.id}><Wallet size={18} /><div><strong>{cash(payment.amountPaise)}</strong><span>{dayLabel(payment.date)} · {payment.method.toUpperCase()} · {payment.billNumber ? `Bill ${payment.billNumber}` : payment.billTitle}</span>{payment.note && <p>{payment.note}</p>}</div></div>)}</div> : <p className="finance-note">No payments made yet.</p>}
    </>}</FinanceState>
    {paying && supplier && <SupplierPayForm supplier={supplier} ledger={report.data} onClose={() => setPaying(false)} onSaved={result => { setPaying(false); report.refresh(); notify(`Paid ${cash(result.allocations.reduce((sum, entry) => sum + entry.amountPaise, 0))} to ${supplier.name}.`); }} />}
    {detail && <RecordDetails id={detail} onClose={() => setDetail(null)} onChanged={report.refresh} />}
  </div>;
}

/** Pay a supplier: the amount is split across unpaid bills, oldest due date first. Shows which bills it clears before saving. */
function SupplierPayForm({ supplier, ledger: given, onClose, onSaved }) {
  const loaded = useOperations('/suppliers/ledger?' + query({ key: supplier.key }), given ? -1 : 0);
  const ledger = given || loaded.data;
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState((supplier.outstandingPaise / 100).toFixed(2)), [date, setDate] = useState(indiaToday()), [method, setMethod] = useState('cash'), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const amountPaise = Math.round((Number(amount) || 0) * 100);
  const plan = [];
  if (ledger) {
    let left = amountPaise;
    for (const billId of ledger.payOrder) {
      const bill = ledger.bills.find(entry => entry.id === billId);
      if (left <= 0 || !bill || bill.date > date) continue;
      const share = Math.min(left, bill.outstandingPaise); left -= share;
      plan.push({ bill, share, clears: share === bill.outstandingPaise });
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (amountPaise <= 0) return setError('Enter an amount greater than zero.');
    if (amountPaise > supplier.outstandingPaise) return setError(`You owe ${supplier.name} ${cash(supplier.outstandingPaise)}. Enter at most that amount.`);
    setBusy(true); setError('');
    try { onSaved(await api(`${endpoint}/suppliers/pay`, { method: 'POST', body: { id, supplierKey: supplier.key, amount: amountPaise / 100, date, method, note } })); }
    catch (failure) { setError(failure.message); setBusy(false); }
  }
  return <Dialog title={`Pay ${supplier.name}`} className="inventory-sheet" onClose={() => !busy && onClose()}>
    <form className="finance-form inventory-form" onSubmit={submit}>
      <p className="inventory-preview">You owe <strong>{cash(supplier.outstandingPaise)}</strong>{supplier.overduePaise > 0 && <> · <span className="finance-overdue">{cash(supplier.overduePaise)} overdue</span></>}</p>
      <label>Amount paying now (₹)<input inputMode="decimal" autoFocus required value={amount} onChange={event => setAmount(event.target.value.replace(/[^\d.]/g, ''))} /></label>
      <div className="inventory-chips">{[['Full amount', supplier.outstandingPaise], ['Half', Math.round(supplier.outstandingPaise / 2)], ...(supplier.overduePaise && supplier.overduePaise !== supplier.outstandingPaise ? [['Overdue only', supplier.overduePaise]] : [])].map(([label, value]) => <button type="button" key={label} onClick={() => setAmount((value / 100).toFixed(2))}>{label}</button>)}</div>
      <div className="form-row"><label>Payment date<input type="date" value={date} max={indiaToday()} required onChange={event => setDate(event.target.value)} /></label><Method value={method} onChange={event => setMethod(event.target.value)} /></div>
      <label>Note (optional)<input value={note} maxLength={500} placeholder="e.g. UPI ref 4821" onChange={event => setNote(event.target.value)} /></label>
      {ledger ? plan.length > 0 && <div className="supplier-plan"><span>This payment will go to:</span><ul>{plan.map(({ bill, share, clears }) => <li key={bill.id}><span>{bill.billNumber ? `Bill ${bill.billNumber}` : bill.title} <small>{dayLabel(bill.date)}</small></span><span>{cash(share)} <small>{clears ? 'clears it' : `${cash(bill.outstandingPaise - share)} left`}</small></span></li>)}</ul>
        {amountPaise < supplier.outstandingPaise && <p className="finance-note">After this, you will still owe {cash(supplier.outstandingPaise - amountPaise)}.</p>}</div> : <div className="finance-loading">Loading bills…</div>}
      <ErrorMessage error={error} />
      <div className="dialog-buttons"><button type="button" className="button outline" disabled={busy} onClick={onClose}>Cancel</button><button className="button gold" disabled={busy}>{busy ? 'Saving…' : `Pay ${cash(amountPaise)}`}<ArrowRight size={15} /></button></div>
    </form>
  </Dialog>;
}

// ---- Shop expenses: day-to-day running costs, paid on the spot and counted in profit / loss ----
function ShopExpenseEntry({ expense, onSaved, onCancel }) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const blank = () => ({ category: expense?.category || 'tea', amount: expense ? (expense.totalPaise / 100).toFixed(2) : '', date: expense?.date || indiaToday(), method: expense?.payments?.[0]?.method || 'cash', paidTo: expense && expense.payeeName !== 'Shop expense' ? expense.payeeName : '', note: expense?.notes || '' });
  const [form, setForm] = useState(blank), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  async function submit(event) {
    event.preventDefault();
    const amount = Number(form.amount);
    if (!(amount > 0)) return setError('Enter the amount spent.');
    setBusy(true); setError('');
    const fields = { category: form.category, title: shopExpenseLabel(form.category), payeeName: form.paidTo.trim() || 'Shop expense', date: form.date, dueDate: form.date, total: amount, notes: form.note, reviewed: true };
    try {
      if (expense) await api(`${endpoint}/records/${expense.id}`, { method: 'PUT', body: { ...fields, billNumber: '', ocrText: '' } });
      else await api(`${endpoint}/records`, { method: 'POST', body: { ...fields, id, kind: 'expense', amountPaid: amount, paymentMethod: form.method } });
      if (!expense) { setId(crypto.randomUUID()); setForm(current => ({ ...current, amount: '', paidTo: '', note: '' })); }
      setBusy(false); onSaved(fields);
    } catch (failure) { setError(failure.message); setBusy(false); }
  }
  return <form className="finance-form inventory-form shop-entry" onSubmit={submit}>
    <div className="shop-categories" role="radiogroup" aria-label="Spent on">{shopExpenseCategories.map(([key, label]) => <button type="button" role="radio" aria-checked={form.category === key} key={key} className={form.category === key ? 'active' : ''} onClick={() => set('category', key)}>{label}</button>)}</div>
    <div className="shop-entry-row">
      <label className="shop-amount">Amount (₹)<input inputMode="decimal" required placeholder="0" value={form.amount} onChange={event => set('amount', event.target.value.replace(/[^\d.]/g, ''))} /></label>
      {!expense && <Method value={form.method} onChange={event => set('method', event.target.value)} />}
      <label>Date<input type="date" required max={indiaToday()} value={form.date} onChange={event => set('date', event.target.value)} /></label>
    </div>
    <div className="form-row"><label>Paid to (optional)<input maxLength={150} value={form.paidTo} placeholder="e.g. Raju electrician" onChange={event => set('paidTo', event.target.value)} /></label><label>Note (optional)<input maxLength={2000} value={form.note} placeholder="What was it for?" onChange={event => set('note', event.target.value)} /></label></div>
    <ErrorMessage error={error} />
    <div className="dialog-buttons">{onCancel && <button type="button" className="button outline" disabled={busy} onClick={onCancel}>Cancel</button>}<button className="button gold" disabled={busy}>{busy ? 'Saving…' : expense ? 'Save changes' : `Add ${form.amount ? cash(Math.round(Number(form.amount) * 100)) : 'expense'}`}<ArrowRight size={15} /></button></div>
  </form>;
}

function ShopExpenses({ revision, link }) {
  const { notify, user } = useStore();
  const [filters, setFilters] = useState(() => ({ ...(link?.from ? { from: link.from, to: link.to } : defaultRange()), category: '', page: 1 })), [version, setVersion] = useState(0);
  const list = useOperations('/records?' + query({ kind: 'expense', from: filters.from, to: filters.to, category: filters.category, page: filters.page }), revision + version);
  const summary = useOperations('/shop-expenses/summary?' + query({ from: filters.from, to: filters.to }), revision + version);
  const [editing, setEditing] = useState(null), [removing, setRemoving] = useState(null);
  const refresh = () => setVersion(value => value + 1);
  const s = summary.data, max = Math.max(1, ...(s?.categories || []).map(row => row.totalPaise));
  const days = [];
  for (const record of list.data?.records || []) { const last = days.at(-1); if (last?.date === record.date) last.records.push(record); else days.push({ date: record.date, records: [record] }); }
  return <div className="operations-module">
    <div className="operations-intro"><p>Note every small cost the day it happens: tea, cleaning, electricity, repairs. These count as expenses in profit and loss on the dashboard.</p></div>
    <section className="shop-entry-card"><h3>Add a shop expense</h3><ShopExpenseEntry onSaved={fields => { notify(`${fields.title} · ${cash(Math.round(fields.total * 100))} added.`); refresh(); }} /></section>
    <div className="finance-filters"><DateRangePicker label="Expense dates" value={filters} onChange={range => setFilters(current => ({ ...current, ...range, page: 1 }))} />
      <label>Spent on<select aria-label="Filter by category" value={filters.category} onChange={event => setFilters(current => ({ ...current, category: event.target.value, page: 1 }))}><option value="">All categories</option>{shopExpenseCategories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div>
    {s && <div className="finance-stats supplier-stats"><article><span>Spent in these dates</span><strong>{cash(s.totalPaise)}</strong><small>{s.count} entr{s.count === 1 ? 'y' : 'ies'} · counted in profit / loss</small></article><article><span>Spent today</span><strong>{cash(s.todayPaise)}</strong><small>{dayLabel(indiaToday())}</small></article></div>}
    {s?.categories.length > 0 && <div className="shop-breakdown" aria-label="Spending by category">{s.categories.map(row => <button key={row.category} className={filters.category === row.category ? 'active' : ''} onClick={() => setFilters(current => ({ ...current, category: current.category === row.category ? '' : row.category, page: 1 }))}>
      <span>{shopExpenseLabel(row.category)}<small>{row.count}×</small></span><i style={{ width: `${Math.max(3, row.totalPaise / max * 100)}%` }} /><strong>{cash(row.totalPaise)}</strong>
    </button>)}</div>}
    <FinanceState {...list}>{list.data && (days.length ? <div className="shop-days">{days.map(day => <section key={day.date}>
      <h4><span>{day.date === indiaToday() ? 'Today' : dayLabel(day.date)}</span><span>{cash(day.records.reduce((sum, record) => sum + record.totalPaise, 0))}</span></h4>
      <ul>{day.records.map(record => <li key={record.id}><span className="shop-item"><strong>{shopExpenseLabel(record.category)}</strong><small>{[record.payeeName !== 'Shop expense' ? record.payeeName : '', record.notes, record.payments?.[0]?.method?.toUpperCase()].filter(Boolean).join(' · ')}</small></span>
        <strong className="shop-item-amount">{cash(record.totalPaise)}</strong>
        <RowActions name={`${shopExpenseLabel(record.category)} ${cash(record.totalPaise)}`} onEdit={() => setEditing(record)} onDelete={user.role === 'owner' ? () => setRemoving(record) : undefined} /></li>)}</ul>
    </section>)}</div> : <div className="empty-state"><Wallet size={35} /><h2>No shop expenses in these dates.</h2><p>Add one above, or choose other dates.</p></div>)}
      {list.data && list.data.pages > 1 && <Pager data={list.data} onChange={page => setFilters(current => ({ ...current, page }))} />}</FinanceState>
    {editing && <Dialog title="Edit shop expense" className="inventory-sheet" onClose={() => setEditing(null)}><ShopExpenseEntry expense={editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); notify('Expense updated.'); }} /></Dialog>}
    {removing && <ConfirmDelete message={`${shopExpenseLabel(removing.category)} of ${cash(removing.totalPaise)} on ${dayLabel(removing.date)} will be deleted and removed from profit / loss.`} onClose={() => setRemoving(null)} onConfirm={async () => { await api(`${endpoint}/records/${removing.id}`, { method: 'DELETE' }); setRemoving(null); refresh(); notify('Expense deleted.'); }} />}
  </div>;
}
