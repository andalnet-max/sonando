import { CLIENT_ID, POLL_MS, LYRICS_OFFSET_MS } from './config.js?v=4';
import * as sp from './spotify.js?v=4';
import { fetchLyrics } from './lyrics.js?v=4';
import { paletteFrom } from './palette.js?v=4';
import * as stats from './stats.js?v=4';

const $ = (id) => document.getElementById(id);
const fmtTime = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const nf1 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 });
const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------- Estado ----------------
let st = null;              // último estado de reproducción
let base = { progress: 0, at: 0 };
let trackId = null;
let lyr = { id: null, kind: null, lines: [], els: [], active: -2, dots: null };
let offset = Number(localStorage.getItem('lyrics.offset') ?? LYRICS_OFFSET_MS);
let pollTimer = null;
let volTimer = null;
let volDragging = false;

function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------- Modo demo (?demo): sin Spotify, para ver el diseño ----------------
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
function setupDemo() {
  // Canción de ejemplo; se puede cambiar con ?demo&song=...&artist=...&img=<id de imagen de Spotify>&dur=<s>
  const cover = 'https://i.scdn.co/image/' + (params.get('img') || 'ab67616d0000b273ce4f1737bc8a646c8c4bd25a');
  const d = {
    playing: true, progress: Number(params.get('t') || 75000), at: Date.now(), shuffle: false, repeat: 'off', vol: 60,
    item: { id: 'demo', type: 'track', name: params.get('song') || 'Bohemian Rhapsody', duration_ms: Number(params.get('dur') || 355) * 1000,
      artists: [{ name: params.get('artist') || 'Queen' }], album: { name: params.get('album') || (params.get('song') ? '' : 'A Night at the Opera'), images: [{ url: cover }] } },
  };
  const prog = () => Math.min(d.progress + (d.playing ? Date.now() - d.at : 0), d.item.duration_ms);
  const set = (fn) => async () => { d.progress = prog(); d.at = Date.now(); fn(); };
  Object.assign(sp.player, {
    state: async () => ({ is_playing: d.playing, progress_ms: prog(), shuffle_state: d.shuffle, repeat_state: d.repeat,
      device: { supports_volume: true, volume_percent: d.vol }, item: d.item }),
    queue: async () => ({ queue: [{ name: "Don't Stop Me Now", artists: [{ name: 'Queen' }] }] }),
    play: set(() => { d.playing = true; }), pause: set(() => { d.playing = false; }),
    next: set(() => { d.progress = 0; }), prev: set(() => { d.progress = 0; }),
    seek: (ms) => set(() => { d.progress = ms; })(),
    shuffle: (on) => set(() => { d.shuffle = on; })(), repeat: (m) => set(() => { d.repeat = m; })(),
    volume: async (v) => { d.vol = Number(v); },
  });
  stats.seedDemo();
}

// ---------------- Arranque ----------------
async function boot() {
  tickClock(); setInterval(tickClock, 1000);
  wakeLock();
  if (DEMO) {
    setupDemo();
    poll(); requestAnimationFrame(frame);
    const vi = { lib: 1, stats: 2 }[params.get('view')];
    if (vi) setTimeout(() => { views.scrollLeft = views.clientWidth * vi; }, 800);
    return;
  }
  if (!CLIENT_ID) return showLogin('setup');
  try { await sp.handleRedirect(); } catch (e) { return showLogin('go', e.message); }
  if (!sp.isLoggedIn()) return showLogin('go');
  $('login').classList.add('hidden');
  checkReauth();
  poll();
  requestAnimationFrame(frame);
  setInterval(() => stats.save(), 15000);
}

function showLogin(mode, err = '') {
  $('login').classList.remove('hidden');
  $('login-setup').classList.toggle('hidden', mode !== 'setup');
  $('login-go').classList.toggle('hidden', mode !== 'go');
  $('redirect-uri').textContent = sp.REDIRECT_URI;
  $('login-error').textContent = err;
}
$('btn-login').onclick = () => sp.login();

function checkReauth() {
  const d = sp.daysUntilReauth();
  $('session-info').textContent = d == null ? 'Sesión de Spotify' : `Sesión de Spotify · caduca en ${Math.max(0, d)} días`;
  $('gear-badge').classList.toggle('hidden', !(d != null && d <= 14));
  if (d != null && d <= 14) toast(`La sesión de Spotify caduca en ${Math.max(0, d)} días: vuelve a conectar desde Ajustes`, 6000);
}

