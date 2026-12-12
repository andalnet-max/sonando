// Configuración de la pantalla musical.
// CLIENT_ID: el "Client ID" de tu app en https://developer.spotify.com/dashboard
// (no es secreto: con PKCE no hace falta Client Secret).
export const CLIENT_ID = '';

// Cada cuánto se pregunta a Spotify qué suena (ms). Entre medias, el progreso se calcula localmente.
export const POLL_MS = 3000;

// Adelanto por defecto de la letra respecto a lo que informa Spotify (ms). Ajustable en la pantalla.
export const LYRICS_OFFSET_MS = 400;

export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-top-read',
];
