// End-to-end test: loads the real extension into Chrome for Testing and runs it
// against the mock consoles in test/mock.
// Usage: node test/e2e.mjs   (needs Playwright and Chrome for Testing; see README)
import { createRequire } from 'node:module';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const require = createRequire(import.meta.url);
// Uses a local or global Playwright; PLAYWRIGHT_PATH points at another install.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8765;
const BASE = `http://localhost:${PORT}`;

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const dir = join(homedir(), '.cache/puppeteer/chrome');
  for (const v of readdirSync(dir).sort().reverse()) {
    const p = join(dir, v, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (existsSync(p)) return p;
  }
  throw new Error('Chrome for Testing not found; set CHROME_PATH');
}

// Test copy of the extension: localhost access pre-granted, because
// chrome.permissions.request needs a real user click.
const extDir = mkdtempSync(join(tmpdir(), 'socar-ext-'));
for (const f of ['manifest.json', 'src', 'icons']) cpSync(join(ROOT, f), join(extDir, f), { recursive: true });
const manifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['http://localhost/*'];
writeFileSync(join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const server = http.createServer((req, res) => {
  const file = join(ROOT, 'test/mock', (req.url.split('?')[0].replace(/^\/+/, '') || 'index.html'));
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(readFileSync(file));
}).listen(PORT);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'socar-prof-')), {
  executablePath: findChrome(),
  headless: true,
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
});

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
};

