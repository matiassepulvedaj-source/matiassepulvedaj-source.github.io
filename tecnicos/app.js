/* OpenSystem Técnicos · app PWA offline-first sobre Supabase */
(function () {
'use strict';
const TZ = 'America/Santiago';
const C = window.OS_CONFIG;

/* ---------- almacenamiento local (localStorage, o memoria si no hay) ---------- */
const mem = {};
const store = (() => {
  try { const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; }
  catch (e) { return { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } }; }
})();
const L = {
  get(k, d) { try { const v = store.getItem('os.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { store.setItem('os.' + k, JSON.stringify(v)); } catch (e) { toast('Memoria del teléfono llena'); } },
  del(k) { store.removeItem('os.' + k); }
};

const noLock = (name, timeout, fn) => fn();
const sb = supabase.createClient(C.url, C.key, { auth: { storage: store, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, lock: noLock } });

/* ---------- estado ---------- */
const S = {
  me: L.get('me', null),
  data: L.get('data', { profiles: [], clients: [], assignments: [], devices: [], visits: [], tasks: [], notifications: [], audit: [] }),
  outbox: L.get('outbox', []),
  lastSync: L.get('lastSync', null),
  online: navigator.onLine,
  syncing: false,
  view: { name: 'clients' },
  filter: 'todos', q: '', agendaWho: 'yo'
};
const save = () => { L.set('data', S.data); L.set('outbox', S.outbox); L.set('lastSync', S.lastSync); L.set('me', S.me); };
const isAdmin = () => S.me && S.me.role === 'admin';
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c == 'x' ? r : (r & 3 | 8)).toString(16); }));

/* ---------- utilidades ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d, o) => new Intl.DateTimeFormat('es-CL', Object.assign({ timeZone: TZ }, o)).format(new Date(d));
const fDate = d => fmt(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fTime = d => fmt(d, { hour: '2-digit', minute: '2-digit', hour12: false });
const fDT = d => fDate(d) + ' · ' + fTime(d);
const dayKey = d => fmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
function ago(d) {
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'ahora'; if (s < 3600) return 'hace ' + Math.floor(s / 60) + ' min';
  if (s < 86400) return 'hace ' + Math.floor(s / 3600) + ' h';
  const dd = Math.floor(s / 86400); if (dd === 1) return 'ayer'; if (dd < 30) return 'hace ' + dd + ' días';
  const m = Math.floor(dd / 30); return m < 12 ? 'hace ' + m + (m === 1 ? ' mes' : ' meses') : 'hace ' + Math.floor(m / 12) + ' año(s)';
}
const pname = id => { const p = S.data.profiles.find(x => x.id === id); return p ? p.full_name : '—'; };
const short = id => { const n = pname(id).split(' '); return n[0] + (n[1] ? ' ' + n[1][0] + '.' : ''); };
const cname = id => { const c = S.data.clients.find(x => x.id === id); return c ? c.name : '—'; };
const TYPES = { instalacion: 'Instalación', mantencion: 'Mantención', falla: 'Falla', revision: 'Revisión' };
const DTYPES = { camara: '📷 Cámara', nvr: '🗄️ NVR', dvr: '🗄️ DVR', antena: '📡 Antena', router: '🌐 Router', switch: '🔀 Switch', ap: '📶 Access Point', disco: '💽 Disco', otro: '🔧 Otro' };
const STATUS = { asignada: 'Asignada', aceptada: 'Aceptada', hecha: 'Hecha' };
const COLORS = ['#1E9BE0', '#F7941D', '#16A34A', '#9333EA', '#DC2626', '#0891B2'];
const colorOf = id => COLORS[Math.max(0, S.data.profiles.findIndex(p => p.id === id)) % COLORS.length];
const isPending = id => S.outbox.some(o => o.row && o.row.id === id);
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), 2800); }

/* ---------- sincronización ---------- */
function queue(table, op, row) {
  // aplica localmente y encola
  const key = { clients: 'clients', devices: 'devices', visits: 'visits', tasks: 'tasks' }[table];
  if (key) {
    const arr = S.data[key]; const i = arr.findIndex(x => x.id === row.id);
    if (i >= 0) arr[i] = Object.assign({}, arr[i], row); else arr.unshift(Object.assign({}, row));
  }
  S.outbox.push({ id: uuid(), table, op, row, at: new Date().toISOString() });
  save(); render(); if (S.online) sync();
}
function touchClientLocal(cid) { const c = S.data.clients.find(x => x.id === cid); if (c) { c.updated_at = new Date().toISOString(); c.updated_by = S.me.id; } }

async function pushOutbox() {
  while (S.outbox.length) {
    const o = S.outbox[0]; let r;
    if (o.table === 'photo') {
      const blob = await (await fetch(o.row.data)).blob();
      r = await sb.storage.from('fotos').upload(o.row.path, blob, { contentType: 'image/jpeg', upsert: true });
    } else if (o.op === 'insert') {
      r = await sb.from(o.table).insert(o.row);
      if (r.error && r.error.code === '23505') r = { error: null }; // ya estaba subido
    } else {
      const { id, ...rest } = o.row; r = await sb.from(o.table).update(rest).eq('id', id);
    }
    if (r.error) {
      if (/fetch|network|Failed/i.test(r.error.message || '')) throw r.error;
      console.warn('descartado', o, r.error); toast('No se pudo guardar un cambio: ' + r.error.message);
    }
    S.outbox.shift(); save();
  }
}
async function pull() {
  const q = t => sb.from(t).select('*');
  const res = await Promise.all([
    q('profiles').order('full_name'),
    q('clients').eq('deleted', false).order('updated_at', { ascending: false }),
    q('client_assignments'),
    q('devices').eq('deleted', false).order('updated_at', { ascending: false }),
    q('visits').order('visit_date', { ascending: false }).limit(500),
    q('tasks').order('scheduled_at').limit(500),
    q('notifications').order('created_at', { ascending: false }).limit(50),
    isAdmin() ? q('audit_log').order('created_at', { ascending: false }).limit(150) : Promise.resolve({ data: [] })
  ]);
  const err = res.find(r => r.error); if (err) throw err.error;
  const [p, c, a, d, v, t, n, au] = res.map(r => r.data || []);
  // conserva lo pendiente local que aún no sube
  const keepLocal = (remote, local) => { const pend = local.filter(x => isPending(x.id) && !remote.some(r => r.id === x.id)); return pend.concat(remote.map(r => isPending(r.id) ? (local.find(l => l.id === r.id) || r) : r)); };
  S.data = { profiles: p, clients: keepLocal(c, S.data.clients), assignments: a, devices: keepLocal(d, S.data.devices), visits: keepLocal(v, S.data.visits), tasks: keepLocal(t, S.data.tasks), notifications: n, audit: au };
  const meRow = p.find(x => x.id === S.me.id); if (meRow) S.me = Object.assign({}, S.me, meRow);
}
async function sync(manual) {
  if (S.syncing) return; if (!S.online) { if (manual) toast('Sin conexión. Se sincroniza al volver la señal.'); return; }
  S.syncing = true; renderSync();
  try { await pushOutbox(); await pull(); S.lastSync = new Date().toISOString(); save(); if (manual) toast('Sincronizado'); }
  catch (e) { console.warn(e); if (manual) toast('No se pudo sincronizar: ' + (e.message || e)); }
  S.syncing = false; render();
}
window.addEventListener('online', () => { S.online = true; renderSync(); sync(); });
window.addEventListener('offline', () => { S.online = false; renderSync(); });
setInterval(() => { if (S.me && S.online && document.visibilityState === 'visible') sync(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.me) sync(); });