// ---------------- Reloj y pantalla encendida ----------------
function tickClock() {
  const now = new Date();
  const hm = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  $('clock').textContent = hm;
  $('idle-clock').textContent = hm;
  $('idle-date').textContent = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
}
async function wakeLock() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch { /* opcional */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { wakeLock(); if (sp.isLoggedIn()) poll(); } else stats.save(true);
});

// ---------------- Consulta periódica ----------------
async function poll() {
  clearTimeout(pollTimer);
  let wait = POLL_MS;
  try {
    const s = await sp.player.state();
    apply(s);
    stats.tick(s);
    if (s?.is_playing && s.item) {
      const left = s.item.duration_ms - s.progress_ms;
      if (left < wait) wait = left + 700;
    }
  } catch (e) {
    if (e instanceof sp.AuthError) { stats.save(true); return showLogin('go', e.message); }
    if (e.status === 429) wait = (e.retryAfter || 10) * 1000;
    else wait = 8000;
  }
  if (document.visibilityState !== 'visible') wait = Math.max(wait, 15000);
  pollTimer = setTimeout(poll, wait);
}
const pollSoon = (ms = 450) => { clearTimeout(pollTimer); pollTimer = setTimeout(poll, ms); };

function apply(s) {
  st = s;
  const item = s?.item;
  $('idle').classList.toggle('hidden', !!item);
  document.body.classList.toggle('playing', !!s?.is_playing);
  document.body.classList.toggle('paused', !s?.is_playing);
  if (!item) { trackId = null; return; }
  base = { progress: s.progress_ms || 0, at: performance.now() };
  if (item.id !== trackId) onTrack(item);
  $('btn-shuffle').classList.toggle('on', !!s.shuffle_state);
  const rep = $('btn-repeat');
  rep.classList.toggle('on', s.repeat_state !== 'off');
  rep.classList.toggle('track', s.repeat_state === 'track');
  const dev = s.device;
  $('volwrap').classList.toggle('hidden', !dev?.supports_volume);
  if (dev?.supports_volume && !volDragging && dev.volume_percent != null) $('vol').value = dev.volume_percent;
}

async function onTrack(item) {
  trackId = item.id;
  const img = item.album?.images?.[0]?.url || '';
  const cover = $('cover');
  cover.src = img;
  cover.classList.remove('swap'); void cover.offsetWidth; cover.classList.add('swap');
  $('title').textContent = item.name;
  $('artist').textContent = item.artists.map((a) => a.name).join(', ');
  $('dur').textContent = fmtTime(item.duration_ms);
  $('next').textContent = '';
  document.title = `${item.name} · ${item.artists[0]?.name || ''}`;

  paletteFrom(img).then((p) => {
    if (trackId !== item.id) return;
    const r = document.documentElement.style;
    r.setProperty('--accent', p.accent); r.setProperty('--c1', p.c1); r.setProperty('--c2', p.c2); r.setProperty('--c3', p.c3); r.setProperty('--base', p.base);
    const blur = $('blur');
    blur.classList.add('out');
    setTimeout(() => { blur.style.backgroundImage = p.blur ? `url(${p.blur})` : 'none'; blur.classList.remove('out'); }, 500);
  });

  sp.player.queue().then((q) => {
    const n = q?.queue?.[0];
    if (trackId === item.id && n) $('next').textContent = `Después: ${n.name} · ${n.artists?.[0]?.name || ''}`;
  }).catch(() => {});

  renderLyricsMsg('Buscando letra…');
  const res = await fetchLyrics(item);
  if (trackId === item.id) renderLyrics(item.id, res);
}

// ---------------- Letra ----------------
function renderLyricsMsg(text, note = false) {
  const box = $('lyrics');
  box.querySelector('.lyr-msg')?.remove();
  $('lyr-inner').innerHTML = '';
  lyr = { id: null, kind: null, lines: [], els: [], active: -2, dots: null };
  const d = document.createElement('div');
  d.className = 'lyr-msg';
  d.innerHTML = (note ? '<div class="note">♪</div>' : '') + `<div>${esc(text)}</div>`;
  box.appendChild(d);
}

