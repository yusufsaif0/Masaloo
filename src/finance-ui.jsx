import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { api, money } from './api';
import { Dialog } from './components';
import { indiaToday, monthBounds } from '../shared/sales';

export const cash = paise => money((paise || 0) / 100);
export const dayLabel = value => new Date(`${value}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
export const monthLabel = value => new Date(`${value}-01T00:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
export const query = values => new URLSearchParams(Object.entries(values).filter(([,value]) => value !== '' && value !== undefined)).toString();
export function useFinance(path, revision = 0) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState({ data: null, loading: true, error: '' });
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    let active = true;
    setState(s => ({ ...s, loading: true, error: '' }));
    api(`/admin/finance${path}`).then(data => { if (active) setState({ data, loading: false, error: '' }); }).catch(e => { if (active) setState({ data: null, loading: false, error: e.message }); });
    return () => { active = false; };
  }, [path, version, revision]);
  return { ...state, refresh };
}
export function FinanceState({ data, loading, error, refresh, children }) {
  if (loading && !data) return <div className="finance-loading" role="status"><RefreshCw size={19} />Loading your records…</div>;
  if (error) return <div className="notice error" role="alert"><p>{error}</p><button className="text-link" onClick={refresh}>Try again</button></div>;
  return <div className="finance-results" aria-busy={loading}>{loading && <p className="finance-updating" role="status">Updating records…</p>}{children}</div>;
}
export function FinanceStats({ summary = {}, credit = false }) {
  const fields = credit ? [
    ['Outstanding udhari', cash(summary.outstandingPaise), 'Remaining balance across these customers'],
    ['Overdue amount', cash(summary.overduePaise), 'Past the agreed due date'],
    ['Customers with dues', summary.withDue || 0, 'Customers with an unpaid balance'],
    ['Saved customers', summary.customers || 0, 'Matching your current filters'],
  ] : [
    ['Sales value', cash(summary.totalPaise), `${summary.saleCount || 0} sales · ${summary.units || 0} packs sold`],
    ['Money collected', cash(summary.collectedPaise), 'Payments received during these dates'],
    ['Udhari on these sales', cash(summary.outstandingPaise), 'Current unpaid balance on selected sales'],
    ['Sales by channel', cash(summary.shopPaise), `Offline / shop · Online ${cash(summary.onlinePaise)}`],
  ];
  return <div className="finance-stats">{fields.map(([label, value, note]) => <article key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>)}</div>;
}
export function ChannelSelect({ value, onChange }) {
  return <label className="finance-filter-label">Sales channel<select aria-label="Sales channel" value={value} onChange={e => onChange(e.target.value)}><option value="all">Online + shop</option><option value="shop">Offline / shop</option><option value="online">Online only</option></select></label>;
}
// ---- Date range picker: one dropdown of ready-made ranges plus a custom range, used on every dated page ----
const daysAgo = days => indiaToday(new Date(Date.now() - days * 86400000));
const previousMonth = () => { const [y, m] = indiaToday().slice(0, 7).split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); };
export const LIFETIME_FROM = '2000-01-01';
export const datePresets = () => {
  const today = indiaToday();
  return [
    ['today', 'Today', { from: today, to: today }],
    ['yesterday', 'Yesterday', { from: daysAgo(1), to: daysAgo(1) }],
    ['last7', 'Last 7 Days', { from: daysAgo(6), to: today }],
    ['last30', 'Last 30 Days', { from: daysAgo(29), to: today }],
    ['this-month', 'This Month', { from: `${today.slice(0, 7)}-01`, to: today }],
    ['last-month', 'Last Month', monthBounds(previousMonth())],
    ['lifetime', 'Lifetime', { from: LIFETIME_FROM, to: today }],
  ];
};
/** The default range for every dated page: the last 30 days, including today. */
export const defaultRange = () => datePresets().find(([key]) => key === 'last30')[2];
export const presetFor = ({ from, to }) => datePresets().find(([, , range]) => range.from === from && range.to === to);
export function DateRangePicker({ value, onChange, label = 'Date range' }) {
  const [open, setOpen] = useState(false), [custom, setCustom] = useState(null);
  const ref = useRef(null);
  const preset = presetFor(value);
  useEffect(() => {
    if (!open) return undefined;
    const outside = event => { if (!ref.current?.contains(event.target)) { setOpen(false); setCustom(null); } };
    const escape = event => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); setCustom(null); } };
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape, true); };
  }, [open]);
  const choose = range => { onChange(range); setOpen(false); setCustom(null); };
  const summary = preset?.[0] === 'lifetime' ? 'All dates' : value.from === value.to ? dayLabel(value.from) : `${dayLabel(value.from)} - ${dayLabel(value.to)}`;
  const validCustom = custom && custom.from && custom.to && custom.from <= custom.to;
  return <div className="date-range" ref={ref}>
    <button type="button" className="date-range-trigger" aria-label={`${label}: ${summary}${preset ? ` (${preset[1]})` : ''}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => { setOpen(!open); setCustom(null); }}>
      <CalendarDays size={16} aria-hidden="true" /><span className="date-range-text"><strong>{summary}</strong>{preset && preset[0] !== 'lifetime' && <em>({preset[1]})</em>}{preset?.[0] === 'lifetime' && <em>(Lifetime)</em>}</span><ChevronDown size={15} aria-hidden="true" className="date-range-caret" />
    </button>
    {open && <div className="date-range-menu">
      {!custom ? <ul role="listbox" aria-label={label}>
        {datePresets().map(([key, name, range]) => <li key={key}><button type="button" role="option" aria-selected={preset?.[0] === key} className={preset?.[0] === key ? 'active' : ''} onClick={() => choose(range)}>{name}</button></li>)}
        <li><button type="button" role="option" aria-selected={!preset} className={!preset ? 'active' : ''} onClick={() => setCustom({ from: value.from === LIFETIME_FROM ? daysAgo(29) : value.from, to: value.to })}>Custom Range</button></li>
      </ul> : <form className="date-range-custom" onSubmit={event => { event.preventDefault(); if (validCustom) choose(custom); }}>
        <label>From<input type="date" aria-label="From date" value={custom.from} max={custom.to || indiaToday()} onChange={event => setCustom(current => ({ ...current, from: event.target.value }))} required /></label>
        <label>To<input type="date" aria-label="To date" value={custom.to} min={custom.from} max={indiaToday()} onChange={event => setCustom(current => ({ ...current, to: event.target.value }))} required /></label>
        {custom.from && custom.to && custom.from > custom.to && <p className="form-error">Start date must be before the end date.</p>}
        <div className="date-range-custom-buttons"><button type="button" className="button outline" onClick={() => setCustom(null)}>Back</button><button className="button gold" disabled={!validCustom}>Apply</button></div>
      </form>}
    </div>}
  </div>;
}
export function RangeFilters({ filters, setFilters, children }) {
  const change = (key, value) => setFilters(f => ({ ...f, [key]: value, page: 1 }));
  return <div className="finance-filters"><DateRangePicker value={filters} onChange={range => setFilters(f => ({ ...f, ...range, page: 1 }))} /><ChannelSelect value={filters.channel} onChange={value => change('channel', value)} />{children}</div>;
}
export function Pager({ data, onChange }) {
  return <div className="finance-pager"><span>{data.total} records · Page {data.page} of {data.pages}</span><div><button className="icon-button" disabled={data.page <= 1} aria-label="Previous page" onClick={() => onChange(data.page - 1)}><ChevronLeft size={16} /></button><button className="icon-button" disabled={data.page >= data.pages} aria-label="Next page" onClick={() => onChange(data.page + 1)}><ChevronRight size={16} /></button></div></div>;
}
export function PaymentStatus({ sale }) {
  const status = sale.status === 'cancelled' ? 'Cancelled' : sale.paidPaise === sale.totalPaise ? 'Paid' : sale.paidPaise > 0 ? 'Part paid' : 'Udhari';
  return <span className={`finance-status ${status === 'Paid' ? 'paid' : status === 'Cancelled' ? 'cancelled' : 'due'}`}>{status}</span>;
}
export function ConfirmDelete({ title = 'Delete this record?', message, label = 'Delete', onConfirm, onClose }) {
  const [state, setState] = useState({ busy: false, error: '' });
  async function confirm() {
    setState({ busy: true, error: '' });
    try { await onConfirm(); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  return <Dialog title={title} onClose={() => !state.busy && onClose()}><p className="muted">{message}</p><p className="finance-note">This action cannot be undone.</p>{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button className="button outline" disabled={state.busy} onClick={onClose}>Keep it</button><button className="button delete-button" disabled={state.busy} onClick={confirm}>{state.busy ? 'Deleting…' : label}<Trash2 size={15} /></button></div></Dialog>;
}
export function RowActions({ name, onEdit, onDelete, children }) {
  return <div className="table-actions">{children}{onEdit && <button className="icon-button" aria-label={`Edit ${name}`} title="Edit" onClick={onEdit}><Pencil size={15} /></button>}{onDelete && <button className="icon-button danger" aria-label={`Delete ${name}`} title="Delete" onClick={onDelete}><Trash2 size={15} /></button>}</div>;
}
export function ExportButton({ filename, headings, rows, label = 'Export CSV', disabled = false }) {
  function download() {
    const escape = value => {
      let string = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(string)) string = `'${string}`;
      return `"${string.replaceAll('"', '""')}"`;
    };
    const csv = '\uFEFF' + [headings, ...rows].map(row => row.map(escape).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <button className="button outline finance-export" disabled={disabled || !rows.length} onClick={download}><Download size={14} />{label}</button>;
}
