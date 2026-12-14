// Shared helpers for every page.

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const params = new URLSearchParams(location.search);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const PER_CKB = 100000000n;
// shannons (string|bigint) -> "1.2345" CKB, trimmed to `dp` decimals
export function ckb(shannons, dp = 4) {
  if (shannons === null || shannons === undefined) return '—';
  const s = BigInt(shannons);
  const whole = s / PER_CKB;
  let frac = (s % PER_CKB).toString().padStart(8, '0').slice(0, dp);
  frac = frac.replace(/0+$/, '');
  return whole.toString() + (frac ? '.' + frac : '');
}

export function duration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

export const initials = (name) =>
  String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

export const shortHash = (h) => (h && h.length > 14 ? h.slice(0, 8) + '…' + h.slice(-4) : h || '—');

export const END_REASONS = {
  student_hung_up: 'Student ended the call',
  tutor_hung_up: 'Tutor ended the call',
  disconnected: 'Connection lost',
  no_show: 'Tutor did not join — nothing charged',
  student_left: 'Student left before the tutor joined',
  server_restart: 'Server restarted',
};

// Fills the topbar mode badge so every page is honest about simulated payments.
export async function loadConfig() {
  const cfg = await api('GET', '/api/config');
  const badge = $('#mode-badge');
  if (badge) {
    badge.textContent = cfg.mode === 'live' ? 'Fiber testnet · live payments' : 'Demo mode · simulated payments';
    badge.classList.toggle('live', cfg.mode === 'live');
  }
  return cfg;
}

export async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => (btn.textContent = old), 1400);
    }
  } catch { /* clipboard blocked: user can still select the field */ }
}
