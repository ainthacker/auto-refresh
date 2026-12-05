# Auto-Refresh

A browser extension for Firefox, Chrome and Edge that keeps web consoles up to date by clicking their own refresh button on a timer.

It's for dashboards and consoles that only show new data when you click their refresh button. It replaces the snippets people paste into the browser console after every restart, and works on any site that has a refresh button.

- Set up once per console. It starts by itself every time the browser opens.
- Keeps refreshing in background tabs. It uses the browser's extension timer, which browsers don't slow down the way they slow page timers.
- Copes with pages that change. It tries several ways to find the button, then searches by label, and you can re-pick the button with two clicks.
- Only touches the sites you allow, one by one. It makes no network requests and collects no data.

---

## Install

There are two ways to get it:

- **Download the ready-made file (easiest).** Get `auto-refresh-<version>.xpi` from the [latest release](../../releases/latest). It works in every browser; for Chrome, Brave and Edge you unzip it first.
- **Use the source code.** Clone or download this repository (green **Code** button → **Download ZIP**) to run it as-is or build the file yourself. Do this if you want to read or change the code before installing.

### Chrome, Brave, Edge

These browsers load an extension from a **folder**, not a file, so **Load unpacked** won't accept the `.xpi`. Get a folder first:

1. On the [latest release](../../releases/latest), download **Source code (zip)** and double-click it to unzip. You get a folder such as `auto-refresh-1.3.0` that contains `manifest.json`. Move it somewhere permanent, for example `Documents`.

   If you already have the `.xpi`, unzip that instead. Finder won't open `.xpi`, so rename it to `.zip` first, or run `unzip auto-refresh-<version>.xpi -d auto-refresh`. A cloned repository folder also works.
