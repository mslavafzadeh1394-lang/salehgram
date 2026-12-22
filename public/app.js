'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#e17076', '#7bc862', '#65aadd', '#a695e7', '#ee7aae', '#6ec9cb', '#faa774'];
const avatar = (name, id, on) => `<div class="avatar ${on ? 'on' : ''}" style="background:${COLORS[(id || 0) % COLORS.length]}">${esc((name || '?').trim()[0] || '?')}</div>`;
const fmtTime = t => new Date(t).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
const fmtDay = t => new Date(t).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
const T = { online: 'آنلاین', seen: 'آخرین بازدید: ', recent: 'لحظاتی پیش', login: 'ورود', reg: 'ثبت‌نام', typing: 'در حال نوشتن...', photo: '[عکس] ', group: 'گروه', start: 'گفتگو را شروع کنید', none: 'هنوز گفتگویی ندارید', members: ' عضو', notfound: 'کاربری پیدا نشد', gname: 'نام گروه:', gmem: 'نام کاربری اعضا (با کاما):', add: 'نام کاربری عضو جدید:', out: 'خارج می‌شوید؟', big: 'حداکثر ۵ مگابایت' };
function lastSeen(u) {
  if (!u) return ''; if (u.online) return T.online;
  if (!u.last_seen || Date.now() - u.last_seen < 60e3) return T.seen + T.recent;
  return T.seen + (Date.now() - u.last_seen < 864e5 ? fmtTime(u.last_seen) : fmtDay(u.last_seen));
}
async function api(url, opt = {}) {
  const r = await fetch(url, { credentials: 'same-origin', ...opt, headers: opt.body && !(opt.body instanceof Blob) ? { 'Content-Type': 'application/json' } : opt.headers });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Error'); return j;
}
let me = null, chats = [], current = null, ws = null, unread = {}, mode = 'login', typingTimer = null, lastTyping = 0;
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  mode = b.dataset.mode; document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelector('.reg').classList.toggle('hidden', mode !== 'register'); $('#authBtn').textContent = mode === 'login' ? T.login : T.reg;
});
$('#authForm').onsubmit = async e => {
  e.preventDefault(); $('#authErr').textContent = '';
  try { await api('/api/' + mode, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) }); boot(); } catch (er) { $('#authErr').textContent = er.message; }
};
$('#logout').onclick = async () => { if (!confirm(T.out)) return; await api('/api/logout', { method: 'POST' }); location.reload(); };
async function boot() {
  try { me = await api('/api/me'); } catch { $('#auth').classList.remove('hidden'); $('#main').classList.add('hidden'); return; }
  $('#auth').classList.add('hidden'); $('#main').classList.remove('hidden');
  chats = await api('/api/chats'); renderChats(); connect();
}
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'message') onMessage(m.message);
    else if (m.type === 'chat') { upsertChat(m.chat); renderChats(); if (current?.id === m.chat.id) { current = m.chat; renderHead(); } }
    else if (m.type === 'presence') { chats.forEach(c => c.members.forEach(u => { if (u.id === m.user_id) { u.online = m.online; u.last_seen = m.last_seen; } })); renderChats(); if (current) renderHead(); }
    else if (m.type === 'typing' && current?.id === m.chat_id) { $('#cStatus').textContent = (current.type === 'group' ? m.name + ' ' : '') + T.typing; clearTimeout(typingTimer); typingTimer = setTimeout(renderHead, 3000); }
  };
  ws.onclose = () => setTimeout(connect, 2000);
  ws.onopen = async () => { chats = await api('/api/chats'); renderChats(); if (current) openChat(current.id); };
}
function upsertChat(c) { const i = chats.findIndex(x => x.id === c.id); if (i >= 0) chats[i] = c; else chats.unshift(c); }
function onMessage(msg) {
  const c = chats.find(x => x.id === msg.chat_id);
  if (!c) api('/api/chats').then(l => { chats = l; renderChats(); }); else { c.last = msg; chats = [c, ...chats.filter(x => x !== c)]; }
  if (current?.id === msg.chat_id) appendMsg(msg); else if (msg.sender_id !== me.id) unread[msg.chat_id] = (unread[msg.chat_id] || 0) + 1;
  renderChats();
}
const other = c => c.type === 'dm' ? (c.members.find(u => u.id !== me.id) || c.members[0]) : null;
function renderChats() {
  $('#chats').innerHTML = chats.length ? chats.map(c => {
    const o = other(c); const prev = c.last ? (c.last.image ? T.photo : '') + (c.last.text || '') : (c.type === 'group' ? T.group : T.start);
    return `<div class="item ${current?.id === c.id ? 'active' : ''}" data-id="${c.id}">${avatar(c.title, o ? o.id : c.id + 3, o?.online)}<div class="meta"><b>${esc(c.title)}</b><small>${esc(prev)}</small></div><div class="time">${c.last ? fmtTime(c.last.created) : ''}${unread[c.id] ? `<br><span class="badge">${unread[c.id]}</span>` : ''}</div></div>`;
  }).join('') : `<div class="item"><small>${T.none}</small></div>`;
  document.querySelectorAll('#chats .item[data-id]').forEach(el => el.onclick = () => openChat(+el.dataset.id));
}
function renderHead() {
  if (!current) return; const o = other(current);
  $('#cTitle').textContent = current.title;
  $('#cAvatar').outerHTML = avatar(current.title, o ? o.id : current.id + 3, o?.online).replace('class="avatar', 'id="cAvatar" class="avatar');
  $('#cStatus').textContent = o ? lastSeen(o) : current.members.length + T.members;
  $('#addMember').classList.toggle('hidden', current.type !== 'group');
}
let lastDay = '';
function msgHtml(m) {
  const mine = m.sender_id === me.id; let h = '';
  const day = fmtDay(m.created); if (day !== lastDay) { lastDay = day; h += `<div class="day">${day}</div>`; }
  return h + `<div class="msg ${mine ? 'me' : ''}">${!mine && current?.type === 'group' ? `<div class="who">${esc(m.sender_name)}</div>` : ''}${m.image ? `<a href="${esc(m.image)}" target="_blank"><img src="${esc(m.image)}"></a>` : ''}${m.text ? esc(m.text) : ''}<span class="t">${fmtTime(m.created)}</span></div>`;
}
function appendMsg(m) { const box = $('#msgs'); box.insertAdjacentHTML('beforeend', msgHtml(m)); box.scrollTop = box.scrollHeight; }
async function openChat(id) {
  current = chats.find(c => c.id === id); if (!current) return; delete unread[id];
  $('#empty').classList.add('hidden'); $('#conv').classList.remove('hidden'); $('#main').classList.add('open');
  renderHead(); renderChats();
  const list = await api(`/api/chats/${id}/messages`); if (current?.id !== id) return;
  lastDay = ''; $('#msgs').innerHTML = list.map(msgHtml).join(''); $('#msgs').scrollTop = $('#msgs').scrollHeight;
}
$('#back').onclick = () => { $('#main').classList.remove('open'); current = null; renderChats(); };
$('#composer').onsubmit = e => {
  e.preventDefault(); const text = $('#text').value.trim(); if (!text || !current || ws?.readyState !== 1) return;
  ws.send(JSON.stringify({ type: 'send', chat_id: current.id, text })); $('#text').value = '';
};
$('#text').oninput = () => { if (current && ws?.readyState === 1 && Date.now() - lastTyping > 2000) { lastTyping = Date.now(); ws.send(JSON.stringify({ type: 'typing', chat_id: current.id })); } };
$('#file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || !current) return;
  if (f.size > 5242880) return alert(T.big);
  try { await api(`/api/chats/${current.id}/image?caption=${encodeURIComponent($('#text').value.trim())}`, { method: 'POST', body: f, headers: { 'Content-Type': f.type } }); $('#text').value = ''; } catch (er) { alert(er.message); }
};
let st;
$('#search').oninput = () => {
  clearTimeout(st); const v = $('#search').value.trim(); if (!v) { $('#results').innerHTML = ''; return; }
  st = setTimeout(async () => {
    const us = await api('/api/users/search?q=' + encodeURIComponent(v));
    $('#results').innerHTML = us.length ? us.map(u => `<div class="item" data-uid="${u.id}">${avatar(u.display_name, u.id, u.online)}<div class="meta"><b>${esc(u.display_name)}</b><small dir="ltr">@${esc(u.username)}</small></div></div>`).join('') : `<div class="item"><small>${T.notfound}</small></div>`;
    document.querySelectorAll('#results .item[data-uid]').forEach(el => el.onclick = async () => {
      const c = await api('/api/chats/dm', { method: 'POST', body: JSON.stringify({ user_id: +el.dataset.uid }) });
      upsertChat(c); $('#search').value = ''; $('#results').innerHTML = ''; openChat(c.id);
    });
  }, 250);
};
async function byName(n) { n = n.trim().replace(/^@/, ''); if (!n) return null; const us = await api('/api/users/search?q=' + encodeURIComponent(n)); return us.find(x => x.username.toLowerCase() === n.toLowerCase()) || null; }
$('#newGroup').onclick = async () => {
  const title = (prompt(T.gname) || '').trim(); if (!title) return;
  const ids = []; for (const n of (prompt(T.gmem) || '').split(/[,\s]+/)) { const u = await byName(n); if (u) ids.push(u.id); }
  try { const c = await api('/api/chats/group', { method: 'POST', body: JSON.stringify({ title, members: ids }) }); upsertChat(c); openChat(c.id); } catch (er) { alert(er.message); }
};
$('#addMember').onclick = async () => {
  const u = await byName(prompt(T.add) || ''); if (!u) return alert(T.notfound);
  try { current = await api(`/api/chats/${current.id}/members`, { method: 'POST', body: JSON.stringify({ user_id: u.id }) }); upsertChat(current); renderHead(); } catch (er) { alert(er.message); }
};
boot();
