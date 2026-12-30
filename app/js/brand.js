// The church's colour theme (Settings -> Church -> Colour theme). Each church picks one of these; the
// choice lives in the church's own settings record, so every computer and login of that church shows the
// same colours. The colours themselves are in style.css (:root[data-brand="..."]); this file only names
// them and switches between them. A copy is kept on this device so the sign-in screen opens in the right
// colours before anything has loaded (see the inline snippet in index.html).
export const BRANDS = [
  // swatch: [dark shade, main colour, button colour] -- what the picker shows for each set
  { id: 'teal', name: 'Teal & gold', swatch: ['#0d2b27', '#0C756F', '#FDCF6F'] },
  { id: 'purple', name: 'Purple & amber', swatch: ['#1e0b3d', '#6D28D9', '#F6C453'] },
  { id: 'blue', name: 'Blue & coral', swatch: ['#0b1f4d', '#1D4ED8', '#FF8A5B'] },
  { id: 'navy', name: 'Navy & gold', swatch: ['#0a1530', '#1E3A8A', '#E8B949'] },
  { id: 'wine', name: 'Wine & champagne', swatch: ['#3b0714', '#9F1239', '#F3D29B'] },
  { id: 'brown', name: 'Brown & sand', swatch: ['#2b1a0e', '#8B5E34', '#EBC98E'] },
  { id: 'graphite', name: 'Graphite & lime', swatch: ['#0a0a0b', '#18181B', '#C6F432'] },
  { id: 'sunset', name: 'Sunset & violet', swatch: ['#431407', '#EA580C', '#7C6CF2'] },
  { id: 'forest', name: 'Forest & mint', swatch: ['#052e16', '#15803D', '#86EFAC'] },
  { id: 'white', name: 'Clean white', swatch: ['#ffffff', '#111827', '#2563EB'] },
];
export const DEFAULT_BRAND = 'teal';
const KEY = 'brand';

export function applyBrand(id) {
  const brand = BRANDS.some((b) => b.id === id) ? id : DEFAULT_BRAND;
  if (document.documentElement.dataset.brand !== brand) document.documentElement.dataset.brand = brand;
  try { localStorage.setItem(KEY, brand); } catch { /* private mode: fine, just no early paint */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = BRANDS.find((b) => b.id === brand).swatch[0];
  return brand;
}