function renderLyrics(id, res) {
  if (res.kind === 'instrumental') return renderLyricsMsg('Instrumental', true);
  if (res.kind === 'none') return renderLyricsMsg('Sin letra para esta canción', true);
  $('lyrics').querySelector('.lyr-msg')?.remove();
  const inner = $('lyr-inner');
  inner.innerHTML = '';
  inner.className = 'lyr-inner' + (res.kind === 'plain' ? ' plain' : '');
  inner.style.transform = 'translateY(0)';
  lyr = { id, kind: res.kind, lines: res.lines, els: [], active: -2, dots: null };
  if (res.kind === 'synced') {
    const dots = document.createElement('p');
    dots.className = 'dots'; dots.textContent = '• • •';
    inner.appendChild(dots); lyr.dots = dots;
    res.lines.forEach((l) => {
      const p = document.createElement('p');
      p.textContent = l.text || '♪';
      p.onclick = () => seekTo(l.t);
      inner.appendChild(p); lyr.els.push(p);
    });
  } else {
    res.lines.forEach((t) => { const p = document.createElement('p'); p.textContent = t || ' '; inner.appendChild(p); });
  }
  lyr.active = -2;
}

function updateLyrics(progress) {
  if (!lyr.id || lyr.id !== trackId) return;
  const inner = $('lyr-inner');
  const boxH = $('lyrics').clientHeight;
  if (lyr.kind === 'plain') {
    const dur = st?.item?.duration_ms || 1;
    const maxShift = Math.max(0, inner.scrollHeight - boxH * 0.6);
    const y = -maxShift * Math.min(1, Math.max(0, (progress - 10000) / (dur - 25000)));
    if (Math.abs(y - (lyr.lastY || 0)) > 2) { inner.style.transform = `translateY(${y}px)`; lyr.lastY = y; }
    return;
  }
  const t = progress + offset;
  let idx = -1;
  for (let i = 0; i < lyr.lines.length; i++) { if (lyr.lines[i].t <= t) idx = i; else break; }
  if (idx === lyr.active) return;
  lyr.active = idx;
  const target = idx >= 0 ? lyr.els[idx] : lyr.dots;
  lyr.dots.classList.toggle('on', idx < 0);
  lyr.els.forEach((el, i) => {
    el.classList.toggle('on', i === idx);
    el.classList.toggle('past', i < idx);
    el.classList.toggle('far', Math.abs(i - idx) > 3);
  });
  const y = boxH * 0.4 - target.offsetTop - target.offsetHeight / 2;
  inner.style.transform = `translateY(${y}px)`;
}

// ---------------- Animación (progreso + letra) ----------------
function currentProgress() {
  if (!st?.item) return 0;
  const p = base.progress + (st.is_playing ? performance.now() - base.at : 0);
  return Math.min(p, st.item.duration_ms);
}
let lastSec = -1;
function frame() {
  if (st?.item) {
    const p = currentProgress();
    const sec = Math.floor(p / 250);
    if (sec !== lastSec) {
      lastSec = sec;
      $('fill').style.width = (p / st.item.duration_ms) * 100 + '%';
      $('pos').textContent = fmtTime(p);
      updateLyrics(p);
    }
  }
  requestAnimationFrame(frame);
}

// ---------------- Controles ----------------
async function cmd(fn, optimistic) {
  try { optimistic?.(); await fn(); }
  catch (e) {
    if (e instanceof sp.AuthError) return showLogin('go', e.message);
    if (e.status === 404) toast('Spotify no está abierto en la tablet: ábrelo una vez y vuelve a intentarlo', 5000);
    else if (e.status === 403) toast('Spotify no permite esa acción ahora');
    else toast('No se pudo: ' + e.message);
  }
  pollSoon();
}
function seekTo(ms) {
  cmd(() => sp.player.seek(ms), () => { base = { progress: ms, at: performance.now() }; lastSec = -1; lyr.active = -2; });
}
$('btn-play').onclick = () => {
  const playing = st?.is_playing;
  cmd(() => (playing ? sp.player.pause() : startPlayback()), () => {
    if (!st) return;
    base = { progress: currentProgress(), at: performance.now() };
    st.is_playing = !playing;
    document.body.classList.toggle('playing', !playing);
    document.body.classList.toggle('paused', playing);
  });
};
$('btn-next').onclick = () => cmd(() => sp.player.next());
$('btn-prev').onclick = () => cmd(() => (currentProgress() > 4000 ? sp.player.seek(0) : sp.player.prev()));
$('btn-shuffle').onclick = () => cmd(() => sp.player.shuffle(!st?.shuffle_state), () => $('btn-shuffle').classList.toggle('on'));
$('btn-repeat').onclick = () => {
  const order = ['off', 'context', 'track'];
  const next = order[(order.indexOf(st?.repeat_state || 'off') + 1) % 3];
  cmd(() => sp.player.repeat(next));
};
$('bar').addEventListener('click', (e) => {
  if (!st?.item) return;
  const r = e.currentTarget.getBoundingClientRect();
  seekTo(((e.clientX - r.left) / r.width) * st.item.duration_ms);
});
const vol = $('vol');
vol.addEventListener('input', () => {
  volDragging = true;
  clearTimeout(volTimer);
  volTimer = setTimeout(() => cmd(() => sp.player.volume(vol.value)).finally(() => { volDragging = false; }), 250);
});

