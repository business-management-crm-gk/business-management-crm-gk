// Business Hub — finance, inventory, staff and infrastructure in one local app
const $ = s => document.querySelector(s);
const COLLS = ['customers','vendors','items','adjustments','invoices','bills','payments','expenses','accounts','transfers','employees','attendance','payroll','assets','maintenance'];
let db = {};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d + 'T00:00'); x.setDate(x.getDate() + n); return new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => Number(v) || 0;
const money = n => `${db.settings.currency} ${num(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const byId = (c, id) => db[c].find(r => r.id === id);
const nameOf = (c, id) => byId(c, id)?.name || '—';
const sum = (a, f) => a.reduce((s, x) => s + num(f(x)), 0);
const month = d => (d || '').slice(0, 7);
const fmtDate = d => d ? new Date(d + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const tag = (t, c) => `<span class="tag ${c || ''}">${esc(t)}</span>`;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 1800); }

const DEFAULT_SETTINGS = {
  name: 'My Business', address: '', phone: '', email: '', currency: 'PKR', tax: 0,
  invPrefix: 'INV-', billPrefix: 'BILL-', nextInv: 1, nextBill: 1, terms: 15,
  expenseCats: ['Rent', 'Utilities', 'Internet & Phone', 'Fuel & Travel', 'Office Supplies', 'Marketing', 'Software', 'Food & Refreshments', 'Repairs', 'Taxes & Fees', 'Other'],
  assetCats: ['Computers', 'Cameras & Gear', 'Furniture', 'Vehicles', 'Machinery', 'Building', 'Network', 'Other'],
  departments: ['Management', 'Operations', 'Sales', 'Production', 'Accounts', 'Support'],
};

// ---------- storage ----------
// On this PC (localhost) data goes to the local server's db.json; online it lives in the browser + the user's cloud.
const LOCAL_SERVER = ['localhost', '127.0.0.1'].includes(location.hostname);
async function load() {
  db = LOCAL_SERVER ? await (await fetch('/api/db')).json() : JSON.parse(localStorage.getItem('bh:db') || '{}');
  normalize();
}
async function persist() {
  if (!LOCAL_SERVER) { try { localStorage.setItem('bh:db', JSON.stringify(db)); return true; } catch { return false; } }
  const r = await fetch('/api/db', { method: 'PUT', body: JSON.stringify(db) }).catch(() => null);
  return !!(r && r.ok);
}
function normalize() {
  COLLS.forEach(c => (db[c] ||= []));
  db.settings = { ...DEFAULT_SETTINGS, ...(db.settings || {}) };
  if (!db.accounts.length) db.accounts.push({ id: uid(), name: 'Cash in Hand', type: 'Cash', opening: 0 }, { id: uid(), name: 'Bank Account', type: 'Bank', opening: 0 });
}
let saveTimer;
// touch = a real change by the user (marks it for cloud upload); false = just store locally
function save(touch = true) {
  if (touch) { db.updatedAt = Date.now(); localStorage.setItem('bh:pending', '1'); }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!(await persist())) toast(LOCAL_SERVER ? '⚠ Save failed — is the server running?' : '⚠ Save failed — browser storage is full');
    if (touch) gSyncSoon();
  }, 200);
}

// ---------- calculations ----------
function docTotals(d) {
  const sub = sum(d.lines || [], l => num(l.qty) * num(l.rate));
  const disc = sub * num(d.discount) / 100;
  const tax = (sub - disc) * num(d.tax) / 100;
  return { sub, disc, tax, total: sub - disc + tax };
}
const paidFor = id => sum(db.payments.filter(p => p.docId === id), p => p.amount);
const isLive = d => d.status !== 'draft' && d.status !== 'void';
function docBal(d) { return isLive(d) ? docTotals(d).total - paidFor(d.id) : 0; }
function docStatus(d) {
  if (!isLive(d)) return d.status;
  const t = docTotals(d).total, p = paidFor(d.id);
  if (t - p <= 0.005) return 'paid';
  if (d.due && d.due < today()) return 'overdue';
  return p > 0 ? 'partial' : 'unpaid';
}
const STATUS_CLS = { paid: 'ok', partial: 'warn', overdue: 'bad', unpaid: 'pri', draft: '', void: '' };
const receivable = cid => sum(db.invoices.filter(i => i.partyId === cid), docBal) - sum(db.payments.filter(p => p.type === 'in' && p.partyId === cid && !p.docId), p => p.amount);
const payable = vid => sum(db.bills.filter(b => b.partyId === vid), docBal) - sum(db.payments.filter(p => p.type === 'out' && p.partyId === vid && !p.docId), p => p.amount);
function stockOf(itemId) {
  const it = byId('items', itemId); if (!it || it.type === 'Service') return null;
  const q = (docs, sign) => sum(docs.filter(isLive), d => sum((d.lines || []).filter(l => l.itemId === itemId), l => l.qty)) * sign;
  return num(it.openingQty) + q(db.bills, 1) + q(db.invoices, -1) + sum(db.adjustments.filter(a => a.itemId === itemId), a => a.qty);
}
function accountTxns(accId) {
  const t = [];
  db.payments.filter(p => p.accountId === accId).forEach(p => t.push({ date: p.date, what: `${p.type === 'in' ? 'Payment from' : 'Payment to'} ${nameOf(p.type === 'in' ? 'customers' : 'vendors', p.partyId)}`, amt: p.type === 'in' ? num(p.amount) : -num(p.amount) }));
  db.expenses.filter(e => e.accountId === accId).forEach(e => t.push({ date: e.date, what: `Expense · ${e.category}${e.payee ? ' · ' + e.payee : ''}`, amt: -num(e.amount) }));
  db.payroll.filter(p => p.accountId === accId && p.status === 'Paid').forEach(p => t.push({ date: p.paidDate || p.month + '-28', what: `Salary · ${nameOf('employees', p.employeeId)} · ${p.month}`, amt: -num(p.net) }));
  db.maintenance.filter(m => m.accountId === accId && m.status === 'Done').forEach(m => t.push({ date: m.date, what: `Maintenance · ${nameOf('assets', m.assetId)}`, amt: -num(m.cost) }));
  db.transfers.forEach(x => { if (x.from === accId) t.push({ date: x.date, what: `Transfer to ${nameOf('accounts', x.to)}`, amt: -num(x.amount) }); if (x.to === accId) t.push({ date: x.date, what: `Transfer from ${nameOf('accounts', x.from)}`, amt: num(x.amount) }); });
  return t.sort((a, b) => a.date.localeCompare(b.date));
}
const accBal = id => num(byId('accounts', id)?.opening) + sum(accountTxns(id), t => t.amt);
function assetValue(a) {
  if (!a.purchaseDate || !num(a.life)) return num(a.cost);
  const yrs = (Date.now() - new Date(a.purchaseDate)) / 3.156e10;
  const salvage = num(a.salvage);
  return Math.round(Math.max(salvage, num(a.cost) - (num(a.cost) - salvage) * yrs / num(a.life)));
}
const inRange = (d, f, t) => d && d >= f && d <= t;
function pnl(f, t) {
  const income = sum(db.invoices.filter(i => isLive(i) && inRange(i.date, f, t)), i => docTotals(i).total);
  const exp = {};
  const add = (k, v) => (exp[k] = (exp[k] || 0) + num(v));
  db.bills.filter(b => isLive(b) && inRange(b.date, f, t)).forEach(b => add('Purchases (bills)', docTotals(b).total));
  db.expenses.filter(e => inRange(e.date, f, t)).forEach(e => add(e.category || 'Other', e.amount));
  db.payroll.filter(p => inRange(p.month + '-01', f.slice(0, 8) + '01', t)).forEach(p => add('Salaries', p.net));
  db.maintenance.filter(m => m.status === 'Done' && inRange(m.date, f, t)).forEach(m => add('Maintenance', m.cost));
  const totalExp = Object.values(exp).reduce((a, b) => a + b, 0);
  return { income, exp, totalExp, net: income - totalExp };
}

// ---------- schemas for generic lists/forms ----------
const METHODS = ['Cash', 'Bank transfer', 'Cheque', 'Card', 'JazzCash / Easypaisa', 'Other'];
const openDocs = (coll, rec) => () => db[coll].filter(d => isLive(d) && (docBal(d) > 0.005 || d.id === rec.docId) && (!rec.partyId || d.partyId === rec.partyId))
  .map(d => [d.id, `${d.number} · ${nameOf(coll === 'invoices' ? 'customers' : 'vendors', d.partyId)} · due ${money(docBal(d))}`]);
const payOnChange = coll => (form, k) => {
  if (k !== 'docId') return;
  const d = byId(coll, form.docId.value); if (!d) return;
  form.partyId.value = d.partyId; form.amount.value = Math.round(docBal(d) * 100) / 100;
};
const S = {
  customers: { title: 'Customers', one: 'Customer', fields: [{ k: 'name', l: 'Name', req: 1 }, { k: 'company', l: 'Company' }, { k: 'phone', l: 'Phone' }, { k: 'email', l: 'Email' }, { k: 'address', l: 'Address', t: 'textarea', full: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Name'], ['company', 'Company'], ['phone', 'Phone'], [r => money(receivable(r.id)), 'Receivable', 'n']],
    inUse: r => db.invoices.some(i => i.partyId === r.id) && 'This customer has invoices.',
    extra: r => partyStatement('invoices', r) },
  vendors: { title: 'Vendors', one: 'Vendor', fields: [{ k: 'name', l: 'Name', req: 1 }, { k: 'company', l: 'Company' }, { k: 'phone', l: 'Phone' }, { k: 'email', l: 'Email' }, { k: 'address', l: 'Address', t: 'textarea', full: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Name'], ['company', 'Company'], ['phone', 'Phone'], [r => money(payable(r.id)), 'Payable', 'n']],
    inUse: r => db.bills.some(i => i.partyId === r.id) && 'This vendor has bills.',
    extra: r => partyStatement('bills', r) },
  items: { title: 'Items & Stock', one: 'Item', fields: [{ k: 'name', l: 'Name', req: 1 }, { k: 'sku', l: 'SKU / Code' }, { k: 'type', l: 'Type', t: 'select', o: ['Goods', 'Service'] }, { k: 'unit', l: 'Unit', def: () => 'pcs' }, { k: 'category', l: 'Category' }, { k: 'price', l: 'Selling price', t: 'number' }, { k: 'cost', l: 'Cost price', t: 'number' }, { k: 'openingQty', l: 'Opening stock', t: 'number' }, { k: 'reorder', l: 'Reorder level', t: 'number' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Item'], ['sku', 'SKU'], ['category', 'Category'], [r => stockOf(r.id) ?? '—', 'In stock', 'n'], [r => money(r.price), 'Price', 'n'], [r => money(r.cost), 'Cost', 'n'],
      [r => { const s = stockOf(r.id); return s === null ? tag('service') : s <= 0 ? tag('out of stock', 'bad') : s <= num(r.reorder) ? tag('low', 'warn') : tag('ok', 'ok'); }, 'Status']],
    inUse: r => (db.invoices.concat(db.bills).some(d => (d.lines || []).some(l => l.itemId === r.id)) || db.adjustments.some(a => a.itemId === r.id)) && 'This item is used in invoices, bills or adjustments.',
    extra: r => r.id && stockOf(r.id) !== null ? `<h3 style="margin-top:16px">Stock value: ${money(stockOf(r.id) * num(r.cost))}</h3>` : '' },
  adjustments: { title: 'Stock Adjustments', one: 'Adjustment', fields: [{ k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'itemId', l: 'Item', t: 'ref', ref: 'items', req: 1, filter: i => i.type !== 'Service' }, { k: 'qty', l: 'Quantity (+ add / − remove)', t: 'number', req: 1 }, { k: 'reason', l: 'Reason', t: 'select', o: ['Stock count', 'Damaged', 'Lost / Stolen', 'Used internally', 'Returned', 'Other'] }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [[r => fmtDate(r.date), 'Date'], [r => nameOf('items', r.itemId), 'Item'], [r => (r.qty > 0 ? '+' : '') + r.qty, 'Qty', 'n'], ['reason', 'Reason']], sort: 'date' },
  paymentsIn: { coll: 'payments', title: 'Payments Received', one: 'Payment Received', filter: r => r.type === 'in', defaults: { type: 'in' }, sort: 'date',
    fields: [{ k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'partyId', l: 'Customer', t: 'ref', ref: 'customers', req: 1 }, { k: 'docId', l: 'Against invoice (optional)', t: 'select', o: rec => openDocs('invoices', rec)() }, { k: 'amount', l: 'Amount', t: 'number', req: 1 }, { k: 'accountId', l: 'Deposit to', t: 'ref', ref: 'accounts', req: 1 }, { k: 'method', l: 'Method', t: 'select', o: METHODS }, { k: 'reference', l: 'Reference #' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    onChange: payOnChange('invoices'), validate: r => num(r.amount) <= 0 && 'Amount must be more than 0',
    cols: [[r => fmtDate(r.date), 'Date'], [r => nameOf('customers', r.partyId), 'Customer'], [r => byId('invoices', r.docId)?.number || 'Advance', 'Invoice'], ['method', 'Method'], [r => nameOf('accounts', r.accountId), 'Account'], [r => money(r.amount), 'Amount', 'n']] },
  paymentsOut: { coll: 'payments', title: 'Payments Made', one: 'Payment Made', filter: r => r.type === 'out', defaults: { type: 'out' }, sort: 'date',
    fields: [{ k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'partyId', l: 'Vendor', t: 'ref', ref: 'vendors', req: 1 }, { k: 'docId', l: 'Against bill (optional)', t: 'select', o: rec => openDocs('bills', rec)() }, { k: 'amount', l: 'Amount', t: 'number', req: 1 }, { k: 'accountId', l: 'Paid from', t: 'ref', ref: 'accounts', req: 1 }, { k: 'method', l: 'Method', t: 'select', o: METHODS }, { k: 'reference', l: 'Reference #' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    onChange: payOnChange('bills'), validate: r => num(r.amount) <= 0 && 'Amount must be more than 0',
    cols: [[r => fmtDate(r.date), 'Date'], [r => nameOf('vendors', r.partyId), 'Vendor'], [r => byId('bills', r.docId)?.number || 'Advance', 'Bill'], ['method', 'Method'], [r => nameOf('accounts', r.accountId), 'Account'], [r => money(r.amount), 'Amount', 'n']] },
  expenses: { title: 'Expenses', one: 'Expense', sort: 'date',
    fields: [{ k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'category', l: 'Category', t: 'select', o: () => db.settings.expenseCats, req: 1 }, { k: 'amount', l: 'Amount', t: 'number', req: 1 }, { k: 'accountId', l: 'Paid from', t: 'ref', ref: 'accounts', req: 1 }, { k: 'payee', l: 'Paid to' }, { k: 'reference', l: 'Reference / receipt #' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [[r => fmtDate(r.date), 'Date'], ['category', 'Category'], ['payee', 'Paid to'], [r => nameOf('accounts', r.accountId), 'Account'], [r => money(r.amount), 'Amount', 'n']] },
  accounts: { title: 'Cash & Bank', one: 'Account', fields: [{ k: 'name', l: 'Account name', req: 1 }, { k: 'type', l: 'Type', t: 'select', o: ['Cash', 'Bank', 'Mobile wallet', 'Card', 'Other'] }, { k: 'number', l: 'Account number / IBAN (optional)' }, { k: 'opening', l: 'Opening balance', t: 'number' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Account'], ['type', 'Type'], [r => money(accBal(r.id)), 'Balance', 'n']],
    inUse: r => accountTxns(r.id).length && 'This account has transactions.',
    extra: r => r.id ? `<h3 style="margin-top:18px">Transactions</h3>${table([[t => fmtDate(t.date), 'Date'], ['what', 'Details'], [t => money(t.amt), 'Amount', 'n']], accountTxns(r.id).reverse())}` : '' },
  transfers: { title: 'Transfers', one: 'Transfer', sort: 'date', fields: [{ k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'amount', l: 'Amount', t: 'number', req: 1 }, { k: 'from', l: 'From account', t: 'ref', ref: 'accounts', req: 1 }, { k: 'to', l: 'To account', t: 'ref', ref: 'accounts', req: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    validate: r => r.from === r.to && 'From and To must be different accounts.',
    cols: [[r => fmtDate(r.date), 'Date'], [r => nameOf('accounts', r.from), 'From'], [r => nameOf('accounts', r.to), 'To'], [r => money(r.amount), 'Amount', 'n']] },
  employees: { title: 'Staff', one: 'Employee', fields: [{ k: 'name', l: 'Full name', req: 1 }, { k: 'designation', l: 'Designation' }, { k: 'department', l: 'Department', t: 'select', o: () => db.settings.departments }, { k: 'phone', l: 'Phone' }, { k: 'email', l: 'Email' }, { k: 'joinDate', l: 'Joining date', t: 'date' }, { k: 'salary', l: 'Monthly salary', t: 'number' }, { k: 'status', l: 'Status', t: 'select', o: ['Active', 'On leave', 'Left'] }, { k: 'address', l: 'Address', t: 'textarea', full: 1 }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Name'], ['designation', 'Designation'], ['department', 'Department'], ['phone', 'Phone'], [r => money(r.salary), 'Salary', 'n'], [r => { const a = attSummary(r.id, month(today())); return a.days ? `${a.P}/${a.days} present` : '—'; }, 'This month'], [r => tag(r.status || 'Active', r.status === 'Left' ? 'bad' : r.status === 'On leave' ? 'warn' : 'ok'), 'Status']],
    inUse: r => (db.payroll.some(p => p.employeeId === r.id)) && 'This employee has payroll records. Set status to "Left" instead.',
    extra: r => r.id ? `<h3 style="margin-top:18px">Assets assigned</h3>${table([['name', 'Asset'], ['tag', 'Tag'], ['location', 'Location']], db.assets.filter(a => a.assignedTo === r.id))}` : '' },
  payroll: { title: 'Payroll', one: 'Payroll entry', fields: [{ k: 'month', l: 'Month', t: 'month', def: () => month(today()), req: 1 }, { k: 'employeeId', l: 'Employee', t: 'ref', ref: 'employees', req: 1 }, { k: 'basic', l: 'Basic salary', t: 'number' }, { k: 'allowances', l: 'Allowances / bonus', t: 'number' }, { k: 'deductions', l: 'Deductions (absences, advances)', t: 'number' }, { k: 'status', l: 'Status', t: 'select', o: ['Unpaid', 'Paid'] }, { k: 'paidDate', l: 'Paid on', t: 'date' }, { k: 'accountId', l: 'Paid from', t: 'ref', ref: 'accounts' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    validate: r => r.status === 'Paid' && !r.accountId && 'Choose the account the salary was paid from.',
    beforeSave: r => { r.net = num(r.basic) + num(r.allowances) - num(r.deductions); if (r.status === 'Paid' && !r.paidDate) r.paidDate = today(); } },
  assets: { title: 'Assets & Equipment', one: 'Asset', fields: [{ k: 'name', l: 'Asset name', req: 1 }, { k: 'tag', l: 'Asset tag / serial' }, { k: 'category', l: 'Category', t: 'select', o: () => db.settings.assetCats }, { k: 'location', l: 'Location / site' }, { k: 'assignedTo', l: 'Assigned to', t: 'ref', ref: 'employees' }, { k: 'status', l: 'Condition', t: 'select', o: ['In use', 'In storage', 'Under repair', 'Retired'] }, { k: 'purchaseDate', l: 'Purchase date', t: 'date' }, { k: 'cost', l: 'Purchase cost', t: 'number' }, { k: 'life', l: 'Useful life (years)', t: 'number' }, { k: 'salvage', l: 'Salvage value', t: 'number' }, { k: 'vendorId', l: 'Bought from', t: 'ref', ref: 'vendors' }, { k: 'warranty', l: 'Warranty until', t: 'date' }, { k: 'notes', l: 'Notes', t: 'textarea', full: 1 }],
    cols: [['name', 'Asset'], ['tag', 'Tag'], ['category', 'Category'], ['location', 'Location'], [r => nameOf('employees', r.assignedTo), 'Assigned to'], [r => money(r.cost), 'Cost', 'n'], [r => money(assetValue(r)), 'Current value', 'n'], [r => tag(r.status || 'In use', r.status === 'Under repair' ? 'warn' : r.status === 'Retired' ? 'bad' : 'ok'), 'Condition']],
    inUse: r => db.maintenance.some(m => m.assetId === r.id) && 'This asset has maintenance records. Mark it "Retired" instead.',
    extra: r => r.id ? `<h3 style="margin-top:18px">Maintenance history</h3>${table([[m => fmtDate(m.date), 'Date'], ['type', 'Type'], ['status', 'Status'], [m => money(m.cost), 'Cost', 'n']], db.maintenance.filter(m => m.assetId === r.id))}` : '' },
  maintenance: { title: 'Maintenance', one: 'Maintenance job', sort: 'date', fields: [{ k: 'assetId', l: 'Asset', t: 'ref', ref: 'assets', req: 1 }, { k: 'type', l: 'Type', t: 'select', o: ['Service', 'Repair', 'Inspection', 'Upgrade', 'Cleaning', 'Other'] }, { k: 'date', l: 'Date', t: 'date', def: today, req: 1 }, { k: 'status', l: 'Status', t: 'select', o: ['Scheduled', 'Done'] }, { k: 'cost', l: 'Cost', t: 'number' }, { k: 'accountId', l: 'Paid from', t: 'ref', ref: 'accounts' }, { k: 'vendorId', l: 'Done by (vendor)', t: 'ref', ref: 'vendors' }, { k: 'nextDue', l: 'Next service due', t: 'date' }, { k: 'notes', l: 'Work done / notes', t: 'textarea', full: 1 }],
    cols: [[r => fmtDate(r.date), 'Date'], [r => nameOf('assets', r.assetId), 'Asset'], ['type', 'Type'], [r => nameOf('vendors', r.vendorId), 'By'], [r => money(r.cost), 'Cost', 'n'], [r => fmtDate(r.nextDue), 'Next due'], [r => tag(r.status, r.status === 'Done' ? 'ok' : r.date < today() ? 'bad' : 'pri'), 'Status']] },
};

// ---------- generic table + form ----------
function cell(c, r) { const v = typeof c[0] === 'function' ? c[0](r) : esc(r[c[0]]); return `<td class="${c[2] || ''}">${v ?? ''}</td>`; }
function table(cols, rows, click) {
  if (!rows.length) return `<div class="tbl"><div class="empty">Nothing here yet.</div></div>`;
  return `<div class="tbl"><table><thead><tr>${cols.map(c => `<th class="${c[2] || ''}">${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr ${click ? `class="click" onclick="${click}('${r.id}')"` : ''}>${cols.map(c => cell(c, r)).join('')}</tr>`).join('')}</tbody></table></div>`;
}
let Q = '';
function listView(key) {
  const s = S[key], coll = s.coll || key;
  let rows = db[coll].filter(s.filter || (() => true));
  if (Q) rows = rows.filter(r => JSON.stringify(r).toLowerCase().includes(Q.toLowerCase()) || s.cols.some(c => typeof c[0] === 'function' && String(c[0](r)).toLowerCase().includes(Q.toLowerCase())));
  rows = s.sort ? rows.sort((a, b) => (b[s.sort] || '').localeCompare(a[s.sort] || '')) : rows.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  return `<div class="tools"><input placeholder="Search…" value="${esc(Q)}" oninput="Q=this.value;renderView()" id="q"></div>${table(s.cols, rows, `edit_${key}`)}`;
}
function options(f, rec) {
  if (f.t === 'ref') return db[f.ref].filter(f.filter || (() => true)).map(r => [r.id, r.name]);
  const o = typeof f.o === 'function' ? f.o(rec) : f.o;
  return o.map(x => Array.isArray(x) ? x : [x, x]);
}
function fieldHtml(f, rec) {
  const v = rec[f.k] ?? (f.def ? f.def() : '');
  let inp;
  if (f.t === 'textarea') inp = `<textarea name="${f.k}" rows="2">${esc(v)}</textarea>`;
  else if (f.t === 'select' || f.t === 'ref') {
    const opts = options(f, rec);
    inp = `<select name="${f.k}">${f.req && f.t === 'select' ? '' : '<option value="">—</option>'}${opts.map(([a, b]) => `<option value="${esc(a)}" ${a === v ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>`;
  } else inp = `<input name="${f.k}" type="${f.t || 'text'}" ${f.t === 'number' ? 'step="any"' : ''} value="${esc(v)}">`;
  return `<div class="${f.full ? 'full' : ''}"><label>${f.l}${f.req ? ' *' : ''}</label>${inp}</div>`;
}
function openModal(title, html) { $('#mTitle').textContent = title; $('#mBody').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); $('#mBody').innerHTML = ''; }
function openForm(key, id, preset = {}) {
  const s = S[key], coll = s.coll || key;
  const rec = id ? { ...byId(coll, id) } : { ...(s.defaults || {}), ...preset };
  openModal(`${id ? 'Edit' : 'New'} ${s.one}`, `<form id="gf" class="form" onsubmit="event.preventDefault();submitForm('${key}','${id || ''}')">${s.fields.map(f => fieldHtml(f, rec)).join('')}</form>
    <div class="foot">${id ? `<button class="del" style="margin-right:auto" onclick="delRec('${key}','${id}')">Delete</button>` : ''}<button onclick="closeModal()">Cancel</button><button class="pri" onclick="submitForm('${key}','${id || ''}')">Save</button></div>${s.extra ? s.extra(rec) : ''}`);
  if (s.onChange) $('#gf').addEventListener('change', e => s.onChange($('#gf'), e.target.name));
  $('#gf').querySelector('input,select')?.focus();
}
function submitForm(key, id) {
  const s = S[key], coll = s.coll || key, form = $('#gf');
  const r = id ? byId(coll, id) : { id: uid(), ...(s.defaults || {}) };
  const vals = {};
  for (const f of s.fields) {
    let v = form[f.k].value.trim();
    if (f.req && v === '') return toast(`${f.l} is required`);
    vals[f.k] = f.t === 'number' ? (v === '' ? '' : Number(v)) : v;
  }
  const err = s.validate?.({ ...r, ...vals }); if (err) return toast(err);
  Object.assign(r, vals); s.beforeSave?.(r);
  if (!id) db[coll].push(r);
  save(); closeModal(); renderView(); toast('Saved');
}
function delRec(key, id) {
  const s = S[key], coll = s.coll || key, r = byId(coll, id);
  const used = s.inUse?.(r); if (used) return toast(used);
  if (!confirm(`Delete this ${s.one.toLowerCase()}? This cannot be undone.`)) return;
  db[coll] = db[coll].filter(x => x.id !== id); save(); closeModal(); renderView(); toast('Deleted');
}
Object.keys(S).forEach(k => (window[`edit_${k}`] = id => openForm(k, id)));
function partyStatement(coll, r) {
  if (!r.id) return '';
  const docs = db[coll].filter(d => d.partyId === r.id).sort((a, b) => b.date.localeCompare(a.date));
  return `<h3 style="margin-top:18px">${coll === 'invoices' ? 'Invoices' : 'Bills'}</h3>${table([[d => fmtDate(d.date), 'Date'], ['number', 'Number'], [d => money(docTotals(d).total), 'Total', 'n'], [d => money(docBal(d)), 'Balance', 'n'], [d => tag(docStatus(d), STATUS_CLS[docStatus(d)]), 'Status']], docs)}`;
}

