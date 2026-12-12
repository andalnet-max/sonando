// Estadísticas propias, guardadas en el navegador de la tablet (localStorage).
// Cuenta lo que suena en cualquier dispositivo de la cuenta mientras la página está abierta.
const DEMO = new URLSearchParams(location.search).has('demo');
const KEY = DEMO ? 'stats.demo' : 'stats.v1';
const PLAY_MS = 30000;     // como Spotify: una canción cuenta como "reproducida" a partir de 30 s
const MAX_ITEMS = 1500;    // límite de artistas/canciones guardados (para no llenar el almacenamiento)

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function empty() {
  return { liveSince: Date.now(), totalMs: 0, plays: 0, days: {}, hours: Array(24).fill(0), artists: {}, tracks: {}, imports: [] };
}

let s = load();
let dirty = false;
let cur = null;      // { id, listened, counted, lastProgress }
let lastTick = 0;

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    if (v && v.days) return v;
  } catch { /* nada */ }
  return empty();
}

export function save(force = false) {
  if (!dirty && !force) return;
  try { localStorage.setItem(KEY, JSON.stringify(s)); dirty = false; }
  catch { prune(300); localStorage.setItem(KEY, JSON.stringify(s)); dirty = false; }
}

function prune(max = MAX_ITEMS) {
  for (const k of ['artists', 'tracks']) {
    const e = Object.entries(s[k]);
    if (e.length > max) s[k] = Object.fromEntries(e.sort((a, b) => b[1].ms - a[1].ms).slice(0, max));
  }
}

function add(date, ms, play, artistKey, artistInfo, trackKey, trackInfo) {
  const d = dayKey(date);
  const day = (s.days[d] ||= { ms: 0, plays: 0 });
  day.ms += ms; s.totalMs += ms;
  s.hours[date.getHours()] += ms;
  if (artistKey) {
    const a = (s.artists[artistKey] ||= { ms: 0, plays: 0, ...artistInfo });
    a.ms += ms; if (play) a.plays++;
    if (artistInfo?.id && !a.id) a.id = artistInfo.id;
  }
  if (trackKey) {
    const t = (s.tracks[trackKey] ||= { ms: 0, plays: 0, ...trackInfo });
    t.ms += ms; if (play) t.plays++;
    if (trackInfo?.img && !t.img) t.img = trackInfo.img;
  }
  if (play) { s.plays++; day.plays++; }
  dirty = true;
}

// Llamar en cada consulta a Spotify con el estado de reproducción (o null)
export function tick(state, now = Date.now()) {
  const item = state?.item;
  const delta = lastTick ? Math.min(now - lastTick, 15000) : 0;
  lastTick = now;
  if (!item || item.type !== 'track') { cur = null; return; }

  const progress = state.progress_ms || 0;
  const restarted = cur && cur.id === item.id && progress + 5000 < cur.lastProgress; // repetir canción
  if (!cur || cur.id !== item.id || restarted) cur = { id: item.id, listened: 0, counted: false, lastProgress: progress };
  cur.lastProgress = progress;
  if (!state.is_playing || !delta) return;

  cur.listened += delta;
  const play = !cur.counted && cur.listened >= PLAY_MS;
  if (play) cur.counted = true;
  const ar = item.artists[0];
  add(new Date(now), delta, play,
    ar?.name, { name: ar?.name, id: ar?.id },
    item.id, { name: item.name, artist: ar?.name, img: item.album?.images?.at(-1)?.url });
}

// ---------- Lecturas para la vista de estadísticas ----------
export function summary(now = new Date()) {
  const today = dayKey(now);
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7)); weekStart.setHours(0, 0, 0, 0);
  let weekMs = 0;
  for (const [k, v] of Object.entries(s.days)) if (new Date(k + 'T00:00') >= weekStart) weekMs += v.ms;

  // Racha: días seguidos con al menos 1 minuto (si hoy aún no hay, cuenta desde ayer)
  let streak = 0;
  const d = new Date(now);
  if (!((s.days[today]?.ms || 0) >= 60000)) d.setDate(d.getDate() - 1);
  while ((s.days[dayKey(d)]?.ms || 0) >= 60000) { streak++; d.setDate(d.getDate() - 1); }

  return {
    todayMs: s.days[today]?.ms || 0,
    todayPlays: s.days[today]?.plays || 0,
    weekMs, totalMs: s.totalMs, plays: s.plays, streak,
    since: Math.min(s.liveSince, ...Object.keys(s.days).map((k) => +new Date(k + 'T00:00'))),
  };
}

