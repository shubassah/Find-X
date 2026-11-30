firebase.initializeApp(firebaseConfig);
const fbAuth = firebase.auth();
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CATS = ['Electronics', 'Books & study', 'Home & garden', 'Learning', 'Transport', 'Food & care', 'Other'];
const S = { user: null, posts: [], mine: [], matches: [], inbox: [], filter: 'ALL', type: 'NEED', here: null, near: false, msgTo: null };

function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t.h); t.h = setTimeout(() => t.classList.remove('show'), 2800); }
async function api(url, opt = {}) {
  const tk = fbAuth.currentUser && fbAuth.currentUser.emailVerified ? await fbAuth.currentUser.getIdToken() : '';
  opt.headers = { ...(opt.headers || {}), ...(tk ? { Authorization: 'Bearer ' + tk } : {}) };
  if (opt.json) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(opt.json); }
  const r = await fetch(url, opt), d = await r.json().catch(() => ({}));
  if (!r.ok) { toast(d.error || 'Something went wrong'); throw new Error(d.error); }
  return d;
}
const initials = n => (n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
const tone = n => ['green', 'blue', 'coral', 'yellow'][[...(n || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % 4];
const avatar = n => `<div class="avatar avatar-${tone(n)}">${esc(initials(n))}</div>`;
const dist = p => p.distance != null ? p.distance.toFixed(1) + ' km' : 'no location';
const kind = t => `<span class="post-kind kind-${t === 'NEED' ? 'need' : 'have'}">${t === 'NEED' ? 'I NEED' : 'I HAVE'}</span>`;

// ---------- navigation ----------
function show(v) {
  $$('.view').forEach(x => x.classList.toggle('hidden', x.id !== v + '-view'));
  $$('.nav-item').forEach(x => x.classList.toggle('active', x.dataset.view === v));
  if (v === 'messages') loadInbox();
}
document.addEventListener('click', e => {
  const v = e.target.closest('[data-view]'); if (v) show(v.dataset.view);
  if (e.target.closest('[data-close]')) $$('.modal-backdrop').forEach(m => m.classList.add('hidden'));
  const f = e.target.closest('[data-filter]'); if (f) { S.filter = f.dataset.filter; $$('.tab').forEach(t => t.classList.toggle('active', t === f)); renderBoard(); }
});
const open = id => $(id).classList.remove('hidden'), close = id => $(id).classList.add('hidden');
const needLogin = () => { if (S.user) return false; toast('Please log in first'); showAuth('login'); return true; };

// ---------- auth ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AUTH_ERR = {
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-not-found': 'Wrong email or password.',
  'auth/invalid-email': 'That email address looks invalid.',
  'auth/email-already-in-use': 'An account with this email already exists. Try logging in.',
  'auth/weak-password': 'Password is too weak. Use at least 8 characters.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
  'auth/network-request-failed': 'Network problem. Check your connection.',
};
const authMsg = err => AUTH_ERR[err.code] || (err.message || 'Something went wrong').replace('Firebase: ', '');
let waiting = false, watchTimer = null;   // waiting = account created, email not verified yet

function showAuth(view) {
  ['login', 'signup', 'forgot'].forEach(v => $('#auth-' + v).classList.toggle('hidden', v !== view));
  open('#auth-modal');
}
function notice(msg, ok) { const n = $('#l-notice'); n.textContent = msg || ''; n.classList.toggle('hidden', !msg); n.classList.toggle('ok', !!ok); }

// show / hide password
document.addEventListener('click', e => {
  const b = e.target.closest('[data-eye]'); if (!b) return;
  const i = $('#' + b.dataset.eye), show = i.type === 'password';
  i.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show';
});

// cooldown timers (saved in localStorage so a page refresh can't skip them)
const cdKey = (k, email) => 'cd:' + k + ':' + (email || '').toLowerCase();
const cdLeft = key => { try { return Math.max(0, Math.ceil((+localStorage.getItem(key) - Date.now()) / 1000)); } catch { return 0; } };
const cdSet = (key, secs) => { try { localStorage.setItem(key, Date.now() + secs * 1000); } catch {} };
// keeps a button disabled and counting down while its cooldown is running
function cdButton(btn, getKey, label) {
  const tick = () => {
    const k = getKey(), left = k ? cdLeft(k) : 0;
    btn.disabled = left > 0 || btn.dataset.busy === '1';
    btn.textContent = left > 0 ? `${label} (${left}s)` : label;
  };
  tick(); setInterval(tick, 500);
}
async function busy(btn, fn) {   // blocks double-clicks while a request is running
  if (btn.dataset.busy === '1') return;
  btn.dataset.busy = '1'; btn.disabled = true;
  try { await fn(); } finally { btn.dataset.busy = '0'; btn.disabled = btn.id === 'a-login' && waiting; }
}

// waiting-for-verification mode: Log in stays disabled until Firebase says the email is verified
function setWaiting(on) {
  waiting = on;
  $('#l-switch').classList.toggle('hidden', on);          // "Sign up" link hidden: can't create another account
  $('#l-restart').classList.toggle('hidden', !on);
  $('#a-resend').classList.toggle('hidden', !on);
  $('#go-forgot').disabled = on;
  $('#a-login').disabled = on;
  clearInterval(watchTimer);
  if (on) watchTimer = setInterval(async () => {
    const u = fbAuth.currentUser; if (!u) return setWaiting(false);
    try { await u.reload(); } catch { return; }
    if (u.emailVerified) {
      clearInterval(watchTimer); waiting = false;
      $('#a-login').disabled = false; $('#go-forgot').disabled = false;
      $('#a-resend').classList.add('hidden');
      notice('Email verified! Enter your password and log in.', true);
    }
  }, 3000);
}
function enterWaiting(email, msg) {
  showAuth('login'); $('#l-email').value = email; $('#l-pass').value = '';
  notice(msg); setWaiting(true);
}
async function finishLogin(u) {
  await u.getIdToken(true);          // refresh token so the server sees email_verified
  setWaiting(false); notice('');
  applyUser(u); close('#auth-modal'); toast('Welcome!');
}

// LOG IN
$('#a-login').onclick = e => busy(e.currentTarget, async () => {
  const em = $('#l-email').value.trim(), pw = $('#l-pass').value;
  if (!EMAIL_RE.test(em)) return toast('Enter a valid email');
  if (!pw) return toast('Enter your password');
  try {
    const c = await fbAuth.signInWithEmailAndPassword(em, pw);
    if (!c.user.emailVerified) return enterWaiting(em, 'Your email is not verified yet. Click the link we sent you. This button unlocks as soon as it is verified.');
    await finishLogin(c.user);
  } catch (err) { toast(authMsg(err)); }
});

// SIGN UP -> goes back to the log in page, locked until verified
$('#a-register').onclick = e => busy(e.currentTarget, async () => {
  const n = $('#s-name').value.trim(), em = $('#s-email').value.trim(), pw = $('#s-pass').value;
  if (!n) return toast('Enter your name');
  if (!EMAIL_RE.test(em)) return toast('Enter a valid email');
  if (pw.length < 8) return toast('Password must be at least 8 characters');
  try {
    const c = await fbAuth.createUserWithEmailAndPassword(em, pw);
    await c.user.updateProfile({ displayName: n });
    await c.user.sendEmailVerification();
    cdSet(cdKey('verify', em), 60);
    $('#s-pass').value = '';
    enterWaiting(em, 'Account created! We sent a verification link to ' + em + '. Click it (check spam too). Log in unlocks once it is verified.');
  } catch (err) { toast(authMsg(err)); }
});

// RESEND VERIFICATION (60 s cooldown)
$('#a-resend').onclick = e => busy(e.currentTarget, async () => {
  const u = fbAuth.currentUser, em = $('#l-email').value.trim(); if (!u) return toast('Please log in again');
  if (cdLeft(cdKey('verify', em)) > 0) return;
  try { await u.sendEmailVerification(); cdSet(cdKey('verify', em), 60); toast('Verification email sent'); }
  catch (err) { cdSet(cdKey('verify', em), 60); toast(authMsg(err)); }
});
cdButton($('#a-resend'), () => $('#l-email').value.trim() && cdKey('verify', $('#l-email').value.trim()), 'Resend verification email');

// FORGOT PASSWORD (60 s cooldown per email)
$('#a-reset').onclick = e => busy(e.currentTarget, async () => {
  const em = $('#f-email').value.trim();
  if (!EMAIL_RE.test(em)) return toast('Enter a valid email');
  if (cdLeft(cdKey('reset', em)) > 0) return;
  cdSet(cdKey('reset', em), 60);
  try { await fbAuth.sendPasswordResetEmail(em); } catch (err) { if (err.code !== 'auth/user-not-found') return toast(authMsg(err)); }
  toast('If an account exists for ' + em + ', a reset link is on its way.');
});
cdButton($('#a-reset'), () => $('#f-email').value.trim() && cdKey('reset', $('#f-email').value.trim()), 'Send reset link');

// switching between pages
$('#go-signup').onclick = () => showAuth('signup');
$('#go-login').onclick = $('#go-login-2').onclick = () => showAuth('login');
$('#go-forgot').onclick = () => { $('#f-email').value = $('#l-email').value; showAuth('forgot'); };
$('#a-restart').onclick = async () => { setWaiting(false); notice(''); await fbAuth.signOut(); showAuth('signup'); };
['#l-pass', '#l-email'].forEach(id => $(id).addEventListener('keydown', e => { if (e.key === 'Enter' && !$('#a-login').disabled) $('#a-login').click(); }));

$('.profile-mini').onclick = () => S.user ? (confirm('Log out?') && fbAuth.signOut()) : showAuth('login');
$('#top-av').onclick = () => $('.profile-mini').click();

function applyUser(u) {
  const ok = u && u.emailVerified;
  S.user = ok ? { id: u.uid, name: u.displayName || u.email } : null;
  paintUser(); refresh();
  if (!ok) open('#auth-modal');
}
fbAuth.onAuthStateChanged(applyUser);
function paintUser() {
  const n = S.user?.name;
  $('#prof-av').textContent = $('#top-av').textContent = n ? initials(n) : '?';
  $('#prof-name').textContent = n || 'Guest'; $('#prof-sub').textContent = n ? 'Click to log out' : 'Click to log in';
  const h = new Date().getHours();
  $('#greet').innerHTML = `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}${n ? ', ' + esc(n.split(' ')[0]) : ''}<span>.</span>`;
  $('#eyebrow').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
}

// ---------- data ----------
async function refresh() {
  const p = new URLSearchParams();
  if (S.here) { p.set('lat', S.here.lat); p.set('lng', S.here.lng); if (S.near) p.set('radius', 5); }
  S.posts = await api('/api/posts?' + p).catch(() => []);
  S.mine = S.user ? await api('/api/posts?mine=1').catch(() => []) : [];
  S.matches = S.user ? await api('/api/matches').catch(() => []) : [];   // one request for all of the user's posts
  if (S.user) loadInbox(true);
  renderAll();
}
async function loadInbox(quiet) {
  S.inbox = S.user ? await api('/api/messages').catch(() => []) : [];
  $('#badge-messages').textContent = S.inbox.filter(m => m.sender_id !== S.user?.id).length;
  checkNewMessages();
  if (S.user && (!quiet || !$('#messages-view').classList.contains('hidden'))) renderInbox();
}

// ---------- new message bubble ----------
let seenMsgs = null;   // ids of messages already known; null until the first load after login
function checkNewMessages() {
  if (!S.user) { seenMsgs = null; return; }
  const got = S.inbox.filter(m => m.sender_id !== S.user.id);
  if (seenMsgs === null) { seenMsgs = new Set(got.map(m => m.id)); return; }   // first load: don't alert for old messages
  const fresh = got.filter(m => !seenMsgs.has(m.id));
  fresh.forEach(m => seenMsgs.add(m.id));
  if (fresh.length) bubble(fresh.length === 1 ? `${fresh[0].sender}: ${fresh[0].text}` : `${fresh.length} new messages`);
}
function bubble(text) {
  const old = $('#msg-bubble'); if (old) old.remove();
  const b = document.createElement('div');
  b.id = 'msg-bubble';
  b.style.cssText = 'position:fixed;right:24px;bottom:90px;max-width:300px;padding:12px 16px;border-radius:16px;background:#2d6a4f;color:#fff;font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.25);cursor:pointer;z-index:9999';
  b.innerHTML = '<strong style="display:block;font-size:12px;opacity:.8">New message</strong>' + esc(text.length > 90 ? text.slice(0, 90) + '…' : text);
  b.onclick = () => { show('messages'); b.remove(); };
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 8000);
}
// Every 20 s ask the server for the number of received messages (about 1 database read). The whole inbox is loaded only when that number changes.
let lastMsgN = null;
async function pollMessages() {
  if (!S.user) { lastMsgN = null; return; }
  if (document.hidden) return;
  let r; try { r = await api('/api/messages/count'); } catch { return; }
  if (r.n === null || r.n !== lastMsgN) { lastMsgN = r.n; loadInbox(true); }
}
setInterval(pollMessages, 20000);

// ---------- render ----------
function postItem(p) {
  return `<div class="post-item" data-id="${esc(p.id)}">${avatar(p.owner)}<div>${kind(p.type)}<h3>${esc(p.title)}</h3><p>${esc(p.category)} · ${esc(p.description || 'No details')}</p></div>
    <div class="post-side"><span class="distance">${dist(p)}</span><span class="status">${esc(p.owner)}</span></div></div>`;
}
function card(p) {
  const mine = S.user && p.user_id === S.user.id;
  return `<article class="discover-card"><div class="card-top">${kind(p.type)}<span class="distance">${p.score != null ? p.score + '% match' : dist(p)}</span></div>
    ${p.image_url ? `<img src="${esc(p.image_url)}" alt="" style="width:100%;height:130px;object-fit:cover;border-radius:8px;margin-bottom:12px">` : ''}
    <h3>${esc(p.title)}</h3><p>${esc(p.description || p.category)}${p.for_title ? `<br><em>Matches your post: ${esc(p.for_title)}</em>` : ''}</p>
    <div class="card-footer">${avatar(p.owner)}<span>${esc(p.owner)} · ${esc(p.category)}</span>
    <span style="margin-left:auto;display:flex;gap:6px">${mine
      ? `<button class="outline-btn" data-status="COMPLETED" data-id="${esc(p.id)}">Mark as done</button>` + `<button class="outline-btn" data-del="${esc(p.id)}">Delete</button>`
      : `<button class="outline-btn" data-contact="${esc(p.id)}" data-to="${esc(p.user_id)}" data-title="${esc(p.title)}">Contact</button>`}</span></div></article>`;
}
function matchRow(m) {
  return `<div class="match-row">${avatar(m.owner)}<div class="match-copy"><strong>${esc(m.title)}</strong><small>${esc(m.owner)} · ${dist(m)}</small></div><span class="score">${m.score}%</span></div>`;
}
function renderBoard() {
  const list = S.posts.filter(p => S.filter === 'ALL' || p.type === S.filter);
  $('#post-list').innerHTML = list.slice(0, 8).map(postItem).join('') || '<p style="color:#8d9991;font-size:12px;padding:18px 0">No posts yet. Create the first one.</p>';
}
function renderDiscover() {
  const q = $('#search').value.toLowerCase(), c = $('#category').value;
  const list = S.posts.filter(p => (c === 'ALL' || p.category === c) && (p.title + ' ' + p.description + ' ' + p.category).toLowerCase().includes(q));
  $('#discover-list').innerHTML = list.map(card).join('') || '<p style="color:#8d9991">Nothing found. Try another keyword or clear the filters.</p>';
}
// ---------- messenger-style inbox: conversations on the left, full chat history on the right ----------
let activeChat = null;                                   // key of the open conversation: post id + other person id
const chatKey = m => m.post_id + '|' + m.other_id;
const isMobile = () => window.matchMedia('(max-width:760px)').matches;
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const clock = iso => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function dayLabel(iso) {
  const d = new Date(iso), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
  return sameDay(d, t) ? 'Today' : sameDay(d, y) ? 'Yesterday' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
const listTime = iso => sameDay(new Date(iso), new Date()) ? clock(iso) : new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

document.head.insertAdjacentHTML('beforeend', `<style>
#message-list{overflow:hidden}
.chat-app{display:grid;grid-template-columns:310px 1fr;height:min(660px,calc(100vh - 230px));min-height:440px}
.chat-list{border-right:1px solid var(--line);overflow-y:auto}
.chat-item{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:15px 18px;border-bottom:1px solid #edf0ed}
.chat-item:hover{background:#f6f9f6}.chat-item.active{background:var(--green-2)}
.chat-item .avatar{width:38px;height:38px;font-size:11px}
.chat-item-copy{flex:1;min-width:0}.chat-item-top{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.chat-item-top strong{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.chat-item-top time{font:9px 'DM Mono';color:#a0aaa3;flex:none}
.chat-item-post{display:block;font-size:10px;color:var(--green);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chat-item-last{display:block;font-size:11px;color:#89958d;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chat-pane{display:flex;flex-direction:column;min-width:0;min-height:0;background:#fbfcfa}
.chat-head{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid var(--line);background:#fff}
.chat-head strong{font-size:13px;display:block}.chat-head small{font-size:10px;color:var(--muted);display:block;margin-top:3px}
.chat-back{display:none;font-size:22px;color:var(--green);padding:0 6px 0 0}
.chat-scroll{flex:1;overflow-y:auto;padding:18px 20px;display:flex;flex-direction:column;gap:6px}
.chat-empty{margin:auto;color:#8d9991;font-size:12px;text-align:center;padding:20px}
.chat-day{align-self:center;font:10px 'DM Mono';color:#8c9990;background:#eef2ee;border-radius:20px;padding:4px 12px;margin:12px 0 6px}
.bub-row{display:flex}.bub-row.mine{justify-content:flex-end}
.bub{max-width:min(70%,460px);padding:9px 13px 7px;border-radius:16px;background:#fff;border:1px solid var(--line);border-bottom-left-radius:4px}
.bub-row.mine .bub{background:var(--green);color:#fff;border-color:var(--green);border-radius:16px;border-bottom-right-radius:4px}
.bub-text{font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.bub-meta{font:9px 'DM Mono';opacity:.7;margin-top:4px;text-align:right}
.bub-del{font:inherit;text-decoration:underline;opacity:.9}.bub-del:hover{opacity:1}
.chat-compose{display:flex;gap:10px;align-items:flex-end;padding:12px 16px;border-top:1px solid var(--line);background:#fff}
.chat-compose textarea{flex:1;border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:12px;outline:0;resize:none;max-height:110px}
.chat-compose textarea:focus{border-color:var(--green)}
@media(max-width:760px){
.chat-app{grid-template-columns:1fr;height:calc(100vh - 210px)}
.chat-pane{display:none}.chat-open .chat-list{display:none}.chat-open .chat-pane{display:flex}.chat-back{display:block}
.bub{max-width:82%}}
</style>`);

// groups the loaded messages into one conversation per person per post
function chats() {
  const g = new Map();
  S.inbox.forEach(m => {
    const k = chatKey(m);
    if (!g.has(k)) g.set(k, { key: k, post_id: m.post_id, post_title: m.post_title, other_id: m.other_id, msgs: [] });
    g.get(k).msgs.push(m);
  });
  g.forEach(c => { c.msgs.sort((a, b) => a.created_at.localeCompare(b.created_at)); c.last = c.msgs[c.msgs.length - 1]; c.other = c.last.other_name || 'User'; });
  return [...g.values()].sort((a, b) => b.last.created_at.localeCompare(a.last.created_at));
}
function buildInbox() {
  $('#message-list').innerHTML = `<div class="chat-app"><aside class="chat-list" id="chat-list"></aside>
    <section class="chat-pane"><header class="chat-head" id="chat-head"></header><div class="chat-scroll" id="chat-scroll"></div>
    <div class="chat-compose" id="chat-compose"><textarea id="chat-input" rows="1" maxlength="1000" placeholder="Type a message…"></textarea><button class="primary-btn" id="chat-send">Send</button></div></section></div>`;
  $('#chat-list').onclick = e => { const i = e.target.closest('[data-chat]'); if (i) { activeChat = i.dataset.chat; renderInbox(); } };
  $('#chat-head').onclick = e => { if (e.target.closest('.chat-back')) { activeChat = null; renderInbox(); } };
  $('#chat-send').onclick = sendChat;
  $('#chat-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
}
async function sendChat() {
  const c = chats().find(x => x.key === activeChat), box = $('#chat-input'), btn = $('#chat-send'), text = box.value.trim();
  if (!c || !text || btn.disabled) return;
  btn.disabled = true;
  try {
    await api(`/api/posts/${c.post_id}/messages`, { method: 'POST', json: { text, to: c.other_id } });
    box.value = ''; await loadInbox();
  } catch {} finally { btn.disabled = false; box.focus(); }
}
function renderInbox() {
  if (!S.user) return;
  if (!$('#chat-list')) buildInbox();
  const list = chats();
  if (!list.some(c => c.key === activeChat)) activeChat = isMobile() ? null : (list[0] ? list[0].key : null);
  const cur = list.find(c => c.key === activeChat);
  $('#message-list').classList.toggle('chat-open', !!cur);

  $('#chat-list').innerHTML = list.map(c => `<button class="chat-item ${c.key === activeChat ? 'active' : ''}" data-chat="${esc(c.key)}">${avatar(c.other)}
    <div class="chat-item-copy"><div class="chat-item-top"><strong>${esc(c.other)}</strong><time>${listTime(c.last.created_at)}</time></div>
    <span class="chat-item-post">re: ${esc(c.post_title)}</span><span class="chat-item-last">${c.last.sender_id === S.user.id ? 'You: ' : ''}${esc(c.last.text)}</span></div></button>`).join('')
    || '<p class="chat-empty">No messages yet. Use Contact on a post to start one.</p>';

  $('#chat-compose').classList.toggle('hidden', !cur);
  $('#chat-head').classList.toggle('hidden', !cur);
  const sc = $('#chat-scroll');
  if (!cur) { sc.innerHTML = '<p class="chat-empty">Select a conversation to see your messages.</p>'; sc.dataset.key = ''; return; }
  $('#chat-head').innerHTML = `<button class="chat-back" aria-label="Back to conversations">‹</button>${avatar(cur.other)}<div><strong>${esc(cur.other)}</strong><small>re: ${esc(cur.post_title)}</small></div>`;

  // keep the reader's place: jump to the newest message when a chat is opened or they are already at the bottom
  const stick = sc.dataset.key !== cur.key || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60, prev = sc.scrollTop;
  let day = '';
  sc.innerHTML = cur.msgs.map(m => {
    const mine = m.sender_id === S.user.id, label = dayLabel(m.created_at);
    const sep = label !== day ? `<div class="chat-day">${esc(label)}</div>` : ''; day = label;
    return sep + `<div class="bub-row ${mine ? 'mine' : 'theirs'}"><div class="bub"><div class="bub-text">${esc(m.text)}</div>
      <div class="bub-meta">${clock(m.created_at)} · <button class="bub-del" data-delmsg="${esc(m.id)}">Delete</button></div></div></div>`;
  }).join('');
  sc.dataset.key = cur.key;
  sc.scrollTop = stick ? sc.scrollHeight : prev;
}
function renderAll() {
  const n = t => S.posts.filter(p => p.type === t).length;
  $('#st-needs').textContent = n('NEED'); $('#st-offers').textContent = n('HAVE');
  $('#st-matches').textContent = $('#ms-count').textContent = S.matches.length;
  $('#st-mine').textContent = S.mine.filter(p => p.status === 'OPEN').length;
  $('#badge-matches').textContent = S.matches.length; $('#chip-matches').textContent = S.matches.length + ' matches';
  $('#tc-all').textContent = S.posts.length; $('#tc-need').textContent = n('NEED'); $('#tc-have').textContent = n('HAVE');
  $('#match-list').innerHTML = S.matches.slice(0, 3).map(matchRow).join('') || '<p style="font-size:11px;color:#829186">Post a need or an offer and matches show up here.</p>';
  $('#all-match-list').innerHTML = S.matches.map(card).join('') || '<p style="color:#8d9991">No matches yet. Create a post in the same category as someone else\'s.</p>';
  renderBoard(); renderDiscover();
}

// ---------- actions ----------
document.addEventListener('click', async e => {
  const dm = e.target.closest('[data-delmsg]');
  if (dm) { if (confirm('Delete this message from your inbox? The other person will still see it.')) { await api('/api/messages/' + dm.dataset.delmsg, { method: 'DELETE' }); loadInbox(); } return; }
  const c = e.target.closest('[data-contact]'), s = e.target.closest('[data-status]'), d = e.target.closest('[data-del]'), pi = e.target.closest('.post-item');
  if (c) { if (needLogin()) return; S.msgTo = { post: c.dataset.contact, to: c.dataset.to }; $('#msg-title').textContent = 'Re: ' + c.dataset.title; $('#msg-text').value = ''; open('#msg-modal'); }
  else if (s) { await api(`/api/posts/${s.dataset.id}/status`, { method: 'PATCH', json: { status: s.dataset.status } }); toast('Post marked as done'); refresh(); }
  else if (d && confirm('Delete this post? Its photo and all messages about it will be deleted too.')) { await api('/api/posts/' + d.dataset.del, { method: 'DELETE' }); refresh(); }
  else if (pi) {
    const p = S.posts.find(x => x.id === pi.dataset.id);
    if (!p || (S.user && p.user_id === S.user.id) || needLogin()) return;
    S.msgTo = { post: p.id, to: p.user_id }; $('#msg-title').textContent = 'Re: ' + p.title; $('#msg-text').value = ''; open('#msg-modal');
  }
});
$('#msg-send').onclick = async () => {
  const text = $('#msg-text').value.trim(); if (!text) return toast('Write a message first');
  await api(`/api/posts/${S.msgTo.post}/messages`, { method: 'POST', json: { text, to: S.msgTo.to } });
  activeChat = S.msgTo.post + '|' + S.msgTo.to;   // open this conversation next time Messages is shown
  close('#msg-modal'); toast('Message sent'); loadInbox();
};
['#new-post', '#new-post-2'].forEach(id => $(id).onclick = () => { if (!needLogin()) open('#modal'); });
$('#close-modal').onclick = () => close('#modal');
$('#type-toggle').onclick = e => { const t = e.target.dataset.t; if (!t) return; S.type = t; [...$('#type-toggle').children].forEach(b => b.classList.toggle('active', b.dataset.t === t)); };
$('#photo-input').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  if (f.size > 5e6) { e.target.value = ''; return toast('Photo must be under 5 MB'); }
  $('#photo-preview img').src = URL.createObjectURL(f); $('#photo-preview').classList.remove('hidden');
};
$('#remove-photo').onclick = e => { e.preventDefault(); $('#photo-input').value = ''; $('#photo-preview').classList.add('hidden'); };
$('#publish').onclick = async () => {
  const title = $('#new-title').value.trim(); if (!title) return toast('Add a title first');
  const fd = new FormData();
  fd.set('type', S.type); fd.set('category', $('#new-cat').value); fd.set('title', title); fd.set('description', $('#new-desc').value);
  if (S.here) { fd.set('lat', S.here.lat); fd.set('lng', S.here.lng); }
  const f = $('#photo-input').files[0]; if (f) fd.set('image', f);
  await api('/api/posts', { method: 'POST', body: fd });
  close('#modal'); $('#new-title').value = $('#new-desc').value = ''; $('#remove-photo').click(); toast('Post published'); refresh();
};
$('#search').oninput = renderDiscover; $('#category').onchange = renderDiscover;
$('#near-btn').onclick = () => {
  if (!S.here) return toast('Allow location access to filter by distance');
  S.near = !S.near; $('#near-btn').style.cssText = S.near ? 'background:#dff0e5;color:#2d6a4f' : ''; refresh();
};

// ---------- start ----------
$('#new-cat').innerHTML = CATS.map(c => `<option>${c}</option>`).join('');
$('#category').innerHTML = '<option value="ALL">All categories</option>' + CATS.map(c => `<option>${c}</option>`).join('');
navigator.geolocation?.getCurrentPosition(p => { S.here = { lat: p.coords.latitude, lng: p.coords.longitude }; refresh(); }, () => {});
paintUser();