// ---------------- Vistas ----------------
const views = $('views');
const dots = [...document.querySelectorAll('.dot')];
dots.forEach((d) => (d.onclick = () => views.scrollTo({ left: views.clientWidth * Number(d.dataset.view), behavior: 'smooth' })));
let currentView = 0;
views.addEventListener('scroll', () => {
  const v = Math.round(views.scrollLeft / views.clientWidth);
  if (v === currentView) return;
  currentView = v;
  dots.forEach((d, i) => d.classList.toggle('on', i === v));
  if (v === 2) renderStats();
  if (v === 1) openLibrary();
  hideTip();
}, { passive: true });
setInterval(() => { if (currentView === 2 && document.visibilityState === 'visible') renderStats(); }, 60000);
window.addEventListener('resize', () => { views.scrollLeft = views.clientWidth * currentView; lyr.active = -2; if (currentView === 2) renderStats(); });

// ---------------- Estadísticas ----------------
let range = 'mine';
const topCache = {};
document.querySelectorAll('#range button').forEach((b) => (b.onclick = () => {
  range = b.dataset.range;
  document.querySelectorAll('#range button').forEach((x) => x.classList.toggle('on', x === b));
  renderLists();
}));

function renderStats() {
  stats.save();
  const s = stats.summary();
  const since = new Date(s.since);
  $('since').textContent = `Contando desde el ${since.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' })}`;
  const h = (ms) => ms / 3600000;
  const kpi = (lbl, val, unit, sub = '') => `<div class="kpi"><div class="lbl">${lbl}</div><div class="val">${val}<small>${unit}</small></div><div class="sub">${sub}</div></div>`;
  $('kpis').innerHTML =
    kpi('Hoy', nf0.format(s.todayMs / 60000), 'min', `${s.todayPlays} canciones`) +
    kpi('Esta semana', nf1.format(h(s.weekMs)), 'h', fmtDur(s.weekMs)) +
    kpi('Total', h(s.totalMs) >= 100 ? nf0.format(h(s.totalMs)) : nf1.format(h(s.totalMs)), 'h', `${nf0.format(s.totalMs / 60000)} minutos`) +
    kpi('Canciones', nf0.format(s.plays), '', 'reproducidas (+30 s)') +
    kpi('Racha', s.streak, s.streak === 1 ? 'día' : 'días', 'seguidos escuchando');
  renderLists();
  barChart($('chart-days'), stats.lastDays(14).map((d, i, arr) => ({
    v: d.ms,
    label: i === arr.length - 1 ? 'Hoy' : d.date.toLocaleDateString('es-ES', { weekday: 'narrow' }).toUpperCase(),
    tip: `<b>${d.date.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })}</b> · ${fmtDur(d.ms)} · ${d.plays} canciones`,
  })), { labelEvery: 1, valueFmt: (v) => `${Math.round(v / 60000)}′` });
  barChart($('chart-hours'), stats.hours().map((v, i) => ({
    v, label: i % 6 === 0 ? `${i}h` : '',
    tip: `<b>${String(i).padStart(2, '0')}:00–${String((i + 1) % 24).padStart(2, '0')}:00</b> · ${fmtDur(v)}`,
  })), { labelEvery: 1, gap: 2 });
}

async function getTop(type, r) {
  const k = type + r;
  if (topCache[k] && Date.now() - topCache[k].at < 30 * 60000) return topCache[k].items;
  if (DEMO) return stats.topArtists(10).map((a) => (type === 'artists' ? { name: a.name, genres: ['demo'] } : { name: 'Canción de ' + a.name, artists: [{ name: a.name }] }));
  const res = await sp.top(type, r);
  topCache[k] = { at: Date.now(), items: res?.items || [] };
  return topCache[k].items;
}

