// Letras desde LRCLIB (https://lrclib.net), gratuito y sin clave.
const BASE = 'https://lrclib.net/api';
const cache = new Map();

function clean(title) {
  return title
    .replace(/\s*[-–]\s*(\d{4}\s*)?(remaster(ed)?|live|en vivo|directo|mono|stereo|radio edit|single version|versi[oó]n).*$/i, '')
    .replace(/\s*[([](feat\.?|ft\.?|with|con)\s[^)\]]*[)\]]/gi, '')
    .trim();
}

function parseLRC(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const line = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) out.push({ t: (Number(s[1]) * 60 + Number(s[2])) * 1000, text: line });
  }
  return out.sort((a, b) => a.t - b.t);
}

function toResult(rec) {
  if (!rec) return null;
  if (rec.instrumental) return { kind: 'instrumental' };
  if (rec.syncedLyrics) {
    const lines = parseLRC(rec.syncedLyrics);
    if (lines.length) return { kind: 'synced', lines };
  }
  if (rec.plainLyrics) return { kind: 'plain', lines: rec.plainLyrics.split(/\r?\n/) };
  return null;
}

async function getJSON(url) {
  const r = await fetch(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('LRCLIB ' + r.status);
  return r.json();
}

// track: objeto "item" de Spotify
export async function fetchLyrics(track) {
  if (cache.has(track.id)) return cache.get(track.id);
  const p = (async () => {
    const artist = track.artists[0]?.name || '';
    const dur = Math.round(track.duration_ms / 1000);
    try {
      const exact = await getJSON(`${BASE}/get?` + new URLSearchParams({
        track_name: track.name, artist_name: artist, album_name: track.album?.name || '', duration: dur,
      }));
      const r1 = toResult(exact);
      if (r1) return r1;
    } catch { /* seguimos con la búsqueda */ }
    const list = await getJSON(`${BASE}/search?` + new URLSearchParams({ track_name: clean(track.name), artist_name: artist })) || [];
    const near = list.filter((x) => Math.abs((x.duration || 0) - dur) <= 4);
    const pick = near.find((x) => x.syncedLyrics) || list.find((x) => x.syncedLyrics && Math.abs(x.duration - dur) <= 10)
      || near.find((x) => x.plainLyrics || x.instrumental) || list.find((x) => x.plainLyrics);
    return toResult(pick) || { kind: 'none' };
  })().catch(() => ({ kind: 'none' }));
  cache.set(track.id, p);
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return p;
}