2. Open `chrome://extensions` (`brave://extensions`, `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select that folder (the one with `manifest.json` directly inside it).
4. Pin **Auto-Refresh** from the puzzle-piece menu.

Keep the folder where it is: the browser loads the extension from it every time it starts. To update, replace the folder's contents with the new version and press the reload ↻ icon on the extension's card.

### Firefox

**Quick try** (removed when Firefox closes): open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → choose `manifest.json` in the repository folder.

**Permanent install.** The add-on isn't signed by Mozilla, so you need **Firefox Developer Edition**, **Nightly** or **ESR**. Regular Firefox only installs signed add-ons (see [Signing for regular Firefox](#signing-for-regular-firefox)).

1. Open `about:config`, accept the warning, search for `xpinstall.signatures.required` and set it to **false**.
2. Use the release `.xpi`, or build one from the source (below).
3. Open `about:addons`, click the ⚙️ gear → **Install Add-on From File…** and choose the `.xpi`.
4. Pin **Auto-Refresh** from the puzzle-piece menu.

Installing a newer `.xpi` the same way updates it and keeps your sites.

### Build the `.xpi` from source

Run this inside the repository folder. It creates `auto-refresh.xpi` in that same folder, next to `manifest.json`.

macOS / Linux:

```bash
zip -r -FS auto-refresh.xpi manifest.json src icons
```

Windows 10 / 11 (Command Prompt or PowerShell, uses the built-in `tar`):

```
tar --format=zip -cf auto-refresh.xpi manifest.json src icons
```

On macOS / Linux, `./build.sh` does the same and puts the version in the name (`auto-refresh-<version>.xpi`).

The `.xpi` sitting in the folder doesn't affect **Load unpacked** in Chrome, Brave or Edge, which only reads `manifest.json`, `src` and `icons`. Git ignores `.xpi` files, so the build is never committed by accident.

---

## Set up a console

You need to do this once for each console.

### Option A: pick the button (any site)

1. Open the console and log in.
2. Click the **Auto-Refresh** icon, then **Pick the refresh button**.
3. Click the console's refresh button. The click is captured, not passed to the page. Press **Esc** to cancel.
4. A settings tab opens on the new site. Click **Allow access and turn on** and approve the browser's prompt.

It now refreshes every 60 seconds. You can change the interval in **Edit**.

### Option B: use a template

1. Click the icon → **Settings**.
2. Under **Sites**, choose a template, type the console's address (for example `https://console.example.local`) and click **Add site**.
3. Approve the browser's prompt.
4. Open the console in a tab, then in the site's **Edit** panel click **Pick button** and click the console's refresh button. The site turns on.

Templates only preset the click style. None of them contains a selector for a particular product, so you always pick the button yourself.

| Template | Click style | Use for |
|---|---|---|
| Any site | Mouse down, up and click | Not sure; this works for most apps |
| Standard button | Simple click | Plain HTML buttons and links |
| Modern web app | Full pointer sequence | Apps that only react to pointer events |
| Session keep-alive | Full pointer sequence, label search off | Clicking a session timer so the session doesn't expire. Make sure your security policy allows this. |

### Why "Allow access" is needed

The extension starts with no access to any website. To click on a page by itself it needs your permission for that one site, given through the browser's own prompt.

Until you allow it, **Refresh now** still works: clicking the toolbar icon gives temporary access to the current tab only. The timer doesn't work until access is allowed. If a site isn't refreshing, check for **Waiting for your permission** in the popup.

You can review or remove access at any time:
- **Firefox:** `about:addons` → Auto-Refresh → **Permissions**.
- **Chrome:** the extension's **Details** → **Site access**.

---

## Everyday use

### The popup

Click the toolbar icon while you're on a console:

- **Countdown ring:** time until the next refresh. Its color shows health:

  | Color | Meaning |
  |---|---|
  | Green | Last refresh worked |
  | Amber | The saved button wasn't found, so the label search was used |
  | Red | Refreshing is failing |
  | Grey | Off |

- **Status line:** what happened last, for example *Refreshed 18s ago* or *Refresh button not found, 3 times in a row*.
- **Switch:** turns this site on or off.
- **Refresh now:** refreshes immediately.
- **Re-pick button:** click the refresh button again after the console has changed.
- **Keep the button it found:** appears after the label search rescued a refresh, and saves that button so later refreshes find it directly.
- **Details:** interval, click style, access, next and last timer run, and the last result. This is the first place to look when something doesn't work.
- **Pause all:** stops every site, for example while you're investigating and don't want the view to change.

### The toolbar badge

On each console tab:

| Badge | Meaning |
|---|---|
| `ON` (green) | Working |
| `FB` (amber) | Working through the label search; consider re-picking the button |
| `!3` (red) | 3 failures in a row |
| `II` (grey) | Everything paused |

After 3 failures in a row (configurable) you also get one desktop notification. It clears when refreshing recovers.

### Settings page

- **Sites:** one row per console showing health, name, address, interval and an on/off switch. **Edit** opens:
  - **Name** and **Refresh every** (30 seconds minimum).
  - **Site addresses:** which pages the site covers, one per line. `https://host` covers every page on that host.
  - **Click style:**
    - *Simple click* for most apps.
    - *Mouse down, up and click* for older apps that ignore a bare click.
    - *Full pointer sequence* for modern apps that listen to pointer events.
  - **Ways to find the button:** CSS selectors tried top to bottom; the first one that finds a visible element wins. **Pick button** fills these in for you.
  - **Frames to look in first:** optional iframe path. Every same-site frame is searched anyway.
  - **Label search:** if no selector finds the button, look for one labelled "refresh".
  - **Save changes**, **Pick button**, **Test now**, **Delete site**.
- **General:**
  - **Pause every site**.
  - **Notify me after N failures**.
  - **Words that mean "refresh":** the label search's word list (default `refresh|reload`), a regular expression you can extend with other languages.
- **Export / Import:** see below.

### Export and import

**Export** saves every site and setting to a file, `auto-refresh-sites.json`. **Import** loads such a file into another browser or another person's computer.

Use them to:
- back up your setup before reinstalling,
- move to a new machine,
- give your team the same setup: one person picks the buttons, everyone else imports the file.

The file contains addresses, selectors and settings only, with no passwords or page content. Imported sites start switched off. Each one turns on after you allow access to it, because access is granted per browser and can't travel in a file. The import checks every entry and skips any that are malformed.

---

## How it works

```
 browser timer (alarms)          ┌──────────── console tab ─────────────┐
 one per site, every N s         │                                      │
        │                        │  engine.js (injected each run)       │
        ▼                        │   1. search this page, its same-site │
 background.js ── injects ──────▶│      iframes and shadow DOM          │
   finds matching open tabs      │   2. try each saved selector         │
   records result, badge,        │   3. else label search (strict)      │
   notification                  │   4. click with the chosen style     │
        ▲                        │                                      │
        └────── result ──────────┴──────────────────────────────────────┘
```

1. **Timer.** Each site gets an `alarms` timer. Page `setInterval` timers are slowed to about once a minute in hidden tabs; extension alarms are not, and they survive the extension going idle. Browsers allow alarms every 30 seconds at most, hence the minimum.
2. **Finding tabs.** On each tick the background finds the open tabs whose address matches the site and that it has access to. Discarded (sleeping) tabs are skipped.
3. **Finding the button.** The page script searches the page plus every iframe and open shadow root on the same site, so moved frames don't break it. It goes through the saved selectors in order and takes the first **visible** match. Hidden duplicates of the button are ignored.
4. **Label search**, only when every selector fails. It looks for exactly one visible control whose label, tooltip (`title`, `aria-label`, `data-qtip`, `alt`), id or class matches the word list. It deliberately skips:
   - anything inside table cells, grid rows, list items, code blocks or editable areas, because consoles show log data there and log data can be written by an attacker;
   - links that would leave the site or open a new window;
   - controls labelled *auto, interval, settings, stop, pause, schedule* or *config*, such as an "Auto refresh" checkbox;
   - everything, if **more than one** button matches. It reports the candidates instead of guessing.
5. **Clicking.** The chosen click style is sent to the element as real mouse/pointer events.
6. **Picker.** Highlights elements under the mouse and captures the click without passing it to the page. It records several selectors for the element, most robust first (`aria-label`/`title`/`data-qtip`, then stable ids and classes, then a structural path), plus the iframe path to it.

---

## Security and privacy

- **Permissions:**
  - `storage` keeps your sites and settings.
  - `alarms` runs the timer.
  - `scripting` and `activeTab` run the finder and picker in tabs.
  - `notifications` shows failure alerts.
  - Host access is **optional** and granted per site by you; the extension requests no site access at install.
- **No network and no data collection.** The extension makes no web requests, loads no remote code, has no analytics, and declares no data collection in its manifest. Data stays in the browser's extension storage.
- **Page isolation.** Its page script runs in the browser's isolated extension context, so web pages can't read or call it. The background accepts commands only from the extension's own pages. It accepts a "button picked" result only from a tab where you started the picker.
- **Strict label search.** The fallback never clicks log content, links leaving the site, or ambiguous matches (see above).
- **Validated imports.** Import files are size-limited and checked field by field. Imported sites stay off until you grant access.
- **Synthetic clicks.** Clicks are generated events (`isTrusted = false`), the same as the console snippets this replaces.
- **Session keep-alive.** That template defeats an idle-session timeout, which is a security control. Use it only where your policy allows.

---

## Limits

- 30 seconds is the shortest interval.
- iframes from a **different** site can't be searched.
- Tabs the browser has put to sleep are skipped. In Firefox or Chrome memory-saver settings, add your consoles to the "keep active" list.
- In Chrome/Edge, developer-mode extensions can show a startup reminder. For a team, have IT deploy the extension through enterprise policy instead.

## Troubleshooting

Open the popup on the console and expand **Details**.

| What you see | What to do |
|---|---|
| *Waiting for your permission* / Access: Not allowed yet | Click **Allow access** and approve the prompt |
| Next timer run: Not scheduled | Turn the site's switch on, and check **Pause all** is off |
| Last timer run: 0 tabs (no open tab matches the site address) | The address in **Edit → Site addresses** doesn't match the tab; copy it from the address bar |
| *Refresh button not found* | The console changed; use **Re-pick button** |
| *More than one possible button* | Re-pick the button so it has an exact selector |
| Clicks are reported but the page doesn't refresh | Try a different **Click style** |

## Signing for regular Firefox

To install in regular Firefox, sign the add-on as **unlisted** on [addons.mozilla.org](https://addons.mozilla.org/developers/). Signing gives you a file you can share privately; it isn't published in the store. With Mozilla's `web-ext` tool:

```bash
npx web-ext sign --channel=unlisted --api-key=<JWT issuer> --api-secret=<JWT secret>
```

The add-on ID is `auto-refresh@local`.

---

## Development

```
manifest.json        Chrome + Firefox (MV3) manifest
src/background.js    timers, finding tabs, results, badge, notifications, message handling
src/engine.js        injected into pages: finder, label search, clicking, picker
src/shared.js        templates, defaults, storage, address matching, import validation
src/popup.*          toolbar popup
src/options.*        settings page
src/ui.css           shared styles
test/e2e.mjs         end-to-end test (Chrome for Testing + Playwright)
test/mock/           mock consoles used by the test
build.sh             packs auto-refresh-<version>.xpi into this folder
```

Build:

```bash
./build.sh
```

Test. This needs Playwright (`npm i -g playwright`) and Chrome for Testing (`npx @puppeteer/browsers install chrome@stable`); `CHROME_PATH` and `PLAYWRIGHT_PATH` override where they're looked up.

```bash
node test/e2e.mjs
```

The test loads the extension with `localhost` access pre-granted and runs it against mock consoles: nested iframes, hidden duplicate buttons, mouse-sequence and pointer-only handlers, markup moved into a shadow root, two ambiguous buttons, a log-injection page, the picker, and a real 30-second timer.
