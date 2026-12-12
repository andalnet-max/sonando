// Extrae colores de la carátula y una versión muy reducida para el fondo difuminado.

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
const hsl = (h, s, l) => `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

const FALLBACK = { accent: hsl(150, 0.6, 0.6), c1: hsl(150, 0.6, 0.35), c2: hsl(280, 0.5, 0.3), c3: hsl(210, 0.6, 0.3), base: hsl(220, 0.3, 0.08), blur: '' };

export async function paletteFrom(src) {
  if (!src) return FALLBACK;
  let img;
  try { img = await loadImage(src); } catch { return FALLBACK; }
  const N = 48;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, N, N);
  const data = ctx.getImageData(0, 0, N, N).data;

  // Agrupar por tono (24 sectores) ponderando saturación
  const bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0, l: 0 }));
  let grayW = 0, grayL = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.15 || l < 0.08 || l > 0.94) { grayW++; grayL += l; continue; }
    const w = s * (1 - Math.abs(l - 0.5));
    const b = bins[Math.floor(h / 15) % 24];
    b.w += w; b.h += h * w; b.s += s * w; b.l += l * w;
  }
  const ranked = bins.filter((b) => b.w > 0).map((b) => ({ w: b.w, h: b.h / b.w, s: b.s / b.w, l: b.l / b.w })).sort((a, b) => b.w - a.w);

  // Elegir hasta 3 tonos distintos (>40° entre sí)
  const picks = [];
  for (const c of ranked) {
    if (picks.every((p) => Math.min(Math.abs(p.h - c.h), 360 - Math.abs(p.h - c.h)) > 40)) picks.push(c);
    if (picks.length === 3) break;
  }

  // Blur: miniatura de 12px, el navegador la escala suavemente
  const tiny = document.createElement('canvas');
  tiny.width = tiny.height = 12;
  tiny.getContext('2d').drawImage(img, 0, 0, 12, 12);
  const blur = tiny.toDataURL('image/png');

  if (!picks.length) {
    // Carátula en blanco y negro: tonos neutros
    const l = grayW ? grayL / grayW : 0.5;
    return { accent: hsl(0, 0, 0.85), c1: hsl(0, 0, clamp(l, 0.25, 0.4)), c2: hsl(0, 0, 0.2), c3: hsl(0, 0, 0.3), base: hsl(0, 0, 0.07), blur };
  }
  while (picks.length < 3) picks.push({ ...picks[0], h: (picks[0].h + 35 * picks.length) % 360 });
  const [a, b, c] = picks;
  const sat = (x) => clamp(x.s * 1.3, 0.55, 0.95);
  return {
    // accent: color de marcas (barras, línea activa); luminosidad acotada para contrastar con el fondo oscuro
    accent: hsl(a.h, sat(a), 0.68),
    c1: hsl(a.h, sat(a), 0.5),
    c2: hsl(b.h, sat(b), 0.44),
    c3: hsl(c.h, sat(c), 0.4),
    base: hsl(a.h, clamp(a.s, 0.3, 0.6), 0.1),
    blur,
  };
}