/* ---------- tiempo real: avisos ---------- */
let channel = null;
function subscribe() {
  if (channel || !S.me) return;
  channel = sb.channel('n-' + S.me.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + S.me.id }, payload => {
      const n = payload.new; S.data.notifications.unshift(n); save(); render(); showBanner(n); sync();
      try { if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker.ready.then(r => r.showNotification(n.title, { body: n.body, icon: 'icon-192.png', tag: n.id })); } catch (e) {}
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => sync())
    .subscribe();
}
function showBanner(n) {
  const b = $('#banner');
  b.innerHTML = '<div style="font-size:26px">🔔</div><div style="flex:1"><b>' + esc(n.title) + '</b><div class="muted">' + esc(n.body || '') + '</div></div><button class="btn sm orange">Ver</button>';
  b.classList.remove('hidden'); b.onclick = () => { b.classList.add('hidden'); go({ name: 'agenda' }); };
  clearTimeout(showBanner.t); showBanner.t = setTimeout(() => b.classList.add('hidden'), 9000);
}

/* ---------- navegación ---------- */
function ask(msg, okText) { return new Promise(res => { const prev = $('#modal').classList.contains('hidden') ? null : $('#modal-card').innerHTML;
  openModal('<h3 style="margin-top:0">' + esc(msg) + '</h3><div class="btns"><button class="btn orange" id="ask-y">' + esc(okText || 'Sí') + '</button><button class="btn ghost" id="ask-n">No</button></div>');
  $('#ask-y').onclick = () => { closeModal(); res(true); }; $('#ask-n').onclick = () => { closeModal(); res(false); }; }); }