export function lastDays(n = 14, now = new Date()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const k = dayKey(d);
    out.push({ date: d, ms: s.days[k]?.ms || 0, plays: s.days[k]?.plays || 0 });
  }
  return out;
}

export const hours = () => s.hours.slice();

export function topArtists(n = 8) {
  return Object.entries(s.artists).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.ms - a.ms).slice(0, n);
}
export function topTracks(n = 8) {
  return Object.entries(s.tracks).map(([id, v]) => ({ id, ...v })).sort((a, b) => b.ms - a.ms).slice(0, n);
}
export function setArtistImage(name, img) {
  if (s.artists[name] && s.artists[name].img !== img) { s.artists[name].img = img; dirty = true; }
}

// ---------- Importar "Historial de reproducción ampliado" de Spotify ----------
// Archivos Streaming_History_Audio_*.json. Solo se suma lo anterior a cuando empezó el registro en vivo,
// para no contar dos veces.
export async function importFiles(files) {
  let added = 0, skipped = 0;
  for (const f of files) {
    const sig = `${f.name}:${f.size}`;
    if (s.imports.includes(sig)) { skipped++; continue; }
    let arr;
    try { arr = JSON.parse(await f.text()); } catch { throw new Error(`${f.name} no es un JSON válido`); }
    if (!Array.isArray(arr)) throw new Error(`${f.name} no parece un historial de Spotify`);
    for (const r of arr) {
      const name = r.master_metadata_track_name;
      const ms = r.ms_played || 0;
      if (!name || ms <= 0) continue; // podcasts, audiolibros o vacíos
      const end = new Date(r.ts);
      if (!(end < s.liveSince)) continue;
      const artistName = r.master_metadata_album_artist_name;
      const id = r.spotify_track_uri?.split(':')[2] || `${artistName}|${name}`;
      add(end, ms, ms >= PLAY_MS, artistName, { name: artistName }, id, { name, artist: artistName });
      added++;
    }
    s.imports.push(sig);
    prune();
  }
  save(true);
  return { added, skipped };
}

export function exportJSON() {
  save(true);
  return new Blob([JSON.stringify(s)], { type: 'application/json' });
}

// Datos inventados para el modo demo (?demo): nunca se mezclan con los reales
export function seedDemo() {
  if (!DEMO || s.totalMs) return;
  const arts = ['Queen', 'Rosalía', 'Arctic Monkeys', 'Bad Bunny', 'Fleetwood Mac', 'Daft Punk', 'C. Tangana', 'Tame Impala', 'Vetusta Morla', 'Dua Lipa'];
  const now = new Date();
  for (let i = 40; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    if (i > 5 && Math.random() < 0.15) continue;
    const sessions = 2 + Math.floor(Math.random() * 6);
    for (let k = 0; k < sessions; k++) {
      const hour = [8, 9, 13, 18, 19, 20, 21, 22, 23][Math.floor(Math.random() * 9)];
      const at = new Date(d); at.setHours(hour, Math.floor(Math.random() * 60));
      const ai = Math.min(arts.length - 1, Math.floor(Math.pow(Math.random(), 1.8) * arts.length));
      add(at, 120000 + Math.random() * 180000, true, arts[ai], { name: arts[ai] }, `t${ai}-${k % 3}`, { name: `Canción ${k % 3 + 1}`, artist: arts[ai] });
    }
  }
  s.liveSince = +new Date(now.getFullYear(), now.getMonth(), now.getDate() - 40);
  save(true);
}

export async function restoreJSON(file) {
  const v = JSON.parse(await file.text());
  if (!v?.days || !Array.isArray(v.hours)) throw new Error('Copia de seguridad no válida');
  s = v; save(true);
}
