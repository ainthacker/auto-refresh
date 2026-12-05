// Service worker: one chrome.alarms timer per profile. Alarms are not throttled
// in background tabs the way page setInterval timers are.
import {
  MIN_INTERVAL_SEC, loadState, saveProfiles, updateProfile, newProfile,
  originsFor, toMatchPattern, tabsFor,
} from './shared.js';

const ALARM_PREFIX = 'p:';

// ---------- alarms ----------
async function syncAlarms() {
  const { profiles, settings } = await loadState();
  const existing = await chrome.alarms.getAll();
  const wanted = new Map();
  for (const p of profiles) {
    if (!settings.paused && p.enabled && p.matches?.length) {
      wanted.set(ALARM_PREFIX + p.id, Math.max(MIN_INTERVAL_SEC, Number(p.intervalSec) || 60) / 60);
    }
  }
  for (const a of existing) {
    if (!a.name.startsWith(ALARM_PREFIX)) continue;
    const period = wanted.get(a.name);
    if (period === undefined || Math.abs(a.periodInMinutes - period) > 1e-6) await chrome.alarms.clear(a.name);
    else wanted.delete(a.name); // unchanged: keep its schedule
  }
  for (const [name, period] of wanted) {
    await chrome.alarms.create(name, { delayInMinutes: period, periodInMinutes: period });
  }
  await refreshAllBadges();
}

// Firefox runs the background as an event page that sleeps when idle, and a
// storage change does not wake it. So the timers are checked every time the
// background starts, and settings pages send a 'sync' message after saving.
syncAlarms();
chrome.runtime.onInstalled.addListener(syncAlarms);
chrome.runtime.onStartup.addListener(syncAlarms);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.profiles || changes.settings)) syncAlarms();
});
// When access is granted (from Settings, the popup, or Firefox's add-on page),
// turn on the profiles that were only waiting for it.
chrome.permissions.onAdded.addListener(async () => {
  const { profiles } = await loadState();
  let changed = false;
  for (const p of profiles) {
    if (!p.awaitingAccess) continue;
    if (await chrome.permissions.contains({ origins: originsFor(p.matches) })) {
      p.awaitingAccess = false;
      p.enabled = true;
      changed = true;
    }
  }
  if (changed) await saveProfiles(profiles);
  await syncAlarms();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  const id = alarm.name.slice(ALARM_PREFIX.length);
  const { profiles, settings } = await loadState();
  const profile = profiles.find((p) => p.id === id);
  if (!profile) return;
  if (!profile.enabled || settings.paused) return noteTimer(id, { note: settings.paused ? 'paused' : 'profile is off' });
  const granted = await chrome.permissions.contains({ origins: originsFor(profile.matches) });
  const results = await runProfile(profile, settings);
  await noteTimer(id, {
    tabs: results.length,
    note: !granted ? 'no access to this site: press Grant access in Settings'
      : results.length ? '' : 'no open tab matches the site address',
  });
});

// What the last timer tick did, shown in the popup.
async function noteTimer(id, info) {
  const { timer = {} } = await chrome.storage.session.get('timer');
  timer[id] = { at: Date.now(), ...info };
  await chrome.storage.session.set({ timer });
}

// ---------- running ----------
async function runProfile(profile, settings, onlyTabId = null) {
  const origins = originsFor(profile.matches);
  if (!origins.length) return [];
  const granted = await chrome.permissions.contains({ origins });
  let tabs = granted ? await tabsFor(profile.matches) : [];
  if (onlyTabId !== null) {
    tabs = tabs.filter((t) => t.id === onlyTabId);
    if (!granted || !tabs.length) {
      // activeTab still lets a "Run now" from the popup work before access is granted
      try { tabs = [await chrome.tabs.get(onlyTabId)]; } catch { tabs = []; }
    }
  }
  const results = [];
  for (const tab of tabs) {
    if (tab.discarded) continue;
    const r = await runOnTab(profile, settings, tab.id);
    results.push({ tabId: tab.id, ...r });
    await recordStatus(profile, settings, tab.id, r);
  }
  return results;
}

