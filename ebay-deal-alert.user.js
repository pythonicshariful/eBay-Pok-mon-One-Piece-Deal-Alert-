// ==UserScript==
// @name         eBay Pokémon & One Piece Deal Alert
// @namespace    pythonicshariful.ebay-deal-alert
// @version      1.4.0
// @description  Monitors eBay for undervalued Pokémon / One Piece cards and sealed boxes. Compares each new listing (price + shipping) against recent SOLD prices and alerts with the listing link. Monitor only — it never buys, bids, or watches.
// @author       Shariful Islam
// @match        https://www.ebay.com/*
// @match        https://ebay.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @connect      discord.com
// @connect      discordapp.com
// @connect      api.telegram.org
// @connect      ebay.com
// @connect      www.ebay.com
// @updateURL    https://raw.githubusercontent.com/pythonicshariful/eBay-Pok-mon-One-Piece-Deal-Alert-/main/ebay-deal-alert.user.js
// @downloadURL  https://raw.githubusercontent.com/pythonicshariful/eBay-Pok-mon-One-Piece-Deal-Alert-/main/ebay-deal-alert.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ============================================================
     HOW IT WORKS
     - You keep one eBay tab open. A small panel appears bottom-right.
     - Each "watch" is a search phrase, e.g. "OP-04 booster box english"
       or "Pokemon 151 booster bundle sealed". Specific phrases work
       far better than broad ones like "pokemon cards".
     - The bot rotates through your watches, fetching the newest
       Buy It Now listings (_sop=10 = newly listed, LH_BIN=1).
     - For the market price it fetches SOLD listings for the same
       phrase (LH_Sold=1), takes the median sold total
       (price + shipping), and alerts when a new listing's total is
       at least X% below that median.
     - Optional per watch: a hard "max total $" — alert at or under
       it regardless of the sold median.
     - Alerts: panel feed + sound + browser notification +
       optional Discord webhook (paste it in the panel, never in code).
     - First scan of a watch only records what already exists
       (no alert flood). After that, only NEW listings and real
       price drops alert. Monitor only: no buying, no bidding.
     ============================================================ */

  // ==PURE START== (no DOM / no GM — unit-tested in tests/)
  const BLOCKED_WORDS = [
    'proxy', 'custom card', 'digital', 'code card', 'online code',
    'empty box', 'empty tin', 'wrapper only', 'box only', 'no cards',
    'read description', 'damaged', 'replica', 'fake', 'fan art',
    'sticker', 'poster', 'playmat', 'sleeves only', 'binder',
  ];

  function extractItemId(href) {
    const m = String(href || '').match(/\/itm\/(?:[^/?#]*\/)?(\d{6,})/);
    return m ? m[1] : null;
  }

  // First money amount in text. Returns null for ranges ("$10 to $20"
  // = variation listing, real price unknown -> never alert on it).
  function parseMoney(text) {
    const t = String(text || '');
    if (/\$\s*[\d,]+(?:\.\d{1,2})?\s*(?:to|–|-)\s*\$/i.test(t)) return null;
    const m = t.match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
    return m ? parseFloat(m[1].replace(/,/g, '')) : null;
  }

  // Shipping from card text rows. null = unknown (fail closed:
  // a deal cannot be proven without the shipping cost).
  function parseShipping(text) {
    const t = String(text || '');
    if (/free\s+(delivery|shipping)/i.test(t)) return 0;
    const m = t.match(/\+\s*\$\s*([\d,]+(?:\.\d{1,2})?)\s*(delivery|shipping)/i);
    if (m) return parseFloat(m[1].replace(/,/g, ''));
    return null;
  }

  function median(nums) {
    const a = [...nums].filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }

  // Median after dropping the top/bottom quartile, so a few crazy
  // sold prices (graded gems, lots, errors) don't move the market.
  function trimmedMedian(nums) {
    const a = [...nums].filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
    if (a.length < 8) return null; // too few sold samples to trust
    const q = Math.floor(a.length / 4);
    return median(a.slice(q, a.length - q));
  }

  function isBlockedTitle(title, extraBlocked) {
    const t = ' ' + String(title || '').toLowerCase() + ' ';
    const words = BLOCKED_WORDS.concat(extraBlocked || []);
    return words.some((w) => w && t.includes(w.toLowerCase()));
  }

  // Returns {deal, reason, pctBelow} — total and reference are
  // price+shipping totals. maxPrice (optional) is a hard ceiling.
  function dealCheck(total, reference, discountPct, maxPrice) {
    if (!Number.isFinite(total) || total <= 0) return { deal: false, reason: 'no total' };
    if (Number.isFinite(maxPrice) && maxPrice > 0 && total <= maxPrice) {
      return { deal: true, reason: 'under your max $' + maxPrice.toFixed(2), pctBelow: null };
    }
    if (!Number.isFinite(reference) || reference <= 0) {
      return { deal: false, reason: 'no sold-price reference' };
    }
    const pctBelow = ((reference - total) / reference) * 100;
    if (pctBelow >= discountPct) {
      return { deal: true, reason: pctBelow.toFixed(0) + '% below sold median', pctBelow };
    }
    return { deal: false, reason: pctBelow.toFixed(0) + '% below sold median', pctBelow };
  }

  function buildSearchUrl(keyword, opts) {
    const o = opts || {};
    const p = new URLSearchParams();
    p.set('_nkw', keyword);
    p.set('_ipg', '60');
    if (o.sold) {
      p.set('LH_Sold', '1');
      p.set('LH_Complete', '1');
    } else if (o.auction) {
      p.set('LH_Auction', '1');
      p.set('_sop', '1'); // ending soonest
    } else {
      p.set('LH_BIN', '1');
      p.set('_sop', '10'); // newly listed
    }
    if (o.condition) p.set('LH_ItemCondition', String(o.condition)); // 1000 New, 3000 Used
    if (o.location) p.set('LH_PrefLoc', String(o.location));         // 1 US only, 2 Worldwide
    p.set('rt', 'nc');
    return 'https://www.ebay.com/sch/i.html?' + p.toString();
  }

  // Parse listing cards out of a search-results document.
  // Current layout: li.s-card (.s-card__title / .s-card__price /
  // .s-card__attribute-row). Legacy li.s-item kept as fallback.
  // Shipping / bids / format have no dedicated class — they are
  // text rows, so they are read from the card text.
  function parseListings(doc) {
    const out = [];
    const seenIds = new Set();
    let cards = doc.querySelectorAll('li.s-card, .s-card[data-listingid]');
    if (!cards.length) cards = doc.querySelectorAll('li.s-item');
    cards.forEach((card) => {
      const link = card.querySelector('a[href*="/itm/"]');
      if (!link) return;
      const id = extractItemId(link.getAttribute('href') || link.href);
      if (!id || seenIds.has(id)) return;
      const titleEl = card.querySelector('.s-card__title, .s-item__title');
      let title = titleEl ? titleEl.textContent.trim() : '';
      title = title.replace(/^New Listing/i, '').trim();
      if (!title || /^shop on ebay$/i.test(title)) return;
      const priceEl = card.querySelector('.s-card__price, .s-item__price');
      const price = priceEl ? parseMoney(priceEl.textContent) : null;
      if (price === null) return; // range / unreadable -> skip, never guess
      const text = card.textContent.replace(/\s+/g, ' ');
      if (/\bSponsored\b/.test(text.slice(0, 40))) return;
      const shipping = parseShipping(text);
      const bidsM = text.match(/(\d+)\s+bids?\b/i);
      const img = card.querySelector('img');
      seenIds.add(id);
      out.push({
        id,
        title,
        price,
        shipping, // null = unknown
        total: shipping === null ? null : +(price + shipping).toFixed(2),
        buyItNow: /Buy It Now/i.test(text),
        bids: bidsM ? parseInt(bidsM[1], 10) : null,
        sold: /\bSOLD\b/.test(text.slice(0, 60)),
        url: 'https://www.ebay.com/itm/' + id,
        image: img ? (img.getAttribute('src') || '') : '',
      });
    });
    return out.length ? out : parseListingsGeneric(doc);
  }

  // Generic fallback (live lesson 2026-12-09: class-based selectors
  // returned 0 listings on the real page while listings were clearly
  // rendered). Uses only live-observed facts: /itm/<id> links and
  // card text rows (price, +$x delivery / Free delivery, bids,
  // Buy It Now). Climbs from each item link to the smallest ancestor
  // that looks like one listing card.
  function parseListingsGeneric(doc) {
    const out = [];
    const seenIds = new Set();
    doc.querySelectorAll('a[href*="/itm/"]').forEach((link) => {
      const id = extractItemId(link.getAttribute('href') || link.href);
      if (!id || seenIds.has(id)) return;
      let node = link;
      let cardText = '';
      for (let depth = 0; depth < 7 && node; depth++) {
        node = node.parentElement;
        if (!node) break;
        const t = node.textContent.replace(/\s+/g, ' ').trim();
        if (t.length > 700) break; // climbed past one card
        if (/\$\s*[\d,]+/.test(t) && /(delivery|shipping|Buy It Now|bids?\b)/i.test(t)) {
          cardText = t;
          break;
        }
      }
      if (!cardText) return;
      // price = first $ amount that is not the shipping amount
      const noShip = cardText.replace(/\+\s*\$\s*[\d,]+(?:\.\d{1,2})?\s*(delivery|shipping)/gi, ' ');
      const price = parseMoney(noShip);
      if (price === null) return;
      let title = (link.textContent || '').replace(/\s+/g, ' ')
        .replace(/Image 1 of \d+/i, '').trim();
      if (title.length < 8) {
        const img = link.querySelector('img') || (node && node.querySelector('img'));
        title = img ? (img.getAttribute('alt') || '').replace(/Image 1 of \d+/i, '').trim() : '';
      }
      if (title.length < 8 || /^shop on ebay$/i.test(title)) return;
      if (/\bSponsored\b/.test(cardText.slice(0, 40))) return;
      const shipping = parseShipping(cardText);
      const bidsM = cardText.match(/(\d+)\s+bids?\b/i);
      seenIds.add(id);
      out.push({
        id, title, price, shipping,
        total: shipping === null ? null : +(price + shipping).toFixed(2),
        buyItNow: /Buy It Now/i.test(cardText),
        bids: bidsM ? parseInt(bidsM[1], 10) : null,
        sold: /\bSOLD\b/.test(cardText.slice(0, 80)),
        url: 'https://www.ebay.com/itm/' + id,
        image: '',
      });
    });
    return out;
  }
  // ==PURE END==

  /* ---------------- settings / state ---------------- */
  const DEFAULTS = {
    running: false,
    discountPct: 20,        // alert at >=20% below sold median
    minTotal: 15,           // ignore tiny listings (junk / singles noise)
    intervalSec: 60,        // gap between watch checks (randomised +-30%)
    includeAuctions: false, // also check auctions ending soonest
    discordWebhook: '',
    condition: '',        // '' any, '1000' New, '3000' Used
    location: '',         // '' default, '1' US only, '2' Worldwide
    telegramToken: '',
    telegramChatId: '',
    watches: [
      { keyword: 'OP-04 booster box english sealed', maxPrice: 0 },
      { keyword: 'OP-09 booster box english sealed', maxPrice: 0 },
      { keyword: 'Pokemon 151 booster bundle sealed', maxPrice: 0 },
      { keyword: 'Pokemon Prismatic Evolutions ETB sealed', maxPrice: 0 },
    ],
  };

  const store = {
    get(k, d) { try { const v = GM_getValue(k, d); return v === undefined ? d : v; } catch (e) { return d; } },
    set(k, v) { try { GM_setValue(k, v); } catch (e) { /* panel still works */ } },
  };

  let cfg = Object.assign({}, DEFAULTS, store.get('cfg', {}));
  let seen = store.get('seen', {});            // id -> {total, ts}
  let baselined = store.get('baselined', {});  // keyword -> true
  const soldCache = {};                        // keyword -> {median, samples, ts}
  let timer = null;
  let watchIdx = 0;
  let paused = false;                          // CAPTCHA / block pause
  let failStreak = 0;                          // consecutive failed checks
  let lastCheckAt = null;                      // only set on a real finished check

  function saveCfg() { store.set('cfg', cfg); }
  function saveSeen() {
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    for (const id of Object.keys(seen)) if (seen[id].ts < cutoff) delete seen[id];
    const ids = Object.keys(seen);
    if (ids.length > 4000) ids.slice(0, ids.length - 4000).forEach((id) => delete seen[id]);
    store.set('seen', seen);
    store.set('baselined', baselined);
  }

  /* ---------------- fetching ---------------- */
  // Privileged Tampermonkey request: eBay/Akamai often blocks plain
  // page fetch() with 403 / Failed to fetch after sustained monitoring,
  // while the same URL still loads fine as navigation. GM_xhr uses a
  // different request stack and usually gets through.
  function gmFetch(url) {
    return new Promise((resolve, reject) => {
      try {
        GM_xmlhttpRequest({
          method: 'GET', url,
          headers: { 'Accept': 'text/html,application/xhtml+xml' },
          onload: (r) => (r.status >= 200 && r.status < 400)
            ? resolve(r.responseText)
            : reject(new Error('HTTP ' + r.status)),
          onerror: (e) => reject(new Error('Failed to fetch')),
          ontimeout: () => reject(new Error('Request timed out')),
          timeout: 30000,
        });
      } catch (e) { reject(e); }
    });
  }

  async function fetchDoc(url) {
    let html = null;
    let lastErr = null;
    let via = 'fetch';
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      html = await res.text();
      via = 'fetch ' + res.status;
    } catch (e) { lastErr = e; }
    if (html === null) {
      try { html = await gmFetch(url); lastErr = null; via = 'GM_xhr'; }
      catch (e) { lastErr = e; }
    }
    if (html === null) {
      // Last resort: load the search as real navigation in a hidden
      // iframe and read the rendered DOM.
      const framed = await fetchViaIframe(url).catch(() => null);
      if (framed) return framed;
      throw lastErr || new Error('Failed to fetch');
    }
    if (/captcha|verify yourself|are you a robot|pardon our interruption/i.test(html.slice(0, 200000))) {
      const err = new Error('eBay showed a verification / bot check');
      err.blocked = true;
      throw err;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.__meta = {
      status: via,
      kb: Math.round(html.length / 1024),
      itmLinks: doc.querySelectorAll('a[href*="/itm/"]').length,
      title: doc.title || '',
    };
    if (doc.__meta.itmLinks === 0) {
      // Fetched HTML had no listings at all (JS shell / different
      // markup). Fall back to loading the search in a hidden
      // same-origin iframe and reading the rendered DOM.
      const framed = await fetchViaIframe(url).catch(() => null);
      if (framed) return framed;
    }
    return doc;
  }

  function fetchViaIframe(url) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:-10px;top:-10px';
      const done = (fn, val) => { clearTimeout(killer); frame.remove(); fn(val); };
      const killer = setTimeout(() => done(reject, new Error('iframe timeout')), 20000);
      frame.onload = () => {
        setTimeout(() => {
          try {
            const doc = frame.contentDocument;
            if (!doc || !doc.body) return done(reject, new Error('iframe blocked'));
            const clone = new DOMParser().parseFromString(
              '<html><head><title>' + (doc.title || '') + '</title></head><body>' +
              doc.body.innerHTML + '</body></html>', 'text/html');
            clone.__meta = {
              status: 'iframe', kb: Math.round(doc.body.innerHTML.length / 1024),
              itmLinks: clone.querySelectorAll('a[href*="/itm/"]').length,
              title: doc.title || '',
            };
            done(resolve, clone);
          } catch (e) { done(reject, e); }
        }, 2500); // let the search page render its cards
      };
      frame.src = url;
      document.body.appendChild(frame);
    });
  }

  async function soldMedian(keyword) {
    const cacheKey = keyword + '|' + cfg.condition + '|' + cfg.location;
    const c = soldCache[cacheKey];
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return c;
    const doc = await fetchDoc(buildSearchUrl(keyword, { sold: true, condition: cfg.condition, location: cfg.location }));
    const totals = parseListings(doc)
      .filter((l) => l.total !== null && !isBlockedTitle(l.title))
      .map((l) => l.total);
    const entry = { median: trimmedMedian(totals), samples: totals.length, ts: Date.now() };
    soldCache[cacheKey] = entry;
    return entry;
  }

  /* ---------------- alerts ---------------- */
  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [880, 1320].forEach((f, i) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.18);
        o.start(ctx.currentTime + i * 0.18); o.stop(ctx.currentTime + i * 0.18 + 0.15);
      });
    } catch (e) { /* sound is best-effort */ }
  }

  function alertDeal(listing, watch, verdict, reference) {
    stats.deals++; renderStats();
    const line = '$' + listing.total.toFixed(2) + ' total — ' + listing.title;
    log('DEAL ' + line + ' (' + verdict.reason +
        (reference ? ', sold median $' + reference.toFixed(2) : '') + ')', listing.url);
    beep();
    try {
      GM_notification({
        title: 'eBay deal: $' + listing.total.toFixed(2),
        text: listing.title + ' — ' + verdict.reason,
        timeout: 15000,
        onclick: () => window.open(listing.url, '_blank'),
      });
    } catch (e) { /* notification optional */ }
    if (cfg.telegramToken && cfg.telegramChatId) {
      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url: 'https://api.telegram.org/bot' + cfg.telegramToken + '/sendMessage',
          headers: { 'Content-Type': 'application/json' },
          data: JSON.stringify({
            chat_id: cfg.telegramChatId,
            text: 'DEAL $' + listing.total.toFixed(2) + ' total (' + verdict.reason +
              (reference ? ', sold median $' + reference.toFixed(2) : '') + ')\n' +
              listing.title + '\n' + listing.url,
          }),
        });
      } catch (e) { log('Telegram send failed: ' + e.message, null, 'warn'); }
    }
    if (cfg.discordWebhook) {
      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url: cfg.discordWebhook,
          headers: { 'Content-Type': 'application/json' },
          data: JSON.stringify({
            content: '🔥 **$' + listing.total.toFixed(2) + ' total** (' + verdict.reason +
              (reference ? ', sold median $' + reference.toFixed(2) : '') + ')\n' +
              listing.title + '\n' + listing.url,
          }),
        });
      } catch (e) { log('Discord webhook failed: ' + e.message); }
    }
  }

  /* ---------------- main loop ---------------- */
  async function checkWatch(watch) {
    const ref = await soldMedian(watch.keyword);
    const modes = [{ auction: false, condition: cfg.condition, location: cfg.location }];
    if (cfg.includeAuctions) modes.push({ auction: true, condition: cfg.condition, location: cfg.location });
    let checked = 0;
    let alertsThisCheck = 0;
    for (const mode of modes) {
      const doc = await fetchDoc(buildSearchUrl(watch.keyword, mode));
      const listings = parseListings(doc);
      if (!listings.length && doc.__meta) {
        log('No listings parsed for "' + watch.keyword + '" — fetch ' +
          doc.__meta.status + ', ' + doc.__meta.kb + ' KB, ' +
          doc.__meta.itmLinks + ' item links, page title "' +
          doc.__meta.title.slice(0, 60) + '".', null, 'warn');
      }
      checked += listings.length;
      const firstScan = !baselined[watch.keyword];
      for (const l of listings) {
        if (isBlockedTitle(l.title)) continue;
        if (l.total === null) continue;              // shipping unknown -> cannot prove a deal
        if (l.total < cfg.minTotal) continue;
        const prev = seen[l.id];
        const isNew = !prev;
        const priceDropped = prev && l.total <= prev.total * 0.95;
        seen[l.id] = { total: l.total, ts: Date.now() };
        if (firstScan) continue;                     // baseline only, no flood
        if (!isNew && !priceDropped) continue;
        const verdict = dealCheck(l.total, ref.median, cfg.discountPct, watch.maxPrice);
        if (verdict.deal) {
          if (alertsThisCheck < 5) { alertDeal(l, watch, verdict, ref.median); alertsThisCheck++; }
          else log('Deal held back (alert cap 5/check): $' + l.total.toFixed(2) + ' — ' + l.title, l.url);
        }
      }
      if (firstScan) {
        baselined[watch.keyword] = true;
        log('Baseline set for "' + watch.keyword + '" (' + listings.length +
            ' listings recorded, sold median ' +
            (ref.median ? '$' + ref.median.toFixed(2) + ' from ' + ref.samples + ' sold' : 'not enough sold data') +
            '). New deals will alert from now.');
      }
    }
    saveSeen();
    stats.checks++; stats.listings += checked;
    lastCheckAt = Date.now();
    renderStatus('Checked "' + watch.keyword + '" — ' + checked + ' listings, sold median ' +
      (ref.median ? '$' + ref.median.toFixed(2) : 'n/a (' + ref.samples + ' sold samples)'));
  }

  async function tick() {
    if (!cfg.running || paused) return;
    const watches = cfg.watches.filter((w) => w.keyword.trim());
    if (!watches.length) { renderStatus('Add at least one watch phrase.'); schedule(); return; }
    const watch = watches[watchIdx % watches.length];
    watchIdx++;
    try {
      await checkWatch(watch);
      failStreak = 0;
    } catch (e) {
      failStreak++;
      log('Check failed for "' + watch.keyword + '": ' + e.message +
        (failStreak >= 3 ? ' — eBay is rate-limiting this browser. Slowing down, will retry in 10 min.' : ''));
      if (e.blocked) {
        paused = true;
        log('Paused — solve the eBay check in this tab, then press Resume. Nothing was bought or bid on.');
        renderStatus('PAUSED: eBay verification check. Solve it, then Resume.');
        renderButtons();
        return; // watchdog: no silent retry loop against a block
      }
    } finally {
      if (cfg.running && !paused) schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    const cool = failStreak >= 3 ? 10 * 60 * 1000 : 0; // 10-min cool-off after 3 straight failures
    const base = Math.max(30, cfg.intervalSec) * 1000;
    const wait = cool || base * (0.7 + Math.random() * 0.6); // jitter, not metronome polling
    timer = setTimeout(tick, wait);
  }

  /* ---------------- panel UI ----------------
     Design system (ui-ux-pro-max, "deal monitoring dashboard alert
     panel", variance 4 / motion 3 / density 8): Real-Time /
     Operations pattern, dark tech + status green.
     bg #0F172A, card #1B2336, muted #272F42, fg #F8FAFC,
     muted-fg #94A3B8, border #475569, accent #22C55E,
     destructive #EF4444. Fira Sans / Fira Code stack (system
     fallback, no webfont load into eBay). SVG icons, no emoji.
     Status pill + counters + last-check make "is it working?"
     answerable at a glance. */
  const stats = { checks: 0, listings: 0, deals: 0 };
  let logEl, statusEl, startBtn, pillEl, statsEl;

  const CSS = [
    '#ebay-deal-panel{position:fixed;right:12px;bottom:12px;width:372px;max-width:calc(100vw - 24px);',
    'max-height:86vh;overflow:auto;background:rgba(15,23,42,.97);color:#F8FAFC;',
    'border:1px solid #475569;border-radius:16px;box-shadow:0 16px 40px rgba(0,0,0,.5);',
    'font:13px/1.5 "Fira Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;',
    'padding:14px;z-index:2147483647;backdrop-filter:blur(12px)}',
    '#ebay-deal-panel *{box-sizing:border-box}',
    '#ebay-deal-panel .edp-head{display:flex;align-items:center;gap:8px}',
    '#ebay-deal-panel .edp-title{font-size:15px;font-weight:700;letter-spacing:.2px;flex:1}',
    '#ebay-deal-panel .edp-sub{color:#94A3B8;font-size:12px;margin:2px 0 10px}',
    '#ebay-deal-panel .edp-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;',
    'border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.6px;border:1px solid #475569;color:#94A3B8}',
    '#ebay-deal-panel .edp-pill .dot{width:8px;height:8px;border-radius:50%;background:#94A3B8}',
    '#ebay-deal-panel .edp-pill.on{color:#22C55E;border-color:#22C55E}',
    '#ebay-deal-panel .edp-pill.on .dot{background:#22C55E;box-shadow:0 0 8px #22C55E}',
    '#ebay-deal-panel .edp-pill.paused{color:#EF4444;border-color:#EF4444}',
    '#ebay-deal-panel .edp-pill.paused .dot{background:#EF4444}',
    '@media (prefers-reduced-motion:no-preference){#ebay-deal-panel .edp-pill.on .dot{animation:edp-pulse 1.6s infinite}}',
    '@keyframes edp-pulse{50%{opacity:.35}}',
    '#ebay-deal-panel .edp-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0}',
    '#ebay-deal-panel .edp-stat{background:#1B2336;border:1px solid #334155;border-radius:10px;padding:8px;text-align:center}',
    '#ebay-deal-panel .edp-stat b{display:block;font-size:17px;font-family:"Fira Code",ui-monospace,monospace;color:#F8FAFC}',
    '#ebay-deal-panel .edp-stat span{font-size:10px;letter-spacing:.6px;color:#94A3B8;text-transform:uppercase}',
    '#ebay-deal-panel .edp-stat.deals b{color:#22C55E}',
    '#ebay-deal-panel label{display:block;font-size:12px;color:#CBD5E1;margin-top:8px}',
    '#ebay-deal-panel textarea,#ebay-deal-panel input[type=number],#ebay-deal-panel input[type=password],#ebay-deal-panel input[type=text],#ebay-deal-panel select{',
    'width:100%;margin-top:4px;background:#1B2336;color:#F8FAFC;border:1px solid #475569;',
    'border-radius:8px;padding:8px;font:inherit}',
    '#ebay-deal-panel textarea{font-family:"Fira Code",ui-monospace,monospace;font-size:12px;resize:vertical}',
    '#ebay-deal-panel textarea:focus,#ebay-deal-panel input:focus{outline:2px solid #22C55E;outline-offset:1px;border-color:#22C55E}',
    '#ebay-deal-panel .edp-row{display:flex;gap:8px}#ebay-deal-panel .edp-row label{flex:1}',
    '#ebay-deal-panel .edp-hint{font-size:11px;line-height:1.5;color:#94A3B8;margin:-4px 0 8px}',
    '#ebay-deal-panel .edp-check{display:flex;align-items:center;gap:8px;cursor:pointer}',
    '#ebay-deal-panel .edp-check input{width:16px;height:16px;accent-color:#22C55E}',
    '#ebay-deal-panel button{cursor:pointer;font:inherit;border-radius:9px;transition:filter .18s,background .18s}',
    '#ebay-deal-panel button:hover{filter:brightness(1.12)}',
    '#ebay-deal-panel button:focus-visible{outline:2px solid #fff;outline-offset:2px}',
    '#ebay-deal-panel .edp-start{flex:1;padding:11px;background:#22C55E;color:#0F172A;border:0;font-weight:700;font-size:14px}',
    '#ebay-deal-panel .edp-start.stop{background:#EF4444;color:#fff}',
    '#ebay-deal-panel .edp-ghost{padding:11px 12px;background:#1B2336;color:#CBD5E1;border:1px solid #475569}',
    '#ebay-deal-panel .edp-iconbtn{background:none;border:0;color:#94A3B8;padding:6px;line-height:0}',
    '#ebay-deal-panel #edp-status{color:#94A3B8;font-size:12px;margin-top:10px;',
    'font-family:"Fira Code",ui-monospace,monospace;word-break:break-word}',
    '#ebay-deal-panel #edp-log{margin-top:8px;display:flex;flex-direction:column;gap:6px}',
    '#ebay-deal-panel .edp-entry{background:#1B2336;border:1px solid #334155;border-left:3px solid #475569;',
    'border-radius:8px;padding:7px 9px;font-size:12px;word-break:break-word}',
    '#ebay-deal-panel .edp-entry.deal{border-left-color:#22C55E;background:#14291C}',
    '#ebay-deal-panel .edp-entry.warn{border-left-color:#EF4444}',
    '#ebay-deal-panel .edp-entry time{color:#94A3B8;font-family:"Fira Code",ui-monospace,monospace;font-size:11px;margin-right:6px}',
    '#ebay-deal-panel .edp-entry a{color:#4ADE80;text-decoration:none;font-weight:600}',
    '#ebay-deal-panel .edp-entry a:hover{text-decoration:underline}',
  ].join('');

  function log(msg, url, kind) {
    if (!logEl) return;
    const div = document.createElement('div');
    div.className = 'edp-entry' + (kind ? ' ' + kind : (url ? ' deal' : ''));
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString();
    div.appendChild(time);
    if (url) {
      const a = document.createElement('a');
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = msg;
      div.appendChild(a);
    } else {
      div.appendChild(document.createTextNode(msg));
    }
    logEl.prepend(div);
    while (logEl.children.length > 60) logEl.lastChild.remove();
  }
  function renderStats() {
    if (statsEl) {
      statsEl.innerHTML =
        '<div class="edp-stat"><b>' + stats.checks + '</b><span>checks done</span></div>' +
        '<div class="edp-stat"><b>' + stats.listings + '</b><span>listings seen</span></div>' +
        '<div class="edp-stat deals"><b>' + stats.deals + '</b><span>deals found</span></div>';
    }
    if (pillEl) {
      const state = paused ? 'paused' : (cfg.running ? 'on' : '');
      pillEl.className = 'edp-pill' + (state ? ' ' + state : '');
      pillEl.innerHTML = '<span class="dot"></span>' +
        (paused ? 'PAUSED' : (cfg.running ? 'MONITORING' : 'IDLE'));
    }
  }
  function renderStatus(msg) {
    if (statusEl) statusEl.textContent = msg +
      (lastCheckAt ? ' · last check ' + new Date(lastCheckAt).toLocaleTimeString() : '');
    renderStats();
  }
  function renderButtons() {
    if (startBtn) {
      startBtn.textContent = paused ? 'Resume monitoring' : (cfg.running ? 'Stop monitoring' : 'Start monitoring');
      startBtn.className = 'edp-start' + (cfg.running && !paused ? ' stop' : '');
    }
    renderStats();
  }

  function buildPanel() {
    if (document.getElementById('ebay-deal-panel')) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.id = 'ebay-deal-panel';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', 'eBay Deal Alert panel');
    panel.innerHTML =
      '<div class="edp-head">' +
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#22C55E" stroke-width="2" aria-hidden="true">' +
      '<path d="M12 2l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 14.4 7.2 16.9l.9-5.4L4.2 7.7l5.4-.8z"/></svg>' +
      '<span class="edp-title">eBay Deal Alert</span>' +
      '<span class="edp-pill" id="edp-pill"><span class="dot"></span>IDLE</span>' +
      '<button class="edp-iconbtn" id="edp-hide" aria-label="Collapse panel">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/></svg></button></div>' +
      '<div id="edp-body">' +
      '<div class="edp-sub">Pokémon / One Piece — alerts when a new listing is well below recent sold prices. Monitor only, never buys.</div>' +
      '<div class="edp-stats" id="edp-stats"></div>' +
      '<label>Watch phrases — one per line, specific = better' +
      '<textarea id="edp-watches" rows="4" spellcheck="false"></textarea></label>' +
      '<div class="edp-row">' +
      '<label>Alert if % below sold median<input id="edp-disc" type="number" min="5" max="80"></label>' +
      '<label>Ignore totals under $<input id="edp-min" type="number" min="0"></label>' +
      '<label>Check every (sec)<input id="edp-int" type="number" min="30"></label></div>' +
      '<div class="edp-row">' +
      '<label>Condition<select id="edp-cond"><option value="">Any condition</option>' +
      '<option value="1000">New</option><option value="3000">Used</option></select></label>' +
      '<label>Seller location<select id="edp-loc"><option value="">Default</option>' +
      '<option value="1">US only</option><option value="2">Worldwide</option></select></label></div>' +
      '<label class="edp-check"><input id="edp-auc" type="checkbox"> Also check auctions ending soonest</label>' +
      '<label>Discord webhook (optional)<input id="edp-hook" type="password" placeholder="https://discord.com/api/webhooks/…" autocomplete="off"></label>' +
      '<div class="edp-hint">Discord: Server Settings → Integrations → Webhooks → New Webhook → Copy URL, paste here, Start, then Test alert.</div>' +
      '<div class="edp-row">' +
      '<label>Telegram bot token (optional)<input id="edp-tgtoken" type="password" placeholder="123456:ABC…" autocomplete="off"></label>' +
      '<label>Telegram chat ID<input id="edp-tgchat" type="text" placeholder="123456789" autocomplete="off"></label></div>' +
      '<div class="edp-hint">Telegram: @BotFather → /newbot → paste token; @userinfobot → your chat ID; message your bot once, then Test alert.</div>' +
      '<div class="edp-row" style="margin-top:12px">' +
      '<button id="edp-start" class="edp-start"></button>' +
      '<button id="edp-test" class="edp-ghost" title="Send a test alert to check sound, notification and Discord">Test alert</button>' +
      '<button id="edp-reset" class="edp-ghost" title="Forget seen listings and baselines">Reset</button></div>' +
      '<div id="edp-status">Idle — press Start monitoring.</div>' +
      '<div id="edp-log" aria-live="polite"></div></div>';
    document.body.appendChild(panel);

    const $ = (id) => panel.querySelector(id);
    logEl = $('#edp-log'); statusEl = $('#edp-status'); startBtn = $('#edp-start');
    pillEl = $('#edp-pill'); statsEl = $('#edp-stats');
    $('#edp-watches').value = cfg.watches.map((w) => w.keyword + (w.maxPrice ? ' | max ' + w.maxPrice : '')).join('\n');
    $('#edp-disc').value = cfg.discountPct;
    $('#edp-min').value = cfg.minTotal;
    $('#edp-int').value = cfg.intervalSec;
    $('#edp-auc').checked = !!cfg.includeAuctions;
    $('#edp-hook').value = cfg.discordWebhook || '';
    $('#edp-cond').value = cfg.condition || '';
    $('#edp-loc').value = cfg.location || '';
    $('#edp-tgtoken').value = cfg.telegramToken || '';
    $('#edp-tgchat').value = cfg.telegramChatId || '';
    renderButtons();

    $('#edp-hide').onclick = () => {
      const b = $('#edp-body');
      b.style.display = b.style.display === 'none' ? '' : 'none';
    };
    $('#edp-reset').onclick = () => {
      seen = {}; baselined = {}; saveSeen();
      log('Seen list cleared. Next scan of each watch is a fresh baseline.');
    };
    $('#edp-test').onclick = () => {
      cfg.discordWebhook = $('#edp-hook').value.trim();
      cfg.telegramToken = $('#edp-tgtoken').value.trim();
      cfg.telegramChatId = $('#edp-tgchat').value.trim();
      alertDeal(
        { title: 'TEST ALERT — if you can see/hear this, alerts work', total: 0.01, url: 'https://www.ebay.com/' },
        null, { reason: 'test' }, null);
      stats.deals--; renderStats(); // a test is not a found deal
    };
    startBtn.onclick = () => {
      if (paused) { paused = false; cfg.running = true; saveCfg(); renderButtons(); tick(); return; }
      cfg.watches = $('#edp-watches').value.split('\n').map((line) => {
        const m = line.match(/^(.*?)(?:\|\s*max\s*([\d.]+))?\s*$/i);
        return { keyword: (m[1] || '').trim(), maxPrice: m[2] ? parseFloat(m[2]) : 0 };
      }).filter((w) => w.keyword);
      cfg.discountPct = Math.min(80, Math.max(5, parseFloat($('#edp-disc').value) || 20));
      cfg.minTotal = Math.max(0, parseFloat($('#edp-min').value) || 0);
      cfg.intervalSec = Math.max(30, parseFloat($('#edp-int').value) || 60);
      cfg.includeAuctions = $('#edp-auc').checked;
      cfg.discordWebhook = $('#edp-hook').value.trim();
      cfg.condition = $('#edp-cond').value;
      cfg.location = $('#edp-loc').value;
      cfg.telegramToken = $('#edp-tgtoken').value.trim();
      cfg.telegramChatId = $('#edp-tgchat').value.trim();
      cfg.running = !cfg.running;
      saveCfg(); renderButtons();
      if (cfg.running) { log('Monitoring started — ' + cfg.watches.length + ' watch(es). Keep this tab open.'); tick(); }
      else { clearTimeout(timer); renderStatus('Stopped.'); }
    };
    if (cfg.running) { log('Monitoring resumed from last session.'); tick(); }
  }

  if (document.body) buildPanel();
  else window.addEventListener('DOMContentLoaded', buildPanel);
})();
