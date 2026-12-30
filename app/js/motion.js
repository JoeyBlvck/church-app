// Small arrival effects for a freshly opened screen (see `arriving` in main.js): the big numbers in the
// stat boxes count up from zero. The bars, rings and progress meters filling in are pure CSS
// (.view-arrive in style.css). Everything here is skipped when the PC is set to reduce motion.

const NUMBER = /-?\d[\d,]*(\.\d+)?/; // the first number in the box: "31", "GHS 17,320.00", "-GHS 50.00"
const DURATION = 750;

export function countUpIn(container) {
  if (!container || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  container.querySelectorAll('.card.stat > b, .card.stat .stat-body > b').forEach(countUp);
}

function countUp(el) {
  const finalText = el.textContent;
  const m = finalText.match(NUMBER);
  if (!m) return;
  const target = Number(m[0].replace(/,/g, ''));
  if (!Number.isFinite(target) || target === 0) return;
  const decimals = m[1] ? m[1].length - 1 : 0;
  const commas = m[0].includes(',');
  const fmt = (v) => {
    const fixed = Math.abs(v).toFixed(decimals);
    const [int, frac] = fixed.split('.');
    const grouped = commas ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : int;
    return (v < 0 ? '-' : '') + grouped + (frac ? `.${frac}` : '');
  };
  const before = finalText.slice(0, m.index), after = finalText.slice(m.index + m[0].length);
  const start = performance.now();
  const step = (now) => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - start) / DURATION);
    const eased = 1 - (1 - t) ** 3;
    if (t < 1) { el.textContent = before + fmt(target * eased) + after; requestAnimationFrame(step); }
    else el.textContent = finalText;
  };
  el.textContent = before + fmt(0) + after;
  requestAnimationFrame(step);
}
