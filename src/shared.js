// Shared config, templates and storage helpers (ES module: background, popup, options).

export const MIN_INTERVAL_SEC = 30; // chrome.alarms cannot fire more often than every 30 s

export const DEFAULT_SETTINGS = {
  paused: false,
  notifyAfter: 3, // consecutive failures before a desktop notification
  keywords: 'refresh|reload', // add words in other languages in Settings
};

// Built-in templates: click-style presets only. They carry no selectors, so
// nothing here reveals which products they are used with; you pick the button.
export const TEMPLATES = {
  custom: {
    name: 'Any site',
    intervalSec: 60, frames: [], targets: [], clickMode: 'mouse', fallback: true, note: '',
  },
  simple: {
    name: 'Standard button (simple click)',
    intervalSec: 60, frames: [], targets: [], clickMode: 'click', fallback: true, note: '',
  },
  pointer: {
    name: 'Modern web app (pointer events)',
    intervalSec: 60, frames: [], targets: [], clickMode: 'pointer', fallback: true, note: '',
  },
  keepalive: {
    name: 'Session keep-alive',
    intervalSec: 60, frames: [], targets: [], clickMode: 'pointer',
    fallback: false, // the label search would click a refresh button instead
    note: 'Keeps the session from timing out. Check that this is allowed by your session-timeout policy.',
  },
};

export function newProfile(templateKey = 'custom', origin = '') {
  const t = TEMPLATES[templateKey] || TEMPLATES.custom;
  return {
    id: crypto.randomUUID(),
    template: templateKey,
    ...structuredClone(t),
    matches: origin ? [toMatchPattern(origin)] : [],
    enabled: false,
  };
}

// "https://console.example" or "console.example:8443" -> "https://console.example/*" (or :8443/*)
export function toMatchPattern(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^[a-z*]+:\/\//i.test(s)) s = 'https://' + s;
  const m = s.match(/^([a-z*]+):\/\/([^/]+)(\/.*)?$/i);
  if (!m) return '';
  let path = m[3] || '/*';
  if (path === '/') path = '/*';
  return `${m[1].toLowerCase()}://${m[2].toLowerCase()}${path}`;
}

export function isValidPattern(p) {
  return /^(https?|\*):\/\/(\*|(\*\.)?[^/*:]+)(:\d+)?\/.*$/.test(p);
}

// Host permissions are granted per origin; the path part is ignored.
export function originsFor(matches) {
  return [...new Set((matches || []).map((p) => p.replace(/^([^:]+:\/\/[^/]+).*$/, '$1/*')))];
}

// Validate a profile from an import file; returns a safe copy (switched off) or null.
const CLICK_MODES = ['click', 'mouse', 'pointer'];
const strList = (v, maxItems, maxLen) => (Array.isArray(v) ? v : [])
  .filter((x) => typeof x === 'string' && x.trim() && x.length <= maxLen).slice(0, maxItems).map((x) => x.trim());
export function sanitizeProfile(p) {
  if (!p || typeof p !== 'object') return null;
  const matches = strList(p.matches, 10, 300).map(toMatchPattern).filter((m) => isValidPattern(m) && /^https?:/.test(m));
  const targets = strList(p.targets, 10, 300);
  if (!matches.length || (!targets.length && !p.fallback)) return null;
  return {
    id: typeof p.id === 'string' && /^[\w-]{1,64}$/.test(p.id) ? p.id : crypto.randomUUID(),
    template: TEMPLATES[p.template] ? p.template : 'custom',
    name: (typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Imported site').slice(0, 80),
    intervalSec: Math.min(86400, Math.max(MIN_INTERVAL_SEC, Math.round(Number(p.intervalSec)) || 60)),
    frames: strList(p.frames, 10, 200),
    targets,
    clickMode: CLICK_MODES.includes(p.clickMode) ? p.clickMode : 'click',
    fallback: p.fallback === true,
    note: typeof p.note === 'string' ? p.note.slice(0, 300) : '',
    matches,
    enabled: false,
    awaitingAccess: true,
  };
}

export function sanitizeSettings(s) {
  const out = { ...DEFAULT_SETTINGS };
  if (!s || typeof s !== 'object') return out;
  out.paused = s.paused === true;
  const n = Math.round(Number(s.notifyAfter));
  if (n >= 1 && n <= 50) out.notifyAfter = n;
  if (typeof s.keywords === 'string' && s.keywords.length <= 200) {
    try { new RegExp(s.keywords, 'i'); out.keywords = s.keywords; } catch { /* keep default */ }
  }
  return out;
}

export async function loadState() {
  const { profiles = [], settings = {} } = await chrome.storage.local.get(['profiles', 'settings']);
  return { profiles, settings: { ...DEFAULT_SETTINGS, ...settings } };
}

// Wake the background so it rebuilds its timers (needed in Firefox, harmless in Chrome).
function pokeBackground() {
  try { chrome.runtime.sendMessage({ type: 'sync' }).catch(() => {}); } catch { /* called from the background itself */ }
}

export async function saveProfiles(profiles) {
  await chrome.storage.local.set({ profiles });
  pokeBackground();
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
  pokeBackground();
}

export async function updateProfile(id, patch) {
  const { profiles } = await loadState();
  const i = profiles.findIndex((p) => p.id === id);
  if (i < 0) return null;
  profiles[i] = { ...profiles[i], ...patch };
  await saveProfiles(profiles);
  return profiles[i];
}

// Does a URL match a Chrome match pattern? (enough for http/https patterns)
export function urlMatches(url, pattern) {
  const m = pattern.match(/^(\*|https?):\/\/([^/]+)(\/.*)$/);
  if (!m || !url) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  const scheme = u.protocol.slice(0, -1);
  if (m[1] === '*' ? !/^https?$/.test(scheme) : m[1] !== scheme) return false;
  let host = m[2];
  let port = '';
  const pm = host.match(/^(.*):(\d+)$/);
  if (pm) { host = pm[1]; port = pm[2]; }
  if (port && u.port !== port) return false;
  if (host !== '*') {
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      if (u.hostname !== base && !u.hostname.endsWith('.' + base)) return false;
    } else if (u.hostname !== host) return false;
  }
  const re = new RegExp('^' + m[3].split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(u.pathname + u.search);
}

// Open tabs matching a profile. Filters by hand: Firefox's tabs.query({ url })
// returns nothing without the broad "tabs" permission, which we do not ask for.
export async function tabsFor(matches) {
  const all = await chrome.tabs.query({});
  return all.filter((t) => t.url && (matches || []).some((m) => urlMatches(t.url, m)));
}

export function profilesForUrl(profiles, url) {
  return profiles.filter((p) => (p.matches || []).some((m) => urlMatches(url, m)));
}

export function fmtAgo(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return new Date(ts).toLocaleTimeString();
}
