'use strict';
const path = require('path'), fs = require('fs'), crypto = require('crypto'), http = require('http');
const express = require('express'), bcrypt = require('bcryptjs'), { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const SITE = process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || 'https://saleh-gram.ir';
const MAX_IMG = 5 * 1024 * 1024;
const DATA = path.join(__dirname, 'data'), UP = path.join(__dirname, 'uploads');
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(UP, { recursive: true });

const db = new DatabaseSync(path.join(DATA, 'salehgram.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE, display_name TEXT, pass TEXT, last_seen INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS chats(id INTEGER PRIMARY KEY, type TEXT, title TEXT, dm_key TEXT UNIQUE, owner_id INTEGER, created INTEGER);
CREATE TABLE IF NOT EXISTS members(chat_id INTEGER, user_id INTEGER, PRIMARY KEY(chat_id,user_id));
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, chat_id INTEGER, sender_id INTEGER, text TEXT, image TEXT, created INTEGER);`);

const q = s => db.prepare(s);
const now = () => Date.now();
const online = new Map();
function parseCookies(h = '') { const o = {}; h.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function userFromReq(req) { const t = parseCookies(req.headers.cookie).sg_session; if (!t) return null; return q('SELECT u.id,u.username,u.display_name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(t) || null; }
const pubUser = u => u && ({ id: u.id, username: u.username, display_name: u.display_name, online: online.has(u.id), last_seen: u.last_seen });
const isMember = (c, u) => !!q('SELECT 1 FROM members WHERE chat_id=? AND user_id=?').get(c, u);
const memberIds = c => q('SELECT user_id FROM members WHERE chat_id=?').all(c).map(r => r.user_id);
function sendTo(uid, obj) { const s = online.get(uid); if (s) { const d = JSON.stringify(obj); s.forEach(w => w.readyState === 1 && w.send(d)); } }
function broadcastPresence(uid, isOn) {
  const peers = q('SELECT DISTINCT m2.user_id FROM members m1 JOIN members m2 ON m1.chat_id=m2.chat_id WHERE m1.user_id=? AND m2.user_id!=?').all(uid, uid);
  const ls = q('SELECT last_seen FROM users WHERE id=?').get(uid)?.last_seen;
  peers.forEach(p => sendTo(p.user_id, { type: 'presence', user_id: uid, online: isOn, last_seen: ls }));
}
function chatView(chatId, me) {
  const c = q('SELECT * FROM chats WHERE id=?').get(chatId); if (!c) return null;
  const members = q('SELECT u.id,u.username,u.display_name,u.last_seen FROM members m JOIN users u ON u.id=m.user_id WHERE m.chat_id=?').all(chatId).map(pubUser);
  const last = q('SELECT id,sender_id,text,image,created FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT 1').get(chatId) || null;
  let title = c.title; if (c.type === 'dm') { const o = members.find(m => m.id !== me) || members[0]; title = o?.display_name || o?.username; }
  return { id: c.id, type: c.type, title, members, last };
}
function createMessage(me, chatId, text, image) {
  const r = q('INSERT INTO messages(chat_id,sender_id,text,image,created) VALUES(?,?,?,?,?)').run(chatId, me.id, text || null, image || null, now());
  const msg = { id: Number(r.lastInsertRowid), chat_id: chatId, sender_id: me.id, sender_name: me.display_name || me.username, text: text || null, image: image || null, created: now() };
  memberIds(chatId).forEach(u => sendTo(u, { type: 'message', message: msg }));
  return msg;
}
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));
const auth = (req, res, next) => { const u = userFromReq(req); if (!u) return res.status(401).json({ error: 'login' }); req.user = u; next(); };
function setSession(req, res, uid) {
  const t = crypto.randomBytes(32).toString('hex'); q('INSERT INTO sessions VALUES(?,?,?)').run(t, uid, now());
  res.setHeader('Set-Cookie', `sg_session=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000${req.secure ? '; Secure' : ''}`);
}
const E = { user: 'نام کاربری باید ۳ تا ۳۲ حرف لاتین باشد', pass: 'رمز حداقل ۶ حرف', taken: 'این نام کاربری گرفته شده', wrong: 'نام کاربری یا رمز اشتباه است' };
app.post('/api/register', (req, res) => {
  const { username = '', password = '', display_name = '' } = req.body || {};
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) return res.status(400).json({ error: E.user });
  if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: E.pass });
  if (q('SELECT 1 FROM users WHERE username=?').get(username)) return res.status(409).json({ error: E.taken });
  const r = q('INSERT INTO users(username,display_name,pass,last_seen,created) VALUES(?,?,?,?,?)').run(username, String(display_name).slice(0, 64) || username, bcrypt.hashSync(password, 10), now(), now());
  setSession(req, res, Number(r.lastInsertRowid)); res.json({ ok: true });
});
app.post('/api/login', (req, res) => {
  const { username = '', password = '' } = req.body || {};
  const u = q('SELECT * FROM users WHERE username=?').get(String(username));
  if (!u || !bcrypt.compareSync(String(password), u.pass)) return res.status(401).json({ error: E.wrong });
  setSession(req, res, u.id); res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { const t = parseCookies(req.headers.cookie).sg_session; if (t) q('DELETE FROM sessions WHERE token=?').run(t); res.setHeader('Set-Cookie', 'sg_session=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json(req.user));
app.get('/api/users/search', auth, (req, res) => {
  const s = String(req.query.q || '').replace(/[%_\\]/g, '').trim(); if (!s) return res.json([]);
  res.json(q('SELECT id,username,display_name,last_seen FROM users WHERE username LIKE ? AND id!=? LIMIT 20').all(s + '%', req.user.id).map(pubUser));
});
app.get('/api/chats', auth, (req, res) => {
  const ids = q('SELECT chat_id FROM members WHERE user_id=?').all(req.user.id).map(r => r.chat_id);
  res.json(ids.map(i => chatView(i, req.user.id)).sort((a, b) => (b.last?.id || 0) - (a.last?.id || 0)));
});
app.post('/api/chats/dm', auth, (req, res) => {
  const other = q('SELECT id FROM users WHERE id=?').get(Number(req.body?.user_id));
  if (!other || other.id === req.user.id) return res.status(400).json({ error: 'bad' });
  const key = [req.user.id, other.id].sort((a, b) => a - b).join(':');
  let c = q('SELECT id FROM chats WHERE dm_key=?').get(key);
  if (!c) {
    const r = q("INSERT INTO chats(type,dm_key,created) VALUES('dm',?,?)").run(key, now()); c = { id: Number(r.lastInsertRowid) };
    q('INSERT INTO members VALUES(?,?)').run(c.id, req.user.id); q('INSERT INTO members VALUES(?,?)').run(c.id, other.id);
    sendTo(other.id, { type: 'chat', chat: chatView(c.id, other.id) });
  }
  res.json(chatView(c.id, req.user.id));
});
app.post('/api/chats/group', auth, (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 64); if (!title) return res.status(400).json({ error: 'bad' });
  const id = Number(q("INSERT INTO chats(type,title,owner_id,created) VALUES('group',?,?,?)").run(title, req.user.id, now()).lastInsertRowid);
  new Set([req.user.id, ...(Array.isArray(req.body?.members) ? req.body.members.map(Number) : [])]).forEach(u => { if (q('SELECT 1 FROM users WHERE id=?').get(u)) q('INSERT OR IGNORE INTO members VALUES(?,?)').run(id, u); });
  memberIds(id).forEach(u => u !== req.user.id && sendTo(u, { type: 'chat', chat: chatView(id, u) }));
  res.json(chatView(id, req.user.id));
});
app.post('/api/chats/:id/members', auth, (req, res) => {
  const id = Number(req.params.id); const c = q('SELECT * FROM chats WHERE id=?').get(id);
  if (!c || c.type !== 'group' || !isMember(id, req.user.id)) return res.status(403).json({ error: 'deny' });
  const u = q('SELECT id FROM users WHERE id=?').get(Number(req.body?.user_id)); if (!u) return res.status(404).json({ error: 'bad' });
  q('INSERT OR IGNORE INTO members VALUES(?,?)').run(id, u.id);
  memberIds(id).forEach(m => sendTo(m, { type: 'chat', chat: chatView(id, m) }));
  res.json(chatView(id, req.user.id));
});
app.get('/api/chats/:id/messages', auth, (req, res) => {
  const id = Number(req.params.id); if (!isMember(id, req.user.id)) return res.status(403).json({ error: 'deny' });
  res.json(q('SELECT m.*, COALESCE(u.display_name,u.username) sender_name FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE chat_id=? ORDER BY m.id DESC LIMIT 50').all(id).reverse());
});
const IMG = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
app.post('/api/chats/:id/image', auth, express.raw({ type: Object.keys(IMG), limit: MAX_IMG }), (req, res) => {
  const id = Number(req.params.id); if (!isMember(id, req.user.id)) return res.status(403).json({ error: 'deny' });
  const ext = IMG[req.headers['content-type']]; if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'JPG/PNG/GIF/WEBP' });
  const name = crypto.randomBytes(16).toString('hex') + '.' + ext; fs.writeFileSync(path.join(UP, name), req.body);
  res.json(createMessage(req.user, id, String(req.query.caption || '').slice(0, 4000), '/uploads/' + name));
});
app.use('/uploads', express.static(UP));
app.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${SITE}/sitemap.xml\n`));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE}/</loc></url></urlset>`));
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => res.status(err.type === 'entity.too.large' ? 413 : 500).json({ error: 'Error' }));
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
server.on('upgrade', (req, sock, head) => {
  const u = req.url.startsWith('/ws') && userFromReq(req); if (!u) return sock.destroy();
  wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, u));
});
wss.on('connection', (ws, user) => {
  ws.isAlive = true; ws.on('pong', () => ws.isAlive = true);
  const first = !online.has(user.id); if (first) online.set(user.id, new Set());
  online.get(user.id).add(ws); if (first) broadcastPresence(user.id, true);
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const cid = Number(m.chat_id); if (!isMember(cid, user.id)) return;
    if (m.type === 'send') { const text = String(m.text || '').trim().slice(0, 4000); if (text) createMessage(user, cid, text); }
    else if (m.type === 'typing') memberIds(cid).forEach(u => u !== user.id && sendTo(u, { type: 'typing', chat_id: cid, user_id: user.id, name: user.display_name }));
  });
  ws.on('close', () => {
    const s = online.get(user.id); if (!s) return; s.delete(ws);
    if (!s.size) { online.delete(user.id); q('UPDATE users SET last_seen=? WHERE id=?').run(now(), user.id); broadcastPresence(user.id, false); }
  });
});
setInterval(() => wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }), 30000).unref();
server.listen(PORT, () => console.log('SalehGram on ' + PORT));