async function runOnTab(profile, settings, tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/engine.js'] });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (p, kw) => window.__socAR.run(p, kw),
      args: [profile, settings.keywords],
    });
    return res?.result || { status: 'error', detail: 'No result from page' };
  } catch (e) {
    return { status: 'error', detail: e.message };
  }
}

// ---------- status, badge, notifications ----------
let statusQueue = Promise.resolve();
function withStatus(fn) {
  statusQueue = statusQueue.then(async () => {
    const { status = {} } = await chrome.storage.session.get('status');
    const out = await fn(status);
    await chrome.storage.session.set({ status });
    return out;
  }).catch((e) => console.warn('status update failed', e));
  return statusQueue;
}

const OK = new Set(['ok', 'fallback']);

async function recordStatus(profile, settings, tabId, r) {
  await withStatus(async (status) => {
    const byTab = (status[profile.id] ||= {});
    const prev = byTab[tabId] || { fails: 0 };
    const fails = OK.has(r.status) ? 0 : prev.fails + 1;
    byTab[tabId] = { at: Date.now(), ...r, fails, notified: OK.has(r.status) ? false : prev.notified };
    const notifId = `fail:${profile.id}:${tabId}`;
    if (fails >= settings.notifyAfter && !prev.notified) {
      byTab[tabId].notified = true;
      chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title: `Auto-refresh failing: ${profile.name}`,
        message: `${fails} attempts in a row failed. ${r.detail || r.status}`,
        priority: 2,
      });
    } else if (OK.has(r.status) && prev.notified) {
      chrome.notifications.clear(notifId);
    }
  });
  await setTabBadge(tabId);
}

async function setTabBadge(tabId) {
  const { settings } = await loadState();
  const { status = {} } = await chrome.storage.session.get('status');
  let worst = null;
  for (const byTab of Object.values(status)) {
    const s = byTab[tabId];
    if (!s) continue;
    const rank = OK.has(s.status) ? (s.status === 'ok' ? 0 : 1) : 2;
    if (!worst || rank > worst.rank) worst = { rank, s };
  }
  let text = '', color = '#1c6e5c';
  if (settings.paused) { text = 'II'; color = '#777'; }
  else if (worst?.rank === 0) { text = 'ON'; color = '#1c6e5c'; }
  else if (worst?.rank === 1) { text = 'FB'; color = '#c77700'; }
  else if (worst?.rank === 2) { text = '!' + worst.s.fails; color = '#c0392b'; }
  try {
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
  } catch { /* tab closed */ }
}

async function refreshAllBadges() {
  const { settings } = await loadState();
  await chrome.action.setBadgeText({ text: settings.paused ? 'II' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#777' });
  const { status = {} } = await chrome.storage.session.get('status');
  const tabIds = new Set(Object.values(status).flatMap((t) => Object.keys(t).map(Number)));
  for (const id of tabIds) await setTabBadge(id);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  withStatus((status) => { for (const byTab of Object.values(status)) delete byTab[tabId]; });
});

// ---------- messages from popup / options / picker ----------
// Commands only the extension's own pages (popup, settings) may send.
const FROM_EXTENSION = new Set(['runNow', 'startPick', 'adopt', 'sync', 'syncBadges']);
// Replies the picker, running inside a web page, may send.
const FROM_PICKER = new Set(['picked', 'pickCancelled']);
const EXT_ORIGIN = chrome.runtime.getURL('');

function allowed(msg, sender) {
  if (sender.id !== chrome.runtime.id) return false;
  const fromExtensionPage = typeof sender.url === 'string' && sender.url.startsWith(EXT_ORIGIN);
  if (FROM_EXTENSION.has(msg.type)) return fromExtensionPage;
  if (FROM_PICKER.has(msg.type)) return !fromExtensionPage && !!sender.tab;
  return false;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !(FROM_EXTENSION.has(msg.type) || FROM_PICKER.has(msg.type))) return false; // not ours
  if (!allowed(msg, sender)) { sendResponse({ error: 'Not allowed' }); return false; }
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: e.message }));
  return true;
});