try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  const ext = await ctx.newPage();
  await ext.goto(`chrome-extension://${extId}/src/options.html`);
  const send = (msg) => ext.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const setProfiles = (profiles) => ext.evaluate((p) => chrome.storage.local.set({ profiles: p }), profiles);
  const getStorage = () => ext.evaluate(() => chrome.storage.local.get(null));

  const prof = (id, path, extra = {}) => ({
    id, template: 'custom', name: id, intervalSec: 60, frames: [], targets: [], clickMode: 'click',
    fallback: true, note: '', matches: [`${BASE}/${path}*`], enabled: false, ...extra,
  });
  const FRAMES = { targets: ['#refreshLink img', '#refreshLink'], frames: ['#outerFrame', '#innerFrame'] };
  const HIDDEN = { targets: ['button.btn-reload'], clickMode: 'mouse' };
  const ARIA = { targets: ['button[aria-label="Reload table"]'] };

  const pages = {};
  for (const name of ['frames', 'hidden-dup', 'aria', 'pointer', 'changed', 'ambiguous', 'loginjection']) {
    pages[name] = await ctx.newPage();
    await pages[name].goto(`${BASE}/${name}.html`);
  }
  await pages.frames.waitForTimeout(500); // nested iframes
  const clicks = (n) => pages[n].evaluate(() => ({ n: +document.body.dataset.clicks, last: document.body.dataset.last }));
  const tabIdOf = async (n) => ext.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0]?.id, `${BASE}/${n}.html`);

  await setProfiles([
    prof('fr', 'frames.html', FRAMES),
    prof('hd', 'hidden-dup.html', HIDDEN),
    prof('ar', 'aria.html', ARIA),
    prof('pt', 'pointer.html', { targets: ['span.session-timer'], clickMode: 'pointer', fallback: false }),
    prof('chg', 'changed.html', ARIA),
    prof('amb', 'ambiguous.html', ARIA),
    prof('inj', 'loginjection.html', ARIA),
    prof('hd-broken', 'hidden-dup.html', { ...HIDDEN, targets: ['button.old-class-gone'] }),
  ]);

  const run = async (id) => (await send({ type: 'runNow', profileId: id })).results?.[0] || {};

  let r = await run('fr');
  check('Finds the button two iframes deep', r.status === 'ok' && (await clicks('frames')).n === 1, JSON.stringify(r));

  r = await run('hd');
  let c = await clicks('hidden-dup');
  check('Skips hidden duplicate, mouse down/up sequence lands', r.status === 'ok' && c.n === 1 && c.last === 'hiddendup', JSON.stringify(c));

  r = await run('ar');
  check('aria-label selector', r.status === 'ok' && (await clicks('aria')).n === 1);

  r = await run('pt');
  c = await clicks('pointer');
  check('Pointer events reach a pointer-only element; refresh button untouched', r.status === 'ok' && c.n === 1 && c.last === 'pointer', JSON.stringify(c));

  r = await run('chg');
  c = await clicks('changed');
  check('Changed markup: keyword fallback finds button in shadow DOM', r.status === 'fallback' && c.n === 1 && c.last === 'changed', JSON.stringify(r));
  check('Changed markup: suggests a new selector', !!r.suggested?.selector, r.suggested?.selector);

  r = await run('amb');
  check('Two refresh buttons: clicks nothing, reports ambiguous', r.status === 'ambiguous' && (await clicks('ambiguous')).n === 0, r.detail);

  r = await run('inj');
  check('Security: "Refresh" text in log rows and links to other sites are never clicked', r.status === 'notfound' && (await clicks('loginjection')).n === 0, r.detail);

  r = await run('hd-broken');
  c = await clicks('hidden-dup');
  check('Broken selector: falls back to the data-qtip="Refresh" button, not the "Auto refresh" checkbox', r.status === 'fallback' && c.last === 'hiddendup', JSON.stringify(c));

  // Adopting the suggestion makes the next run a normal hit.
  const chg = await run('chg');
  await send({ type: 'adopt', profileId: 'chg', selector: chg.suggested.selector, frames: chg.suggested.frames });
  r = await run('chg');
  check('Adopted selector: next run is a direct hit', r.status === 'ok', `${r.via}`);

  // Status + badge bookkeeping
  const { status } = await ext.evaluate(() => chrome.storage.session.get('status'));
  const ambTab = await tabIdOf('ambiguous');
  check('Failure counter recorded', status.amb?.[ambTab]?.fails === 1, JSON.stringify(status.amb));
  const badge = await ext.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), ambTab);
  check('Badge shows failure count', badge === '!1', badge);

  // Picker: start, click the aria-label button, a profile is saved
  const before = (await getStorage()).profiles.length;
  await send({ type: 'startPick', tabId: await tabIdOf('aria'), profileId: null });
  await pages.aria.waitForTimeout(200);
  const preClicks = (await clicks('aria')).n;
  await pages.aria.click('button[aria-label="Reload table"]');
  await pages.aria.waitForTimeout(800);
  const after = (await getStorage()).profiles;
  const picked = after[after.length - 1];
  check('Picker: click is swallowed (page did not refresh)', (await clicks('aria')).n === preClicks);
  check('Picker: new profile saved with selectors', after.length === before + 1 && picked.targets.length > 0, picked.targets.join(' | '));
  check('Picker: first selector is the aria-label one', picked.targets[0] === 'button[aria-label="Reload table"]');

  // Picker inside nested iframes records the frame path
  await setProfiles([...after, prof('fr2', 'frames.html', { name: 'Frames pick' })]);
  await send({ type: 'startPick', tabId: await tabIdOf('frames'), profileId: 'fr2' });
  await pages.frames.waitForTimeout(200);
  await pages.frames.frameLocator('#outerFrame').frameLocator('#innerFrame').locator('#refreshLink img').click();
  await pages.frames.waitForTimeout(800);
  const fr2 = (await getStorage()).profiles.find((p) => p.id === 'fr2');
  check('Picker in iframes: frame path recorded', JSON.stringify(fr2.frames) === '["#outerFrame","#innerFrame"]', JSON.stringify(fr2));
  const q0 = (await clicks('frames')).n;
  r = await run('fr2');
  check('Picked profile inside iframes actually clicks', r.status === 'ok' && (await clicks('frames')).n === q0 + 1, `${r.via}`);

  // Real timer: enable the hidden-duplicate site at the 30 s minimum and wait for the alarm
  const st = await getStorage();
  const n0 = (await clicks('hidden-dup')).n;
  await setProfiles(st.profiles.map((p) => (p.id === 'hd' ? { ...p, enabled: true, intervalSec: 30 } : p)));
  await pages['hidden-dup'].waitForTimeout(33000);
  const n1 = (await clicks('hidden-dup')).n;
  check('Alarm: background timer clicked on its own after 30 s', n1 === n0 + 1, `${n0} -> ${n1}`);
} finally {
  await ctx.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
