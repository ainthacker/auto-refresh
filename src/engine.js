// Injected into the page's top frame (isolated world) by the background worker.
// Finds the target in the page and every same-origin iframe / open shadow root,
// clicks it, and reports what happened. Also provides the element picker.
(() => {
  const VERSION = 1;
  if (window.__socAR && window.__socAR.version === VERSION) return;

  const CLICKABLE = 'button,[role="button"],a[href],a[onclick],input[type="button"],input[type="submit"],input[type="image"]';
  const EXCLUDE_LABEL = /auto|interval|every|setting|stop|pause|schedule|config/i;

  // ---------- DOM traversal ----------
  function shadowRoots(root) {
    const out = [];
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(el.shadowRoot);
    return out;
  }

  function deepQueryAll(root, sel) {
    const out = [...root.querySelectorAll(sel)];
    for (const sr of shadowRoots(root)) out.push(...deepQueryAll(sr, sel));
    return out;
  }

  function frameSelector(frameEl) {
    const tag = frameEl.tagName.toLowerCase();
    if (frameEl.id) return '#' + CSS.escape(frameEl.id);
    const name = frameEl.getAttribute('name');
    if (name) return `${tag}[name="${name.replace(/"/g, '\\"')}"]`;
    const siblings = [...frameEl.parentNode.children].filter((c) => c.tagName === frameEl.tagName);
    return `${tag}:nth-of-type(${siblings.indexOf(frameEl) + 1})`;
  }

  // Every reachable document with the iframe-selector path that leads to it.
  function allDocs() {
    const out = [];
    const seen = new Set();
    const queue = [{ doc: document, path: [] }];
    while (queue.length) {
      const item = queue.shift();
      if (!item.doc || seen.has(item.doc)) continue;
      seen.add(item.doc);
      out.push(item);
      for (const f of deepQueryAll(item.doc, 'iframe,frame')) {
        let d = null;
        try { d = f.contentDocument; } catch { /* cross-origin */ }
        if (d) queue.push({ doc: d, path: [...item.path, frameSelector(f)] });
      }
    }
    return out;
  }

  function docAtPath(path) {
    let doc = document;
    for (const sel of path) {
      let f;
      try { f = deepQueryAll(doc, sel)[0]; } catch { return null; }
      try { doc = f && f.contentDocument; } catch { doc = null; }
      if (!doc) return null;
    }
    return doc;
  }

  function isVisible(el) {
    let node = el;
    while (node) {
      if (!node.isConnected || !node.getClientRects().length) return false;
      const win = node.ownerDocument.defaultView;
      const st = win.getComputedStyle(node);
      if (st.visibility === 'hidden' || st.display === 'none') return false;
      let fe = null;
      try { fe = win.frameElement; } catch { fe = null; }
      node = fe; // the iframe holding this document must be visible too
    }
    return true;
  }

  function labelOf(el) {
    const attrs = ['aria-label', 'title', 'data-qtip', 'alt', 'value', 'data-tooltip'];
    for (const a of attrs) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v && v.trim()) return v.trim();
    }
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
    return t.length <= 40 ? t : '';
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const label = labelOf(el);
    return `<${tag}${id}>${label ? ' "' + label.slice(0, 40) + '"' : ''}`;
  }

  // ---------- finding ----------
  function findByTargets(profile) {
    const docs = allDocs();
    const hinted = (profile.frames && profile.frames.length) ? docAtPath(profile.frames) : null;
    const ordered = hinted ? [docs.find((d) => d.doc === hinted) || { doc: hinted, path: profile.frames }, ...docs.filter((d) => d.doc !== hinted)] : docs;
    const invalid = [];
    for (const sel of profile.targets || []) {
      for (const { doc, path } of ordered) {
        let found;
        try { found = deepQueryAll(doc, sel); } catch { invalid.push(sel); break; }
        const el = found.find(isVisible);
        if (el) return { el, via: sel, frames: path, invalid };
      }
    }
    return { el: null, invalid };
  }

  function fallbackSearch(keywords) {
    let re;
    try { re = new RegExp(keywords, 'i'); } catch { return { candidates: [] }; }
    const scored = new Map();
    const sel = CLICKABLE + ',img,i,span,svg,div[class],[title],[aria-label],[data-qtip]';
    for (const { doc, path } of allDocs()) {
      for (const raw of deepQueryAll(doc, sel)) {
        // Never consider page *content*: alert and log grids show attacker-controlled
        // text, which may contain the word "refresh" or links.
        if (raw.closest(DATA_AREA)) continue;
        // Visible text only counts on real controls; other elements need a
        // label attribute (tooltip, aria-label, alt).
        const label = raw.matches(CLICKABLE) ? labelOf(raw) : attrLabel(raw);
        const cls = raw.getAttribute('class') || '';
        let score = 0;
        if (label && re.test(label)) score = 3;
        else if (raw.id && re.test(raw.id)) score = 2;
        else if (re.test(cls)) score = 1;
        if (!score || (label && EXCLUDE_LABEL.test(label))) continue;
        if (!isVisible(raw)) continue;
        const el = clickableAncestor(raw);
        if (EXCLUDE_LABEL.test(labelOf(el)) || leavesSite(el)) continue;
        const prev = scored.get(el);
        if (!prev || prev.score < score) scored.set(el, { el, score, frames: path });
      }
    }
    const list = [...scored.values()];
    const best = Math.max(0, ...list.map((c) => c.score));
    return { candidates: list.filter((c) => c.score === best) };
  }

  const DATA_AREA = 'td,th,[role="gridcell"],[role="cell"],[role="row"],[role="option"],[role="listitem"],pre,code,textarea,[contenteditable="true"]';

  function attrLabel(el) {
    for (const a of ['aria-label', 'title', 'data-qtip', 'alt', 'data-tooltip']) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v && v.trim()) return v.trim();
    }
    return '';
  }

  // Links that would take the user to another site or open a new window.
  function leavesSite(el) {
    const a = el.closest && el.closest('a[href]');
    if (!a) return false;
    if (a.target && a.target !== '_self') return true;
    const href = a.getAttribute('href') || '';
    if (/^\s*(#|javascript:)/i.test(href)) return false;
    try { return new URL(href, a.ownerDocument.baseURI).origin !== a.ownerDocument.location.origin; } catch { return true; }
  }

  function clickableAncestor(el) {
    let node = el;
    for (let i = 0; i < 4 && node; i++) {
      if (node.matches && node.matches(CLICKABLE)) return node;
      node = node.parentElement;
    }
    return el;
  }

  // ---------- clicking ----------
  function fireClick(el, mode) {
    const win = el.ownerDocument.defaultView;
    if (mode === 'click' && typeof el.click === 'function') { el.click(); return; }
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, composed: true,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      button: 0, buttons: 1,
    };
    const mk = (Ctor, type, extra = {}) => {
      const opts = { ...base, ...extra };
      try { return new Ctor(type, { ...opts, view: win }); } catch { return new Ctor(type, opts); }
    };
    const P = win.PointerEvent || PointerEvent;
    const M = win.MouseEvent || MouseEvent;
    const ptr = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
    if (mode === 'pointer') {
      el.dispatchEvent(mk(P, 'pointerover', ptr));
      el.dispatchEvent(mk(M, 'mouseover'));
      el.dispatchEvent(mk(P, 'pointerdown', ptr));
    }
    el.dispatchEvent(mk(M, 'mousedown'));
    if (mode === 'pointer') el.dispatchEvent(mk(P, 'pointerup', { ...ptr, buttons: 0 }));
    el.dispatchEvent(mk(M, 'mouseup', { buttons: 0 }));
    el.dispatchEvent(mk(M, 'click', { buttons: 0 }));
  }

  function run(profile, keywords) {
    try {
      const hit = findByTargets(profile);
      const warn = hit.invalid.length ? ` (invalid selector: ${hit.invalid.join(', ')})` : '';
      if (hit.el) {
        fireClick(hit.el, profile.clickMode);
        return { status: 'ok', via: hit.via, frames: hit.frames, detail: describe(hit.el) + warn };
      }
      if (!profile.fallback) {
        return { status: 'notfound', detail: `No visible element matched ${(profile.targets || []).length} selector(s)${warn}` };
      }
      const { candidates } = fallbackSearch(keywords);
      if (candidates.length === 1) {
        const c = candidates[0];
        fireClick(c.el, profile.clickMode);
        const suggested = selectorsFor(c.el)[0] || null;
        return {
          status: 'fallback', via: 'keyword search', frames: c.frames,
          detail: `Selectors failed; clicked ${describe(c.el)} found by keyword${warn}`,
          suggested: suggested && { selector: suggested, frames: c.frames },
        };
      }
      if (candidates.length > 1) {
        return {
          status: 'ambiguous',
          detail: `Selectors failed and ${candidates.length} possible buttons were found, so nothing was clicked: ` +
            candidates.slice(0, 4).map((c) => describe(c.el)).join(', ') + warn,
        };
      }
      return { status: 'notfound', detail: `No selector matched and no refresh-like button was found${warn}` };
    } catch (e) {
      return { status: 'error', detail: e.message };
    }
  }

  // ---------- selector generation ----------
  const DYNAMIC = /\d{3,}|^ext-|^ember\d|^react-|^:r|[0-9a-f]{8}-[0-9a-f]{4}|^gen\d|^yui_/i;
  const STATE_CLASS = /(^|-)(hover|over|focus|active|pressed|selected|disabled|open|ng-|is-)/i;

  function attrSel(tag, name, value) {
    return `${tag}[${name}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  }

  // Selectors for el, most robust first. A selector is kept when the engine
  // would pick exactly this element with it (first visible match in its root).
  function selectorsFor(el) {
    const root = el.getRootNode();
    const tag = el.tagName.toLowerCase();
    const cands = [];
    for (const a of ['aria-label', 'title', 'data-qtip', 'data-testid', 'data-test', 'data-test-id', 'name', 'alt']) {
      const v = el.getAttribute(a);
      if (v && v.length < 80) cands.push(attrSel(tag, a, v));
    }
    if (el.id && !DYNAMIC.test(el.id)) cands.push('#' + CSS.escape(el.id));
    const classes = (el.getAttribute('class') || '').split(/\s+/).filter((c) => c && !DYNAMIC.test(c) && !STATE_CLASS.test(c));
    for (const c of classes) cands.push(`${tag}.${CSS.escape(c)}`);
    for (let i = 0; i < classes.length; i++) {
      for (let j = i + 1; j < classes.length; j++) cands.push(`${tag}.${CSS.escape(classes[i])}.${CSS.escape(classes[j])}`);
    }
    // anchored on the nearest ancestor with a stable id
    let anc = el.parentElement;
    while (anc && !(anc.id && !DYNAMIC.test(anc.id))) anc = anc.parentElement;
    if (anc) {
      const ancSel = '#' + CSS.escape(anc.id);
      cands.push(`${ancSel} ${tag}`);
      if (classes[0]) cands.push(`${ancSel} ${tag}.${CSS.escape(classes[0])}`);
    }
    cands.push(structuralPath(el));

    const out = [];
    for (const s of cands) {
      if (out.includes(s)) continue;
      let first;
      try { first = [...root.querySelectorAll(s)].find(isVisible); } catch { continue; }
      if (first === el) out.push(s);
      if (out.length >= 5) break;
    }
    return out;
  }

  function structuralPath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node.tagName !== 'HTML') {
      if (node.id && !DYNAMIC.test(node.id)) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const tag = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (!parent) { parts.unshift(tag); break; }
      const same = [...parent.children].filter((c) => c.tagName === node.tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
      node = parent;
    }
    return parts.join(' > ');
  }

  // ---------- picker ----------
  let picking = null;

  function pick() {
    if (picking) return { ok: true, already: true };
    const docs = allDocs();
    const boxes = [];
    const listeners = [];

    const banner = document.createElement('div');
    banner.textContent = 'Auto-Refresh: click the refresh button. Esc cancels.';
    Object.assign(banner.style, {
      position: 'fixed', top: '8px', left: '50%', transform: 'translateX(-50%)', zIndex: 2147483647,
      background: '#1c6e5c', color: '#fff', font: '600 13px system-ui, sans-serif', padding: '8px 14px',
      borderRadius: '6px', boxShadow: '0 2px 10px rgba(0,0,0,.3)', pointerEvents: 'none',
    });
    document.documentElement.appendChild(banner);

    for (const { doc } of docs) {
      const box = doc.createElement('div');
      Object.assign(box.style, {
        position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', display: 'none',
        outline: '2px solid #e8a33d', background: 'rgba(232,163,61,.18)', borderRadius: '3px',
      });
      doc.documentElement.appendChild(box);
      boxes.push(box);

      // Keep an <img> as-is (clicks on it bubble to its link, not the other way
      // round); climb out of SVG icon parts and plain text to the real button.
      const targetOf = (e) => {
        const raw = e.composedPath()[0] instanceof Element ? e.composedPath()[0] : e.target;
        if (raw.tagName === 'IMG') return raw;
        const svg = raw.closest && raw.closest('svg');
        return clickableAncestor(svg ? (svg.parentElement || svg) : raw);
      };
      const onMove = (e) => {
        const el = targetOf(e);
        const r = el.getBoundingClientRect();
        for (const b of boxes) b.style.display = 'none';
        Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      };
      const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
      const onClick = (e) => { swallow(e); finish(targetOf(e), doc); };
      const onKey = (e) => { if (e.key === 'Escape') { swallow(e); cancel(); } };
      const add = (type, fn) => { doc.addEventListener(type, fn, true); listeners.push([doc, type, fn]); };
      add('mousemove', onMove);
      for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) add(t, swallow);
      add('click', onClick);
      add('keydown', onKey);
    }

    function cleanup() {
      for (const [doc, type, fn] of listeners) doc.removeEventListener(type, fn, true);
      for (const b of boxes) b.remove();
      banner.remove();
      picking = null;
    }
    function cancel() {
      cleanup();
      chrome.runtime.sendMessage({ type: 'pickCancelled' });
    }
    function finish(el, doc) {
      const targets = selectorsFor(el);
      const frames = (docs.find((d) => d.doc === doc) || { path: [] }).path;
      cleanup();
      if (!targets.length) {
        alert('Auto-Refresh: could not build a selector for that element. Try clicking the button itself.');
        chrome.runtime.sendMessage({ type: 'pickCancelled' });
        return;
      }
      chrome.runtime.sendMessage({ type: 'picked', data: { targets, frames, label: labelOf(el) } });
    }

    picking = { cancel };
    return { ok: true };
  }

  window.__socAR = { version: VERSION, run, pick, selectorsFor, fallbackSearch, allDocs };
})();