async function handle(msg, sender) {
  switch (msg.type) {
    case 'runNow': {
      const { profiles, settings } = await loadState();
      const p = profiles.find((x) => x.id === msg.profileId);
      if (!p) throw new Error('Profile not found');
      return { results: await runProfile(p, settings, msg.tabId ?? null) };
    }
    case 'startPick': {
      await chrome.storage.session.set({ [`pick:${msg.tabId}`]: { profileId: msg.profileId || null } });
      await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, files: ['src/engine.js'] });
      await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, func: () => window.__socAR.pick() });
      if (msg.focus) {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return { ok: true };
    }
    case 'picked': return onPicked(msg.data, sender.tab);
    case 'pickCancelled':
      await chrome.storage.session.remove(`pick:${sender.tab?.id}`);
      return { ok: true };
    case 'adopt': {
      const { profiles } = await loadState();
      const p = profiles.find((x) => x.id === msg.profileId);
      if (!p) throw new Error('Profile not found');
      const targets = [msg.selector, ...p.targets.filter((t) => t !== msg.selector)];
      await updateProfile(p.id, { targets, frames: msg.frames?.length ? msg.frames : p.frames });
      return { ok: true };
    }
    case 'sync':
      await syncAlarms();
      return { ok: true };
    case 'syncBadges':
      await refreshAllBadges();
      return { ok: true };
    default:
      throw new Error('Unknown message ' + msg.type);
  }
}

const isStr = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

async function onPicked(data, tab) {
  if (!tab) throw new Error('Pick came from no tab');
  const key = `pick:${tab.id}`;
  const { [key]: pending } = await chrome.storage.session.get(key);
  // Only accept a result for a pick the user started from the extension.
  if (!pending) throw new Error('No pick in progress for this tab');
  await chrome.storage.session.remove(key);
  if (!data || !Array.isArray(data.targets) || !data.targets.length || data.targets.length > 8 || !data.targets.every((t) => isStr(t, 300))
    || !Array.isArray(data.frames) || data.frames.length > 10 || !data.frames.every((f) => isStr(f, 200))) {
    throw new Error('Picked data is malformed');
  }
  data = { targets: data.targets, frames: data.frames, label: typeof data.label === 'string' ? data.label.slice(0, 60) : '' };
  const { profiles } = await loadState();
  let profile = pending?.profileId && profiles.find((p) => p.id === pending.profileId);
  // A site that already has a profile gets its button updated, not a second profile.
  if (!profile) profile = profiles.find((p) => (p.matches || []).includes(toMatchPattern(new URL(tab.url).origin)));
  if (profile) {
    profile.targets = [...data.targets, ...profile.targets.filter((t) => !data.targets.includes(t))].slice(0, 8);
    profile.frames = data.frames;
  } else {
    profile = newProfile('custom', new URL(tab.url).origin);
    profile.name = data.label ? `${new URL(tab.url).hostname} – ${data.label}`.slice(0, 60) : new URL(tab.url).hostname;
    profile.targets = data.targets;
    profile.frames = data.frames;
    profile.matches = [toMatchPattern(new URL(tab.url).origin)];
    profiles.push(profile);
  }
  // Ask for access right away: Settings opens on a one-click "Allow access" step.
  const granted = await chrome.permissions.contains({ origins: originsFor(profile.matches) });
  if (granted) { profile.enabled = true; profile.awaitingAccess = false; }
  else profile.awaitingAccess = true;
  await saveProfiles(profiles);
  chrome.notifications.create(`picked:${profile.id}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: 'Button saved',
    message: granted ? `${profile.name} refreshes every ${profile.intervalSec} s.` : `Allow access in the tab that just opened so ${profile.name} can refresh on its own.`,
  });
  // Show the profile so the user can check it and turn it on.
  await chrome.tabs.create({ url: chrome.runtime.getURL(`src/options.html#profile=${profile.id}${granted ? '' : '&setup=1'}`), index: tab.index + 1 });
  return { ok: true, profileId: profile.id };
}
