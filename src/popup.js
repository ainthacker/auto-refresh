import { loadState, saveSettings, updateProfile, profilesForUrl, originsFor, fmtAgo, MIN_INTERVAL_SEC } from './shared.js';

const $ = (id) => document.getElementById(id);
const CIRC = 2 * Math.PI * 19;
const CLICK_STYLE = { click: 'Simple click', mouse: 'Mouse down/up/click', pointer: 'Full pointer sequence' };

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const url = tab?.url || '';
const web = /^https?:/.test(url);
const optionsUrl = (hash = '') => chrome.runtime.getURL('src/options.html') + hash;
const openOptions = (hash) => { chrome.tabs.create({ url: optionsUrl(hash) }); window.close(); };

$('host').textContent = web ? new URL(url).host : '';
$('host').hidden = !web;
$('paused').onchange = async (e) => {
  const { settings } = await loadState();
  await saveSettings({ ...settings, paused: e.target.checked });
  chrome.runtime.sendMessage({ type: 'syncBadges' });
  render();
};

// Live rings: one per card, updated every second from the alarm schedule.
let rings = [];
setInterval(() => rings.forEach((r) => r()), 1000);

function mmss(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// What the person needs to know first, in one sentence, with a health colour.
function healthLine(p, granted, s, paused) {
  if (!granted) return ['Waiting for your permission', 'warn'];
  if (paused) return ['Paused: Pause all is on', ''];
  if (!p.enabled) return ['Stopped', ''];
  if (!s) return ['First refresh is coming up', ''];
  const ago = fmtAgo(s.at);
  switch (s.status) {
    case 'ok': return [`Refreshed ${ago}`, 'ok'];
    case 'fallback': return [`Refreshed ${ago} using the label search`, 'warn'];
    case 'ambiguous': return [`Not refreshed: more than one possible button`, 'bad'];
    case 'notfound': return [`Refresh button not found${s.fails > 1 ? `, ${s.fails} times in a row` : ''}`, 'bad'];
    default: return [`Couldn't refresh${s.fails > 1 ? `, ${s.fails} times in a row` : ''}`, 'bad'];
  }
}

async function allow(p) {
  // Must be the first call in the click handler: browsers require a user gesture.
  const ok = await chrome.permissions.request({ origins: originsFor(p.matches) }).catch(() => false);
  if (ok) await updateProfile(p.id, { enabled: true, awaitingAccess: false });
  render();
}

let renderGen = 0;
async function render() {
  const gen = ++renderGen;
  const { profiles, settings } = await loadState();
  const { status = {}, timer = {} } = await chrome.storage.session.get(['status', 'timer']);
  $('paused').checked = settings.paused;
  const main = document.createElement('div');
  main.style.display = 'contents';
  const show = () => { if (gen === renderGen) { $('main').replaceChildren(main); rings = newRings; } };
  const newRings = [];

  if (!web) {
    main.innerHTML = '<p class="blocked">Open a website to set up refreshing for it. Browser pages like this one can\'t be automated.</p>';
    return show();
  }
  const mine = profilesForUrl(profiles, url);
  if (!mine.length) {
    const box = document.createElement('div');
    box.className = 'empty';
    box.innerHTML = `<p>This site isn't set up yet. Click its refresh button once and Auto-Refresh will keep clicking it for you.</p>
      <div class="row"><button class="primary pick">Pick the refresh button</button><button class="tpl">Use a template</button></div>`;
    box.querySelector('.pick').onclick = async () => {
      const r = await chrome.runtime.sendMessage({ type: 'startPick', tabId: tab.id, profileId: null });
      if (r?.error) { box.querySelector('p').textContent = r.error; return; }
      window.close();
    };
    box.querySelector('.tpl').onclick = () => openOptions(`#add=${encodeURIComponent(new URL(url).origin)}`);
    main.appendChild(box);
    return show();
  }

  for (const p of mine) {
    const granted = await chrome.permissions.contains({ origins: originsFor(p.matches) });
    const s = status[p.id]?.[tab.id];
    const alarm = await chrome.alarms.get('p:' + p.id);
    const card = $('siteTpl').content.firstElementChild.cloneNode(true);
    const q = (sel) => card.querySelector(sel);

    q('h2').textContent = p.name;
    const [line, tone] = healthLine(p, granted, s, settings.paused);
    q('.line').textContent = line;
    q('.line').className = 'line ' + (tone ? 'health-' + tone : 'muted');

    // countdown ring
    const ring = q('.ring');
    const fg = q('.ring .fg');
    const periodMs = Math.max(MIN_INTERVAL_SEC, p.intervalSec) * 1000;
    const draw = () => {
      if (!alarm || !granted) {
        ring.dataset.state = 'idle';
        q('.ring .t').textContent = granted ? 'off' : '—';
        fg.style.strokeDashoffset = String(CIRC);
        return;
      }
      const left = alarm.scheduledTime - Date.now();
      ring.dataset.state = !s || tone === 'ok' ? 'ok' : tone || 'ok';
      q('.ring .t').textContent = left > 0 ? mmss(left) : 'now';
      fg.style.strokeDashoffset = String(CIRC * (1 - Math.min(1, Math.max(0, left / periodMs))));
    };
    draw();
    newRings.push(draw);

    // on/off
    const en = q('.en');
    en.checked = p.enabled && granted;
    en.onchange = async () => {
      if (en.checked && !granted) return allow(p);
      await updateProfile(p.id, { enabled: en.checked });
      render();
    };

    // permission step
    if (!granted) {
      q('.access').hidden = false;
      q('.access p').textContent = `Allow access to ${new URL(url).host} so it can refresh on its own. Until then it only refreshes when you press Refresh now.`;
      q('.allow').onclick = () => allow(p);
    }
    if (p.note) { q('.warning').hidden = false; q('.warning').textContent = p.note; }

    // Stop / Start this site only (same as the switch, but spelled out).
    const tg = q('.toggle');
    const running = p.enabled && granted;
    tg.textContent = running ? 'Stop' : 'Start';
    tg.title = running ? 'Stop refreshing this site. Its settings are kept.' : 'Start refreshing this site';
    tg.classList.toggle('stop', running);
    tg.onclick = () => {
      if (!running && !granted) return allow(p); // first call in the click: needs the user gesture
      return updateProfile(p.id, { enabled: !running }).then(render);
    };

    q('.run').onclick = async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Refreshing…';
      await chrome.runtime.sendMessage({ type: 'runNow', profileId: p.id, tabId: tab.id });
      render();
    };
    q('.pick').onclick = async () => {
      await chrome.runtime.sendMessage({ type: 'startPick', tabId: tab.id, profileId: p.id });
      window.close();
    };
    q('.edit').onclick = () => openOptions(`#profile=${p.id}`);
    if (s?.status === 'fallback' && s.suggested?.selector) {
      const b = q('.adopt');
      b.hidden = false;
      b.title = s.suggested.selector;
      b.onclick = async () => {
        await chrome.runtime.sendMessage({ type: 'adopt', profileId: p.id, selector: s.suggested.selector, frames: s.suggested.frames });
        b.textContent = 'Kept';
        b.disabled = true;
      };
    }

    // details for troubleshooting
    const t = timer[p.id];
    const rows = [
      ['Every', `${Math.max(MIN_INTERVAL_SEC, p.intervalSec)} seconds`],
      ['Click style', CLICK_STYLE[p.clickMode] || p.clickMode],
      ['Access', granted ? 'Allowed' : 'Not allowed yet'],
      ['Next timer run', alarm ? new Date(alarm.scheduledTime).toLocaleTimeString() : 'Not scheduled'],
      ['Last timer run', t ? `${new Date(t.at).toLocaleTimeString()}${t.tabs !== undefined ? `, ${t.tabs} tab${t.tabs === 1 ? '' : 's'}` : ''}${t.note ? ` (${t.note})` : ''}` : 'None yet'],
      ['Last result', s ? s.detail || s.status : 'None yet'],
    ];
    const dl = q('dl');
    for (const [k, v] of rows) {
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      dl.append(dt, dd);
    }
    main.appendChild(card);
  }
  show();
}

render();
