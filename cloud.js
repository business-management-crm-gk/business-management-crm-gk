// Cloud sync: the user signs in with Google, Microsoft or Dropbox and the data file lives in THEIR own storage.
// Google: implicit token (1 h, silent re-login). Microsoft & Dropbox: authorization code + PKCE with refresh token.
const FILE = 'business-hub-data.json';
const LSK = { prov: 'bh:cprov', tok: 'bh:ctoken', email: 'bh:cemail', pending: 'bh:pending', last: 'bh:clast', gfile: 'bh:gfile' };
const cloud = { status: '' };
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
const curProv = () => localStorage.getItem(LSK.prov) || '';
const gConnected = () => !!curProv();
const getTok = () => JSON.parse(localStorage.getItem(LSK.tok) || 'null');
const setTok = t => localStorage.setItem(LSK.tok, JSON.stringify(t));
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  return { verifier, challenge: b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))) };
}
async function http(url, opt = {}) {
  const r = await fetch(url, opt);
  if (r.status === 401) { const t = getTok(); if (t) { t.exp = 0; setTok(t); } throw new Error('auth'); }
  return r;
}
async function formPost(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('auth');
  return j;
}
const saveCodeTok = j => setTok({ v: j.access_token, exp: Date.now() + num(j.expires_in || 3600) * 1000, refresh: j.refresh_token || getTok()?.refresh });