function go(v) { S.view = v; render(); window.scrollTo(0, 0); }
function openModal(html) { $('#modal-card').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* ---------- login ---------- */
function renderLogin(msg) {
  $('#app').innerHTML = `<div class="login"><div class="box">
   <img src="logo.png" alt="OpenSystem">
   <h1 style="text-align:center">Técnicos en terreno</h1>
   <form id="lf"><div class="field"><label>Correo</label><input id="le" type="email" autocomplete="username" required></div>
   <div class="field"><label>Contraseña</label><input id="lp" type="password" autocomplete="current-password" required></div>
   <button class="btn orange block" id="lb">Ingresar</button></form>
   <p class="muted small" id="lm">${esc(msg || 'El primer ingreso necesita internet. Después la app abre sin conexión.')}</p>
   <p class="muted small"><a href="#" id="lr">¿Olvidaste tu contraseña?</a></p></div></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault(); $('#lb').disabled = true; $('#lb').textContent = 'Ingresando…';
    const { data, error } = await sb.auth.signInWithPassword({ email: $('#le').value.trim(), password: $('#lp').value });
    if (error) { $('#lb').disabled = false; $('#lb').textContent = 'Ingresar'; $('#lm').textContent = error.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : (navigator.onLine ? error.message : 'Sin internet: el primer ingreso necesita conexión.'); return; }
    await afterLogin(data.user);
  };
  $('#lr').onclick = e => { e.preventDefault(); toast('Pídele al administrador que te restablezca la contraseña.'); };
}
async function afterLogin(user) {
  const { data: prof } = await sb.from('profiles').select('*').eq('id', user.id).single();
  if (!prof || !prof.active) { await sb.auth.signOut(); renderLogin('Tu usuario aún no está activo. Pídele al administrador que lo active.'); return; }
  S.me = prof; save(); sb.rpc('touch_last_seen'); subscribe(); go({ name: 'clients' }); sync();
}

/* ---------- shell ---------- */
function renderSync() {
  const el = $('#syncbar'); if (!el) return;
  const n = S.outbox.length;
  let cls = 'ok', txt = S.lastSync ? 'Sincronizado ' + ago(S.lastSync) : 'Sin sincronizar aún';
  if (S.syncing) { cls = 'busy'; txt = 'Sincronizando…'; }
  else if (!S.online) { cls = 'off'; txt = 'Sin conexión' + (n ? ' · ' + n + ' cambio' + (n > 1 ? 's' : '') + ' pendiente' + (n > 1 ? 's' : '') : ' · todo guardado en el teléfono'); }
  else if (n) { cls = 'off'; txt = n + ' cambio(s) pendiente(s)'; }
  el.className = 'sync ' + cls; el.innerHTML = '<span>' + (S.online ? '●' : '○') + ' ' + esc(txt) + '</span><button id="syncnow">Sincronizar ahora</button>';
  $('#syncnow').onclick = () => sync(true);
}
function tabs() {
  const newTasks = S.data.tasks.filter(t => t.assigned_to === S.me.id && t.is_new).length;
  const t = [['clients', '🏢', 'Clientes'], ['agenda', '📅', 'Agenda', newTasks], ['visit', '+', 'Visita', 0, 'plus']];
  if (isAdmin()) t.push(['admin', '🛠️', 'Panel']);
  t.push(['profile', '👤', 'Perfil']);
  return t.map(([v, i, l, b, c]) => `<button class="${c || ''} ${S.view.name === v || (v === 'clients' && /client|device/.test(S.view.name)) ? 'on' : ''}" data-tab="${v}"><span class="i">${i}</span>${l}${b ? '<span class="badge">' + b + '</span>' : ''}</button>`).join('');
}
function render() {
  if (!S.me) return renderLogin();
  const unread = S.data.notifications.filter(n => !n.read).length;
  const body = (VIEWS[S.view.name] || VIEWS.clients)(S.view);
  $('#app').innerHTML = `<div class="shell"><nav class="tabbar">${tabs()}</nav><div class="col">
   <header class="topbar"><img src="logo.png" alt="OpenSystem"><span class="sp"></span><span class="muted small">${esc(short(S.me.id) === '—' ? S.me.full_name : short(S.me.id))}</span>
   <button class="iconbtn" id="bell">🔔${unread ? '<span class="badge">' + unread + '</span>' : ''}</button></header>
   <div id="syncbar"></div><main>${body}</main></div></div>`;
  renderSync();
  document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => b.dataset.tab === 'visit' ? visitForm() : go({ name: b.dataset.tab }));
  $('#bell').onclick = notifPanel;
  (BIND[S.view.name] || (() => {}))(S.view);
}

/* ---------- vistas ---------- */
const VIEWS = {}, BIND = {};

function nextTaskCard() {
  const now = Date.now();
  const t = S.data.tasks.filter(x => x.assigned_to === S.me.id && x.status !== 'hecha' && new Date(x.scheduled_at) > now - 3600e3).sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))[0];
  if (!t) return '';
  const tomorrow = dayKey(Date.now() + 86400e3) === dayKey(t.scheduled_at), today = dayKey(Date.now()) === dayKey(t.scheduled_at);
  const when = today ? 'Hoy' : tomorrow ? 'Mañana' : fDate(t.scheduled_at);
  const c = S.data.clients.find(x => x.id === t.client_id);
  return `<div class="card next"><div class="small" style="opacity:.9">PRÓXIMA TAREA</div><h3 style="margin:4px 0">${when} ${fTime(t.scheduled_at)}: ${esc(t.title)}</h3>
   <div class="muted">${esc(c ? c.name + (c.comuna ? ', ' + c.comuna : '') : '')}</div>
   <div class="btns"><button class="btn sm" data-task="${t.id}">Ver</button>${c && c.address ? `<a class="btn sm" style="text-decoration:none" target="_blank" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent((c.lat && c.lng) ? c.lat + ',' + c.lng : c.address + ', ' + (c.comuna || '') + ', Chile')}">Cómo llegar</a>` : ''}</div></div>`;
}
const lastVisit = cid => { const v = S.data.visits.filter(x => x.client_id === cid)[0]; return v ? v.visit_date : null; };

VIEWS.clients = () => {
  let list = S.data.clients.slice().sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const mine = new Set(S.data.assignments.filter(a => a.user_id === S.me.id).map(a => a.client_id));
  if (S.filter === 'mios') list = list.filter(c => mine.has(c.id));
  if (S.filter === 'viejos') list = list.filter(c => { const v = lastVisit(c.id); return !v || Date.now() - new Date(v) > 182 * 86400e3; });
  const q = S.q.toLowerCase().trim();
  if (q) list = list.filter(c => [c.name, c.address, c.comuna, c.public_ip, c.ip_range, c.gateway, c.contact_name].join(' ').toLowerCase().includes(q) ||
    S.data.devices.some(d => d.client_id === c.id && [d.ip, d.serial, d.mac, d.model].join(' ').toLowerCase().includes(q)));
  return nextTaskCard() + `<h1>Clientes</h1>
   <input class="search" id="q" placeholder="Buscar por nombre, dirección, IP o serie" value="${esc(S.q)}">
   <div class="filters">${[['todos', 'Todos'], ['mios', 'Mis clientes'], ['viejos', 'Sin visita +6 meses']].map(([k, l]) => `<button data-f="${k}" class="${S.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
   <div class="muted small" style="margin-bottom:8px">Ordenado por última edición</div>
   ${list.length ? list.map(c => `<div class="card tap" data-client="${c.id}"><div class="row"><h3 class="sp">${esc(c.name)}</h3>${isPending(c.id) ? '<span class="chip pend">Pendiente</span>' : ''}</div>
     <div class="muted">${esc(c.comuna || '')} · ${S.data.devices.filter(d => d.client_id === c.id).length} equipos</div>
     <div class="muted small">Editado ${ago(c.updated_at)} · por ${esc(short(c.updated_by))}</div></div>`).join('') : '<div class="empty">No hay clientes que coincidan.</div>'}
   <button class="fab" id="newclient">+ Cliente</button>`;
};
BIND.clients = () => {
  const q = $('#q'); q.oninput = () => { S.q = q.value; const pos = q.selectionStart; render(); const n = $('#q'); n.focus(); n.setSelectionRange(pos, pos); };
  document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filter = b.dataset.f; render(); });
  document.querySelectorAll('[data-client]').forEach(b => b.onclick = () => go({ name: 'client', id: b.dataset.client, tab: 'ficha' }));
  document.querySelectorAll('[data-task]').forEach(b => b.onclick = () => taskDetail(b.dataset.task));
  $('#newclient').onclick = () => clientForm();
};

VIEWS.client = v => {
  const c = S.data.clients.find(x => x.id === v.id); if (!c) return '<div class="empty">Cliente no encontrado.</div>';
  const tabsH = ['ficha', 'equipos', 'visitas', 'tareas'].concat(isAdmin() ? ['historial'] : []);
  const next = S.data.tasks.filter(t => t.client_id === c.id && t.status !== 'hecha').sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))[0];
  let inner = '';
  if (v.tab === 'ficha') {
    const tel = (c.phone || '').replace(/[^+\d]/g, '');
    inner = `<div class="btns" style="margin-top:0">${tel ? `<a class="btn sm ghost" href="tel:${tel}" style="text-decoration:none">📞 Llamar</a><a class="btn sm ghost" target="_blank" href="https://wa.me/${tel.replace('+', '')}" style="text-decoration:none">💬 WhatsApp</a>` : ''}
     ${c.address ? `<a class="btn sm ghost" target="_blank" style="text-decoration:none" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent((c.lat && c.lng) ? c.lat + ',' + c.lng : c.address + ', ' + (c.comuna || '') + ', Chile')}">🧭 Cómo llegar</a>` : ''}</div>
     <h2>Datos</h2><div class="card kv"><div>RUT</div><div>${esc(c.rut || '—')}</div><div>Contacto</div><div>${esc(c.contact_name || '—')}</div><div>Teléfono</div><div>${esc(c.phone || '—')}</div><div>Dirección</div><div>${esc((c.address || '—') + (c.comuna ? ', ' + c.comuna : ''))}</div><div>Acceso</div><div>${esc(c.access_notes || '—')}</div></div>
     <h2>Red</h2><div class="card kv"><div>Proveedor</div><div>${esc(c.isp || '—')}</div><div>IP pública</div><div>${esc(c.public_ip || '—')}</div><div>Rango</div><div>${esc(c.ip_range || '—')}</div><div>Gateway</div><div>${esc(c.gateway || '—')}</div><div>DNS</div><div>${esc(c.dns || '—')}</div><div>WiFi</div><div>${esc(c.wifi_ssid || '—')}</div></div>
     ${c.notes ? `<h2>Notas</h2><div class="card">${esc(c.notes)}</div>` : ''}
     <div class="btns"><button class="btn ghost" id="editc">✏️ Editar ficha</button>${isAdmin() ? '<button class="btn ghost" id="assignc">👥 Técnicos asignados</button>' : ''}</div>`;
  } else if (v.tab === 'equipos') {
    const ds = S.data.devices.filter(d => d.client_id === c.id);
    inner = (ds.length ? ds.map(d => `<div class="card tap" data-dev="${d.id}"><div class="row"><b class="sp">${esc(DTYPES[d.type] || d.type)} · ${esc([d.brand, d.model].filter(Boolean).join(' '))}</b>${isPending(d.id) ? '<span class="chip pend">Pendiente</span>' : ''}</div>
      <div class="muted">${esc(d.ip || 'sin IP')}${d.location ? ' · ' + esc(d.location) : ''}</div></div>`).join('') : '<div class="empty">Sin equipos registrados.</div>') + '<button class="fab" id="newdev">+ Equipo</button>';
  } else if (v.tab === 'visitas') {
    const vs = S.data.visits.filter(x => x.client_id === c.id).sort((a, b) => new Date(b.visit_date) - new Date(a.visit_date));
    inner = (vs.length ? '<div class="timeline">' + vs.map(x => `<div class="card"><div class="row"><b class="sp">${fDate(x.visit_date)}</b><span class="chip ${x.type}">${TYPES[x.type] || x.type}</span></div>
      <div class="muted small">${esc(short(x.user_id))} · ${fTime(x.visit_date)}${isPending(x.id) ? ' · <span class="chip pend">Pendiente de sincronizar</span>' : ''}</div>
      <p style="margin:6px 0">${esc(x.description || '')}</p>${x.materials ? `<div class="small"><b>Materiales:</b> ${esc(x.materials)}</div>` : ''}${x.pending ? `<div class="small" style="color:var(--orange-d)"><b>Pendiente:</b> ${esc(x.pending)}</div>` : ''}
      ${(x.photos || []).length ? `<div class="photos" data-photos="${esc(x.photos.join('|'))}"></div>` : ''}</div>`).join('') + '</div>' : '<div class="empty">Sin visitas aún.</div>') + '<button class="fab" id="newvisit">+ Visita</button>';
  } else if (v.tab === 'tareas') {
    const ts = S.data.tasks.filter(t => t.client_id === c.id).sort((a, b) => new Date(b.scheduled_at) - new Date(a.scheduled_at));
    inner = (ts.length ? ts.map(taskCard).join('') : '<div class="empty">Sin tareas para este cliente.</div>') + '<button class="fab" id="newtask">+ Tarea</button>';
  } else if (v.tab === 'historial') {
    const au = S.data.audit.filter(a => a.client_id === c.id);
    inner = au.length ? au.map(a => `<div class="card"><b>${esc(short(a.user_id))}</b> ${esc(a.action.toLowerCase())}<div class="muted small">${esc(a.detail || '')} · ${fDT(a.created_at)}</div></div>`).join('') : '<div class="empty">Sin cambios registrados.</div>';
  }
  return `<button class="btn sm ghost" id="back">← Clientes</button><h1 style="margin-top:12px">${esc(c.name)}</h1>
   <div class="muted small">Última edición: ${fDT(c.updated_at)} por ${esc(pname(c.updated_by))}</div>
   ${next ? `<div class="muted small" style="color:var(--orange-d)">Próxima tarea: ${fDate(next.scheduled_at)} ${fTime(next.scheduled_at)} · ${esc(TYPES[next.type] || next.type)}</div>` : ''}
   <div class="subtabs">${tabsH.map(t => `<button data-st="${t}" class="${v.tab === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>${inner}`;
};
BIND.client = v => {
  $('#back').onclick = () => go({ name: 'clients' });
  document.querySelectorAll('[data-st]').forEach(b => b.onclick = () => go({ name: 'client', id: v.id, tab: b.dataset.st }));
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#editc', () => clientForm(v.id)); on('#assignc', () => assignClient(v.id));
  on('#newdev', () => deviceForm(v.id)); on('#newvisit', () => visitForm(v.id)); on('#newtask', () => taskForm({ client_id: v.id }));
  document.querySelectorAll('[data-dev]').forEach(b => b.onclick = () => go({ name: 'device', id: b.dataset.dev }));
  bindTaskCards();
  document.querySelectorAll('[data-photos]').forEach(async el => {
    for (const p of el.dataset.photos.split('|')) {
      const local = S.outbox.find(o => o.table === 'photo' && o.row.path === p);
      let src = local ? local.row.data : null;
      if (!src && S.online) { const { data } = await sb.storage.from('fotos').createSignedUrl(p, 3600); src = data && data.signedUrl; }
      if (src) { const i = document.createElement('img'); i.src = src; i.onclick = () => window.open(src); el.appendChild(i); }
    }
  });
};

VIEWS.device = v => {
  const d = S.data.devices.find(x => x.id === v.id); if (!d) return '<div class="empty">Equipo no encontrado.</div>';
  const rows = [['Tipo', DTYPES[d.type] || d.type], ['Marca', d.brand], ['Modelo', d.model], ['Serie', d.serial], ['IP', d.ip], ['MAC', d.mac], ['Puerto', d.port], ['Ubicación', d.location], ['Instalado', d.install_date], ['Garantía hasta', d.warranty_until]];
  const ant = d.type === 'antena' ? [['Modo', d.mode], ['SSID', d.ssid], ['Frecuencia', d.frequency], ['Señal', d.signal_dbm ? d.signal_dbm + ' dBm' : ''], ['Apunta a', d.pointing]] : [];
  return `<button class="btn sm ghost" id="back">← ${esc(cname(d.client_id))}</button>
   <h1 style="margin-top:12px">${esc([d.brand, d.model].filter(Boolean).join(' ') || DTYPES[d.type])}</h1>
   <div class="muted small">Editado ${ago(d.updated_at)} por ${esc(short(d.updated_by))}</div>
   <h2>Datos</h2><div class="card kv">${rows.concat(ant).map(([k, val]) => `<div>${k}</div><div>${esc(val || '—')}</div>`).join('')}</div>
   <h2>Acceso</h2><div class="card kv"><div>Usuario</div><div>${esc(d.username || '—')}</div><div>Contraseña</div><div><span class="pw" id="pw">${d.has_password ? '••••••••' : 'sin clave guardada'}</span>
   ${d.has_password ? ' <button class="btn sm ghost" id="show">Mostrar</button>' : ''}</div></div>
   <div class="muted small">🔒 Clave cifrada en el servidor. Ver una clave queda registrado.</div>
   ${d.notes ? `<h2>Notas</h2><div class="card">${esc(d.notes)}</div>` : ''}
   <div class="btns"><button class="btn ghost" id="editd">✏️ Editar equipo</button></div>`;
};
BIND.device = v => {
  const d = S.data.devices.find(x => x.id === v.id); if (!d) return;
  $('#back').onclick = () => go({ name: 'client', id: d.client_id, tab: 'equipos' });
  $('#editd').onclick = () => deviceForm(d.client_id, d.id);
  const s = $('#show'); if (s) s.onclick = async () => {
    if (!S.online) return toast('Ver claves necesita internet (por seguridad no se guardan en el teléfono).');
    if (!(await ask('Este acceso quedará registrado. ¿Mostrar la clave?', 'Mostrar'))) return;
    const { data, error } = await sb.rpc('reveal_device_password', { p_device: d.id });
    if (error) return toast(error.message);
    $('#pw').textContent = data || '(vacía)'; s.remove(); setTimeout(() => { const p = $('#pw'); if (p) p.textContent = '••••••••'; }, 30000);
  };
};

/* tareas */
function taskCard(t) {
  return `<div class="card tap" data-task="${t.id}"><div class="row"><b class="sp">${fTime(t.scheduled_at)} · ${esc(t.title)}</b>${t.is_new && t.assigned_to === S.me.id ? '<span class="chip new">Nueva</span>' : ''}</div>
   <div class="muted">${esc(cname(t.client_id))} · ${fDate(t.scheduled_at)}</div>
   <div class="row" style="margin-top:6px;flex-wrap:wrap"><span class="chip ${t.type}">${TYPES[t.type] || t.type}</span><span class="chip ${t.status}">${STATUS[t.status]}</span>
   <span class="muted small">👷 ${esc(short(t.assigned_to))}</span>${isPending(t.id) ? '<span class="chip pend">Pendiente de sincronizar</span>' : ''}</div></div>`;
}
function bindTaskCards() { document.querySelectorAll('[data-task]').forEach(b => b.onclick = () => taskDetail(b.dataset.task)); }
VIEWS.agenda = () => {
  const all = isAdmin() && S.agendaWho === 'todos';
  const ts = S.data.tasks.filter(t => all || t.assigned_to === S.me.id).sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
  const today = dayKey(Date.now()), tom = dayKey(Date.now() + 86400e3);
  const g = { 'Atrasadas': [], 'Hoy': [], 'Mañana': [], 'Próximos días': [], 'Hechas recientes': [] };
  ts.forEach(t => { const k = dayKey(t.scheduled_at);
    if (t.status === 'hecha') { if (Date.now() - new Date(t.scheduled_at) < 14 * 86400e3) g['Hechas recientes'].push(t); return; }
    if (k === today) g['Hoy'].push(t); else if (k === tom) g['Mañana'].push(t); else if (new Date(t.scheduled_at) < Date.now()) g['Atrasadas'].push(t); else g['Próximos días'].push(t); });
  g['Hechas recientes'].reverse();
  const week = isAdmin() && all ? weekView() : '';
  return `<h1>Agenda</h1>${isAdmin() ? `<div class="filters"><button data-who="yo" class="${!all ? 'on' : ''}">Mis tareas</button><button data-who="todos" class="${all ? 'on' : ''}">Todo el equipo</button></div>` : ''}
   ${week}${Object.entries(g).filter(([, v]) => v.length).map(([k, v]) => `<h2>${k}</h2>` + v.map(taskCard).join('')).join('') || '<div class="empty">No tienes tareas programadas.</div>'}
   <div class="muted small" style="margin-top:12px">🔔 Te avisamos cuando te asignan una tarea. Activa las notificaciones en Perfil.</div>
   <button class="fab" id="newtask">${isAdmin() ? '+ Asignar tarea' : '+ Nueva tarea'}</button>`;
};
function weekView() {
  const start = new Date(); const days = [];
  for (let i = 0; i < 7; i++) days.push(new Date(start.getTime() + i * 86400e3));
  return `<div class="legend" style="margin-bottom:8px">${S.data.profiles.filter(p => p.active).map(p => `<span class="chip" style="background:${colorOf(p.id)};color:#fff">${esc(short(p.id))}</span>`).join('')}</div>
   <div class="week">${days.map(d => { const k = dayKey(d); const ts = S.data.tasks.filter(t => dayKey(t.scheduled_at) === k).sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
     return `<div class="day"><h4>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}</h4>${ts.map(t => `<div class="t" data-task="${t.id}" style="background:${colorOf(t.assigned_to)};opacity:${t.status === 'hecha' ? .55 : 1}">${fTime(t.scheduled_at)} ${esc(t.title)}<br><small>${esc(short(t.assigned_to))} · ${STATUS[t.status]}</small></div>`).join('')}</div>`; }).join('')}</div>`;
}
BIND.agenda = () => {
  document.querySelectorAll('[data-who]').forEach(b => b.onclick = () => { S.agendaWho = b.dataset.who; render(); });
  bindTaskCards(); $('#newtask').onclick = () => taskForm({});
};
function taskDetail(id) {
  const t = S.data.tasks.find(x => x.id === id); if (!t) return;
  const mine = t.assigned_to === S.me.id;
  if (mine && t.is_new) { queue('tasks', 'update', { id: t.id, is_new: false }); }
  const c = S.data.clients.find(x => x.id === t.client_id);
  openModal(`<h2 style="margin-top:0">${esc(t.title)}</h2>
   <div class="row" style="flex-wrap:wrap"><span class="chip ${t.type}">${TYPES[t.type] || t.type}</span><span class="chip ${t.status}">${STATUS[t.status]}</span></div>
   <div class="card kv" style="margin-top:10px"><div>Cuándo</div><div>${fDT(t.scheduled_at)}</div><div>Cliente</div><div>${esc(c ? c.name : '—')}</div><div>Técnico</div><div>${esc(pname(t.assigned_to))}</div><div>Asignó</div><div>${esc(pname(t.created_by))}</div><div>Recordatorio</div><div>${{ '1d': '1 día antes', '1h': '1 hora antes', '15m': '15 min antes', no: 'Sin recordatorio' }[t.reminder] || '—'}</div>${t.notes ? `<div>Nota</div><div>${esc(t.notes)}</div>` : ''}</div>
   <div class="btns">${mine && t.status === 'asignada' ? '<button class="btn" id="acc">Aceptar</button>' : ''}${(mine || isAdmin()) && t.status !== 'hecha' ? '<button class="btn green" id="done">✓ Marcar como hecha</button>' : ''}
   ${c ? '<button class="btn ghost" id="openc">Ver cliente</button>' : ''}${isAdmin() || t.created_by === S.me.id ? '<button class="btn ghost" id="edt">Editar</button>' : ''}<button class="btn ghost" id="cl">Cerrar</button></div>`);
  $('#cl').onclick = closeModal;
  const on = (s, f) => { const e = $(s); if (e) e.onclick = f; };
  on('#acc', () => { queue('tasks', 'update', { id: t.id, status: 'aceptada', is_new: false }); closeModal(); toast('Tarea aceptada'); });
  on('#done', async () => { queue('tasks', 'update', { id: t.id, status: 'hecha', is_new: false }); closeModal();
    if (t.client_id && await ask('Tarea hecha. ¿Registrar la visita?', 'Registrar visita')) visitForm(t.client_id, { type: t.type, description: t.title + (t.notes ? '. ' + t.notes : '') }); else toast('Tarea marcada como hecha'); });
  on('#openc', () => { closeModal(); go({ name: 'client', id: c.id, tab: 'ficha' }); });
  on('#edt', () => { closeModal(); taskForm(t); });
}
function toLocalInput(d) { const p = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d)); return p.replace(' ', 'T'); }
function fromLocalInput(v) { // v en hora de Chile
  const guess = new Date(v + ':00Z'); const off = new Date(guess.toLocaleString('en-US', { timeZone: TZ })) - new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - off).toISOString();
}
function clientOptions(sel) { return '<option value="">— Sin cliente —</option>' + S.data.clients.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join(''); }
function taskForm(t) {
  const isEdit = !!t.id;
  const def = t.scheduled_at || new Date(Date.now() + 86400e3).toISOString();
  const techs = S.data.profiles.filter(p => p.active);
  openModal(`<h2 style="margin-top:0">${isEdit ? 'Editar tarea' : isAdmin() ? 'Asignar tarea' : 'Nueva tarea'}</h2><form id="tf">
   ${isAdmin() ? `<div class="field"><label>Técnico</label><select id="ta">${techs.map(p => `<option value="${p.id}" ${p.id === (t.assigned_to || '') ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></div>` : ''}
   <div class="field"><label>Cliente</label><select id="tc">${clientOptions(t.client_id)}</select></div>
   <div class="field"><label>Tipo</label><select id="tt">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${k === t.type ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
   <div class="field"><label>Qué hay que hacer</label><input id="ti" required value="${esc(t.title || '')}" placeholder="Ej: Instalación de cámara en bodega"></div>
   <div class="grid2"><div class="field"><label>Fecha y hora</label><input id="td" type="datetime-local" required value="${toLocalInput(def)}"></div>
   <div class="field"><label>Recordatorio</label><select id="tr">${[['1d', '1 día antes'], ['1h', '1 hora antes'], ['15m', '15 min antes'], ['no', 'Sin recordatorio']].map(([k, l]) => `<option value="${k}" ${k === (t.reminder || '1d') ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
   <div class="field"><label>Nota</label><textarea id="tn">${esc(t.notes || '')}</textarea></div>
   <div class="btns"><button class="btn orange">${isEdit ? 'Guardar' : isAdmin() ? 'Asignar' : 'Guardar'}</button><button type="button" class="btn ghost" id="cx">Cancelar</button></div></form>`);
  $('#ta') && !t.assigned_to && ($('#ta').value = S.me.id);
  $('#cx').onclick = closeModal;
  $('#tf').onsubmit = e => { e.preventDefault();
    const row = { id: t.id || uuid(), client_id: $('#tc').value || null, assigned_to: $('#ta') ? $('#ta').value : S.me.id, type: $('#tt').value, title: $('#ti').value.trim(),
      scheduled_at: fromLocalInput($('#td').value), reminder: $('#tr').value, notes: $('#tn').value.trim() || null };
    if (!isEdit) Object.assign(row, { created_by: S.me.id, status: row.assigned_to === S.me.id ? 'aceptada' : 'asignada', is_new: row.assigned_to !== S.me.id });
    queue('tasks', isEdit ? 'update' : 'insert', row); closeModal();
    toast(row.assigned_to !== S.me.id && !isEdit ? 'Tarea asignada a ' + pname(row.assigned_to) + (S.online ? '. Se le avisó.' : '. Se avisará al sincronizar.') : 'Tarea guardada' + (S.online ? '' : ' (pendiente de sincronizar)'));
  };
}

/* formularios: cliente, equipo, visita */
function input(id, label, val, type, ph) { return `<div class="field"><label>${label}</label><input id="${id}" type="${type || 'text'}" value="${esc(val || '')}" placeholder="${esc(ph || '')}"></div>`; }
function clientForm(id) {
  const c = id ? S.data.clients.find(x => x.id === id) : {};
  openModal(`<h2 style="margin-top:0">${id ? 'Editar ficha' : 'Nuevo cliente'}</h2><form id="cf">
   ${input('c_name', 'Nombre o razón social *', c.name)}<div class="grid2">${input('c_rut', 'RUT', c.rut)}${input('c_comuna', 'Comuna', c.comuna)}</div>
   <div class="grid2">${input('c_contact', 'Contacto', c.contact_name)}${input('c_phone', 'Teléfono', c.phone, 'tel', '+569…')}</div>
   ${input('c_address', 'Dirección', c.address)}
   <div class="field"><label>Notas de acceso</label><textarea id="c_access" placeholder="Horarios, portón, perros, a quién preguntar">${esc(c.access_notes || '')}</textarea></div>
   <div class="btns" style="margin:0 0 12px"><button type="button" class="btn sm ghost" id="gps">📍 Guardar ubicación actual</button><span class="muted small" id="gpst">${c.lat ? 'Ubicación guardada' : ''}</span></div>
   <h3>Red</h3><div class="grid2">${input('c_isp', 'Proveedor', c.isp)}${input('c_pip', 'IP pública', c.public_ip)}${input('c_range', 'Rango IP', c.ip_range, '', '192.168.1.0/24')}${input('c_gw', 'Gateway', c.gateway)}${input('c_dns', 'DNS', c.dns)}${input('c_wifi', 'Red WiFi', c.wifi_ssid)}</div>
   <div class="field"><label>Notas</label><textarea id="c_notes">${esc(c.notes || '')}</textarea></div>
   <div class="btns"><button class="btn orange">Guardar</button><button type="button" class="btn ghost" id="cx">Cancelar</button></div></form>`);
  let lat = c.lat, lng = c.lng;
  $('#gps').onclick = () => navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => { lat = p.coords.latitude; lng = p.coords.longitude; $('#gpst').textContent = 'Ubicación lista ✓'; }, () => toast('No se pudo obtener la ubicación')) : toast('GPS no disponible');
  $('#cx').onclick = closeModal;
  $('#cf').onsubmit = e => { e.preventDefault(); const v = s => ($(s).value.trim() || null);
    if (!v('#c_name')) return toast('Falta el nombre');
    const row = { id: id || uuid(), name: v('#c_name'), rut: v('#c_rut'), comuna: v('#c_comuna'), contact_name: v('#c_contact'), phone: v('#c_phone'), address: v('#c_address'), access_notes: v('#c_access'),
      isp: v('#c_isp'), public_ip: v('#c_pip'), ip_range: v('#c_range'), gateway: v('#c_gw'), dns: v('#c_dns'), wifi_ssid: v('#c_wifi'), notes: v('#c_notes'), lat, lng };
    const local = Object.assign({}, row, { updated_at: new Date().toISOString(), updated_by: S.me.id });
    if (!id) { local.created_at = local.updated_at; S.data.assignments.push({ client_id: row.id, user_id: S.me.id }); }
    queue('clients', id ? 'update' : 'insert', row); Object.assign(S.data.clients.find(x => x.id === row.id), local); save();
    closeModal(); go({ name: 'client', id: row.id, tab: 'ficha' }); toast('Ficha guardada');
  };
}
function deviceForm(cid, id) {
  const d = id ? S.data.devices.find(x => x.id === id) : { type: 'camara' };
  openModal(`<h2 style="margin-top:0">${id ? 'Editar equipo' : 'Nuevo equipo'}</h2><form id="df">
   <div class="field"><label>Tipo</label><select id="d_type">${Object.entries(DTYPES).map(([k, l]) => `<option value="${k}" ${k === d.type ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
   <div class="grid2">${input('d_brand', 'Marca', d.brand)}${input('d_model', 'Modelo', d.model)}${input('d_serial', 'N° de serie', d.serial)}${input('d_ip', 'IP', d.ip)}${input('d_mac', 'MAC', d.mac)}${input('d_port', 'Puerto', d.port)}</div>
   ${input('d_loc', 'Ubicación física', d.location, '', 'Ej: poste estacionamiento')}
   <div class="grid2">${input('d_inst', 'Fecha instalación', d.install_date, 'date')}${input('d_war', 'Garantía hasta', d.warranty_until, 'date')}</div>
   <div id="antf" class="${d.type === 'antena' ? '' : 'hidden'}"><h3>Antena</h3><div class="grid2">${input('d_mode', 'Modo (AP/Estación)', d.mode)}${input('d_ssid', 'SSID', d.ssid)}${input('d_freq', 'Frecuencia', d.frequency)}${input('d_sig', 'Señal (dBm)', d.signal_dbm)}</div>${input('d_point', 'Hacia dónde apunta', d.pointing)}</div>
   <h3>Acceso</h3><div class="grid2">${input('d_user', 'Usuario', d.username)}<div class="field"><label>Contraseña ${d.has_password ? '(dejar vacío = no cambiar)' : ''}</label><input id="d_pass" type="password" autocomplete="new-password"></div></div>
   <div class="muted small" style="margin-bottom:10px">🔒 La contraseña se guarda cifrada en el servidor (necesita internet).</div>
   <div class="field"><label>Notas</label><textarea id="d_notes">${esc(d.notes || '')}</textarea></div>
   <div class="btns"><button class="btn orange">Guardar</button><button type="button" class="btn ghost" id="cx">Cancelar</button></div></form>`);
  $('#d_type').onchange = () => $('#antf').classList.toggle('hidden', $('#d_type').value !== 'antena');
  $('#cx').onclick = closeModal;
  $('#df').onsubmit = async e => { e.preventDefault(); const v = s => ($(s).value.trim() || null);
    const row = { id: id || uuid(), client_id: cid, type: v('#d_type'), brand: v('#d_brand'), model: v('#d_model'), serial: v('#d_serial'), ip: v('#d_ip'), mac: v('#d_mac'), port: v('#d_port'), location: v('#d_loc'),
      install_date: v('#d_inst'), warranty_until: v('#d_war'), mode: v('#d_mode'), ssid: v('#d_ssid'), frequency: v('#d_freq'), signal_dbm: v('#d_sig'), pointing: v('#d_point'), username: v('#d_user'), notes: v('#d_notes') };
    const pass = $('#d_pass').value;
    if (pass && !S.online) return toast('Para guardar la contraseña necesitas internet. Guarda sin contraseña y agrégala después.');
    const local = Object.assign({}, row, { updated_at: new Date().toISOString(), updated_by: S.me.id });
    queue('devices', id ? 'update' : 'insert', row); Object.assign(S.data.devices.find(x => x.id === row.id), local); touchClientLocal(cid); save();
    closeModal();
    if (pass) { try { await pushOutbox(); const { error } = await sb.rpc('set_device_password', { p_device: row.id, p_password: pass }); if (error) toast('Clave: ' + error.message); else { S.data.devices.find(x => x.id === row.id).has_password = true; save(); } } catch (er) { toast('No se pudo guardar la clave'); } }
    go({ name: 'device', id: row.id }); toast('Equipo guardado');
  };
}
async function compress(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const max = 1280, r = Math.min(1, max / Math.max(img.width, img.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.width * r); cv.height = Math.round(img.height * r);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); return cv.toDataURL('image/jpeg', 0.6);
}
function visitForm(cid, pre) {
  pre = pre || {}; const photos = [];
  openModal(`<h2 style="margin-top:0">Nueva visita</h2><form id="vf">
   <div class="field"><label>Cliente</label><select id="v_c" required>${clientOptions(cid).replace('<option value="">— Sin cliente —</option>', '<option value="">Elige un cliente</option>')}</select></div>
   <div class="grid2"><div class="field"><label>Tipo</label><select id="v_t">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${k === pre.type ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
   <div class="field"><label>Fecha y hora</label><input id="v_d" type="datetime-local" value="${toLocalInput(new Date())}"></div></div>
   <div class="field"><label>Qué se hizo *</label><textarea id="v_desc" required>${esc(pre.description || '')}</textarea></div>
   <div class="field"><label>Materiales usados</label><input id="v_mat"></div>
   <div class="field"><label>Pendientes para la próxima visita</label><input id="v_pend"></div>
   <div class="field"><label>Fotos</label><input id="v_ph" type="file" accept="image/*" multiple><div class="photos" id="v_prev"></div></div>
   <div class="btns"><button class="btn orange">Guardar visita</button><button type="button" class="btn ghost" id="cx">Cancelar</button></div>
   ${S.online ? '' : '<div class="muted small" style="margin-top:8px">Sin conexión: se guarda en el teléfono y se sube al volver la señal.</div>'}</form>`);
  $('#cx').onclick = closeModal;
  $('#v_ph').onchange = async e => { for (const f of e.target.files) { if (photos.length >= 6) break; const data = await compress(f); photos.push(data); const i = document.createElement('img'); i.src = data; $('#v_prev').appendChild(i); } };
  $('#vf').onsubmit = e => { e.preventDefault(); const c = $('#v_c').value; if (!c) return toast('Elige un cliente');
    const id = uuid(); const paths = photos.map((p, i) => c + '/' + id + '-' + i + '.jpg');
    photos.forEach((data, i) => S.outbox.push({ id: uuid(), table: 'photo', op: 'upload', row: { path: paths[i], data } }));
    const row = { id, client_id: c, user_id: S.me.id, type: $('#v_t').value, visit_date: fromLocalInput($('#v_d').value), description: $('#v_desc').value.trim(), materials: $('#v_mat').value.trim() || null, pending: $('#v_pend').value.trim() || null, photos: paths };
    touchClientLocal(c); queue('visits', 'insert', row); closeModal(); go({ name: 'client', id: c, tab: 'visitas' });
    toast(S.online ? 'Visita guardada' : 'Visita guardada en el teléfono (pendiente de sincronizar)');
  };
}
function assignClient(cid) {
  const techs = S.data.profiles.filter(p => p.active);
  const has = new Set(S.data.assignments.filter(a => a.client_id === cid).map(a => a.user_id));
  openModal(`<h2 style="margin-top:0">Técnicos asignados</h2><div class="muted small" style="margin-bottom:10px">Solo los técnicos asignados ven este cliente. El admin ve todos.</div>
   ${techs.map(p => `<label class="card row" style="cursor:pointer"><input type="checkbox" data-u="${p.id}" ${has.has(p.id) ? 'checked' : ''} style="width:22px;height:22px"><span class="sp">${esc(p.full_name)}</span><span class="chip">${p.role}</span></label>`).join('')}
   <div class="btns"><button class="btn orange" id="sv">Guardar</button><button class="btn ghost" id="cx">Cancelar</button></div>`);
  $('#cx').onclick = closeModal;
  $('#sv').onclick = async () => { if (!S.online) return toast('Asignar técnicos necesita internet.');
    for (const el of document.querySelectorAll('[data-u]')) { const u = el.dataset.u;
      if (el.checked && !has.has(u)) await sb.from('client_assignments').insert({ client_id: cid, user_id: u });
      if (!el.checked && has.has(u)) await sb.from('client_assignments').delete().eq('client_id', cid).eq('user_id', u); }
    closeModal(); await sync(); toast('Asignación guardada'); };
}

/* notificaciones */
function notifPanel() {
  const ns = S.data.notifications;
  openModal(`<h2 style="margin-top:0">Notificaciones</h2>${ns.length ? ns.map(n => `<div class="card tap" data-n="${n.id}" style="${n.read ? '' : 'border-left:4px solid var(--orange)'}"><b>${esc(n.title)}</b><div class="muted">${esc(n.body || '')}</div><div class="muted small">${ago(n.created_at)}</div></div>`).join('') : '<div class="empty">Sin notificaciones.</div>'}
   <div class="btns"><button class="btn ghost" id="cx">Cerrar</button></div>`);
  $('#cx').onclick = closeModal;
  document.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { const n = ns.find(x => x.id === b.dataset.n); closeModal(); if (n.task_id) taskDetail(n.task_id); });
  const unread = ns.filter(n => !n.read); if (unread.length && S.online) { unread.forEach(n => n.read = true); save(); sb.from('notifications').update({ read: true }).in('id', unread.map(n => n.id)).then(() => {}); }
}

/* panel admin */
VIEWS.admin = v => {
  const tab = v.tab || 'inicio';
  let inner = '';
  if (tab === 'inicio') {
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const weekEnd = Date.now() + 7 * 86400e3;
    const stale = S.data.clients.filter(c => { const l = lastVisit(c.id); return !l || Date.now() - new Date(l) > 182 * 86400e3; });
    inner = `<div class="stats"><div class="stat"><b>${S.data.clients.length}</b>Clientes</div><div class="stat"><b>${S.data.devices.length}</b>Equipos</div>
     <div class="stat"><b>${S.data.visits.filter(x => new Date(x.visit_date) >= monthStart).length}</b>Visitas este mes</div><div class="stat"><b>${S.data.tasks.filter(t => t.status !== 'hecha' && new Date(t.scheduled_at) < weekEnd).length}</b>Tareas próximos 7 días</div></div>
     <h2>Últimas ediciones</h2>${S.data.audit.slice(0, 8).map(a => `<div class="card"><b>${esc(short(a.user_id))}</b> ${esc(a.action.toLowerCase())}${a.client_id ? ' · ' + esc(cname(a.client_id)) : ''}<div class="muted small">${esc(a.detail || '')} · ${ago(a.created_at)}</div></div>`).join('') || '<div class="empty">Aún no hay cambios.</div>'}
     <h2>Clientes sin visita hace +6 meses (${stale.length})</h2>${stale.map(c => `<div class="card tap" data-client="${c.id}">${esc(c.name)} <span class="muted small">· ${lastVisit(c.id) ? 'última ' + fDate(lastVisit(c.id)) : 'sin visitas'}</span></div>`).join('') || '<div class="muted">Todos al día 👍</div>'}`;
  } else if (tab === 'tecnicos') {
    const weekEnd = Date.now() + 7 * 86400e3;
    inner = `<div class="tablewrap"><table><tr><th>Nombre</th><th>Rol</th><th>Activo</th><th>Clientes</th><th>Pendientes 7 días</th><th>Último acceso</th></tr>
     ${S.data.profiles.map(p => `<tr><td><b>${esc(p.full_name)}</b><div class="muted small">${esc(p.email || '')}</div></td><td><select data-role="${p.id}" ${p.id === S.me.id ? 'disabled' : ''}><option value="tecnico" ${p.role === 'tecnico' ? 'selected' : ''}>Técnico</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin</option></select></td>
     <td><button class="switch ${p.active ? 'on' : ''}" data-act="${p.id}" ${p.id === S.me.id ? 'disabled' : ''}></button></td><td>${S.data.assignments.filter(a => a.user_id === p.id).length}</td>
     <td>${S.data.tasks.filter(t => t.assigned_to === p.id && t.status !== 'hecha' && new Date(t.scheduled_at) < weekEnd).length}</td><td class="small">${p.last_seen ? ago(p.last_seen) : '—'}</td></tr>`).join('')}</table></div>
     <div class="btns"><button class="btn orange" id="addtech">+ Agregar técnico</button></div>
     <div class="muted small" style="margin-top:8px">Desactivar a un técnico le corta el acceso a todos los datos al instante.</div>`;
  } else if (tab === 'auditoria') {
    inner = `<div class="tablewrap"><table><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Cliente</th><th>Detalle</th></tr>${S.data.audit.map(a => `<tr><td class="small">${fDT(a.created_at)}</td><td>${esc(short(a.user_id))}</td><td>${esc(a.action)}</td><td>${esc(a.client_id ? cname(a.client_id) : '')}</td><td class="small">${esc(a.detail || '')}</td></tr>`).join('')}</table></div>`;
  } else if (tab === 'respaldo') {
    inner = `<div class="card"><h3>Respaldo de datos</h3><p class="muted">Descarga todo (clientes, equipos, visitas, tareas) en un archivo JSON. Las claves de equipos no se incluyen.</p><button class="btn" id="bk">Descargar respaldo</button></div>`;
  }
  return `<h1>Panel del administrador</h1><div class="subtabs">${[['inicio', 'Inicio'], ['tecnicos', 'Técnicos'], ['auditoria', 'Auditoría'], ['respaldo', 'Respaldo']].map(([k, l]) => `<button data-at="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>${inner}`;
};
BIND.admin = v => {
  document.querySelectorAll('[data-at]').forEach(b => b.onclick = () => go({ name: 'admin', tab: b.dataset.at }));
  document.querySelectorAll('[data-client]').forEach(b => b.onclick = () => go({ name: 'client', id: b.dataset.client, tab: 'ficha' }));
  const setUser = async (id, role, active) => { if (!S.online) return toast('Necesita internet.'); const { error } = await sb.rpc('admin_set_user', { p_user: id, p_role: role, p_active: active }); if (error) toast(error.message); await sync(); };
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { const p = S.data.profiles.find(x => x.id === b.dataset.act); setUser(p.id, p.role, !p.active); });
  document.querySelectorAll('[data-role]').forEach(s => s.onchange = () => { const p = S.data.profiles.find(x => x.id === s.dataset.role); setUser(p.id, s.value, p.active); });
  const a = $('#addtech'); if (a) a.onclick = addTech;
  const bk = $('#bk'); if (bk) bk.onclick = () => { const blob = new Blob([JSON.stringify(Object.assign({ exportado: new Date().toISOString() }, S.data), null, 2)], { type: 'application/json' });
    const u = URL.createObjectURL(blob); const l = document.createElement('a'); l.href = u; l.download = 'respaldo-opensystem-' + dayKey(Date.now()) + '.json'; document.body.appendChild(l); l.click(); l.remove(); };
};
function addTech() {
  openModal(`<h2 style="margin-top:0">Agregar técnico</h2><form id="at">${input('a_name', 'Nombre completo')}${input('a_mail', 'Correo', '', 'email')}
   <div class="field"><label>Contraseña inicial (mínimo 8)</label><input id="a_pass" type="text" minlength="8" required></div>
   <div class="field"><label>Rol</label><select id="a_role"><option value="tecnico">Técnico</option><option value="admin">Admin</option></select></div>
   <div class="muted small">Entrégale el correo y la contraseña en persona. Después puede cambiarla en Perfil.</div>
   <div class="btns"><button class="btn orange" id="asv">Crear</button><button type="button" class="btn ghost" id="cx">Cancelar</button></div></form>`);
  $('#cx').onclick = closeModal;
  $('#at').onsubmit = async e => { e.preventDefault(); if (!S.online) return toast('Necesita internet.');
    $('#asv').disabled = true;
    const tmp = supabase.createClient(C.url, C.key, { auth: { lock: noLock, persistSession: false, autoRefreshToken: false, storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } } });
    const name = $('#a_name').value.trim();
    const { data, error } = await tmp.auth.signUp({ email: $('#a_mail').value.trim(), password: $('#a_pass').value, options: { data: { full_name: name } } });
    if (error || !data.user) { $('#asv').disabled = false; return toast(error ? error.message : 'No se pudo crear'); }
    const r = await sb.rpc('admin_set_user', { p_user: data.user.id, p_role: $('#a_role').value, p_active: true, p_name: name });
    if (r.error) toast(r.error.message); else toast(name + ' ya puede ingresar');
    closeModal(); await sync();
  };
}

/* perfil */
VIEWS.profile = () => {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return `<h1>Perfil</h1><div class="card"><h3>${esc(S.me.full_name)}</h3><div class="muted">${esc(S.me.email || '')} · ${S.me.role === 'admin' ? 'Administrador' : 'Técnico'}</div></div>
   ${standalone ? '' : `<div class="card"><h3>📲 Instalar la app</h3><div class="muted">${ios ? 'En Safari toca Compartir (cuadro con flecha) y luego “Agregar a pantalla de inicio”.' : 'En Chrome toca el menú ⋮ y luego “Instalar app” o “Agregar a pantalla principal”.'}</div></div>`}
   <div class="card"><h3>🔔 Avisos</h3><div class="muted" id="np">${'Notification' in window ? (Notification.permission === 'granted' ? 'Activados en este teléfono.' : 'Actívalos para saber cuando te asignan una tarea.') : 'Este navegador no permite avisos. En iPhone, instala primero la app.'}</div>
   ${'Notification' in window && Notification.permission !== 'granted' ? '<button class="btn sm" id="nb" style="margin-top:8px">Activar avisos</button>' : ''}</div>
   <div class="card"><h3>Cambiar contraseña</h3><form id="pf"><div class="field"><input id="np1" type="password" minlength="8" placeholder="Nueva contraseña (mín. 8)" required autocomplete="new-password"></div><button class="btn sm">Guardar</button></form></div>
   <div class="card"><h3>Datos en este teléfono</h3><div class="muted small">${S.data.clients.length} clientes, ${S.data.devices.length} equipos y ${S.data.visits.length} visitas guardados para usar sin internet.</div>
   <div class="btns"><button class="btn sm danger" id="wipe">Borrar datos locales</button></div></div>
   <button class="btn block ghost" id="out">Cerrar sesión</button><p class="muted small" style="text-align:center;margin-top:16px">OpenSystem Técnicos · v1.0</p>`;
};
BIND.profile = () => {
  const nb = $('#nb'); if (nb) nb.onclick = async () => { const p = await Notification.requestPermission(); toast(p === 'granted' ? 'Avisos activados' : 'Avisos no permitidos'); render(); };
  $('#pf').onsubmit = async e => { e.preventDefault(); if (!S.online) return toast('Necesita internet.'); const { error } = await sb.auth.updateUser({ password: $('#np1').value }); toast(error ? error.message : 'Contraseña actualizada'); $('#np1').value = ''; };
  $('#wipe').onclick = async () => { if (!(await ask(S.outbox.length ? 'Hay cambios sin sincronizar que se perderán. ¿Borrar datos locales y cerrar sesión?' : '¿Borrar datos locales y cerrar sesión?', 'Borrar'))) return; logout(true); };
  $('#out').onclick = async () => { if (S.outbox.length && !(await ask('Tienes cambios sin sincronizar. Si cierras sesión se pierden. ¿Continuar?', 'Cerrar sesión'))) return; logout(true); };
};
async function logout() {
  try { await sb.auth.signOut(); } catch (e) {}
  ['me', 'data', 'outbox', 'lastSync'].forEach(L.del); if (channel) { sb.removeChannel(channel); channel = null; }
  S.me = null; S.outbox = []; S.lastSync = null; S.data = { profiles: [], clients: [], assignments: [], devices: [], visits: [], tasks: [], notifications: [], audit: [] };
  renderLogin();
}

/* ---------- arranque ---------- */
try { if ('serviceWorker' in navigator && location.protocol === 'https:' && location.origin !== 'null') navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (e) {}
(async () => { try {
  if (S.me) { render(); }
  let session = null; try { session = (await sb.auth.getSession()).data.session; } catch (e) {}
  if (session && session.user) { if (!S.me) await afterLogin(session.user); else { subscribe(); sync(); sb.rpc('touch_last_seen'); } }
  else if (S.me && !navigator.onLine) { render(); } // sin internet: entra con los datos guardados
  else if (!session) { S.me = null; renderLogin(); }
} catch (e) { console.error(e); if (!S.me) renderLogin('Error al iniciar: ' + (e.message || e)); } })();
})();
