const express = require('express'), admin = require('firebase-admin'), multer = require('multer'),
  path = require('path'), fs = require('fs'), crypto = require('crypto');

admin.initializeApp(); // Cloud Run: automatic. Local: set GOOGLE_APPLICATION_CREDENTIALS to your key file.
const db = admin.firestore();
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5e6 } });

// A stray error must never take the whole website down: log it and keep serving.
process.on('unhandledRejection', e => console.error('Unhandled rejection:', e));
process.on('uncaughtException', e => console.error('Uncaught exception:', e));

app.set('trust proxy', 1); // Render sits behind a proxy
const hits = new Map(); // simple per-IP rate limit: 300 API calls / minute
app.use('/api', (req, res, next) => {
  const now = Date.now(), h = (hits.get(req.ip) || []).filter(t => now - t < 60000);
  h.push(now); hits.set(req.ip, h);
  if (h.length > 300) return res.status(429).json({ error: 'Too many requests. Please slow down.' });
  next();
});
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ---------- helpers ----------
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Server error' }); });
async function verify(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  const d = await admin.auth().verifyIdToken(t);
  if (!d.email_verified) throw new Error('Email not verified');
  return { id: d.uid, name: d.name || d.email };
}
async function auth(req, res, next) {
  try { req.user = await verify(req); next(); } catch { res.status(401).json({ error: 'Please log in' }); }
}
const toPost = d => ({ id: d.id, ...d.data() });
function km(a, b) {
  if ([a.lat, a.lng, b.lat, b.lng].some(v => v == null)) return null;
  const r = x => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
const words = s => new Set((s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []);
// score = 40*(same category) + 40*(keyword overlap) + 20*(closeness within 10 km)
function score(a, b) {
  const wa = words(a.title + ' ' + a.description), wb = words(b.title + ' ' + b.description);
  const common = [...wa].filter(w => wb.has(w)).length;
  const kw = Math.min(1, (common / Math.max(1, Math.min(wa.size, wb.size))) * 2);
  const d = km(a, b);
  return Math.round((a.category === b.category ? 40 : 0) + 40 * kw + (d != null && d <= 10 ? 20 * (1 - d / 10) : 0));
}
async function saveImage(f) {
  if (!f) return null;
  const name = crypto.randomUUID() + path.extname(f.originalname).toLowerCase();
  if (process.env.SUPABASE_URL) { // cloud object storage (Supabase Storage)
    const bucket = process.env.SUPABASE_BUCKET || 'post-images', base = process.env.SUPABASE_URL;
    const r = await fetch(`${base}/storage/v1/object/${bucket}/${name}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_KEY, 'Content-Type': f.mimetype },
      body: f.buffer,
    });
    if (!r.ok) throw new Error('Image upload failed: ' + await r.text());
    return `${base}/storage/v1/object/public/${bucket}/${name}`;
  }
  fs.mkdirSync('uploads', { recursive: true }); // local fallback for development
  fs.writeFileSync(path.join('uploads', name), f.buffer);
  return '/uploads/' + name;
}

// Removes a stored photo (Supabase or local fallback). Never throws: a failed clean-up must not block deleting the post.
async function deleteImage(url) {
  if (!url) return;
  try {
    if (process.env.SUPABASE_URL) {
      const bucket = process.env.SUPABASE_BUCKET || 'post-images', base = process.env.SUPABASE_URL;
      const prefix = `${base}/storage/v1/object/public/${bucket}/`;
      if (url.startsWith(prefix)) {
        const r = await fetch(`${base}/storage/v1/object/${bucket}/${url.slice(prefix.length)}`, {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_KEY },
        });
        if (!r.ok) console.error('Image delete failed:', r.status, await r.text());
        return;
      }
    }
    if (url.startsWith('/uploads/')) fs.unlink(path.join('uploads', path.basename(url)), () => {});
  } catch (e) { console.error('Image delete error:', e.message); }
}
// Deletes every message that belongs to a post (Firestore allows 500 writes per batch).
async function deleteMessagesOf(postId) {
  const snap = await db.collection('messages').where('post_id', '==', postId).get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
}

// ---------- open posts, kept in memory ----------
// Only OPEN posts are ever loaded (finished posts stay in Firestore but are never read).
// The server keeps them in memory and Firestore sends only what CHANGES (a live listener), so database reads grow with
// the number of changes, not with the number of visitors, and every server copy stays up to date by itself.
const open = new Map();                       // id -> post (OPEN posts only)
let live = false, sortedOpen = null, gen = 0; // live: the listener is running; gen: bumps on every change
const newestFirst = (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''));
function changed() { sortedOpen = null; gen++; dropOpenCache(); }
function watchOpenPosts() {
  let first = true, stopped = false, stop = () => {};
  const restart = err => {                       // listener lost or failed: serve from the cached one-off read, try again in 5 s
    if (stopped) return; stopped = true;
    console.error('open-posts listener:', err && err.message); live = false; changed();
    try { stop(); } catch {}
    setTimeout(watchOpenPosts, 5000);
  };
  try {
    stop = db.collection('posts').where('status', '==', 'OPEN').onSnapshot(snap => {
      if (stopped) return;
      try {
        if (first) { open.clear(); first = false; }  // a fresh start (or a restart after an error) begins from the full list
        snap.docChanges().forEach(c => c.type === 'removed' ? open.delete(c.doc.id) : open.set(c.doc.id, toPost(c.doc)));
        live = true; changed();
      } catch (e) { restart(e); }                    // never let one bad document stop the server
    }, restart);
  } catch (e) { restart(e); }
}
// the same-instance writes are applied straight away, so a user sees their own change without waiting for the listener
const localSet = p => { open.set(p.id, p); changed(); };
const localDel = id => { open.delete(id); changed(); };

// Fallback (only used while the listener is not running): one read of all OPEN posts shared for 30 s.
const CACHE_MS = 30000;
let openCache = null, openAt = 0, openLoad = null, openVer = 0;
function readOpenOnce() {
  if (openCache && Date.now() - openAt < CACHE_MS) return Promise.resolve(openCache);
  if (openLoad) return openLoad;
  const v = openVer;
  const p = db.collection('posts').where('status', '==', 'OPEN').get().then(snap => {
    const list = snap.docs.map(toPost).sort(newestFirst);
    if (v === openVer) { openCache = list; openAt = Date.now(); }
    return list;
  }).finally(() => { if (openLoad === p) openLoad = null; });
  return (openLoad = p);
}
function dropOpenCache() { openVer++; openCache = null; openLoad = null; }

// the open posts, newest first (callers must not modify the returned list)
async function openPosts() {
  if (!live) return readOpenOnce();
  return sortedOpen || (sortedOpen = [...open.values()].sort(newestFirst));
}
// the best matches (score 40 or more, up to 10) for one post, taken from a list of open posts
const matchesFor = (post, list) => list.filter(p => p.type !== post.type && p.user_id !== post.user_id)
  .map(p => ({ ...p, score: score(post, p), distance: km(post, p) }))
  .filter(p => p.score >= 40).sort((a, b) => b.score - a.score).slice(0, 10);
const matchMemo = new Map(); let memoGen = -1;   // finished "Matched for you" lists, valid until any post changes
watchOpenPosts();

// ---------- posts (Firestore collection: posts) ----------
app.get('/api/posts', wrap(async (req, res) => {
  const { type, category, q, lat, lng, radius, mine } = req.query;
  let list;
  if (mine) {
    let u; try { u = await verify(req); } catch { return res.json([]); }
    list = (await openPosts()).filter(p => p.user_id === u.id);
  } else list = await openPosts();
  let out = list;
  if (type) out = out.filter(p => p.type === type);
  if (category) out = out.filter(p => p.category === category);
  if (q) out = out.filter(p => (p.title + ' ' + p.description).toLowerCase().includes(q.toLowerCase()));
  if (lat && lng) {
    const here = { lat: +lat, lng: +lng };
    out = out.map(p => ({ ...p, distance: km(here, p) }))
      .filter(p => !radius || (p.distance != null && p.distance <= +radius))
      .sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9));
  }
  res.json(out.slice(0, 200));
}));
app.post('/api/posts', auth, upload.single('image'), wrap(async (req, res) => {
  const b = req.body;
  if (!['NEED', 'HAVE'].includes(b.type) || !b.title || !b.category) return res.status(400).json({ error: 'Type, category and title are required' });
  const num = v => (v === '' || v == null || isNaN(+v) ? null : +v);
  const post = {
    user_id: req.user.id, owner: req.user.name, type: b.type, category: b.category, title: b.title,
    description: b.description || '', image_url: await saveImage(req.file), lat: num(b.lat), lng: num(b.lng),
    available_from: b.available_from || null, available_to: b.available_to || null,
    status: 'OPEN', created_at: new Date().toISOString(),
  };
  const ref = await db.collection('posts').add(post);
  localSet({ id: ref.id, ...post });
  res.json({ id: ref.id, ...post });
}));
async function ownPost(req, res) {
  const d = await db.collection('posts').doc(req.params.id).get();
  if (!d.exists || d.data().user_id !== req.user.id) { res.status(403).json({ error: 'Not your post' }); return null; }
  return d.ref;
}
app.patch('/api/posts/:id/status', auth, wrap(async (req, res) => {
  if (!['OPEN', 'RESOLVED', 'UNAVAILABLE', 'COMPLETED'].includes(req.body.status)) return res.status(400).json({ error: 'Invalid status' });
  const ref = await ownPost(req, res); if (!ref) return;
  await ref.update({ status: req.body.status });
  if (req.body.status === 'OPEN') localSet(toPost(await ref.get())); else localDel(ref.id);
  res.json({ ok: true });
}));
app.delete('/api/posts/:id', auth, wrap(async (req, res) => {
  const ref = await ownPost(req, res); if (!ref) return;
  const post = (await ref.get()).data();
  await deleteImage(post.image_url);        // remove the photo from storage
  await deleteMessagesOf(ref.id);           // remove all messages about this post
  await ref.delete(); localDel(ref.id); res.json({ ok: true });
}));
app.get('/api/posts/:id/matches', wrap(async (req, res) => {
  const list = await openPosts();
  let post = list.find(p => p.id === req.params.id);
  if (!post) {                                            // not an open post: read just that one
    const d = await db.collection('posts').doc(req.params.id).get();
    if (!d.exists) return res.status(404).json({ error: 'Not found' });
    post = toPost(d);
  }
  res.json(matchesFor(post, list));
}));
// "Matched for you": matches for all of the user's open posts in one request (the open posts are loaded once and reused).
app.get('/api/matches', wrap(async (req, res) => {
  let u; try { u = await verify(req); } catch { return res.json([]); }
  const list = await openPosts();
  if (live) { if (memoGen !== gen) { matchMemo.clear(); memoGen = gen; } if (matchMemo.has(u.id)) return res.json(matchMemo.get(u.id)); }
  const mine = list.filter(p => p.user_id === u.id).slice(0, 10), seen = new Set();
  const out = mine.flatMap(x => matchesFor(x, list).map(y => ({ ...y, for_title: x.title })))
    .filter(m => !seen.has(m.id) && seen.add(m.id)).sort((a, b) => b.score - a.score);
  if (live && memoGen === gen) matchMemo.set(u.id, out);
  res.json(out);
}));

// ---------- messages (Firestore collection: messages) ----------
app.post('/api/posts/:id/messages', auth, wrap(async (req, res) => {
  const d = await db.collection('posts').doc(req.params.id).get();
  const text = String(req.body.text || '').trim();
  if (!d.exists || !text) return res.status(400).json({ error: 'Message text is required' });
  if (text.length > 1000) return res.status(400).json({ error: 'Message is too long (max 1000 characters)' });
  const owner = d.data().user_id;
  let receiver = owner, receiverName = d.data().owner;   // anyone else always writes to the post owner
  if (req.user.id === owner) {              // the owner may only reply to someone who messaged them about this post
    const to = req.body.to;
    const prior = to ? await db.collection('messages').where('post_id', '==', d.id).where('sender_id', '==', to).get() : { docs: [] };
    if (!prior.docs.some(m => m.data().receiver_id === owner)) return res.status(400).json({ error: 'You can only reply to someone who contacted you about this post' });
    receiver = to; receiverName = prior.docs[0].data().sender;
  }
  await db.collection('messages').add({
    post_id: d.id, post_title: d.data().title, sender_id: req.user.id, sender: req.user.name,
    receiver_id: receiver, receiver: receiverName || '', text, hidden_for: [], created_at: new Date().toISOString(),
  });
  res.json({ ok: true });
}));

// Name of a user we only know by id (older messages did not store the receiver's name).
const nameCache = new Map();
async function nameOf(uid) {
  if (nameCache.has(uid)) return nameCache.get(uid);
  try {
    const u = await admin.auth().getUser(uid), n = u.displayName || u.email || 'User';
    nameCache.set(uid, n); return n;
  } catch { return 'User'; }
}

// Returns the whole conversation history (oldest first). Each message carries other_id / other_name:
// the person on the other side of the chat, so the app can group messages into conversations like a messenger.
app.get('/api/messages', auth, wrap(async (req, res) => {
  const me = req.user.id;
  const [a, b] = await Promise.all([
    db.collection('messages').where('sender_id', '==', me).get(),
    db.collection('messages').where('receiver_id', '==', me).get(),
  ]);
  const map = new Map();
  [...a.docs, ...b.docs].forEach(d => map.set(d.id, { id: d.id, ...d.data() }));
  for (const [id, m] of map) if ((m.hidden_for || []).includes(me)) map.delete(id);   // messages this user deleted
  const msgs = [...map.values()].sort((x, y) => x.created_at.localeCompare(y.created_at)).slice(-2000);
  const names = new Map();                                   // user id -> name, learned from messages they sent
  msgs.forEach(m => { if (m.sender_id && m.sender) names.set(m.sender_id, m.sender); });
  const missing = [...new Set(msgs.filter(m => m.sender_id === me && !names.has(m.receiver_id) && !m.receiver).map(m => m.receiver_id))];
  const looked = new Map(await Promise.all(missing.map(async id => [id, await nameOf(id)])));
  msgs.forEach(m => {
    const mine = m.sender_id === me;
    m.other_id = mine ? m.receiver_id : m.sender_id;
    m.other_name = mine ? (names.get(m.receiver_id) || m.receiver || looked.get(m.receiver_id) || 'User') : m.sender;
  });
  res.json(msgs);
}));

// Cheap "anything new?" check used every 20 s: Firestore counts the user's received messages for about 1 read in total,
// instead of the app re-reading the whole inbox each time. The app loads the inbox only when this number changes.
app.get('/api/messages/count', auth, async (req, res) => {
  try {
    const s = await db.collection('messages').where('receiver_id', '==', req.user.id).count().get();
    res.json({ n: s.data().count });
  } catch (e) { console.error(e); res.json({ n: null }); }   // n: null makes the app fall back to loading the inbox
});

// Deleting a message hides it for the current user only. The other person still sees it.
// Once both people have deleted it, the record itself is removed.
app.delete('/api/messages/:id', auth, wrap(async (req, res) => {
  const ref = db.collection('messages').doc(req.params.id), d = await ref.get();
  if (!d.exists || ![d.data().sender_id, d.data().receiver_id].includes(req.user.id)) return res.status(403).json({ error: 'Not your message' });
  const m = d.data(), hidden = [...new Set([...(m.hidden_for || []), req.user.id])];
  if (hidden.includes(m.sender_id) && hidden.includes(m.receiver_id)) await ref.delete();
  else await ref.update({ hidden_for: hidden });
  res.json({ ok: true });
}));

app.get('/health', (_, res) => res.send('ok'));
const port = process.env.PORT || 8080;
app.listen(port, () => console.log('FindX running on :' + port));
