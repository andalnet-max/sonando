// Autenticación (Authorization Code + PKCE) y llamadas a la Web API de Spotify.
import { CLIENT_ID, SCOPES } from './config.js?v=4';

const TOKEN_KEY = 'spotify.tokens';
const VERIFIER_KEY = 'spotify.verifier';
const API = 'https://api.spotify.com/v1';

export const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

export class AuthError extends Error {}
export class ApiError extends Error {
  constructor(status, reason, message) { super(message || reason || `HTTP ${status}`); this.status = status; this.reason = reason; }
}

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(len = 64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const v = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(v, (x) => chars[x % chars.length]).join('');
}

function loadTokens() {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY)); } catch { return null; }
}
function saveTokens(t) { localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); }
export function logout() { localStorage.removeItem(TOKEN_KEY); }
export function isLoggedIn() { return !!loadTokens()?.refresh; }

export async function login() {
  const verifier = randomString();
  localStorage.setItem(VERIFIER_KEY, verifier);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    scope: SCOPES.join(' '),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    redirect_uri: REDIRECT_URI,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function tokenRequest(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.error === 'invalid_grant') { logout(); throw new AuthError('La sesión de Spotify ha caducado'); }
    throw new ApiError(r.status, j.error, j.error_description);
  }
  const prev = loadTokens() || {};
  const t = {
    access: j.access_token,
    refresh: j.refresh_token || prev.refresh,
    expiresAt: Date.now() + (j.expires_in - 60) * 1000,
    authorizedAt: j.refresh_token && !prev.refresh ? Date.now() : (prev.authorizedAt || Date.now()),
    scope: j.scope || prev.scope || '',
  };
  saveTokens(t);
  return t;
}

// Llamar al cargar la página: si venimos de Spotify con ?code=..., canjearlo.
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  const err = q.get('error');
  const code = q.get('code');
  if (!code && !err) return;
  history.replaceState(null, '', REDIRECT_URI);
  if (err) throw new AuthError('Spotify rechazó el inicio de sesión: ' + err);
  const verifier = localStorage.getItem(VERIFIER_KEY);
  localStorage.removeItem(VERIFIER_KEY);
  logout(); // para que authorizedAt se reinicie con el nuevo refresh token
  await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, code_verifier: verifier });
}

// Días que quedan antes de que Spotify obligue a volver a iniciar sesión (los refresh tokens duran 6 meses).
export function daysUntilReauth() {
  const t = loadTokens();
  if (!t?.authorizedAt) return null;
  return Math.floor((t.authorizedAt + 182 * 864e5 - Date.now()) / 864e5);
}

let refreshing = null;
async function accessToken(force = false) {
  const t = loadTokens();
  if (!t?.refresh) throw new AuthError('Sin sesión');
  if (!force && t.access && Date.now() < t.expiresAt) return t.access;
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }).finally(() => { refreshing = null; });
  return (await refreshing).access;
}

// ¿La sesión actual tiene todos los permisos que pide config.js? (al añadir permisos hay que reconectar)
export function hasAllScopes() {
  const granted = (loadTokens()?.scope || '').split(' ');
  return SCOPES.every((s) => granted.includes(s));
}

export async function api(path, { method = 'GET', query, body } = {}, retried = false) {
  const url = (path.startsWith('https://') ? path : API + path) + (query ? '?' + new URLSearchParams(query) : '');
  const r = await fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + (await accessToken()), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && !retried) { await accessToken(true); return api(path, { method, query, body }, true); }
  if (r.status === 204 || r.status === 202) return null;
  const text = await r.text();
  const j = text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null;
  if (!r.ok) {
    const e = new ApiError(r.status, j?.error?.reason, j?.error?.message);
    if (r.status === 429) e.retryAfter = Number(r.headers.get('Retry-After') || 5);
    throw e;
  }
  return j;
}

// Atajos
export const player = {
  state: () => api('/me/player', { query: { additional_types: 'track' } }),
  queue: () => api('/me/player/queue'),
  play: (body, deviceId) => api('/me/player/play', { method: 'PUT', body, query: deviceId ? { device_id: deviceId } : undefined }),
  devices: () => api('/me/player/devices'),
  pause: () => api('/me/player/pause', { method: 'PUT' }),
  next: () => api('/me/player/next', { method: 'POST' }),
  prev: () => api('/me/player/previous', { method: 'POST' }),
  seek: (ms) => api('/me/player/seek', { method: 'PUT', query: { position_ms: Math.round(ms) } }),
  shuffle: (on) => api('/me/player/shuffle', { method: 'PUT', query: { state: on } }),
  repeat: (mode) => api('/me/player/repeat', { method: 'PUT', query: { state: mode } }),
  volume: (pct) => api('/me/player/volume', { method: 'PUT', query: { volume_percent: Math.round(pct) } }),
};

export const top = (type, range) => api(`/me/top/${type}`, { query: { time_range: range, limit: 10 } });
export const artist = (id) => api(`/artists/${id}`);

// Biblioteca
export const library = {
  playlists: () => api('/me/playlists', { query: { limit: 50 } }),
  liked: () => api('/me/tracks', { query: { limit: 50 } }),
  albums: () => api('/me/albums', { query: { limit: 50 } }),
  recent: () => api('/me/player/recently-played', { query: { limit: 50 } }),
  playlistItems: (id) => api(`/playlists/${id}/items`, { query: { limit: 100 } }),
  albumTracks: (id) => api(`/albums/${id}/tracks`, { query: { limit: 50 } }),
  search: (q) => api('/search', { query: { q, type: 'track,artist,album,playlist', limit: 10 } }),
  next: (url) => api(url),
};
