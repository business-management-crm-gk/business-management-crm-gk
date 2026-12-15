// Google Drive sync — the data file "Business Hub Data.json" lives in the user's own Drive.
// Same Google login client as Finance Hub (scope drive.file: the app only sees files it created).
const G = {
  clientId: '170145323583-itr319iekult000v2nq0ebfuuuttq7i0.apps.googleusercontent.com',
  scope: 'https://www.googleapis.com/auth/drive.file',
  api: 'https://www.googleapis.com',
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
};
const LSK = { tok: 'bh:gtoken', on: 'bh:gconnected', file: 'bh:gfile', email: 'bh:gemail', pending: 'bh:pending', last: 'bh:glast' };
const cloud = { status: '' };
const gToken = () => { const t = JSON.parse(localStorage.getItem(LSK.tok) || 'null'); return t && t.exp > Date.now() + 60e3 ? t.v : null; };
const gConnected = () => localStorage.getItem(LSK.on) === '1';

function gSignIn(mode) { // mode: 'choose' (user click) | 'silent' (page load / reconnect)
  const state = crypto.randomUUID();
  sessionStorage.setItem('bh:auth', JSON.stringify({ state, route: location.hash || '#dashboard' }));
  const q = new URLSearchParams({ client_id: G.clientId, redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ''), response_type: 'token', scope: G.scope, state });
  const email = localStorage.getItem(LSK.email);
  if (mode === 'silent') { q.set('prompt', 'none'); if (email) q.set('login_hint', email); } else q.set('prompt', 'select_account');
  location.href = G.authUrl + '?' + q;
}
// Called before the app renders: picks up the token Google sent back in the URL.
function gFinishSignIn() {
  if (!/(^#|&)(access_token|error)=/.test(location.hash)) return;
  const p = new URLSearchParams(location.hash.slice(1)), saved = JSON.parse(sessionStorage.getItem('bh:auth') || '{}');
  sessionStorage.removeItem('bh:auth');
  history.replaceState(null, '', location.pathname + (saved.route || '#dashboard'));
  if (p.get('state') !== saved.state) return;
  if (p.get('access_token')) {
    localStorage.setItem(LSK.tok, JSON.stringify({ v: p.get('access_token'), exp: Date.now() + num(p.get('expires_in')) * 1000 }));
    localStorage.setItem(LSK.on, '1');
  } else cloud.status = 'reconnect';
}
function gDisconnect() {
  if (!confirm('Stop syncing with Google Drive on this computer? Your data stays in Drive and on this PC.')) return;
  Object.values(LSK).forEach(k => localStorage.removeItem(k)); cloud.status = ''; drawCloud(); render();
}
async function gFetch(path, opt = {}) {
  const t = gToken(); if (!t) throw new Error('auth');
  const r = await fetch(G.api + path, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } });
  if (r.status === 401) { localStorage.removeItem(LSK.tok); throw new Error('auth'); }
  if (r.status === 404) throw new Error('404');
  if (!r.ok) throw new Error('Drive error ' + r.status);
  return r;
}
async function gFindFile() {
  let id = localStorage.getItem(LSK.file);
  if (id) { try { const f = await (await gFetch(`/drive/v3/files/${id}?fields=id,trashed`)).json(); if (!f.trashed) return id; } catch (e) { if (e.message !== '404') throw e; } }
  const q = encodeURIComponent("appProperties has { key='businessHub' and value='1' } and trashed=false");
  const f = (await (await gFetch(`/drive/v3/files?q=${q}&orderBy=modifiedTime desc&fields=files(id)`)).json()).files[0];
  if (f) localStorage.setItem(LSK.file, f.id); else localStorage.removeItem(LSK.file);
  return f?.id || null;
}
async function gUpload() {
  const id = await gFindFile(), body = JSON.stringify(db);
  if (id) await gFetch(`/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
  else {
    const meta = { name: 'Business Hub Data.json', mimeType: 'application/json', appProperties: { businessHub: '1' } }, b = 'bh' + uid();
    const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
    const f = await (await gFetch('/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: multi })).json();
    localStorage.setItem(LSK.file, f.id);
  }
  localStorage.removeItem(LSK.pending);
}
let gBusy = false, gAgain = false;
// Pull newer data from Drive, push local changes. Newest "updatedAt" wins.
async function gSync() {
  if (!gConnected()) return;
  if (!gToken()) { cloud.status = 'reconnect'; return drawCloud(); }
  if (gBusy) { gAgain = true; return; }
  gBusy = true; cloud.status = 'syncing'; drawCloud();
  try {
    if (!localStorage.getItem(LSK.email)) {
      const a = await (await gFetch('/drive/v3/about?fields=user(emailAddress)')).json();
      localStorage.setItem(LSK.email, a.user.emailAddress);
    }
    const id = await gFindFile();
    const remote = id ? await (await gFetch(`/drive/v3/files/${id}?alt=media`)).json() : null;
    let pending = localStorage.getItem(LSK.pending) === '1';
    // First sync on this computer while both sides have data: let the user choose, never overwrite silently.
    if (remote && pending && !localStorage.getItem(LSK.last)) {
      const when = remote.updatedAt ? new Date(remote.updatedAt).toLocaleString() : 'earlier';
      pending = !confirm(`Google Drive already has Business Hub data (last changed ${when}).\n\nOK = use the Drive data on this computer (recommended)\nCancel = replace the Drive data with this computer's data`);
      if (!pending) { localStorage.removeItem(LSK.pending); db.updatedAt = 0; }
    }
    if (remote && num(remote.updatedAt) > num(db.updatedAt) && !pending) {
      db = remote; normalize(); save(false); render();
    } else if (!remote || pending || num(db.updatedAt) > num(remote.updatedAt)) await gUpload();
    localStorage.setItem(LSK.last, Date.now()); cloud.status = 'ok';
  } catch (e) { cloud.status = e.message === 'auth' ? 'reconnect' : 'error'; cloud.err = e.message; }
  gBusy = false; drawCloud();
  if (gAgain) { gAgain = false; gSync(); }
}
let gTimer;
const gSyncSoon = () => { clearTimeout(gTimer); gTimer = setTimeout(gSync, 1500); };
function drawCloud() {
  const el = document.getElementById('cloud'); if (!el) return;
  const last = num(localStorage.getItem(LSK.last)), at = last ? new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  el.innerHTML = !gConnected() ? `<a href="#settings">☁ Google Drive: off</a>`
    : cloud.status === 'reconnect' ? `<button class="sm pri" onclick="gSignIn('silent')">☁ Reconnect Drive</button>${localStorage.getItem(LSK.pending) ? '<div class="cl-n">Changes waiting to sync</div>' : ''}`
    : cloud.status === 'syncing' ? '☁ Syncing…'
    : cloud.status === 'error' ? `<span style="color:#ff9b9b">☁ Sync failed</span> <button class="sm" onclick="gSync()">Retry</button>`
    : `☁ Synced${at ? ' · ' + at : ''}`;
}
window.addEventListener('focus', () => { if (gConnected() && !document.querySelector('#modal:not(.hidden)')) gSync(); });
