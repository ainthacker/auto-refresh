import {
  TEMPLATES, DEFAULT_SETTINGS, MIN_INTERVAL_SEC, loadState, saveProfiles, saveSettings,
  newProfile, toMatchPattern, isValidPattern, originsFor, tabsFor, sanitizeProfile, sanitizeSettings,
} from './shared.js';

const $ = (id) => document.getElementById(id);
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const expanded = new Set();
let dirty = false;

function say(el, text, kind = 'ok') {
  el.textContent = text;
  el.className = 'msg ' + kind;
  if (kind === 'ok') setTimeout(() => { if (el.textContent === text) el.textContent = ''; }, 4000);
}
const hostOf = (pattern) => (pattern || '').replace(/^[^:]+:\/\//, '').replace(/\/.*$/, '');

// ---------- general ----------
async function renderGeneral() {
  const { settings } = await loadState();
  $('paused').checked = settings.paused;
  $('notifyAfter').value = settings.notifyAfter;
  $('keywords').value = settings.keywords;
}
$('saveGeneral').onclick = async () => {
  const keywords = $('keywords').value.trim() || DEFAULT_SETTINGS.keywords;
  try { new RegExp(keywords, 'i'); } catch (e) { return say($('generalMsg'), 'Those words are not a valid regular expression: ' + e.message, 'err'); }
  const { settings } = await loadState();
  await saveSettings({ ...settings, paused: $('paused').checked, notifyAfter: Math.max(1, Number($('notifyAfter').value) || 3), keywords });
  chrome.runtime.sendMessage({ type: 'syncBadges' });
  say($('generalMsg'), 'Saved');
};

// ---------- add ----------
for (const [key, t] of Object.entries(TEMPLATES)) $('newTemplate').add(new Option(t.name, key));
$('addForm').onsubmit = async (e) => {
  e.preventDefault();
  const pattern = toMatchPattern($('newUrl').value);
  if (!isValidPattern(pattern)) return say($('addMsg'), 'Enter the console address, for example https://console.example.local', 'err');
  // Ask first, while the click still counts as a user gesture.
  const granted = await chrome.permissions.request({ origins: originsFor([pattern]) }).catch(() => false);
  const p = newProfile($('newTemplate').value);
  p.matches = [pattern];
  p.enabled = granted && p.targets.length > 0;
  p.awaitingAccess = !granted;
  p.name = hostOf(pattern);
  const { profiles } = await loadState();
  profiles.push(p);
  await saveProfiles(profiles);
  $('newUrl').value = '';
  expanded.add(p.id);
  say($('addMsg'),
    !granted ? 'Added. Allow access below to turn it on.'
      : p.enabled ? `Added. It refreshes every ${p.intervalSec} seconds.`
        : 'Added. Open the console and use Pick button to choose its refresh button.',
    granted ? 'ok' : 'err');
  await renderList(p.id);
};

// ---------- list ----------
// Several events can ask for a redraw at once (Save, storage change, access
// granted). Build the rows first and only show the newest redraw, so
// overlapping redraws can't each append their own copy of the list.
let renderGen = 0;
async function renderList(focusId) {
  const gen = ++renderGen;
  const { profiles } = await loadState();
  const { status = {} } = await chrome.storage.session.get('status');
  const rows = [];
  for (const p of profiles) rows.push(await siteRow(p, status[p.id] || {}));
  if (gen !== renderGen) return; // a newer redraw is on its way
  const list = $('list');
  list.replaceChildren(...rows);
  $('empty').hidden = profiles.length > 0;
  $('count').textContent = profiles.length ? `${profiles.length} ${profiles.length === 1 ? 'site' : 'sites'}` : '';
  dirty = false;
  if (focusId) {
    const el = list.querySelector(`[data-id="${CSS.escape(focusId)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1800);
    }
  }
}

function healthOf(p, granted, byTab) {
  if (!granted) return 'warn';
  if (!p.enabled) return 'idle';
  const results = Object.values(byTab);
  if (!results.length) return 'idle';
  if (results.some((s) => !['ok', 'fallback'].includes(s.status))) return 'bad';
  if (results.some((s) => s.status === 'fallback')) return 'warn';
  return 'ok';
}

async function siteRow(p, byTab) {
  const el = $('siteTpl').content.firstElementChild.cloneNode(true);
  el.dataset.id = p.id;
  const q = (s) => el.querySelector(s);
  const origins = originsFor(p.matches);
  const granted = origins.length > 0 && await chrome.permissions.contains({ origins });
  const openTabs = granted ? await tabsFor(p.matches) : [];
  const msg = q('.bar .msg');

  // summary row
  q('.dot').dataset.state = healthOf(p, granted, byTab);
  q('.dot').title = { ok: 'Refreshing', warn: granted ? 'Refreshing with the label search' : 'Needs access', bad: 'Failing', idle: 'Off' }[q('.dot').dataset.state];
  q('.name').textContent = p.name;
  q('.host').textContent = (p.matches || []).map(hostOf).join(', ') || 'No address yet';
  q('.every').textContent = `every ${Math.max(MIN_INTERVAL_SEC, p.intervalSec)} s`;
  const toggle = q('.toggle-edit');
  const body = q('.body');
  const setOpen = (open) => {
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Close' : 'Edit';
    open ? expanded.add(p.id) : expanded.delete(p.id);
  };
  setOpen(expanded.has(p.id) || !granted && p.awaitingAccess);
  toggle.onclick = () => setOpen(body.hidden);

  async function allowAndEnable() {
    const ok = await chrome.permissions.request({ origins }).catch(() => false);
    if (!ok) return say(msg, 'Access was not allowed, so this site stays off.', 'err');
    await persist({ ...p, enabled: true, awaitingAccess: false });
    await renderList(p.id);
  }

  const en = q('.enabled');
  en.checked = p.enabled && granted;
  en.onchange = async () => {
    if (en.checked && !granted) return allowAndEnable();
    await persist({ ...p, enabled: en.checked });
    await renderList();
  };

  // permission step
  if (!granted && origins.length) {
    q('.setup').hidden = false;
    q('.setup p').textContent = `Allow access to ${origins.map(hostOf).join(', ')} so this site refreshes on its own.`;
    q('.allow').onclick = allowAndEnable;
  }
  if (p.note) { q('.warning').hidden = false; q('.warning').textContent = p.note; }

  // form
  q('.f-name').value = p.name;
  q('.f-interval').value = p.intervalSec;
  q('.f-matches').value = (p.matches || []).join('\n');
  q('.f-click').value = p.clickMode;
  q('.f-targets').value = (p.targets || []).join('\n');
  q('.f-frames').value = (p.frames || []).join('\n');
  q('.f-fallback').checked = !!p.fallback;
  body.addEventListener('input', () => { dirty = true; });

  for (const b of [q('.pick'), q('.test')]) {
    b.disabled = !openTabs.length;
    b.title = openTabs.length ? '' : granted ? 'Open the console in a tab first' : 'Allow access first';
  }

  function readForm() {
    const matches = lines(q('.f-matches').value).map(toMatchPattern);
    const bad = matches.filter((m) => !isValidPattern(m));
    if (bad.length) throw new Error('Not a valid site address: ' + bad.join(', '));
    const targets = lines(q('.f-targets').value);
    for (const t of targets) {
      try { document.createDocumentFragment().querySelector(t); } catch { throw new Error('Not a valid CSS selector: ' + t); }
    }
    return {
      ...p,
      name: q('.f-name').value.trim() || 'Untitled site',
      matches,
      intervalSec: Math.max(MIN_INTERVAL_SEC, Number(q('.f-interval').value) || 60),
      clickMode: q('.f-click').value,
      targets,
      frames: lines(q('.f-frames').value),
      fallback: q('.f-fallback').checked,
    };
  }

  q('.save').onclick = async () => {
    let updated;
    try { updated = readForm(); } catch (e) { return say(msg, e.message, 'err'); }
    let ok = true;
    if (updated.enabled) ok = await chrome.permissions.request({ origins: originsFor(updated.matches) }).catch(() => false);
    if (!ok) updated.enabled = false;
    await persist(updated);
    await renderList(p.id);
    const m = document.querySelector(`[data-id="${CSS.escape(p.id)}"] .bar .msg`);
    if (m) say(m, ok ? 'Changes saved' : 'Saved, but access was not allowed, so this site is off.', ok ? 'ok' : 'err');
  };
  q('.pick').onclick = async () => {
    const r = await chrome.runtime.sendMessage({ type: 'startPick', tabId: openTabs[0].id, profileId: p.id, focus: true });
    if (r?.error) say(msg, r.error, 'err');
  };
  q('.test').onclick = async () => {
    let updated;
    try { updated = readForm(); } catch (e) { return say(msg, e.message, 'err'); }
    await persist(updated); // test what is on screen
    const r = await chrome.runtime.sendMessage({ type: 'runNow', profileId: p.id, tabId: openTabs[0].id });
    if (r?.error) return say(msg, r.error, 'err');
    const res = r.results?.[0];
    if (!res) return say(msg, 'No open tab matches this address.', 'err');
    const good = ['ok', 'fallback'].includes(res.status);
    say(msg, good ? `Refreshed: ${res.detail || ''}` : `Not refreshed: ${res.detail || res.status}`, good ? 'ok' : 'err');
  };
  q('.del').onclick = async () => {
    if (!confirm(`Delete “${p.name}”? It will stop refreshing.`)) return;
    const { profiles } = await loadState();
    await saveProfiles(profiles.filter((x) => x.id !== p.id));
    await renderList();
  };

  async function persist(updated) {
    const { profiles } = await loadState();
    const i = profiles.findIndex((x) => x.id === p.id);
    if (i >= 0) profiles[i] = updated; else profiles.push(updated);
    await saveProfiles(profiles);
  }
  return el;
}

// ---------- export / import ----------
$('export').onclick = async () => {
  const data = await loadState();
  const blob = new Blob([JSON.stringify({ format: 'auto-refresh/1', ...data }, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'auto-refresh-sites.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('import').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 1_000_000) throw new Error('This file is too large to be an export.');
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.profiles)) throw new Error('This file has no list of sites.');
    const { profiles } = await loadState();
    const byId = new Map(profiles.map((p) => [p.id, p]));
    if (data.profiles.length > 200) throw new Error('This file has too many sites.');
    let skipped = 0;
    for (const raw of data.profiles) {
      const p = sanitizeProfile(raw); // switched off until access is allowed
      if (p) byId.set(p.id, p); else skipped++;
    }
    await saveProfiles([...byId.values()]);
    if (data.settings) await saveSettings(sanitizeSettings(data.settings));
    if (skipped) alert(`${skipped} ${skipped === 1 ? 'site was' : 'sites were'} skipped because the address or button list was missing or invalid.`);
    await renderGeneral();
    await renderList();
    const count = data.profiles.length - skipped;
    alert(`Imported ${count} ${count === 1 ? 'site' : 'sites'}. Each one turns on after you allow access to it.`);
  } catch (err) {
    alert('Import failed: ' + err.message);
  }
  e.target.value = '';
};

// ---------- live updates and deep links ----------
chrome.storage.onChanged.addListener((changes, area) => {
  if (!dirty && ((area === 'local' && changes.profiles) || (area === 'session' && changes.status))) renderList();
});
chrome.permissions.onAdded.addListener(() => { if (!dirty) renderList(); });

function handleHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('add')) { $('newUrl').value = h.get('add'); $('newUrl').focus(); }
  const id = h.get('profile');
  if (id) expanded.add(id);
  return id;
}
window.addEventListener('hashchange', () => renderList(handleHash()));

await renderGeneral();
await renderList(handleHash());