// ---------- invoices & bills ----------
const DOC = {
  invoices: { title: 'Invoices', one: 'Invoice', party: 'customers', partyL: 'Customer', rate: 'price', prefix: 'invPrefix', next: 'nextInv', statuses: ['sent', 'draft', 'void'], pay: 'paymentsIn' },
  bills: { title: 'Bills', one: 'Bill', party: 'vendors', partyL: 'Vendor', rate: 'cost', prefix: 'billPrefix', next: 'nextBill', statuses: ['open', 'void'], pay: 'paymentsOut' },
};
let DF = 'all';
function docList(kind) {
  const c = DOC[kind];
  let rows = db[kind].slice().sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number));
  if (DF !== 'all') rows = rows.filter(d => docStatus(d) === DF);
  if (Q) rows = rows.filter(d => (d.number + ' ' + nameOf(c.party, d.partyId)).toLowerCase().includes(Q.toLowerCase()));
  const sts = ['all', 'unpaid', 'partial', 'overdue', 'paid', ...(kind === 'invoices' ? ['draft'] : []), 'void'];
  const open = db[kind].filter(isLive);
  return `<div class="kpis">${kpi('Outstanding', money(sum(open, docBal)), 'hero', kind)}${kpi('Overdue', money(sum(open.filter(d => docStatus(d) === 'overdue'), docBal)), 'r', 'alert', 'color:var(--bad)')}${kpi('This month', money(sum(open.filter(d => month(d.date) === month(today())), d => docTotals(d).total)), 'b', 'reports')}</div>
  <div class="tools"><input placeholder="Search number or ${c.partyL.toLowerCase()}…" value="${esc(Q)}" oninput="Q=this.value;renderView()" id="q"><select onchange="DF=this.value;renderView()">${sts.map(s => `<option ${s === DF ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
  ${table([[d => fmtDate(d.date), 'Date'], ['number', c.one + ' #'], [d => esc(nameOf(c.party, d.partyId)), c.partyL], [d => fmtDate(d.due), 'Due'], [d => money(docTotals(d).total), 'Total', 'n'], [d => money(docBal(d)), 'Balance', 'n'], [d => tag(docStatus(d), STATUS_CLS[docStatus(d)]), 'Status']], rows, `openDoc_${kind}`)}`;
}
let ED = null;
function openDoc(kind, id) {
  const c = DOC[kind], st = db.settings;
  const d = id ? structuredClone(byId(kind, id)) : { partyId: '', number: st[c.prefix] + String(st[c.next]).padStart(4, '0'), date: today(), due: addDays(today(), num(st.terms)), status: c.statuses[0], tax: kind === 'invoices' ? num(st.tax) : 0, discount: 0, lines: [{ itemId: '', desc: '', qty: 1, rate: 0 }], notes: '' };
  ED = { kind, id, d };
  const partyOpts = db[c.party].map(p => `<option value="${p.id}" ${p.id === d.partyId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  openModal(`${id ? '' : 'New '}${c.one} ${id ? d.number : ''}`, `
  <div class="form">
    <div><label>${c.partyL} *</label><select id="e_party"><option value="">— choose —</option>${partyOpts}</select></div>
    <div><label>${c.one} #</label><input id="e_number" value="${esc(d.number)}"></div>
    <div><label>Date</label><input type="date" id="e_date" value="${d.date}"></div>
    <div><label>Due date</label><input type="date" id="e_due" value="${d.due || ''}"></div>
    <div><label>Status</label><select id="e_status">${c.statuses.map(s => `<option ${s === d.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div><label>Reference / PO #</label><input id="e_ref" value="${esc(d.ref || '')}"></div>
  </div>
  <div class="tbl" style="margin-top:14px"><table class="lines"><thead><tr><th style="width:24%">Item</th><th>Description</th><th class="n" style="width:80px">Qty</th><th class="n" style="width:110px">Rate</th><th class="n" style="width:110px">Amount</th><th style="width:30px"></th></tr></thead><tbody id="e_lines"></tbody></table></div>
  <button class="sm" style="margin-top:8px" onclick="ED.d.lines.push({itemId:'',desc:'',qty:1,rate:0});drawLines()">+ Add line</button>
  <div style="display:flex;gap:16px;align-items:flex-start;margin-top:8px">
    <div style="flex:1"><label>Notes</label><textarea id="e_notes" rows="3">${esc(d.notes || '')}</textarea></div>
    <div class="totals"><div><span>Subtotal</span><span id="t_sub"></span></div>
      <div><span>Discount % <input id="e_disc" type="number" step="any" style="width:60px;padding:2px 5px" value="${d.discount || 0}" oninput="ED.d.discount=this.value;drawTotals()"></span><span id="t_disc"></span></div>
      <div><span>Tax % <input id="e_tax" type="number" step="any" style="width:60px;padding:2px 5px" value="${d.tax || 0}" oninput="ED.d.tax=this.value;drawTotals()"></span><span id="t_tax"></span></div>
      <div class="g"><span>Total</span><span id="t_total"></span></div>
      ${id ? `<div><span>Paid</span><span>${money(paidFor(id))}</span></div><div class="g"><span>Balance</span><span>${money(docBal(byId(kind, id)))}</span></div>` : ''}</div>
  </div>
  <div class="foot">${id ? `<button class="del" style="margin-right:auto" onclick="delDoc()">Delete</button><button onclick="printDoc('${kind}','${id}')">Print / PDF</button>${isLive(d) && docBal(byId(kind, id)) > 0.005 ? `<button onclick="closeModal();openForm('${c.pay}','',{docId:'${id}',partyId:'${d.partyId}',amount:${Math.round(docBal(byId(kind, id)) * 100) / 100},accountId:'${db.accounts[0]?.id || ''}',method:'Cash'})">Record payment</button>` : ''}` : ''}
    <button onclick="closeModal()">Cancel</button><button class="pri" onclick="saveDoc()">Save</button></div>
  ${id ? `<h3 style="margin-top:18px">Payments</h3>${table([[p => fmtDate(p.date), 'Date'], ['method', 'Method'], [p => nameOf('accounts', p.accountId), 'Account'], [p => money(p.amount), 'Amount', 'n']], db.payments.filter(p => p.docId === id), `edit_${c.pay}`)}` : ''}`);
  drawLines();
}
Object.keys(DOC).forEach(k => (window[`openDoc_${k}`] = id => openDoc(k, id)));
function drawLines() {
  const c = DOC[ED.kind];
  const items = db.items.map(i => [i.id, i.name]);
  $('#e_lines').innerHTML = ED.d.lines.map((l, i) => `<tr>
    <td><select onchange="pickItem(${i},this.value)"><option value="">— custom —</option>${items.map(([a, b]) => `<option value="${a}" ${a === l.itemId ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></td>
    <td><input value="${esc(l.desc)}" oninput="ED.d.lines[${i}].desc=this.value"></td>
    <td><input class="n" type="number" step="any" value="${l.qty}" oninput="ED.d.lines[${i}].qty=Number(this.value);drawTotals()"></td>
    <td><input class="n" type="number" step="any" value="${l.rate}" oninput="ED.d.lines[${i}].rate=Number(this.value);drawTotals()"></td>
    <td class="n" id="la${i}"></td><td><button class="sm del" onclick="ED.d.lines.splice(${i},1);drawLines()">×</button></td></tr>`).join('');
  drawTotals();
}
function pickItem(i, itemId) {
  const it = byId('items', itemId), l = ED.d.lines[i]; l.itemId = itemId;
  if (it) { l.desc = it.name; l.rate = num(it[DOC[ED.kind].rate]); }
  drawLines();
}
function drawTotals() {
  ED.d.lines.forEach((l, i) => { const e = $('#la' + i); if (e) e.textContent = money(num(l.qty) * num(l.rate)); });
  const t = docTotals(ED.d);
  $('#t_sub').textContent = money(t.sub); $('#t_disc').textContent = '− ' + money(t.disc); $('#t_tax').textContent = money(t.tax); $('#t_total').textContent = money(t.total);
}
function saveDoc() {
  const { kind, id, d } = ED, c = DOC[kind], st = db.settings;
  Object.assign(d, { partyId: $('#e_party').value, number: $('#e_number').value.trim(), date: $('#e_date').value, due: $('#e_due').value, status: $('#e_status').value, ref: $('#e_ref').value.trim(), notes: $('#e_notes').value, discount: num($('#e_disc').value), tax: num($('#e_tax').value) });
  d.lines = d.lines.filter(l => l.itemId || l.desc || num(l.rate));
  if (!d.partyId) return toast(`Choose a ${c.partyL.toLowerCase()}`);
  if (!d.number || !d.date) return toast('Number and date are required');
  if (!d.lines.length) return toast('Add at least one line');
  if (db[kind].some(x => x.number === d.number && x.id !== id)) return toast(`${c.one} number ${d.number} already exists`);
  if (id) Object.assign(byId(kind, id), d);
  else { d.id = uid(); db[kind].push(d); st[c.next] = num(st[c.next]) + 1; }
  save(); closeModal(); renderView(); toast('Saved');
}
function delDoc() {
  const { kind, id } = ED;
  if (db.payments.some(p => p.docId === id)) return toast('Delete its payments first, or set status to void.');
  if (!confirm('Delete this document? This cannot be undone.')) return;
  db[kind] = db[kind].filter(x => x.id !== id); save(); closeModal(); renderView();
}
function printDoc(kind, id) {
  const d = byId(kind, id), c = DOC[kind], p = byId(c.party, d.partyId) || {}, st = db.settings, t = docTotals(d);
  openModal('', `<div class="doc"><div class="dh"><div><div style="font-size:18px;font-weight:700">${esc(st.name)}</div><div class="muted" style="white-space:pre-line">${esc(st.address)}\n${esc(st.phone)} ${esc(st.email)}</div></div>
    <div style="text-align:right"><div class="big">${c.one.toUpperCase()}</div><div># ${esc(d.number)}</div><div class="muted">Date: ${fmtDate(d.date)}${d.due ? '<br>Due: ' + fmtDate(d.due) : ''}</div></div></div>
    <div style="margin-bottom:18px"><div class="muted">${kind === 'invoices' ? 'Bill to' : 'From'}</div><b>${esc(p.name)}</b>${p.company ? '<br>' + esc(p.company) : ''}<div style="white-space:pre-line">${esc(p.address || '')}</div>${esc(p.phone || '')}</div>
    ${table([['desc', 'Description'], ['qty', 'Qty', 'n'], [l => money(l.rate), 'Rate', 'n'], [l => money(l.qty * l.rate), 'Amount', 'n']], d.lines)}
    <div class="totals"><div><span>Subtotal</span><span>${money(t.sub)}</span></div>${t.disc ? `<div><span>Discount (${d.discount}%)</span><span>− ${money(t.disc)}</span></div>` : ''}${t.tax ? `<div><span>Tax (${d.tax}%)</span><span>${money(t.tax)}</span></div>` : ''}<div class="g"><span>Total</span><span>${money(t.total)}</span></div><div><span>Paid</span><span>${money(paidFor(id))}</span></div><div class="g"><span>Balance due</span><span>${money(docBal(d))}</span></div></div>
    ${d.notes ? `<p class="muted" style="white-space:pre-line;margin-top:20px">${esc(d.notes)}</p>` : ''}
    <div class="foot noprint"><button onclick="openDoc('${kind}','${id}')">Back</button><button class="pri" onclick="document.body.classList.add('pdoc');print();document.body.classList.remove('pdoc')">Print / Save PDF</button></div></div>`);
}

// ---------- attendance & payroll ----------
let AD = today(), PM = month(today());
function attSummary(empId, m) {
  const r = db.attendance.filter(a => a.employeeId === empId && month(a.date) === m);
  const o = { P: 0, A: 0, L: 0, H: 0, days: r.length }; r.forEach(a => o[a.status]++); return o;
}
function setAtt(empId, status) {
  const r = db.attendance.find(a => a.employeeId === empId && a.date === AD);
  if (r && r.status === status) db.attendance = db.attendance.filter(a => a !== r);
  else if (r) r.status = status; else db.attendance.push({ id: uid(), date: AD, employeeId: empId, status });
  save(); renderView();
}
function allPresent() { db.employees.filter(e => (e.status || 'Active') === 'Active').forEach(e => { if (!db.attendance.find(a => a.employeeId === e.id && a.date === AD)) db.attendance.push({ id: uid(), date: AD, employeeId: e.id, status: 'P' }); }); save(); renderView(); }
function attendanceView() {
  const emps = db.employees.filter(e => (e.status || 'Active') !== 'Left');
  if (!emps.length) return `<div class="card empty">Add staff first, under Staff.</div>`;
  const L = { P: 'Present', A: 'Absent', L: 'Leave', H: 'Half day' };
  return `<div class="tools"><input type="date" value="${AD}" onchange="AD=this.value;renderView()"><button onclick="allPresent()">Mark all unmarked present</button><span class="muted">P = present · A = absent · L = leave · H = half day. Click again to clear.</span></div>
  <div class="tbl"><table><thead><tr><th>Employee</th><th>Designation</th><th>${fmtDate(AD)}</th></tr></thead><tbody>${emps.map(e => { const s = db.attendance.find(a => a.employeeId === e.id && a.date === AD)?.status; return `<tr><td>${esc(e.name)}</td><td class="muted">${esc(e.designation || '')}</td><td class="att">${'PALH'.split('').map(k => `<button class="sm ${k} ${s === k ? 'on' : ''}" title="${L[k]}" onclick="setAtt('${e.id}','${k}')">${k}</button>`).join(' ')}</td></tr>`; }).join('')}</tbody></table></div>
  <h3 style="margin-top:22px">Summary for ${new Date(AD + 'T00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h3>
  ${table([['name', 'Employee'], ...'PALH'.split('').map(k => [e => attSummary(e.id, month(AD))[k], L[k], 'n'])], emps)}`;
}
function genPayroll() {
  let n = 0;
  db.employees.filter(e => (e.status || 'Active') !== 'Left').forEach(e => {
    if (db.payroll.some(p => p.employeeId === e.id && p.month === PM)) return;
    const a = attSummary(e.id, PM), perDay = num(e.salary) / 30;
    const ded = Math.round((a.A + a.H * 0.5) * perDay);
    db.payroll.push({ id: uid(), month: PM, employeeId: e.id, basic: num(e.salary), allowances: 0, deductions: ded, net: num(e.salary) - ded, status: 'Unpaid', notes: ded ? `Auto: ${a.A} absent, ${a.H} half days` : '' }); n++;
  });
  save(); renderView(); toast(n ? `Created ${n} payroll entries` : 'Payroll for this month already exists');
}
function payrollView() {
  const rows = db.payroll.filter(p => p.month === PM);
  return `<div class="tools"><input type="month" value="${PM}" onchange="PM=this.value;renderView()"><button class="pri" onclick="genPayroll()">Generate payroll for this month</button><span class="muted">Deducts absences (salary ÷ 30 per day) from attendance. Edit any entry to adjust or mark paid.</span></div>
  <div class="kpis">${kpi('Total net pay', money(sum(rows, p => p.net)), 'hero', 'payroll')}${kpi('Paid', money(sum(rows.filter(p => p.status === 'Paid'), p => p.net)), 'g', 'up', 'color:var(--ok)')}${kpi('Unpaid', money(sum(rows.filter(p => p.status !== 'Paid'), p => p.net)), 'r', 'alert', 'color:var(--bad)')}</div>
  ${table([[p => esc(nameOf('employees', p.employeeId)), 'Employee'], [p => money(p.basic), 'Basic', 'n'], [p => money(p.allowances), 'Allowances', 'n'], [p => money(p.deductions), 'Deductions', 'n'], [p => '<b>' + money(p.net) + '</b>', 'Net pay', 'n'], [p => tag(p.status, p.status === 'Paid' ? 'ok' : 'warn'), 'Status'], [p => fmtDate(p.paidDate), 'Paid on']], rows, 'edit_payroll')}`;
}

// ---------- dashboard ----------
function dashboard() {
  const t = today(), m = month(t), first = m + '-01';
  const cash = sum(db.accounts, a => accBal(a.id));
  const recv = sum(db.invoices, docBal), pay = sum(db.bills, docBal);
  const p = pnl(first, t);
  const unpaidSal = sum(db.payroll.filter(x => x.status !== 'Paid'), x => x.net);
  const overdue = db.invoices.filter(d => docStatus(d) === 'overdue');
  const billsDue = db.bills.filter(d => docBal(d) > 0.005 && d.due && d.due <= addDays(t, 7));
  const low = db.items.filter(i => { const s = stockOf(i.id); return s !== null && s <= num(i.reorder); });
  const maint = db.maintenance.filter(x => x.status === 'Scheduled' && x.date <= addDays(t, 30)).concat(
    db.maintenance.filter(x => x.status === 'Done' && x.nextDue && x.nextDue <= addDays(t, 30) && !db.maintenance.some(y => y.assetId === x.assetId && y.date > x.date))
      .map(x => ({ ...x, date: x.nextDue, type: x.type + ' (next due)' })));
  const active = db.employees.filter(e => (e.status || 'Active') === 'Active');
  const todayAtt = db.attendance.filter(a => a.date === t);
  const months = [...Array(6)].map((_, i) => { const d = new Date(+m.slice(0, 4), +m.slice(5) - 6 + i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  const trend = months.map(mm => { const last = new Date(+mm.slice(0, 4), +mm.slice(5), 0).getDate(); const r = pnl(mm + '-01', mm + '-' + last); return { mm, ...r }; });
  const empty = !db.customers.length && !db.items.length && !db.employees.length && !db.invoices.length;
  return `${empty ? `<div class="card welcome"><h2>Welcome to Business Hub 👋</h2><p class="muted">Start by filling in your business details in <a href="#settings">Settings</a>${LOCAL_SERVER ? '' : ' and connecting your cloud storage'}, then add customers, items and staff. Or load demo data to explore (you can erase it later in Settings).</p><div class="tools" style="margin:0"><button class="pri" onclick="seedDemo()">Load demo data</button><button onclick="location.hash='settings'">Open Settings</button></div></div>` : ''}
  <div class="kpis">
    ${kpi('Cash & bank', money(cash), 'hero', 'wallet')}
    ${kpi('Receivables', money(recv), 'b', 'down')}
    ${kpi('Payables', money(pay), 'a', 'up')}
    ${kpi('Income this month', money(p.income), 'g', 'invoices')}
    ${kpi('Expenses this month', money(p.totalExp), 'r', 'expenses')}
    ${kpi('Net profit this month', money(p.net), p.net < 0 ? 'r' : 'g', 'reports', `color:${p.net < 0 ? 'var(--bad)' : 'var(--ok)'}`)}
  </div>
  <div class="grid2">
    <div class="card"><h3>Last 6 months</h3>${table([[r => new Date(r.mm + '-01T00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }), 'Month'], [r => money(r.income), 'Income', 'n'], [r => money(r.totalExp), 'Expenses', 'n'], [r => `<b style="color:${r.net < 0 ? 'var(--bad)' : 'var(--ok)'}">${money(r.net)}</b>`, 'Net', 'n']], trend)}</div>
    <div class="card"><h3>Overdue invoices (${overdue.length})</h3>${table([['number', '#'], [d => esc(nameOf('customers', d.partyId)), 'Customer'], [d => fmtDate(d.due), 'Due'], [d => money(docBal(d)), 'Balance', 'n']], overdue.slice(0, 6), 'openDoc_invoices')}</div>
    <div class="card"><h3>Bills due within 7 days (${billsDue.length})</h3>${table([['number', '#'], [d => esc(nameOf('vendors', d.partyId)), 'Vendor'], [d => fmtDate(d.due), 'Due'], [d => money(docBal(d)), 'Balance', 'n']], billsDue.slice(0, 6), 'openDoc_bills')}</div>
    <div class="card"><h3>Low stock (${low.length})</h3>${table([['name', 'Item'], [i => stockOf(i.id), 'In stock', 'n'], [i => i.reorder || 0, 'Reorder at', 'n']], low.slice(0, 6), 'edit_items')}</div>
    <div class="card"><h3>Maintenance in the next 30 days (${maint.length})</h3>${table([[x => fmtDate(x.date), 'Date'], [x => esc(nameOf('assets', x.assetId)), 'Asset'], ['type', 'Type']], maint.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6))}</div>
    <div class="card"><h3>Staff today</h3><p style="margin:0 0 8px">${active.length} active · ${todayAtt.filter(a => a.status === 'P').length} present · ${todayAtt.filter(a => a.status === 'A').length} absent · ${todayAtt.filter(a => a.status === 'L').length} on leave · ${active.length - todayAtt.length > 0 ? active.length - todayAtt.length : 0} not marked</p><p class="muted" style="margin:0">Unpaid salaries: <b>${money(unpaidSal)}</b></p><p style="margin:10px 0 0"><a href="#attendance">Mark attendance →</a></p></div>
  </div>`;
}

// ---------- reports ----------
let RF = new Date().getFullYear() + '-01-01', RT = today();
function reports() {
  const p = pnl(RF, RT), t = today();
  const age = coll => {
    const b = { Current: 0, '1–30': 0, '31–60': 0, '61–90': 0, '90+': 0 };
    db[coll].forEach(d => { const bal = docBal(d); if (bal <= 0.005) return; const late = d.due ? Math.floor((new Date(t) - new Date(d.due)) / 864e5) : 0; b[late <= 0 ? 'Current' : late <= 30 ? '1–30' : late <= 60 ? '31–60' : late <= 90 ? '61–90' : '90+'] += bal; });
    return `<div class="tbl"><table><thead><tr>${Object.keys(b).map(k => `<th class="n">${k}</th>`).join('')}<th class="n">Total</th></tr></thead><tbody><tr>${Object.values(b).map(v => `<td class="n">${money(v)}</td>`).join('')}<td class="n"><b>${money(Object.values(b).reduce((a, c) => a + c, 0))}</b></td></tr></tbody></table></div>`;
  };
  const goods = db.items.filter(i => i.type !== 'Service');
  const sales = {}; db.invoices.filter(i => isLive(i) && inRange(i.date, RF, RT)).forEach(i => (sales[i.partyId] = (sales[i.partyId] || 0) + docTotals(i).total));
  const top = Object.entries(sales).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, v]) => ({ id, name: nameOf('customers', id), v }));
  return `<div class="tools noprint"><label style="margin:0">From</label><input type="date" value="${RF}" onchange="RF=this.value;renderView()"><label style="margin:0">To</label><input type="date" value="${RT}" onchange="RT=this.value;renderView()"><button onclick="print()">Print</button></div>
  <div class="grid2">
  <div class="card"><h3>Profit & Loss · ${fmtDate(RF)} – ${fmtDate(RT)}</h3><div class="tbl"><table class="rep"><tbody>
    <tr class="h"><td>Income</td><td></td></tr><tr><td>Sales (invoiced)</td><td class="n">${money(p.income)}</td></tr>
    <tr class="h"><td>Expenses</td><td></td></tr>${Object.entries(p.exp).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${money(v)}</td></tr>`).join('') || '<tr><td class="muted">None</td><td></td></tr>'}
    <tr class="h"><td>Total expenses</td><td class="n">${money(p.totalExp)}</td></tr>
    <tr class="h"><td>Net profit</td><td class="n" style="color:${p.net < 0 ? 'var(--bad)' : 'var(--ok)'}">${money(p.net)}</td></tr></tbody></table></div></div>
  <div class="card"><h3>Balance summary (today)</h3><div class="tbl"><table class="rep"><tbody>
    <tr class="h"><td>Assets</td><td></td></tr>${db.accounts.map(a => `<tr><td>${esc(a.name)}</td><td class="n">${money(accBal(a.id))}</td></tr>`).join('')}
    <tr><td>Receivables</td><td class="n">${money(sum(db.invoices, docBal))}</td></tr>
    <tr><td>Inventory (at cost)</td><td class="n">${money(sum(goods, i => stockOf(i.id) * num(i.cost)))}</td></tr>
    <tr><td>Fixed assets (depreciated)</td><td class="n">${money(sum(db.assets.filter(a => a.status !== 'Retired'), assetValue))}</td></tr>
    <tr class="h"><td>Liabilities</td><td></td></tr><tr><td>Payables</td><td class="n">${money(sum(db.bills, docBal))}</td></tr><tr><td>Unpaid salaries</td><td class="n">${money(sum(db.payroll.filter(x => x.status !== 'Paid'), x => x.net))}</td></tr>
  </tbody></table></div></div></div>
  <div class="card"><h3>Receivables aging</h3>${age('invoices')}</div>
  <div class="card"><h3>Payables aging</h3>${age('bills')}</div>
  <div class="grid2"><div class="card"><h3>Top customers (period)</h3>${table([['name', 'Customer'], [r => money(r.v), 'Sales', 'n']], top)}</div>
  <div class="card"><h3>Inventory valuation</h3>${table([['name', 'Item'], [i => stockOf(i.id), 'Qty', 'n'], [i => money(i.cost), 'Cost', 'n'], [i => money(stockOf(i.id) * num(i.cost)), 'Value', 'n']], goods)}</div></div>`;
}

// ---------- settings ----------
function settingsView() {
  const s = db.settings;
  const f = (k, l, t = 'text', full) => `<div class="${full ? 'full' : ''}"><label>${l}</label>${t === 'textarea' ? `<textarea id="s_${k}" rows="2">${esc(Array.isArray(s[k]) ? s[k].join(', ') : s[k])}</textarea>` : `<input id="s_${k}" type="${t}" value="${esc(s[k])}">`}</div>`;
  return `<div class="card"><h3>Business</h3><div class="form">${f('name', 'Business name')}${f('phone', 'Phone')}${f('email', 'Email')}${f('currency', 'Currency code (e.g. PKR, USD)')}${f('address', 'Address (shown on invoices)', 'textarea', 1)}</div></div>
  <div class="card"><h3>Invoices & bills</h3><div class="form">${f('invPrefix', 'Invoice prefix')}${f('nextInv', 'Next invoice number', 'number')}${f('billPrefix', 'Bill prefix')}${f('nextBill', 'Next bill number', 'number')}${f('tax', 'Default tax % on invoices', 'number')}${f('terms', 'Default payment terms (days)', 'number')}</div></div>
  <div class="card"><h3>Lists (comma separated)</h3><div class="form">${f('expenseCats', 'Expense categories', 'textarea', 1)}${f('assetCats', 'Asset categories', 'textarea', 1)}${f('departments', 'Departments', 'textarea', 1)}</div></div>
  <div class="foot" style="justify-content:flex-start"><button class="pri" onclick="saveSettings()">Save settings</button></div>
  <div class="card" style="margin-top:20px"><h3>Cloud sync</h3>
  <p class="muted">Sign in with your own account and your data is kept in <b>your</b> cloud storage, synced on every change. On another computer, connect the same account to get the same data.</p>
  ${gConnected() ? `<p>☁ Connected to <b>${PROV[curProv()].name}</b>${localStorage.getItem(LSK.email) ? ' as <b>' + esc(localStorage.getItem(LSK.email)) + '</b>' : ''}. Auto-sync is on: every change is uploaded within seconds, and changes from your other devices are fetched every minute. File: <code>${curProv() === 'google' ? 'Business Hub Data.json' : (curProv() === 'microsoft' ? 'Apps › Business Hub › ' : 'Apps › Business Hub › ') + FILE}</code></p><div class="tools"><button class="pri" onclick="gSync()">Sync now</button><button class="del" onclick="cDisconnect()">Disconnect</button></div>` : ''}
  <div class="tools" style="margin-top:12px">${Object.keys(PROV).filter(p => CLOUD_IDS[p] && p !== curProv()).map(p => `<button class="pri" onclick="cConnect('${p}')">${gConnected() ? 'Switch to' : 'Connect'} ${PROV[p].name}</button>`).join('')}</div></div>
  <div class="card"><h3>Backup & data</h3><p class="muted">${LOCAL_SERVER ? 'Everything is saved on this computer in <code>tools\\business-hub\\data\\db.json</code>, with an automatic daily copy in <code>data\\backups</code>.' : 'Your data is kept in this browser and, when connected, in your own cloud storage. Download a backup from time to time.'}</p>
  <div class="tools"><button onclick="backup()">Download backup (.json)</button><label class="btn" style="margin:0;color:var(--ink);font-size:14px">Restore from backup<input type="file" accept=".json" style="display:none" onchange="restore(this.files[0])"></label><button class="del" onclick="eraseAll()">Erase all data</button></div></div>`;
}
function saveSettings() {
  const s = db.settings;
  ['name', 'phone', 'email', 'currency', 'address', 'invPrefix', 'billPrefix'].forEach(k => (s[k] = $('#s_' + k).value.trim()));
  ['nextInv', 'nextBill', 'tax', 'terms'].forEach(k => (s[k] = num($('#s_' + k).value)));
  ['expenseCats', 'assetCats', 'departments'].forEach(k => (s[k] = $('#s_' + k).value.split(',').map(x => x.trim()).filter(Boolean)));
  save(); render(); toast('Settings saved');
}
function backup() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(db, null, 1)], { type: 'application/json' })); a.download = `business-hub-backup-${today()}.json`; a.click(); }
function restore(file) {
  if (!file) return;
  file.text().then(t => { let d; try { d = JSON.parse(t); } catch { return toast('Not a valid backup file'); } if (!confirm('Replace ALL current data with this backup?')) return; db = d; COLLS.forEach(c => (db[c] ||= [])); db.settings = { ...DEFAULT_SETTINGS, ...(db.settings || {}) }; save(); render(); toast('Backup restored'); });
}
function eraseAll() {
  if (prompt('This deletes every record (a daily backup copy stays in data\\backups). Type ERASE to confirm.') !== 'ERASE') return;
  const st = db.settings; db = { settings: { ...st, nextInv: 1, nextBill: 1 } }; COLLS.forEach(c => (db[c] = []));
  db.accounts.push({ id: uid(), name: 'Cash in Hand', type: 'Cash', opening: 0 }, { id: uid(), name: 'Bank Account', type: 'Bank', opening: 0 });
  save(); location.hash = 'dashboard'; render(); toast('All data erased');
}

// ---------- demo data ----------
function seedDemo() {
  const t = today(), id = () => uid(), [cash, bank] = db.accounts;
  bank.opening = 250000; cash.opening = 40000;
  const cu = ['Al-Noor Traders', 'Hikmah Academy', 'Riverside Studio'].map((n, i) => ({ id: id(), name: n, phone: '0300-000000' + i, company: n }));
  const ve = ['City Electronics', 'Prime Supplies'].map(n => ({ id: id(), name: n }));
  const it = [['Video Editing (per reel)', 'Service', 0, 8000, 0], ['Camera Battery', 'Goods', 2500, 4000, 6], ['SD Card 128GB', 'Goods', 3000, 4500, 5], ['LED Panel Light', 'Goods', 9000, 13500, 2]].map(([n, ty, c, p, r]) => ({ id: id(), name: n, type: ty, cost: c, price: p, reorder: r, openingQty: ty === 'Goods' ? 8 : 0, unit: 'pcs', sku: n.slice(0, 3).toUpperCase() + '-01' }));
  db.customers.push(...cu); db.vendors.push(...ve); db.items.push(...it);
  const mk = (kind, party, d, due, lines, status) => { const c = DOC[kind], st = db.settings; const doc = { id: id(), partyId: party, number: st[c.prefix] + String(st[c.next]++).padStart(4, '0'), date: d, due, status, tax: 0, discount: 0, lines: lines.map(([i, q]) => ({ itemId: it[i].id, desc: it[i].name, qty: q, rate: kind === 'invoices' ? it[i].price : it[i].cost })) }; db[kind].push(doc); return doc; };
  const i1 = mk('invoices', cu[0].id, addDays(t, -40), addDays(t, -25), [[0, 6]], 'sent');
  const i2 = mk('invoices', cu[1].id, addDays(t, -12), addDays(t, 3), [[0, 4], [2, 2]], 'sent');
  mk('invoices', cu[2].id, addDays(t, -50), addDays(t, -20), [[3, 1], [1, 2]], 'sent');
  mk('invoices', cu[0].id, addDays(t, -3), addDays(t, 12), [[0, 10]], 'sent');
  const b1 = mk('bills', ve[0].id, addDays(t, -30), addDays(t, -15), [[1, 6], [2, 4]], 'open');
  mk('bills', ve[1].id, addDays(t, -5), addDays(t, 5), [[3, 2]], 'open');
  db.payments.push({ id: id(), type: 'in', date: addDays(t, -30), partyId: cu[0].id, docId: i1.id, amount: 48000, accountId: bank.id, method: 'Bank transfer' },
    { id: id(), type: 'in', date: addDays(t, -6), partyId: cu[1].id, docId: i2.id, amount: 20000, accountId: cash.id, method: 'Cash' },
    { id: id(), type: 'out', date: addDays(t, -14), partyId: ve[0].id, docId: b1.id, amount: docTotals(b1).total, accountId: bank.id, method: 'Bank transfer' });
  [['Rent', 60000, -20], ['Utilities', 14500, -10], ['Internet & Phone', 4500, -8], ['Software', 7000, -2]].forEach(([c, a, d]) => db.expenses.push({ id: id(), date: addDays(t, d), category: c, amount: a, accountId: bank.id }));
  const em = [['Ahmed Raza', 'Video Editor', 'Production', 70000], ['Bilal Khan', 'Graphic Designer', 'Production', 60000], ['Sara Iqbal', 'Accounts Officer', 'Accounts', 55000]].map(([n, d, dp, s]) => ({ id: id(), name: n, designation: d, department: dp, salary: s, status: 'Active', joinDate: addDays(t, -400) }));
  db.employees.push(...em);
  for (let k = 1; k <= 5; k++) em.forEach((e, j) => db.attendance.push({ id: id(), date: addDays(t, -k), employeeId: e.id, status: (k + j) % 7 === 0 ? 'A' : 'P' }));
  const lm = month(addDays(month(t) + '-01', -1));
  em.forEach(e => db.payroll.push({ id: id(), month: lm, employeeId: e.id, basic: e.salary, allowances: 0, deductions: 0, net: e.salary, status: 'Paid', paidDate: lm + '-28', accountId: bank.id }));
  const as = [['Sony A7 IV Camera', 'Cameras & Gear', 520000, 5], ['Editing PC (Ryzen 9)', 'Computers', 380000, 4], ['Office Generator 10kVA', 'Machinery', 450000, 8]].map(([n, c, cost, life], i) => ({ id: id(), name: n, category: c, cost, life, salvage: 0, purchaseDate: addDays(t, -500 + i * 100), location: 'Main Office', status: 'In use', tag: 'AST-00' + (i + 1), assignedTo: em[i]?.id || '' }));
  db.assets.push(...as);
  db.maintenance.push({ id: id(), assetId: as[2].id, type: 'Service', date: addDays(t, -80), status: 'Done', cost: 8000, accountId: cash.id, nextDue: addDays(t, 10), notes: 'Oil + filter change' },
    { id: id(), assetId: as[1].id, type: 'Cleaning', date: addDays(t, 6), status: 'Scheduled', cost: 0 });
  save(); render(); toast('Demo data loaded');
}

// ---------- icons (stroke icons, 24px grid) ----------
const IC = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  customers: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-1a6 6 0 0 1 12 0v1"/><path d="M16 4.1a4 4 0 0 1 0 7.8M22 21v-1a6 6 0 0 0-4-5.6"/>',
  invoices: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  paymentsIn: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M12 9v7m-3-3 3 3 3-3"/>',
  vendors: '<path d="M3 7h11v10H3zM14 10h4l3 3v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  bills: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  paymentsOut: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M12 16V9m-3 3 3-3 3 3"/>',
  expenses: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .9-3 2.2 0 3 6 1.6 6 4.6 0 1.3-1.3 2.2-3 2.2-1.4 0-2.6-.6-3-1.6M12 6v2m0 8v2"/>',
  accounts: '<path d="M3 10 12 4l9 6M5 10v8m4-8v8m6-8v8m4-8v8M3 21h18"/>',
  transfers: '<path d="M7 7h13l-3-3M17 17H4l3 3"/>',
  items: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  adjustments: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  employees: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/>',
  attendance: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4m8-4v4M3 10h18"/><path d="m9 15 2 2 4-4"/>',
  payroll: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  assets: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/>',
  maintenance: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  reports: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  up: '<path d="M7 17 17 7M8 7h9v9"/>', down: '<path d="M17 7 7 17M16 17H7V8"/>', alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/>', wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><path d="M16 14h.01"/>',
};
IC.sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
IC.moon = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';
function drawThemeBtn() { const d = document.documentElement.dataset.theme === 'dark'; $('#themeBtn').innerHTML = d ? `${icon('sun')} Light mode` : `${icon('moon')} Dark mode`; }
function toggleTheme() { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('bh:theme', t); drawThemeBtn(); }
const icon = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${IC[k] || ''}</svg>`;
const kpi = (l, v, cls = '', ic = 'wallet', style = '') => `<div class="kpi ${cls}"><div class="ic">${icon(ic)}</div><div class="l">${l}</div><div class="v" ${style ? `style="${style}"` : ''}>${v}</div></div>`;
const SUB = {
  dashboard: 'Your business at a glance', customers: 'People and companies you sell to', invoices: 'Bill your customers and track what they owe', paymentsIn: 'Money received from customers',
  vendors: 'Suppliers you buy from', bills: 'What you owe your suppliers', paymentsOut: 'Money paid to vendors', expenses: 'Day-to-day business spending',
  accounts: 'Balances of your cash, bank and wallets', transfers: 'Money moved between your accounts', items: 'Products and services with live stock', adjustments: 'Corrections to stock counts',
  employees: 'Your team', attendance: 'Daily presence of your team', payroll: 'Monthly salaries', assets: 'Equipment, machines and their current value', maintenance: 'Service, repairs and upcoming jobs',
  reports: 'Profit, balances, aging and stock value', settings: 'Business details, sync and backups',
};

// ---------- routing ----------
const NAV = [
  ['', [['dashboard', 'Dashboard']]],
  ['Sales', [['customers', 'Customers'], ['invoices', 'Invoices'], ['paymentsIn', 'Payments Received']]],
  ['Purchases', [['vendors', 'Vendors'], ['bills', 'Bills'], ['paymentsOut', 'Payments Made'], ['expenses', 'Expenses']]],
  ['Banking', [['accounts', 'Cash & Bank'], ['transfers', 'Transfers']]],
  ['Inventory', [['items', 'Items & Stock'], ['adjustments', 'Stock Adjustments']]],
  ['Staff', [['employees', 'Staff'], ['attendance', 'Attendance'], ['payroll', 'Payroll']]],
  ['Infrastructure', [['assets', 'Assets & Equipment'], ['maintenance', 'Maintenance']]],
  ['', [['reports', 'Reports'], ['settings', 'Settings']]],
];
const CUSTOM = {
  dashboard: ['Dashboard', dashboard], reports: ['Reports', reports], settings: ['Settings', settingsView],
  invoices: ['Invoices', () => docList('invoices'), `<button class="pri" onclick="openDoc('invoices')">+ New Invoice</button>`],
  bills: ['Bills', () => docList('bills'), `<button class="pri" onclick="openDoc('bills')">+ New Bill</button>`],
  attendance: ['Attendance', attendanceView], payroll: ['Payroll', payrollView, `<button onclick="openForm('payroll')">+ Manual entry</button>`],
};
let route = 'dashboard';
function renderView() {
  const focus = document.activeElement?.id, pos = document.activeElement?.selectionStart;
  const c = CUSTOM[route];
  $('#view').innerHTML = c ? c[1]() : listView(route);
  if (focus === 'q') { const q = $('#q'); q?.focus(); q?.setSelectionRange(pos, pos); }
}
function render() {
  route = location.hash.slice(1) || 'dashboard';
  if (!CUSTOM[route] && !S[route]) route = 'dashboard';
  $('#bizName').textContent = db.settings.name || 'Business Hub';
  $('#nav').innerHTML = NAV.map(([g, links]) => (g ? `<div class="grp">${g}</div>` : '<div style="height:6px"></div>') + links.map(([r, l]) => `<a href="#${r}" class="${r === route ? 'on' : ''}">${icon(r)}${l}</a>`).join('')).join('');
  const c = CUSTOM[route];
  $('#pageTitle').textContent = c ? c[0] : S[route].title;
  $('#pageSub').textContent = SUB[route] || '';
  $('#pageActions').innerHTML = c ? (c[2] || '') : `<button class="pri" onclick="openForm('${route}')">+ New ${S[route].one}</button>`;
  renderView();
}
window.addEventListener('hashchange', () => { Q = ''; DF = 'all'; closeModal(); render(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
(async () => {
  await cFinishSignIn();
  await load();
  save(false); render(); drawCloud(); drawThemeBtn();
  // Google tokens last 1 hour and have no refresh token here: renew with a quick silent sign-in.
  if (curProv() === 'google' && !(await PROV.google.token()) && cloud.status !== 'reconnect') return cConnect('google', 'silent');
  gSync();
})();
