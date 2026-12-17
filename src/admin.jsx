import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, LogOut, LayoutDashboard, Package, BookOpen, Inbox, UsersRound, Plus, Pencil, Trash2, ShieldCheck, Upload, RefreshCw, Eye, Mail, Leaf, ReceiptText, HandCoins, BarChart3, Trophy, Warehouse, Menu, X, Boxes, Truck, Store } from 'lucide-react';
import { useStore } from './store';
import { Dialog } from './components';
import { api, money, date } from './api';
import { ExportButton } from './finance-ui';

export function Account() {
  const { user, setUser, logout, authLoading } = useStore();
  const [params] = useSearchParams();
  const [signup, setSignup] = useState(false);
  const [state, setState] = useState({ loading: false, error: '' });
  const navigate = useNavigate();
  async function submit(e) {
    e.preventDefault(); setState({ loading: true, error: '' });
    try {
      const data = await api(signup ? '/auth/register' : '/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(e.currentTarget)) });
      setUser(data.user);
      setState({ loading: false, error: '' });
      if (data.user.role !== 'customer') navigate('/admin');
    } catch (error) { setState({ loading: false, error: error.message }); }
  }
  return <section className="account-page container"><div className="account-art"><p className="eyebrow">A PLACE AT OUR TABLE</p><h1>Welcome<br />to the <em>family.</em></h1><p>A little tradition, a lot of flavour,<br />and a kitchen full of possibilities.</p><img src="/images/story.webp" alt="Warm bowls of Indian spices" /></div><div className="account-content">{authLoading ? <p>Checking your account…</p> : user ? <><span className="account-symbol"><Leaf size={30} /></span><p className="eyebrow">GOOD TO HAVE YOU HERE</p><h2>Hello, {user.name}.</h2><p className="muted">{user.email}</p><p className="role-label">{user.role} account</p><Link className="button gold" to={user.role !== 'customer' ? '/admin' : '/shop'}>{user.role !== 'customer' ? 'Open team dashboard' : 'Find your next favourite'}<ArrowRight size={16} /></Link><button className="text-link signout" onClick={async () => { try { await logout(); } catch (e) { setState({ loading: false, error: e.message }); } }}>Sign out <LogOut size={15} /></button>{state.error && <p className="form-error" role="alert">{state.error}</p>}</> : <><p className="eyebrow">{params.get('next') === 'admin' ? 'MASALOO TEAM ACCESS' : 'YOUR MASALOO ACCOUNT'}</p><h2>{signup ? 'Make yourself at home.' : 'Welcome back.'}</h2><p className="muted">{signup ? 'Join our little corner of the culinary world.' : 'Sign in and pick up where you left off.'}</p><form onSubmit={submit} className="auth-form" key={signup ? 'signup' : 'login'}>{signup && <label>Your name<input name="name" autoComplete="name" maxLength={80} required placeholder="Your full name" /></label>}<label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" required /></label><label>Password<input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 10 : 1} maxLength={72} placeholder={signup ? 'At least 10 characters' : 'Your password'} required /></label>{state.error && <p className="form-error" role="alert">{state.error}</p>}<button className="button gold full" disabled={state.loading}>{state.loading ? 'Just a moment…' : signup ? 'Create an account' : 'Sign in'}<ArrowRight size={16} /></button></form><p className="auth-switch">{signup ? 'Already part of the family?' : 'New to our kitchen?'} <button onClick={() => { setSignup(!signup); setState({ loading: false, error: '' }); }}>{signup ? 'Sign in' : 'Create an account'}</button></p><div className="account-team-note"><ShieldCheck size={18} /><p>Team members use the same sign-in. An owner assigns access to products, stories, and team management.</p></div></>}</div></section>;
}

const FinanceModule = lazy(() => import('./finance'));
const WholesaleAdmin = lazy(() => import('./wholesale-admin'));
const Operations = lazy(() => import('./operations'));
const Inventory = lazy(() => import('./inventory'));
const operationsTabs = ['bills', 'suppliers', 'shop', 'expenses', 'contacts'];
const financeTabs = ['sales', 'udhari', 'monthly', 'top-products'];
const externalTabs = [...financeTabs, ...operationsTabs, 'wholesale', 'inventory'];
const tabs = [['overview', 'Overview', LayoutDashboard], ['inventory', 'Inventory', Boxes], ['sales', 'Daily sales', ReceiptText], ['udhari', 'Udhari ledger', HandCoins], ['monthly', 'Monthly sales', BarChart3], ['top-products', 'Top products', Trophy], ['bills', 'Bills & receipts', ReceiptText], ['suppliers', 'Supplier dues', Truck], ['shop', 'Shop expenses', Store], ['expenses', 'Salary & rent', HandCoins], ['contacts', 'Business contacts', UsersRound], ['products', 'Products', Package], ['wholesale', 'Wholesale', Warehouse], ['blogs', 'Spice journal', BookOpen], ['messages', 'Inbox', Inbox], ['subscribers', 'Newsletter', Mail], ['users', 'Team & accounts', UsersRound]];
const blankProduct = { name: '', subtitle: '', description: '', category: 'Everyday essentials', price: '', weight: '100 g', stock: 0, image: '/images/haldi.webp', badge: '', featured: false, active: true };
const blankPost = { title: '', excerpt: '', category: 'Kitchen stories', content: '', image: '/images/story.webp', published: false };

export function Admin() {
  const { user, authLoading, logout, notify, refreshProducts } = useStore();
  const [tab, setTab] = useState('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState(null);
  const [remove, setRemove] = useState(null);
  const [busy, setBusy] = useState(false);
  const [financeRevision, setFinanceRevision] = useState(0);
  const [link, setLink] = useState(null);
  const navigate = useNavigate();
  // Opens another admin tab, optionally with filters (e.g. Monthly sales -> that month's Daily sales).
  const openTab = (key, params) => { setTab(key); setData(null); setSidebarOpen(false); setLink(params ? { params, nonce: Date.now() } : null); };
  const load = useCallback(async () => {
    if (!user || user.role === 'customer') return;
    if (externalTabs.includes(tab)) { setLoading(false); setData(null); setError(''); return; }
    setLoading(true); setError('');
    try { setData(await api(`/admin/${tab}`)); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [tab, user]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const closeOnEscape = event => { if (event.key === 'Escape') setSidebarOpen(false); };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [sidebarOpen]);
  if (authLoading) return <section className="section container empty-state">Opening the team dashboard…</section>;
  if (!user) return <section className="admin-gate container"><ShieldCheck size={45} strokeWidth={1} /><p className="eyebrow">THE MASALOO TEAM</p><h1>A little behind<br /><em>the scenes.</em></h1><p>Sign in with your team account to manage the store.</p><Link to="/account?next=admin" className="button gold">Team sign in <ArrowRight size={16} /></Link><div className="setup-note"><strong>Setting up for the first time?</strong><p>Connect MongoDB in <code>.env</code> and run <code>npm run seed:admin</code> to create your owner account. Setup steps are in the project README.</p></div></section>;
  if (user.role === 'customer') return <section className="admin-gate container"><ShieldCheck size={45} strokeWidth={1} /><h1>Team access.</h1><p>Your account is a customer account. A store owner can assign a team role.</p><Link to="/shop" className="button gold">Back to the shop <ArrowRight size={16} /></Link></section>;
  const visibleTabs = tabs.filter(([key]) => user.role === 'editor' ? ['overview', 'blogs'].includes(key) : user.role === 'manager' ? key !== 'users' : true);
  async function deleteItem() {
    setBusy(true);
    try { await api(`/admin/${tab}/${remove.id}`, { method: 'DELETE' }); setRemove(null); notify('Item deleted.'); await load(); if (tab === 'products') await refreshProducts(); }
    catch (e) { setError(e.message); setRemove(null); }
    finally { setBusy(false); }
  }
  async function changeRole(id, role) {
    setBusy(true);
    try { await api(`/admin/users/${id}/role`, { method: 'PATCH', body: { role } }); notify('Account role updated.'); await load(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <section className="admin-shell container">
      {sidebarOpen && <button className="admin-drawer-backdrop" onClick={() => setSidebarOpen(false)} aria-label="Close admin menu" />}
      <aside className={`admin-sidebar${sidebarOpen ? ' is-open' : ''}`} id="admin-sidebar-navigation" aria-label="Admin sidebar">
        <button className="admin-sidebar-close icon-button" onClick={() => setSidebarOpen(false)} aria-label="Close admin menu"><X size={20} /></button>
        <p className="eyebrow">THE SPICE DESK</p>
        <h2>Your store,<br />beautifully managed.</h2>
        <div className="admin-profile"><span>{user.name.charAt(0).toUpperCase()}</span><div><strong>{user.name}</strong><small>{user.role}</small></div></div>
        <nav aria-label="Admin navigation">{visibleTabs.map(([key, label, Icon]) => <button className={tab === key ? 'active' : ''} key={key} onClick={() => openTab(key)}><Icon size={18} />{label}</button>)}</nav>
        <Link to="/shop" className="admin-store-link">View storefront <ArrowUpRight size={15} /></Link>
        <button className="text-link" onClick={async () => { try { await logout(); navigate('/admin/login'); } catch (e) { setError(e.message); } }}>Sign out <LogOut size={14} /></button>
      </aside>
      <div className="admin-main">
        <div className="admin-heading">
          <div>
            <nav className="admin-breadcrumb" aria-label="Breadcrumb"><button onClick={() => openTab('overview')}>Admin</button><span aria-hidden="true">/</span><span aria-current="page">{tabs.find(t => t[0] === tab)?.[1]}</span></nav>
            <h1 className={tab === 'overview' ? 'admin-greeting' : undefined}>{tab === 'overview' ? `Hello, ${user.name.split(' ')[0]}.` : tabs.find(t => t[0] === tab)?.[1]}</h1>
          </div>
          <div className="admin-heading-actions">
            <button className="icon-button admin-menu-toggle" onClick={() => setSidebarOpen(true)} aria-label="Open admin menu" aria-controls="admin-sidebar-navigation" aria-expanded={sidebarOpen}><Menu size={20} /></button>
            {tab !== 'overview' && <button className="icon-button" onClick={externalTabs.includes(tab) ? () => setFinanceRevision(v => v + 1) : load} disabled={loading} aria-label="Refresh dashboard"><RefreshCw size={18} /></button>}
            {['products', 'blogs'].includes(tab) && <button className="button gold" onClick={() => setEdit({ ...(tab === 'products' ? blankProduct : blankPost) })}><Plus size={15} />{tab === 'products' ? 'Add a spice' : 'Write a story'}</button>}
          </div>
        </div>
        {error && <p className="notice error" role="alert">{error}</p>}
        {financeTabs.includes(tab) && <Suspense fallback={<div className="admin-loading">Opening sales management…</div>}><FinanceModule key={`${tab}-${link?.nonce || 0}`} mode={tab} revision={financeRevision} link={link?.params} onNavigate={openTab} /></Suspense>}
        {operationsTabs.includes(tab) && <Suspense fallback={<div className="admin-loading">Opening business records?</div>}><Operations key={`${tab}-${link?.nonce || 0}`} mode={tab} revision={financeRevision} link={link?.params} /></Suspense>}
        {tab === 'inventory' && <Suspense fallback={<div className="admin-loading">Opening inventory…</div>}><Inventory revision={financeRevision} onNavigate={openTab} /></Suspense>}
        {tab === 'wholesale' && <Suspense fallback={<div className="admin-loading">Opening wholesale management?</div>}><WholesaleAdmin revision={financeRevision} /></Suspense>}
        {loading ? <div className="admin-loading">Opening your spice desk…</div> : data && <>
    {tab === 'overview' && <AdminOverview data={data} visibleTabs={visibleTabs} setTab={openTab} role={user.role} revision={financeRevision} />}
    {tab === 'products' && <><p className="muted admin-caption">Manage prices, local images, and visibility. Stock follows Inventory; a stock change here is recorded there as a correction.</p><div className="table-wrap"><table><thead><tr><th>Spice</th><th>Price</th><th>Stock</th><th>Status</th><th>Actions</th></tr></thead><tbody>{data.products.map(p => <tr key={p.id}><td><div className="table-product"><img src={p.image} alt="" /><div><strong>{p.name}</strong><small>{p.category} · {p.weight}</small></div></div></td><td>{money(p.price)}</td><td><span className={p.stock < 10 ? 'low-stock' : ''}>{p.stock}</span></td><td><span className={`status-tag ${p.active ? 'live' : ''}`}>{p.active ? 'Live' : 'Hidden'}</span></td><td><div className="table-actions"><button className="icon-button" aria-label={`Edit ${p.name}`} onClick={() => setEdit(p)}><Pencil size={16} /></button><button className="icon-button danger" aria-label={`Delete ${p.name}`} onClick={() => setRemove(p)}><Trash2 size={16} /></button></div></td></tr>)}</tbody></table>{!data.products.length && <p className="empty-state">Your first spice is waiting to be added.</p>}</div></>}
    {tab === 'blogs' && <><p className="muted admin-caption">A new idea every day. Save drafts or publish stories to the spice journal.</p><div className="admin-posts">{data.posts.map(p => <article key={p.id}><img src={p.image} alt="" /><div><span className={`status-tag ${p.published ? 'live' : ''}`}>{p.published ? 'Published' : 'Draft'}</span><h3>{p.title}</h3><p className="muted">{date(p.createdAt)} · {p.category}</p></div><div className="table-actions">{p.published && <Link className="icon-button" to={`/blog/${p.id}`} aria-label={`View ${p.title}`}><Eye size={17} /></Link>}<button className="icon-button" onClick={() => setEdit(p)} aria-label={`Edit ${p.title}`}><Pencil size={16} /></button><button className="icon-button danger" onClick={() => setRemove(p)} aria-label={`Delete ${p.title}`}><Trash2 size={16} /></button></div></article>)}{!data.posts.length && <p className="empty-state">Every kitchen has a story. Start with yours.</p>}</div></>}
    {tab === 'messages' && <div className="inbox-list">{data.messages.map(m => <article key={m._id}><div><h3>{m.subject}</h3><span>{date(m.createdAt)}</span></div><p className="message-sender">{m.name} · <a href={`mailto:${m.email}`}>{m.email}</a><button className="icon-button danger" aria-label={`Delete message from ${m.name}`} title="Delete message" onClick={() => setRemove({ id: m._id, name: `The message “${m.subject}” from ${m.name}` })}><Trash2 size={15} /></button></p><p className="message-body">{m.message}</p></article>)}{!data.messages.length && <div className="empty-state"><Inbox size={40} strokeWidth={1} /><h2>A quiet inbox.</h2><p>Customer messages from the contact page will appear here.</p></div>}</div>}
    {tab === 'subscribers' && <><div className="admin-caption-row"><p className="muted admin-caption">{data.subscribers.length} people joined from the newsletter form. Export the list to use it in your email tool.</p><ExportButton filename="newsletter-subscribers.csv" headings={['Email', 'Joined']} rows={data.subscribers.map(s => [s.email, s.createdAt.slice(0, 10)])} /></div><div className="table-wrap"><table><thead><tr><th>Email</th><th>Joined</th><th>Actions</th></tr></thead><tbody>{data.subscribers.map(s => <tr key={s._id}><td><a href={`mailto:${s.email}`}>{s.email}</a></td><td>{date(s.createdAt)}</td><td><button className="icon-button danger" aria-label={`Remove subscriber ${s.email}`} title="Remove" onClick={() => setRemove({ id: s._id, name: `The subscriber ${s.email}` })}><Trash2 size={15} /></button></td></tr>)}</tbody></table>{!data.subscribers.length && <div className="empty-state"><Mail size={40} strokeWidth={1} /><h2>No subscribers yet.</h2><p>Emails from the newsletter form will appear here.</p></div>}</div></>}
    {tab === 'users' && <><div className="notice"><ShieldCheck size={24} /><p>New team registrations await approval. Assign a manager or editor role to approve access. Store customers remain separate, and owner accounts are protected.</p></div><div className="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Actions</th></tr></thead><tbody>{data.users.map(u => <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>{u.role === 'owner' ? <span className="status-tag live">Owner</span> : <select aria-label={`Role for ${u.name}`} value={u.role} disabled={busy} onChange={e => changeRole(u.id, e.target.value)}>{u.role === 'pending' && <option value="pending" disabled>Awaiting approval</option>}<option value="customer">Customer</option><option value="manager">Manager</option><option value="editor">Editor</option></select>}</td><td>{u.role !== 'owner' && u.id !== user.id && <button className="icon-button danger" aria-label={`Delete account ${u.name}`} title="Delete account" disabled={busy} onClick={() => setRemove({ id: u.id, name: `The account for ${u.name} (${u.email})` })}><Trash2 size={15} /></button>}</td></tr>)}</tbody></table></div><div className="role-guide"><p><strong>Manager</strong> Products, prices, stock, journal, and inbox.</p><p><strong>Editor</strong> Journal posts and publishing.</p><p><strong>Customer</strong> Public storefront and personal account.</p></div></>}
    </>}</div>{edit && <EditorDialog type={tab} item={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); notify('Your changes are saved.'); await load(); if (tab === 'products') await refreshProducts(); }} />}{remove && <Dialog title="Delete this item?" onClose={() => !busy && setRemove(null)}><p className="muted">{['messages', 'users', 'subscribers'].includes(tab) ? `${remove.name} will be deleted.` : `“${remove.name || remove.title}” will be removed from the store.`} This action cannot be undone.</p><div className="dialog-buttons"><button className="button outline" disabled={busy} onClick={() => setRemove(null)}>Keep it</button><button className="button delete-button" disabled={busy} onClick={deleteItem}>{busy ? 'Deleting…' : 'Delete item'}<Trash2 size={15} /></button></div></Dialog>}</section>;
}

function AdminOverview({ data, visibleTabs, setTab, role, revision }) {
  const metrics = [
    { label: 'Live spices', value: data.activeProducts, note: `${data.products} total in catalog`, Icon: Package },
    { label: 'Published stories', value: data.publishedPosts, note: `${data.draftPosts} unpublished`, Icon: BookOpen },
    { label: 'Inbox messages', value: data.messages, note: 'Contact form submissions', Icon: Inbox },
    { label: 'Newsletter readers', value: data.subscribers, note: 'Saved subscriber contacts', Icon: Mail },
  ];
  const attentionItems = [
    { tab: 'products', label: 'Low-stock spices', count: data.lowStock, detail: 'Active listings with fewer than 10 units', Icon: Package },
    { tab: 'blogs', label: 'Unpublished stories', count: data.draftPosts, detail: 'Drafts in your spice journal', Icon: BookOpen },
    { tab: 'messages', label: 'Contact submissions', count: data.messages, detail: 'Customer notes saved in your inbox', Icon: Inbox },
  ].filter(item => visibleTabs.some(([key]) => key === item.tab));
  const shortcuts = visibleTabs.filter(([key]) => key !== 'overview').slice(0, 4);

  return <section className="admin-overview">
    {['owner', 'manager'].includes(role) && <Suspense fallback={<div className="admin-loading">Loading your business summary…</div>}><FinanceModule mode="overview" revision={revision} onNavigate={setTab} /></Suspense>}
    <div className="overview-banner">
      <div className="overview-banner-copy">
        <p className="eyebrow">YOUR STORE AT A GLANCE</p>
        <h2>Every detail, in its place.</h2>
        <p>A clear snapshot of your catalog, journal, and customer connections.</p>
      </div>
      <div className="stat-grid overview-metrics">
        {metrics.map(({ label, value, note, Icon }) => <div className="stat-card" key={label}>
          <Icon size={19} strokeWidth={1.5} />
          <strong>{value}</strong>
          <span>{label}</span>
          <small>{note}</small>
        </div>)}
      </div>
    </div>
    <div className="overview-lower-grid">
      <section className="overview-panel">
        <div className="overview-panel-heading">
          <div><p className="eyebrow">STORE PULSE</p><h3>Needs your attention</h3></div>
          <span className="overview-panel-mark"><Leaf size={17} /></span>
        </div>
        <div className="overview-attention-list">
          {attentionItems.map(({ tab, label, count, detail, Icon }) => <button className="overview-attention-card" key={tab} onClick={() => setTab(tab)}>
            <span className="overview-attention-icon"><Icon size={18} /></span>
            <span className="overview-attention-copy"><strong>{label}</strong><small>{detail}</small></span>
            <span className="overview-attention-count">{count}</span>
            <ArrowRight className="overview-attention-arrow" size={15} />
          </button>)}
          {!attentionItems.length && <p className="overview-empty">No items need attention right now.</p>}
        </div>
      </section>
      <section className="overview-panel">
        <div className="overview-panel-heading">
          <div><p className="eyebrow">QUICK ACCESS</p><h3>Common tasks</h3></div>
          <span className="overview-panel-mark"><ArrowUpRight size={17} /></span>
        </div>
        <div className="overview-shortcuts">
          {shortcuts.map(([key, label, Icon]) => <button className="overview-shortcut" key={key} onClick={() => setTab(key)}>
            <span><Icon size={17} />{label}</span><ArrowRight size={15} />
          </button>)}
        </div>
      </section>
    </div>
    <div className="overview-role-note"><ShieldCheck size={17} /><span>Signed in as <strong>{role}</strong>. Your dashboard shows tools available to your team role.</span></div>
  </section>;
}

function EditorDialog({ type, item, onClose, onSaved }) {
  const [value, setValue] = useState(item);
  const [file, setFile] = useState(null);
  const [state, setState] = useState({ loading: false, error: '' });
  const product = type === 'products';
  const set = (key, val) => setValue(v => ({ ...v, [key]: val }));
  const input = (key, label, props = {}) => <label>{label}<input value={value[key]} onChange={e => set(key, e.target.value)} required {...props} /></label>;
  async function save(e) {
    e.preventDefault(); setState({ loading: true, error: '' });
    try {
      let image = value.image;
      if (file) { const form = new FormData(); form.append('image', file); image = (await api('/admin/upload', { method: 'POST', body: form })).image; }
      await api(`/admin/${type}${item.id ? `/${item.id}` : ''}`, { method: item.id ? 'PUT' : 'POST', body: { ...value, image } });
      await onSaved();
    } catch (e) { setState({ loading: false, error: e.message }); }
  }
  return <Dialog title={product ? (item.id ? 'Edit your spice' : 'Add a little flavour') : (item.id ? 'Edit your story' : 'A story worth sharing')} onClose={() => !state.loading && onClose()} className="editor-dialog"><form className="editor-form" onSubmit={save}>{product ? <>{input('name', 'Product name', { maxLength: 100 })}{input('subtitle', 'A short tagline', { maxLength: 160, required: false })}<label>Description<textarea rows={3} value={value.description} onChange={e => set('description', e.target.value)} maxLength={2000} required /></label><div className="form-row"><label>Collection<select value={value.category} onChange={e => set('category', e.target.value)}><option>Everyday essentials</option><option>Signature blends</option><option>Whole spices</option></select></label>{input('weight', 'Pack size', { maxLength: 30 })}</div><div className="form-row">{input('price', 'Price (₹)', { type: 'number', min: 1, max: 1000000, step: '0.01' })}{input('stock', 'Stock available', { type: 'number', min: 0, max: 1000000, step: 1 })}</div>{input('badge', 'Product badge (optional)', { maxLength: 40, required: false })}</> : <>{input('title', 'Story title', { maxLength: 160 })}{input('category', 'Category', { maxLength: 50 })}<label>A little introduction<textarea rows={2} maxLength={300} value={value.excerpt} onChange={e => set('excerpt', e.target.value)} required /></label><label>Your story<textarea className="story-editor" rows={10} maxLength={30000} value={value.content} onChange={e => set('content', e.target.value)} placeholder="Start a story. Separate paragraphs with a blank line." required /></label></>}
    <div className="image-editor"><img src={value.image} alt="Current selected image" /><div><label>Local image<select value={value.image} onChange={e => { set('image', e.target.value); setFile(null); }}><option value="/images/haldi.webp">Haldi powder</option><option value="/images/mirch.webp">Mirch powder</option><option value="/images/dhaniya.webp">Dhaniya powder</option><option value="/images/garam.webp">Garam masala</option><option value="/images/cumin.webp">Whole cumin</option><option value="/images/kitchen.webp">Kitchen masala</option><option value="/images/story.webp">Spice story</option>{value.image.startsWith('/uploads/') && <option value={value.image}>Uploaded image</option>}</select></label><label className="upload-label"><Upload size={14} />{file ? file.name : 'Or upload an image'}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => { const selected = e.target.files?.[0]; if (selected && selected.size > 5 * 1024 * 1024) { setState({ loading: false, error: 'Choose an image smaller than 5 MB.' }); e.target.value = ''; setFile(null); } else { setFile(selected); setState({ loading: false, error: '' }); } }} /></label><small className="muted">JPG, PNG or WebP · up to 5 MB · stored locally</small></div></div>
    <div className="checkbox-row">{product ? <><label><input type="checkbox" checked={value.active} onChange={e => set('active', e.target.checked)} />Visible in the shop</label><label><input type="checkbox" checked={value.featured} onChange={e => set('featured', e.target.checked)} />Featured on homepage</label></> : <label><input type="checkbox" checked={value.published} onChange={e => set('published', e.target.checked)} />Publish to the spice journal</label>}</div>{state.error && <p className="form-error" role="alert">{state.error}</p>}<div className="dialog-buttons"><button type="button" className="button outline" disabled={state.loading} onClick={onClose}>Cancel</button><button className="button gold" disabled={state.loading}>{state.loading ? 'Saving your changes…' : 'Save changes'}<ArrowRight size={15} /></button></div></form></Dialog>;
}