const initials = (n) => esc((n || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase());
const avatar = (img, name, sq) => (img ? `<img class="av${sq ? ' sq' : ''}" src="${esc(img)}" alt="" loading="lazy">` : `<span class="av${sq ? ' sq' : ''}">${initials(name)}</span>`);

async function renderLists() {
  const A = $('top-artists'), T = $('top-tracks');
  if (range === 'mine') {
    const arts = stats.topArtists(8), trs = stats.topTracks(8);
    const maxA = arts[0]?.ms || 1, maxT = trs[0]?.ms || 1;
    A.innerHTML = arts.length ? arts.map((a, i) => `<li><span class="n">${i + 1}</span>${avatar(a.img, a.name)}<div class="txt"><div class="nm">${esc(a.name)}</div><div class="sub">${fmtDur(a.ms)} · ${a.plays} reproducciones</div><div class="meter"><i style="width:${(a.ms / maxA) * 100}%"></i></div></div></li>`).join('')
      : '<li class="empty">Aún no hay datos: pon música y vuelve en un rato.</li>';
    T.innerHTML = trs.length ? trs.map((t, i) => `<li><span class="n">${i + 1}</span>${avatar(t.img, t.name, true)}<div class="txt"><div class="nm">${esc(t.name)}</div><div class="sub">${esc(t.artist)} · ${t.plays}×</div><div class="meter"><i style="width:${(t.ms / maxT) * 100}%"></i></div></div></li>`).join('')
      : '<li class="empty">Aún no hay datos.</li>';
    fillArtistImages(arts);
    return;
  }
  const r = range;
  try {
    const [arts, trs] = await Promise.all([getTop('artists', r), getTop('tracks', r)]);
    if (range !== r) return;
    A.innerHTML = arts.slice(0, 8).map((a, i) => `<li><span class="n">${i + 1}</span>${avatar(a.images?.at(-1)?.url, a.name)}<div class="txt"><div class="nm">${esc(a.name)}</div><div class="sub">${esc((a.genres || []).slice(0, 2).join(' · '))}</div></div></li>`).join('') || '<li class="empty">Spotify aún no tiene datos para este periodo.</li>';
    T.innerHTML = trs.slice(0, 8).map((t, i) => `<li><span class="n">${i + 1}</span>${avatar(t.album?.images?.at(-1)?.url, t.name, true)}<div class="txt"><div class="nm">${esc(t.name)}</div><div class="sub">${esc(t.artists.map((x) => x.name).join(', '))}</div></div></li>`).join('') || '<li class="empty">Sin datos.</li>';
  } catch (e) {
    A.innerHTML = T.innerHTML = `<li class="empty">No se pudo cargar de Spotify (${esc(e.message)})</li>`;
  }
}

// Fotos de artistas para "Mis datos": por id (en vivo) o buscándolas en los tops de Spotify ya cargados
let fetchingImgs = false;
async function fillArtistImages(arts) {
  if (fetchingImgs) return;
  const missing = arts.filter((a) => !a.img);
  if (!missing.length) return;
  fetchingImgs = true;
  let changed = false;
  try {
    const known = new Map();
    for (const r of ['short_term', 'medium_term', 'long_term']) {
      try { (await getTop('artists', r)).forEach((x) => known.set(x.name.toLowerCase(), x.images?.at(-1)?.url)); } catch { /* sin datos */ }
    }
    for (const a of missing) {
      let img = known.get(a.name?.toLowerCase());
      if (!img && a.id && !DEMO) { try { img = (await sp.artist(a.id))?.images?.at(-1)?.url; } catch { /* nada */ } }
      if (img) { stats.setArtistImage(a.name, img); changed = true; }
    }
  } finally { fetchingImgs = false; }
  if (changed && range === 'mine') renderLists();
}

// Gráfico de barras de una sola serie (SVG): barras finas con extremo redondeado anclado a la base,
// 2px de separación, etiquetas selectivas y valor al tocar.
function barChart(el, data, { gap = 3, valueFmt } = {}) {
  const W = el.clientWidth, H = el.clientHeight;
  if (!W || !H) return;
  const padB = 22, padT = 18;
  const max = Math.max(...data.map((d) => d.v), 1);
  const n = data.length;
  const bw = Math.max(2, (W - gap * (n - 1)) / n);
  const ih = H - padB - padT;
  const r = Math.min(4, bw / 2);
  let maxI = data.findIndex((d) => d.v === max);
  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
  svg += `<line class="base" x1="0" x2="${W}" y1="${H - padB + .5}" y2="${H - padB + .5}"/>`;
  data.forEach((d, i) => {
    const x = i * (bw + gap);
    const h = d.v > 0 ? Math.max(r + 1, (d.v / max) * ih) : 0;
    const y = H - padB - h;
    if (h) svg += `<path class="bar-mark" data-i="${i}" d="M${x},${H - padB} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${H - padB} Z"/>`;
    svg += `<rect class="bar-hit" data-i="${i}" x="${x - gap / 2}" y="0" width="${bw + gap}" height="${H}"/>`;
    if (d.label) svg += `<text class="axis" x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${d.label}</text>`;
  });
  if (valueFmt && max > 0 && maxI >= 0) {
    const x = maxI * (bw + gap) + bw / 2;
    svg += `<text class="val" x="${x}" y="${H - padB - ih - 4}" text-anchor="middle">${valueFmt(max)}</text>`;
  }
  svg += '</svg>';
  el.innerHTML = svg;
  el.querySelectorAll('.bar-hit').forEach((hit) => {
    const show = (e) => {
      const i = Number(hit.dataset.i);
      el.querySelectorAll('.bar-mark').forEach((m) => m.classList.toggle('dim', Number(m.dataset.i) !== i));
      const b = hit.getBoundingClientRect();
      const tip = $('tip');
      tip.innerHTML = data[i].tip;
      tip.style.left = Math.min(Math.max(b.left + b.width / 2, 120), innerWidth - 120) + 'px';
      tip.style.top = (el.getBoundingClientRect().top + padT) + 'px';
      tip.classList.remove('hidden');
      e.stopPropagation();
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('click', show);
  });
  el.onpointerleave = hideTip;
}
function hideTip() {
  $('tip').classList.add('hidden');
  document.querySelectorAll('.bar-mark.dim').forEach((m) => m.classList.remove('dim'));
}
document.addEventListener('click', hideTip);

// ---------------- Biblioteca ----------------
const goView = (i) => views.scrollTo({ left: views.clientWidth * i, behavior: 'smooth' });
$('btn-lib').onclick = () => goView(1);
$('idle-lib').onclick = () => goView(1);
$('btn-reauth').onclick = () => sp.login();

// Reproducir: si no hay dispositivo activo, usa el de la tablet (o el primero disponible)
async function startPlayback(body) {
  try { return await sp.player.play(body); }
  catch (e) {
    if (e.status !== 404 || DEMO) throw e;
    const list = (await sp.player.devices())?.devices || [];
    const dev = list.find((d) => d.is_active) || list.find((d) => d.type === 'Tablet')
      || list.find((d) => /SM-T|tab/i.test(d.name)) || list[0];
    if (!dev) throw e;
    return sp.player.play(body, dev.id);
  }
}
// Reproduce y vuelve a la pantalla principal. shuffle: true/false para fijar el aleatorio, undefined para no tocarlo
function playThen(body, shuffle) {
  cmd(async () => {
    let shuffled = shuffle === undefined || await sp.player.shuffle(shuffle).then(() => true, () => false);
    await startPlayback(body);
    if (!shuffled) await sp.player.shuffle(shuffle).catch(() => {});
    setTimeout(() => goView(0), 400);
  });
}

let libTab = 'playlists';
const libCache = {};
const pickImg = (imgs) => (imgs || []).filter((i) => i.url).sort((a, b) => (a.width || 0) - (b.width || 0)).find((i) => (i.width || 300) >= 200)?.url || imgs?.[0]?.url || '';
const artistsOf = (t) => (t.artists || []).map((a) => a.name).join(', ');

function openLibrary() {
  if (DEMO) { $('lib-body').innerHTML = '<p class="lib-msg">La biblioteca necesita tu cuenta de Spotify: no está disponible en el modo demo.</p>'; return; }
  const need = !sp.hasAllScopes();
  $('lib-reauth').classList.toggle('hidden', !need);
  $('lib-body').classList.toggle('hidden', need);
  if (!need && !$('q').value.trim()) renderTab();
}

document.querySelectorAll('#lib-tabs button').forEach((b) => (b.onclick = () => {
  libTab = b.dataset.tab;
  document.querySelectorAll('#lib-tabs button').forEach((x) => x.classList.toggle('on', x === b));
  $('q').value = '';
  closeDetail();
  renderTab();
}));

function extract(tab, r) {
  if (!r) return [];
  if (tab === 'playlists') return (r.items || []).filter(Boolean);
  if (tab === 'albums') return (r.items || []).map((x) => x.album).filter(Boolean);
  const tracks = (r.items || []).map((x) => x.track || x.item).filter((t) => t?.uri);
  if (tab === 'recent') { const seen = new Set(); return tracks.filter((t) => !seen.has(t.id) && seen.add(t.id)); }
  return tracks;
}

async function renderTab(more = false) {
  const body = $('lib-body');
  const tab = libTab;
  let c = libCache[tab];
  try {
    if (!c || (!more && Date.now() - c.at > 5 * 60000)) {
      body.innerHTML = '<p class="lib-msg">Cargando…</p>';
      const r = await sp.library[tab]();
      c = libCache[tab] = { at: Date.now(), items: extract(tab, r), next: tab === 'recent' ? null : r?.next };
    } else if (more && c.next) {
      const r = await sp.library.next(c.next);
      c.items.push(...extract(tab, r)); c.next = r?.next;
    }
  } catch (e) {
    if (libTab === tab) body.innerHTML = `<p class="lib-msg">No se pudo cargar (${esc(e.message)})</p>`;
    return;
  }
  if (libTab !== tab || $('q').value.trim()) return;
  const items = c.items;
  if (!items.length) { body.innerHTML = '<p class="lib-msg">No hay nada aquí todavía.</p>'; return; }

  if (tab === 'playlists' || tab === 'albums') {
    const isAlbum = tab === 'albums';
    body.innerHTML = '<div class="lib-grid"></div>';
    renderTiles(body.firstChild, items, (o) => (isAlbum ? artistsOf(o) : o.owner?.display_name || ''), (o) => openDetail(isAlbum ? 'album' : 'playlist', o));
  } else {
    body.innerHTML = `<div class="detail-btns" style="margin:0 0 14px"><button class="btn" id="lt-play">▶ Reproducir</button><button class="btn ghost" id="lt-shuffle">Aleatorio</button></div><ol class="tracks"></ol>`;
    const uris = () => items.slice(0, 300).map((t) => t.uri);
    $('lt-play').onclick = () => playThen({ uris: uris() }, false);
    $('lt-shuffle').onclick = () => playThen({ uris: uris() }, true);
    renderTracks(body.querySelector('.tracks'), items, (t, i) => playThen({ uris: uris(), offset: { position: Math.min(i, 299) } }));
  }
  if (c.next) {
    const b = document.createElement('button');
    b.className = 'btn ghost more'; b.textContent = 'Cargar más';
    b.onclick = () => { b.textContent = 'Cargando…'; renderTab(true); };
    body.appendChild(b);
  }
}

function renderTiles(el, items, sub, onPick, round = false) {
  el.innerHTML = items.map((o, i) => {
    const img = pickImg(o.images);
    return `<button class="tile${round ? ' round' : ''}" data-i="${i}">${img ? `<img class="art" src="${esc(img)}" loading="lazy" alt="">` : '<span class="art">♪</span>'}<span class="nm">${esc(o.name)}</span><span class="sub">${esc(sub(o))}</span></button>`;
  }).join('');
  el.querySelectorAll('.tile').forEach((t) => (t.onclick = () => onPick(items[Number(t.dataset.i)])));
}

function renderTracks(el, tracks, onPick, fallbackImg = '') {
  el.innerHTML = tracks.map((t, i) => {
    const img = t.album?.images?.at(-1)?.url || fallbackImg;
    return `<li data-i="${i}" class="${t.id === trackId ? 'cur' : ''}"><span class="n">${i + 1}</span>${img ? `<img src="${esc(img)}" loading="lazy" alt="">` : '<span class="ph"></span>'}<div class="txt"><div class="nm">${esc(t.name)}</div><div class="sub">${esc(artistsOf(t))}</div></div><span class="d">${fmtTime(t.duration_ms)}</span></li>`;
  }).join('');
  el.querySelectorAll('li[data-i]').forEach((li) => (li.onclick = () => onPick(tracks[Number(li.dataset.i)], Number(li.dataset.i))));
}

async function openDetail(kind, o) {
  $('lib-detail').classList.remove('hidden');
  const img = pickImg(o.images);
  $('detail-cover').src = img;
  $('detail-kind').textContent = kind === 'album' ? 'Álbum' : 'Lista';
  $('detail-title').textContent = o.name;
  $('detail-sub').textContent = kind === 'album' ? artistsOf(o) : (o.owner?.display_name ? 'De ' + o.owner.display_name : '');
  $('detail-play').onclick = () => playThen({ context_uri: o.uri }, false);
  $('detail-shuffle').onclick = () => playThen({ context_uri: o.uri }, true);
  const list = $('detail-tracks');
  list.innerHTML = '<li class="lib-msg">Cargando…</li>';
  const noContent = '<li class="lib-msg">Spotify solo deja ver las canciones de las listas creadas por ti.<br>Puedes reproducirla igualmente.</li>';
  try {
    let tracks;
    if (kind === 'album') {
      tracks = (await sp.library.albumTracks(o.id))?.items || [];
    } else {
      const r = await sp.library.playlistItems(o.id);
      if (!r?.items) { list.innerHTML = noContent; return; }
      tracks = r.items.map((x) => x.item || x.track).filter((t) => t?.uri && t.type === 'track');
    }
    if (!tracks.length) { list.innerHTML = kind === 'album' ? '<li class="lib-msg">Sin canciones</li>' : noContent; return; }
    renderTracks(list, tracks, (t) => playThen({ context_uri: o.uri, offset: { uri: t.uri } }), kind === 'album' ? img : '');
  } catch (e) {
    list.innerHTML = e.status === 403 || e.status === 404 ? noContent : `<li class="lib-msg">No se pudo cargar (${esc(e.message)})</li>`;
  }
}
function closeDetail() { $('lib-detail').classList.add('hidden'); }
$('detail-close').onclick = closeDetail;

// Búsqueda
let searchTimer;
$('q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('q').value.trim();
  if (!q) { renderTab(); return; }
  searchTimer = setTimeout(() => doSearch(q), 450);
});
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

async function doSearch(q) {
  if (DEMO || !sp.hasAllScopes()) return;
  const body = $('lib-body');
  closeDetail();
  body.innerHTML = '<p class="lib-msg">Buscando…</p>';
  let r;
  try { r = await sp.library.search(q); } catch (e) { body.innerHTML = `<p class="lib-msg">No se pudo buscar (${esc(e.message)})</p>`; return; }
  if ($('q').value.trim() !== q) return;
  const tracks = (r?.tracks?.items || []).filter(Boolean);
  const artists = (r?.artists?.items || []).filter(Boolean);
  const albums = (r?.albums?.items || []).filter(Boolean);
  const lists = (r?.playlists?.items || []).filter(Boolean);
  if (!tracks.length && !artists.length && !albums.length && !lists.length) { body.innerHTML = '<p class="lib-msg">Sin resultados</p>'; return; }
  body.innerHTML = '';
  const section = (title) => {
    const s = document.createElement('div');
    s.className = 'lib-section';
    s.innerHTML = `<h3>${title}</h3>`;
    body.appendChild(s);
    return s;
  };
  if (tracks.length) {
    const ol = document.createElement('ol'); ol.className = 'tracks';
    section('Canciones').appendChild(ol);
    renderTracks(ol, tracks, (t) => playThen({ uris: [t.uri] }));
  }
  if (artists.length) {
    const g = document.createElement('div'); g.className = 'lib-grid';
    section('Artistas · toca para escuchar').appendChild(g);
    renderTiles(g, artists, () => 'Artista', (a) => playThen({ context_uri: a.uri }), true);
  }
  if (albums.length) {
    const g = document.createElement('div'); g.className = 'lib-grid';
    section('Álbumes').appendChild(g);
    renderTiles(g, albums, artistsOf, (a) => openDetail('album', a));
  }
  if (lists.length) {
    const g = document.createElement('div'); g.className = 'lib-grid';
    section('Listas').appendChild(g);
    renderTiles(g, lists, (p) => p.owner?.display_name || '', (p) => playThen({ context_uri: p.uri }));
  }
}

// ---------------- Ajustes ----------------
const showOffset = () => { $('off-val').textContent = `${offset >= 0 ? '+' : ''}${nf1.format(offset / 1000)} s`; };
showOffset();
const setOffset = (v) => { offset = Math.round(v / 100) * 100; localStorage.setItem('lyrics.offset', offset); lyr.active = -2; showOffset(); };
$('off-minus').onclick = () => setOffset(offset - 200);
$('off-plus').onclick = () => setOffset(offset + 200);
$('btn-settings').onclick = () => { checkReauth(); $('settings').classList.remove('hidden'); };
$('settings-close').onclick = () => $('settings').classList.add('hidden');
$('settings').addEventListener('click', (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); });
$('btn-logout').onclick = () => { stats.save(true); sp.logout(); location.reload(); };
$('import-file').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  toast('Importando historial…', 10000);
  try {
    const { added, skipped } = await stats.importFiles(files);
    toast(`Historial importado: ${nf0.format(added)} reproducciones${skipped ? ` (${skipped} archivo(s) ya estaban)` : ''}`, 6000);
    renderStats();
  } catch (err) { toast('Error al importar: ' + err.message, 6000); }
};
$('backup').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(stats.exportJSON());
  a.download = `sonando-estadisticas-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('restore-file').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { await stats.restoreJSON(f); toast('Estadísticas restauradas'); renderStats(); }
  catch (err) { toast(err.message); }
};

window.addEventListener('pagehide', () => stats.save(true));
boot();

// App instalable (Chrome antiguo exige service worker)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
