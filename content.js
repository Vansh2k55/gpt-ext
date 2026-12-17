/*
 * ChatGPT Prompt Navigator: content script.
 * Fully local: reads the page's DOM only. No network requests, storage or analytics.
 * All ChatGPT-specific selectors live in selectors.js (window.CPN_SELECTORS).
 */
(() => {
  'use strict';

  if (window.__cpnLoaded) return;
  window.__cpnLoaded = true;

  const LOG = '[Prompt Navigator]';
  const SEL = window.CPN_SELECTORS;
  if (!SEL) {
    console.warn(LOG, 'selectors.js did not load.');
    return;
  }
  console.info(LOG, 'loaded on', location.pathname);

  const CFG = {
    refreshThrottleMs: 250,   // how often DOM changes are re-scanned, at most
    urlPollMs: 500,           // detects conversation switches in the single-page app
    scrollOffsetPx: 80,       // space left above a message after a jump (sticky header)
    activeLineRatio: 0.33,    // a prompt is "current" once its top passes this fraction of the view
    previewMaxChars: 240,
    jumpLockMs: 900           // keeps the clicked marker highlighted while smooth-scrolling
  };

  // ---------- State ----------
  let entries = [];            // [{ key, el, text, marker }] in document order
  let signature = '';
  let activeKey = null;
  let lastUrl = location.href;
  let scrollContainer = null;
  let refreshTimer = null;
  let activeFrame = 0;
  let lockActiveUntil = 0;
  let jumpToken = 0;
  let lastJump = null;         // what happened on the last marker click (shown in the popup)
  let pointerInNav = false;
  let hoveredMarker = null;

  const PLACEHOLDERS = new Set(['[Image]', '[Attachment]', '[Preview not loaded yet]']);
  const textCache = new Map(); // key -> last real text seen (survives ChatGPT unloading off-screen turns)
  const generatedKeys = new WeakMap();
  let generatedCounter = 0;

  // ---------- UI ----------
  const root = document.createElement('div');
  root.className = 'cpn-root';

  const nav = document.createElement('div');
  nav.setAttribute('role', 'navigation');
  nav.className = 'cpn-nav';
  nav.setAttribute('aria-label', 'Your prompts in this conversation');
  nav.hidden = true;

  const tooltip = document.createElement('div');
  tooltip.className = 'cpn-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  const tipIndex = document.createElement('span');
  tipIndex.className = 'cpn-tooltip-index';
  const tipText = document.createElement('span');
  tipText.className = 'cpn-tooltip-text';
  tooltip.append(tipIndex, tipText);

  root.append(nav, tooltip);

  function ensureMounted() {
    if (!root.isConnected && document.body) document.body.appendChild(root);
  }

  // ---------- Theme ----------
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function isDark() {
    const cls = document.documentElement.classList;
    if (cls.contains('dark')) return true;
    if (cls.contains('light')) return false;
    const scheme = getComputedStyle(document.documentElement).colorScheme || '';
    if (scheme.includes('dark') && !scheme.includes('light')) return true;
    if (scheme.includes('light') && !scheme.includes('dark')) return false;
    return darkQuery.matches;
  }

  function applyTheme() {
    root.dataset.theme = isDark() ? 'dark' : 'light';
  }

  // ---------- Finding messages ----------
  const USER_SELECTORS = (Array.isArray(SEL.userMessage) ? SEL.userMessage : [SEL.userMessage])
    .filter((s) => {
      try { document.querySelector(s); return true; }
      catch (err) { console.warn(LOG, 'Invalid selector skipped:', s); return false; }
    });
  let matchedSelector = USER_SELECTORS[0];

  const ID_ATTRS = [].concat(SEL.messageIdAttr || []);
  const forceElementKey = new WeakSet(); // elements whose page id turned out not to be unique

  function keyFor(el) {
    if (!forceElementKey.has(el)) {
      for (const name of ID_ATTRS) {
        const attr = `[${CSS.escape(name)}]`;
        let holder = el.hasAttribute(name) ? el : el.querySelector(attr);
        if (!holder) {
          // An id on a parent only counts if that parent wraps this one message alone.
          const up = el.parentElement && el.parentElement.closest(attr);
          if (up && up.querySelectorAll(matchedSelector).length === 1) holder = up;
        }
        const id = holder && holder.getAttribute(name);
        if (id) return `id:${name}=${id}`;
      }
      const ownId = SEL.ownIdAttr && el.getAttribute(SEL.ownIdAttr);
      if (ownId) return 'own:' + ownId;
    }
    // No usable id: identify by element instance, so identical text still gets separate markers.
    let key = generatedKeys.get(el);
    if (!key) {
      key = 'el:' + (++generatedCounter);
      generatedKeys.set(el, key);
    }
    return key;
  }

  function queryUser(scope, selector) {
    return Array.from(scope.querySelectorAll(selector)).filter((el) =>
      !root.contains(el) &&
      // ignore nested matches so each message counts once
      !(el.parentElement && el.parentElement.closest(selector))
    );
  }

  function findUserMessages() {
    const main = SEL.conversationRoot && document.querySelector(SEL.conversationRoot);
    const scopes = main ? [main, document] : [document];
    for (const scope of scopes) {
      for (const selector of USER_SELECTORS) {
        const found = queryUser(scope, selector);
        if (found.length) {
          matchedSelector = selector;
          // Some matches are only a label (e.g. a hidden "You said:" heading);
          // use the enclosing turn block that holds just this one message.
          const out = [];
          const seenEls = new Set();
          for (const el of found) {
            const box = messageBox(el);
            if (!seenEls.has(box)) { seenEls.add(box); out.push(box); }
          }
          return out;
        }
      }
    }
    return [];
  }

  function messageBox(el) {
    if (!SEL.turnContainer) return el;
    const box = el.closest(SEL.turnContainer);
    if (box && box !== el && box.querySelectorAll(matchedSelector).length === 1) return box;
    return el;
  }

  function isUserMessage(el) {
    return USER_SELECTORS.some((s) => el.matches(s)) ||
      (!!SEL.turnContainer && el.matches(SEL.turnContainer) && el.querySelectorAll(matchedSelector).length === 1);
  }

  function extractText(el) {
    let parts = [];
    for (const s of [].concat(SEL.userText || [])) {
      parts = el.querySelectorAll(s);
      if (parts.length) break;
    }
    let text = parts.length
      ? Array.from(parts, visibleText).join(' ')
      : visibleText(el);
    text = (text || '').replace(/\s+/g, ' ').trim();
    if (SEL.textPrefixPattern) text = text.replace(SEL.textPrefixPattern, '').trim();
    if (SEL.labelOnlyPattern && SEL.labelOnlyPattern.test(text)) text = '';
    if (text) return text;
    if (el.querySelector(SEL.image)) return '[Image]';
    if (el.querySelector(SEL.attachment)) return '[Attachment]';
    return '[Preview not loaded yet]';
  }

  // Text of the message minus hidden labels ("You said:"), buttons and icons.
  function visibleText(el) {
    const copy = el.cloneNode(true);
    if (SEL.nonTextParts) copy.querySelectorAll(SEL.nonTextParts).forEach((n) => n.remove());
    return copy.textContent;
  }

  // ---------- Scroll container ----------
  function isScrollable(el) {
    const oy = getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1;
  }

  function resolveScrollContainer() {
    const first = entries[0] && entries[0].el;
    if (!first) return null;
    if (scrollContainer && scrollContainer.isConnected && scrollContainer.contains(first)) {
      return scrollContainer;
    }
    for (let node = first.parentElement; node && node !== document.body; node = node.parentElement) {
      if (isScrollable(node) && node.clientHeight >= window.innerHeight * 0.4) return node;
    }
    return document.scrollingElement || document.documentElement;
  }

  function isDocumentScroller(sc) {
    return sc === document.scrollingElement || sc === document.documentElement || sc === document.body;
  }

  function containerRect() {
    const sc = scrollContainer;
    if (!sc || isDocumentScroller(sc)) {
      return { top: 0, bottom: window.innerHeight, height: window.innerHeight, right: document.documentElement.clientWidth };
    }
    const r = sc.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height, right: r.right };
  }

  const resizeObserver = new ResizeObserver(() => position());
  let observedContainer = null;

  function setScrollContainer(sc) {
    scrollContainer = sc;
    if (sc === observedContainer) return;
    if (observedContainer) resizeObserver.unobserve(observedContainer);
    observedContainer = sc && !isDocumentScroller(sc) ? sc : null;
    if (observedContainer) resizeObserver.observe(observedContainer);
  }

  // ---------- Refresh ----------
  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh();
    }, CFG.refreshThrottleMs);
  }

  function refresh() {
    ensureMounted();
    checkUrl();

    const next = [];
    const seen = new Set();
    for (const el of findUserMessages()) {
      let key = keyFor(el);
      if (seen.has(key)) {
        // Two different messages share an "id": that attribute isn't unique here,
        // so fall back to identifying this message by its element.
        forceElementKey.add(el);
        key = keyFor(el);
      }
      seen.add(key);
      let text = extractText(el);
      if (PLACEHOLDERS.has(text) && textCache.has(key)) text = textCache.get(key); // content unloaded off-screen
      else if (!PLACEHOLDERS.has(text)) textCache.set(key, text);
      next.push({ key, el, text, marker: null });
    }

    const sig = next.map((e) => e.key + '\u0001' + e.text).join('\u0002');
    if (sig !== signature) {
      signature = sig;
      render(next);
    } else {
      // Same prompts; keep the newest element references in case React re-mounted them.
      next.forEach((e, i) => { entries[i].el = e.el; });
    }

    setScrollContainer(resolveScrollContainer());
    position();
    updateActive();
    logStatus();
  }

  // Tag and attribute names only (no text, no attribute values) for diagnostics.
  function describe(el, depth) {
    const attrs = [...el.attributes].map((a) => a.name).filter((n) => n !== 'class' && n !== 'style').join(' ');
    let line = '  '.repeat(depth) + '<' + el.tagName.toLowerCase() + (attrs ? ' ' + attrs : '') + '> text=' + (el.textContent || '').trim().length;
    if (depth < 4) for (const c of [...el.children].slice(0, 6)) line += '\n' + describe(c, depth + 1);
    return line;
  }

  // Status report for the toolbar popup (diagnostics only; no message text is included).
  function diagnostics() {
    const count = (q) => { try { return document.querySelectorAll(q).length; } catch { return -1; } };
    const navRect = nav.getBoundingClientRect();
    const attrs = new Map();
    document.querySelectorAll('body *').forEach((el) => {
      if (root.contains(el)) return;
      for (const a of el.attributes) {
        if (!a.name.startsWith('data-') || !/user|message|turn|role|author/i.test(a.name + ' ' + a.value)) continue;
        const k = a.value && a.value.length <= 24 && !/^[0-9a-f-]{20,}$/i.test(a.value) ? `${a.name}="${a.value}"` : a.name;
        attrs.set(k, (attrs.get(k) || 0) + 1);
      }
    });
    return {
      version: (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) ? chrome.runtime.getManifest().version : '?',
      path: location.pathname,
      prompts: entries.length,
      matchedSelector: entries.length ? matchedSelector : null,
      selectorCounts: Object.fromEntries(USER_SELECTORS.map((s) => [s, count(s)])),
      navShown: !nav.hidden,
      navBox: `x=${Math.round(navRect.left)} y=${Math.round(navRect.top)} w=${Math.round(navRect.width)} h=${Math.round(navRect.height)}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      theme: root.dataset.theme,
      promptsWithoutText: entries
        .map((e, i) => ({ e, i }))
        .filter(({ e }) => PLACEHOLDERS.has(e.text))
        .map(({ e, i }) => ({ prompt: i + 1, connected: e.el.isConnected, structure: describe(e.el, 0) })),
      scroller: scrollerInfo(scrollContainer),
      lastClick: lastJump || 'no marker clicked yet on this page',
      pageAttributes: [...attrs].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v}× ${k}`)
    };
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === 'cpn-status') {
      refresh();
      reply(diagnostics());
    }
  });

  let lastLogged = '';
  function logStatus() {
    const status = entries.length
      ? `found ${entries.length} prompt(s) via ${matchedSelector}`
      : 'found 0 prompts';
    if (status === lastLogged) return;
    lastLogged = status;
    if (entries.length) {
      console.info(LOG, status, '| scroll container:', scrollContainer);
    } else {
      const count = (q) => document.querySelectorAll(q).length;
      console.info(LOG, status, '| page has:', {
        'data-message-author-role=user': count('[data-message-author-role="user"]'),
        'data-message-author-role (any)': count('[data-message-author-role]'),
        'data-turn=user': count('[data-turn="user"]'),
        'data-message-id': count('[data-message-id]'),
        'conversation-turn articles': count('[data-testid^="conversation-turn-"]'),
        'main element': count('main')
      });
    }
  }

  function render(next) {
    const keptScroll = nav.scrollTop;
    const frag = document.createDocumentFragment();
    next.forEach((entry, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cpn-marker';
      btn.dataset.key = entry.key;
      btn.dataset.index = String(i);
      btn.setAttribute('aria-label', `Prompt ${i + 1}: ${truncate(entry.text, 80)}`);
      const line = document.createElement('span');
      line.className = 'cpn-line';
      btn.appendChild(line);
      entry.marker = btn;
      frag.appendChild(btn);
    });

    entries = next;
    nav.replaceChildren(frag);
    nav.hidden = entries.length === 0;
    nav.scrollTop = keptScroll;

    if (activeKey && !entries.some((e) => e.key === activeKey)) activeKey = null;
    if (activeKey) markActive(activeKey, false);

    if (hoveredMarker && !hoveredMarker.isConnected) hideTooltip();
  }

  // ---------- Layout ----------
  function position() {
    if (nav.hidden) return;
    const r = containerRect();
    const sc = scrollContainer;
    const scrollbar = sc && !isDocumentScroller(sc) ? Math.max(0, sc.offsetWidth - sc.clientWidth) : 0;
    const right = Math.max(4, window.innerWidth - r.right + scrollbar + 4);
    const maxHeight = Math.max(80, Math.min(r.height - 120, window.innerHeight * 0.7));
    nav.style.right = right + 'px';
    nav.style.top = (r.top + r.height / 2) + 'px';
    nav.style.maxHeight = maxHeight + 'px';
    if (hoveredMarker) positionTooltip(hoveredMarker);
  }

  // ---------- Active (currently reading) prompt ----------
  function scheduleActiveUpdate() {
    if (activeFrame) return;
    activeFrame = requestAnimationFrame(() => {
      activeFrame = 0;
      updateActive();
    });
  }

  function updateActive() {
    if (Date.now() < lockActiveUntil) return;
    if (!entries.length) { markActive(null, false); return; }

    const r = containerRect();
    const threshold = r.top + r.height * CFG.activeLineRatio;
    const sc = scrollContainer;
    const atBottom = sc && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;

    let idx = -1;
    for (let i = 0; i < entries.length; i++) {
      const el = entries[i].el;
      if (!el.isConnected) continue;
      const top = el.getBoundingClientRect().top;
      if (top <= threshold || (atBottom && top < r.bottom)) idx = i;
      else if (!atBottom) break;
    }
    if (idx === -1) idx = 0;
    markActive(entries[idx].key, true);
  }

  function markActive(key, revealInNav) {
    const changed = key !== activeKey;
    activeKey = key;
    for (const e of entries) {
      const on = e.key === key;
      e.marker.classList.toggle('cpn-active', on);
      if (on) e.marker.setAttribute('aria-current', 'true');
      else e.marker.removeAttribute('aria-current');
    }
    if (changed && revealInNav && !pointerInNav) revealMarker(key);
  }

  // Keep the active marker visible inside the column without scrolling the page.
  function revealMarker(key) {
    const entry = entries.find((e) => e.key === key);
    if (!entry || nav.scrollHeight <= nav.clientHeight) return;
    const m = entry.marker;
    const top = m.offsetTop;
    const bottom = top + m.offsetHeight;
    const pad = 24;
    if (top - pad < nav.scrollTop) nav.scrollTop = Math.max(0, top - pad);
    else if (bottom + pad > nav.scrollTop + nav.clientHeight) nav.scrollTop = bottom + pad - nav.clientHeight;
  }

  // ---------- Jumping ----------
  function locate(entry) {
    const el = entry.el;
    if (el && el.isConnected && isUserMessage(el) && keyFor(el) === entry.key) return el;
    // Re-find by exact key only; never guess by text or position.
    if (entry.key.startsWith('el:')) return null;
    return findUserMessages().find((msg) => keyFor(msg) === entry.key) || null;
  }

  function scrollTargetTop(el) {
    const sc = scrollContainer;
    const elTop = el.getBoundingClientRect().top;
    if (!sc || isDocumentScroller(sc)) return elTop + window.scrollY - CFG.scrollOffsetPx;
    return elTop - sc.getBoundingClientRect().top + sc.scrollTop - CFG.scrollOffsetPx;
  }

  function scrollToTop(top, behavior) {
    const sc = scrollContainer;
    if (!sc || isDocumentScroller(sc)) window.scrollTo({ top, behavior });
    else sc.scrollTo({ top, behavior });
  }

  // Distance between the message's top and where we want it (just below the header).
  function offsetFromTarget(el) {
    return el.getBoundingClientRect().top - (containerRect().top + CFG.scrollOffsetPx);
  }

  // Bring the message to the top of whatever actually scrolls it. scrollIntoView
  // works even if we misjudged the scroll container; if it had no effect, fall back
  // to scrolling our detected container directly.
  function alignTo(el) {
    const before = el.getBoundingClientRect().top;
    const prev = el.style.scrollMarginTop;
    el.style.scrollMarginTop = CFG.scrollOffsetPx + 'px';
    el.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    el.style.scrollMarginTop = prev;
    if (Math.abs(el.getBoundingClientRect().top - before) < 1 && Math.abs(offsetFromTarget(el)) > 24) {
      scrollToTop(scrollTargetTop(el), 'instant');
    }
  }

  function scrollerInfo(sc) {
    if (!sc) return 'none';
    if (isDocumentScroller(sc)) return `document top=${Math.round(window.scrollY)}`;
    const attrs = [...sc.attributes].map((a) => a.name).filter((n) => n !== 'class' && n !== 'style').join(' ');
    return `<${sc.tagName.toLowerCase()}${attrs ? ' ' + attrs : ''}> top=${Math.round(sc.scrollTop)} height=${sc.scrollHeight}/${sc.clientHeight}`;
  }

  function jumpTo(key, marker) {
    const index = entries.findIndex((e) => e.key === key);
    lastJump = { prompt: index + 1, at: new Date().toLocaleTimeString() };
    const entry = entries[index];
    if (!entry) { lastJump.result = 'marker no longer in list'; return; }
    const el = locate(entry);
    if (!el) {
      // The message is no longer on the page: don't scroll anywhere, just resync
      // markers and say so instead of silently doing nothing.
      lastJump.result = 'message not found on page, did not scroll';
      if (marker && marker.isConnected) showNotice(marker, "This message isn't loaded right now. Scroll toward it, then click again.");
      refresh();
      return;
    }
    lastJump.result = 'jumped';
    entry.el = el;
    setScrollContainer(resolveScrollContainer());

    const token = ++jumpToken;
    lockActiveUntil = Date.now() + CFG.jumpLockMs;
    markActive(key, true);

    lastJump.scrollerBefore = scrollerInfo(scrollContainer);
    lastJump.offsetBefore = Math.round(offsetFromTarget(el));
    alignTo(el);
    lastJump.offsetAfter = Math.round(offsetFromTarget(el));
    lastJump.scrollerAfter = scrollerInfo(scrollContainer);
    flash(el);

    // ChatGPT may re-measure lazily rendered turns or pin the view to the bottom
    // right after we scroll; re-align a few times until the user scrolls themselves.
    const checks = [80, 250, 500, CFG.jumpLockMs];
    checks.forEach((ms, n) => setTimeout(() => {
      if (token !== jumpToken || !el.isConnected) return;
      const off = offsetFromTarget(el);
      lastJump['offsetAt' + ms + 'ms'] = Math.round(off);
      if (Math.abs(off) > 24) alignTo(el);
      if (n === checks.length - 1) {
        lockActiveUntil = 0;
        updateActive();
      }
    }, ms));
  }

  function cancelPendingJump() {
    jumpToken++;
    lockActiveUntil = 0;
  }

  function flash(el) {
    const target = el.querySelector(SEL.userBubble) || el;
    target.classList.remove('cpn-flash');
    void target.offsetWidth; // restart the animation
    target.classList.add('cpn-flash');
    setTimeout(() => target.classList.remove('cpn-flash'), 1500);
  }

  // ---------- Tooltip ----------
  function truncate(text, max) {
    return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
  }

  function showTooltip(marker) {
    const entry = entries.find((e) => e.key === marker.dataset.key);
    if (!entry) return;
    hoveredMarker = marker;
    tipIndex.textContent = `Prompt ${Number(marker.dataset.index) + 1} of ${entries.length}`;
    tipText.textContent = truncate(entry.text, CFG.previewMaxChars);
    tooltip.hidden = false;
    positionTooltip(marker);
  }

  function positionTooltip(marker) {
    const navRect = nav.getBoundingClientRect();
    const mRect = marker.getBoundingClientRect();
    tooltip.style.right = (window.innerWidth - navRect.left + 6) + 'px';
    const h = tooltip.offsetHeight;
    const center = mRect.top + mRect.height / 2;
    const top = Math.min(Math.max(8, center - h / 2), window.innerHeight - h - 8);
    tooltip.style.top = top + 'px';
  }

  function showNotice(marker, message) {
    hoveredMarker = marker;
    tipIndex.textContent = `Prompt ${Number(marker.dataset.index) + 1} of ${entries.length}`;
    tipText.textContent = message;
    tooltip.hidden = false;
    positionTooltip(marker);
  }

  function hideTooltip() {
    hoveredMarker = null;
    tooltip.hidden = true;
  }

  // ---------- Conversation switches ----------
  function checkUrl() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    textCache.clear();
    entries = [];
    signature = '';
    activeKey = null;
    setScrollContainer(null);
    cancelPendingJump();
    hideTooltip();
    nav.replaceChildren();
    nav.hidden = true;
    nav.scrollTop = 0;
    scheduleRefresh();
  }

  // ---------- Events ----------
  nav.addEventListener('pointerover', (e) => {
    const marker = e.target.closest('.cpn-marker');
    if (marker && marker !== hoveredMarker) showTooltip(marker);
  });
  nav.addEventListener('pointerenter', () => { pointerInNav = true; });
  nav.addEventListener('pointerleave', () => { pointerInNav = false; hideTooltip(); });
  nav.addEventListener('focusin', (e) => {
    const marker = e.target.closest('.cpn-marker');
    if (marker) showTooltip(marker);
  });
  nav.addEventListener('focusout', () => { if (!pointerInNav) hideTooltip(); });
  // Clicks are caught on window in the capture phase. This script runs at
  // document_start, so these listeners are registered before ChatGPT's own
  // page-wide handlers and they can't swallow clicks meant for the markers.
  // Events inside the navigator are kept away from ChatGPT entirely.
  const inNavigator = (e) => e.target instanceof Node && root.contains(e.target);
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    window.addEventListener(type, (e) => { if (inNavigator(e)) e.stopImmediatePropagation(); }, true);
  }
  window.addEventListener('click', (e) => {
    if (!inNavigator(e)) return;
    e.stopImmediatePropagation();
    const marker = e.target instanceof Element && e.target.closest('.cpn-marker');
    if (!marker) return;
    e.preventDefault();
    jumpTo(marker.dataset.key, marker);
  }, true);
  nav.addEventListener('scroll', () => { if (hoveredMarker) positionTooltip(hoveredMarker); }, { passive: true });

  document.addEventListener('scroll', (e) => {
    if (e.target instanceof Node && root.contains(e.target)) return;
    // Learn the real scroll container from actual scrolling of the conversation.
    const t = e.target;
    const first = entries[0] && entries[0].el;
    if (t instanceof Element && first && t !== scrollContainer && t.contains(first) && t.scrollHeight > t.clientHeight + 1) {
      setScrollContainer(t);
      position();
    }
    scheduleActiveUpdate();
  }, { capture: true, passive: true });

  // A manual scroll during a jump cancels the post-jump correction.
  const onUserScrollIntent = (e) => {
    if (e.target instanceof Node && root.contains(e.target)) return;
    if (jumpToken && lockActiveUntil) cancelPendingJump();
  };
  window.addEventListener('wheel', onUserScrollIntent, { passive: true, capture: true });
  window.addEventListener('touchstart', onUserScrollIntent, { passive: true, capture: true });

  window.addEventListener('resize', () => { position(); scheduleActiveUpdate(); });
  window.addEventListener('popstate', () => refresh());

  // React to new prompts, older history loading, and re-renders (ignoring our own UI).
  const domObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (!root.contains(m.target)) { scheduleRefresh(); return; }
    }
  });

  // React to ChatGPT theme changes.
  const themeObserver = new MutationObserver(applyTheme);
  darkQuery.addEventListener('change', applyTheme);

  setInterval(() => { if (location.href !== lastUrl) refresh(); }, CFG.urlPollMs);

  function start() {
    ensureMounted();
    applyTheme();
    domObserver.observe(document.body, { childList: true, subtree: true });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    refresh();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