const PROV = {
  google: {
    name: 'Google Drive', scope: 'https://www.googleapis.com/auth/drive.file',
    async signIn(mode) {
      const q = new URLSearchParams({ client_id: CLOUD_IDS.google, redirect_uri: redirectUri(), response_type: 'token', scope: this.scope, state: beginAuth('google') });
      const email = localStorage.getItem(LSK.email);
      if (mode === 'silent') { q.set('prompt', 'none'); if (email) q.set('login_hint', email); } else q.set('prompt', 'select_account');
      location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
    },
    async finish(p) { setTok({ v: p.get('access_token'), exp: Date.now() + num(p.get('expires_in')) * 1000 }); },
    async token() { const t = getTok(); return t && t.exp > Date.now() + 60e3 ? t.v : null; },
    api: (path, opt = {}) => PROV.google.token().then(t => { if (!t) throw new Error('auth'); return http('https://www.googleapis.com' + path, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } }); }),
    async email() { return (await (await this.api('/drive/v3/about?fields=user(emailAddress)')).json()).user.emailAddress; },
    async fileId() {
      let id = localStorage.getItem(LSK.gfile);
      if (id) { const r = await this.api(`/drive/v3/files/${id}?fields=id,trashed`); if (r.ok && !(await r.json()).trashed) return id; }
      const q = encodeURIComponent("appProperties has { key='businessHub' and value='1' } and trashed=false");
      const f = (await (await this.api(`/drive/v3/files?q=${q}&orderBy=modifiedTime desc&fields=files(id)`)).json()).files?.[0];
      if (f) localStorage.setItem(LSK.gfile, f.id); else localStorage.removeItem(LSK.gfile);
      return f?.id || null;
    },
    async read() { const id = await this.fileId(); if (!id) return null; const r = await this.api(`/drive/v3/files/${id}?alt=media`); if (!r.ok) throw new Error('Drive ' + r.status); return r.json(); },
    async write(body) {
      const id = await this.fileId();
      if (id) { const r = await this.api(`/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }); if (!r.ok) throw new Error('Drive ' + r.status); return; }
      const meta = { name: 'Business Hub Data.json', mimeType: 'application/json', appProperties: { businessHub: '1' } }, b = 'bh' + uid();
      const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
      const r = await this.api('/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: multi });
      if (!r.ok) throw new Error('Drive ' + r.status);
      localStorage.setItem(LSK.gfile, (await r.json()).id);
    },
  },
  microsoft: {
    name: 'OneDrive', scope: 'Files.ReadWrite.AppFolder User.Read offline_access',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    async signIn() {
      const { verifier, challenge } = await pkce();
      const q = new URLSearchParams({ client_id: CLOUD_IDS.microsoft, response_type: 'code', redirect_uri: redirectUri(), scope: this.scope, code_challenge: challenge, code_challenge_method: 'S256', state: beginAuth('microsoft', verifier), prompt: 'select_account' });
      location.href = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + q;
    },
    async finish(p, a) { saveCodeTok(await formPost(this.tokenUrl, { client_id: CLOUD_IDS.microsoft, grant_type: 'authorization_code', code: p.get('code'), redirect_uri: redirectUri(), code_verifier: a.verifier, scope: this.scope })); },
    async token() {
      const t = getTok(); if (!t) return null;
      if (t.exp > Date.now() + 60e3) return t.v;
      if (!t.refresh) return null;
      try { saveCodeTok(await formPost(this.tokenUrl, { client_id: CLOUD_IDS.microsoft, grant_type: 'refresh_token', refresh_token: t.refresh, scope: this.scope })); return getTok().v; } catch { return null; }
    },
    api: (path, opt = {}) => PROV.microsoft.token().then(t => { if (!t) throw new Error('auth'); return http('https://graph.microsoft.com/v1.0' + path, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } }); }),
    async email() { const u = await (await this.api('/me')).json(); return u.mail || u.userPrincipalName || ''; },
    async read() { const r = await this.api(`/me/drive/special/approot:/${FILE}:/content`); if (r.status === 404) return null; if (!r.ok) throw new Error('OneDrive ' + r.status); return r.json(); },
    async write(body) { const r = await this.api(`/me/drive/special/approot:/${FILE}:/content`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }); if (!r.ok) throw new Error('OneDrive ' + r.status); },
  },
  dropbox: {
    name: 'Dropbox', tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    async signIn() {
      const { verifier, challenge } = await pkce();
      const q = new URLSearchParams({ client_id: CLOUD_IDS.dropbox, response_type: 'code', redirect_uri: redirectUri(), code_challenge: challenge, code_challenge_method: 'S256', state: beginAuth('dropbox', verifier), token_access_type: 'offline' });
      location.href = 'https://www.dropbox.com/oauth2/authorize?' + q;
    },
    async finish(p, a) { saveCodeTok(await formPost(this.tokenUrl, { client_id: CLOUD_IDS.dropbox, grant_type: 'authorization_code', code: p.get('code'), redirect_uri: redirectUri(), code_verifier: a.verifier })); },
    async token() {
      const t = getTok(); if (!t) return null;
      if (t.exp > Date.now() + 60e3) return t.v;
      if (!t.refresh) return null;
      try { saveCodeTok(await formPost(this.tokenUrl, { client_id: CLOUD_IDS.dropbox, grant_type: 'refresh_token', refresh_token: t.refresh })); return getTok().v; } catch { return null; }
    },
    async call(url, opt) { const t = await this.token(); if (!t) throw new Error('auth'); return http(url, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } }); },
    async email() { return (await (await this.call('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST' })).json()).email; },
    async read() {
      const r = await this.call('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { 'Dropbox-API-Arg': JSON.stringify({ path: '/' + FILE }) } });
      if (r.status === 409) return null; if (!r.ok) throw new Error('Dropbox ' + r.status); return JSON.parse(await r.text());
    },
    async write(body) {
      const r = await this.call('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify({ path: '/' + FILE, mode: 'overwrite', mute: true }) }, body });
      if (!r.ok) throw new Error('Dropbox ' + r.status);
    },
  },
};

function beginAuth(prov, verifier) {
  const state = crypto.randomUUID();
  sessionStorage.setItem('bh:auth', JSON.stringify({ state, prov, verifier, route: location.hash || '#dashboard', prev: curProv() }));
  return state;
}
function cConnect(prov, mode) {
  if (!CLOUD_IDS[prov]) return toast(`${PROV[prov].name} is not set up yet.`);
  if (curProv() && curProv() !== prov && !confirm(`You are syncing with ${PROV[curProv()].name}. Switch to ${PROV[prov].name}? Your data on this computer will be uploaded there.`)) return;
  PROV[prov].signIn(mode);
}
// Runs before the app renders: completes a sign-in that just came back from Google / Microsoft / Dropbox.
async function cFinishSignIn() {
  const hash = new URLSearchParams(location.hash.slice(1)), query = new URLSearchParams(location.search);
  const p = hash.has('access_token') || hash.has('error') ? hash : query.has('code') || query.has('error') ? query : null;
  if (!p) return;
  const a = JSON.parse(sessionStorage.getItem('bh:auth') || '{}');
  sessionStorage.removeItem('bh:auth');
  history.replaceState(null, '', location.pathname + (a.route || '#dashboard'));
  if (!a.prov || p.get('state') !== a.state) return;
  if (p.get('error')) { if (a.prov === a.prev) cloud.status = 'reconnect'; else toast('Sign-in was cancelled'); return; }
  const switching = a.prov !== a.prev;
  if (switching) { [LSK.tok, LSK.email, LSK.last, LSK.gfile].forEach(k => localStorage.removeItem(k)); localStorage.setItem(LSK.prov, a.prov); }
  try { await PROV[a.prov].finish(p, a); } catch { cloud.status = 'reconnect'; toast('Sign-in failed. Please try again.'); }
}
function cDisconnect() {
  if (!confirm(`Stop syncing with ${PROV[curProv()].name} on this computer? Your data stays there and on this computer.`)) return;
  Object.values(LSK).filter(k => k !== LSK.pending).forEach(k => localStorage.removeItem(k)); cloud.status = ''; drawCloud(); render();
}
let cBusy = false, cAgain = false;
// Pull newer data from the cloud, push local changes. Newest "updatedAt" wins.
async function gSync() {
  const P = PROV[curProv()]; if (!P) return;
  if (!(await P.token())) { if (autoRenew()) return; cloud.status = 'reconnect'; return drawCloud(); }
  if (cBusy) { cAgain = true; return; }
  cBusy = true; cloud.status = 'syncing'; drawCloud();
  try {
    if (!localStorage.getItem(LSK.email)) localStorage.setItem(LSK.email, await P.email());
    const remote = await P.read();
    let pending = localStorage.getItem(LSK.pending) === '1';
    // First sync on this computer while both sides have data: let the user choose, never overwrite silently.
    if (remote && pending && !localStorage.getItem(LSK.last)) {
      const when = remote.updatedAt ? new Date(remote.updatedAt).toLocaleString() : 'earlier';
      pending = !confirm(`${P.name} already has Business Hub data (last changed ${when}).\n\nOK = use the ${P.name} data on this computer (recommended)\nCancel = replace the ${P.name} data with this computer's data`);
      if (!pending) { localStorage.removeItem(LSK.pending); db.updatedAt = 0; }
    }
    if (remote && num(remote.updatedAt) > num(db.updatedAt) && !pending) { db = remote; normalize(); save(false); render(); }
    else if (!remote || pending || num(db.updatedAt) > num(remote.updatedAt)) { await P.write(JSON.stringify(db)); localStorage.removeItem(LSK.pending); }
    localStorage.setItem(LSK.last, Date.now()); cloud.status = 'ok';
  } catch (e) { cloud.status = e.message === 'auth' ? 'reconnect' : 'error'; cloud.err = e.message; }
  cBusy = false; drawCloud();
  if (cAgain) { cAgain = false; gSync(); }
}
let cTimer;
const gSyncSoon = () => { clearTimeout(cTimer); cTimer = setTimeout(gSync, 1500); };
function drawCloud() {
  const el = document.getElementById('cloud'); if (!el) return;
  const P = PROV[curProv()], last = num(localStorage.getItem(LSK.last)), at = last ? new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  el.innerHTML = !P ? `<a href="#settings">☁ Cloud sync: off</a>`
    : cloud.status === 'reconnect' ? `<button class="sm pri" onclick="cConnect('${curProv()}','silent')">☁ Reconnect ${P.name}</button>${localStorage.getItem(LSK.pending) ? '<div class="cl-n">Changes waiting to sync</div>' : ''}`
    : cloud.status === 'syncing' ? `☁ Syncing with ${P.name}…`
    : cloud.status === 'error' ? `<span style="color:#ff9b9b">☁ ${P.name} sync failed</span> <button class="sm" onclick="gSync()">Retry</button>`
    : `☁ ${P.name} · synced${at ? ' ' + at : ''}`;
}
// ---- automatic sync ----
const modalOpen = () => !!document.querySelector('#modal:not(.hidden)');
// Pull other devices' changes: when the tab comes back, and every minute while it is visible.
const autoPull = () => { if (gConnected() && !modalOpen() && document.visibilityState === 'visible') gSync(); };
window.addEventListener('focus', autoPull);
document.addEventListener('visibilitychange', autoPull);
setInterval(autoPull, 60e3);
// Google's token lasts 1 hour. Renew it on its own with a quick silent sign-in (local data is already saved),
// at most once every 10 minutes so a failure can never loop.
function autoRenew() {
  if (curProv() !== 'google' || !CLOUD_IDS.google) return false;
  const last = num(sessionStorage.getItem('bh:renewTry'));
  if (Date.now() - last < 10 * 60e3) return false;
  const busy = modalOpen() || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (busy) { clearTimeout(autoRenew.t); autoRenew.t = setTimeout(gSync, 5000); return true; } // wait until the user stops editing
  sessionStorage.setItem('bh:renewTry', Date.now());
  cloud.status = 'syncing'; drawCloud();
  setTimeout(() => PROV.google.signIn('silent'), 400); // after any pending local save
  return true;
}
