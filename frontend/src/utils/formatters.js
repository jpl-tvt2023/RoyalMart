const IST = 'Asia/Kolkata';

function parseAsUtc(dateStr) {
  if (!dateStr) return null;
  const s = String(dateStr);
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

export function formatDate(dateStr) {
  const d = parseAsUtc(dateStr);
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: IST });
}

export function formatDateTime(dateStr) {
  const d = parseAsUtc(dateStr);
  if (!d) return '—';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: IST });
}

// Full timestamp to the second, 12-hour, IST: "19 Dec 2026, 10:42:07 AM".
export function formatTimestamp(dateStr) {
  const d = parseAsUtc(dateStr);
  if (!d) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: IST,
  }).replace(/\b(am|pm)\b/i, (m) => m.toUpperCase());
}

// At most 3 decimal places, for a figure worked out in the browser: 300 - 299.67
// comes to 0.3299999999999841 in floating point. Returns a number, not text, so
// trailing zeros drop and an Excel cell stays numeric. A blank stays blank.
export function round3(v) {
  if (v === null || v === undefined || v === '') return v;
  return Math.round(Number(v) * 1000) / 1000;
}

export function formatQty(qty) {
  if (qty === null || qty === undefined) return '0';
  return parseInt(qty).toLocaleString('en-IN');
}
