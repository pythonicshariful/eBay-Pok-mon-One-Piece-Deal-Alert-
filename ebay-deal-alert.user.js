// ==UserScript==
// @name         eBay Pokémon & One Piece Deal Alert
// @namespace    pythonicshariful.ebay-deal-alert
// @version      1.0.0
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
    watches: [
      { keyword: 'Pokemon TCG sealed booster box english', maxPrice: 0 },
      { keyword: 'Pokemon 151 booster bundle sealed', maxPrice: 0 },
      { keyword: 'One Piece Card Game booster box english', maxPrice: 0 },
      { keyword: 'OP-04 booster box english sealed', maxPrice: 0 },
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
  async function fetchDoc(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    if (/captcha|verify yourself|are you a robot|pardon our interruption/i.test(html.slice(0, 200000))) {
      const err = new Error('eBay showed a verification / bot check');
      err.blocked = true;
      throw err;
    }
    return new DOMParser().parseFromString(html, 'text/html');
  }

  async function soldMedian(keyword) {
    const c = soldCache[keyword];
    if (c && Date.now() - c.ts < 30 * 60 * 1000) return c;
    const doc = await fetchDoc(buildSearchUrl(keyword, { sold: true }));
    const totals = parseListings(doc)
      .filter((l) => l.total !== null && !isBlockedTitle(l.title))
      .map((l) => l.total);
    const entry = { median: trimmedMedian(totals), samples: totals.length, ts: Date.now() };
    soldCache[keyword] = entry;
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
    const line = '$' + listing.total.toFixed(2) + ' total — ' + listing.title;
    log('🔥 DEAL ' + line + ' (' + verdict.reason +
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
    const modes = [{ auction: false }];
    if (cfg.includeAuctions) modes.push({ auction: true });
    let checked = 0;
    for (const mode of modes) {
      const doc = await fetchDoc(buildSearchUrl(watch.keyword, mode));
      const listings = parseListings(doc);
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
        if (verdict.deal) alertDeal(l, watch, verdict, ref.median);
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
    } catch (e) {
      log('⚠️ Check failed for "' + watch.keyword + '": ' + e.message);
      if (e.blocked) {
        paused = true;
        log('⏸️ Paused — solve the eBay check in this tab, then press Resume. Nothing was bought or bid on.');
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
    const base = Math.max(30, cfg.intervalSec) * 1000;
    const wait = base * (0.7 + Math.random() * 0.6); // jitter, not metronome polling
    timer = setTimeout(tick, wait);
  }

  /* ---------------- panel UI ---------------- */
  let logEl, statusEl, startBtn;
  function log(msg, url) {
    if (!logEl) return;
    const div = document.createElement('div');
    div.style.cssText = 'padding:4px 0;border-bottom:1px solid #eee;word-break:break-word';
    const time = new Date().toLocaleTimeString();
    if (url) {
      const a = document.createElement('a');
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = msg; a.style.color = '#0654ba';
      div.append(time + ' ', a);
    } else {
      div.textContent = time + ' ' + msg;
    }
    logEl.prepend(div);
    while (logEl.children.length > 60) logEl.lastChild.remove();
  }
  function renderStatus(msg) {
    if (statusEl) statusEl.textContent = msg +
      (lastCheckAt ? ' | last check ' + new Date(lastCheckAt).toLocaleTimeString() : '');
  }
  function renderButtons() {
    if (startBtn) startBtn.textContent = paused ? '▶ Resume' : (cfg.running ? '⏸ Stop' : '▶ Start monitoring');
  }

  function buildPanel() {
    if (document.getElementById('ebay-deal-panel')) return;
    const panel = document.createElement('div');
    panel.id = 'ebay-deal-panel';
    panel.style.cssText = 'position:fixed;right:12px;bottom:12px;width:360px;max-height:82vh;overflow:auto;' +
      'background:#fff;color:#111;border:1px solid #ccc;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25);' +
      'font:13px/1.45 Arial,sans-serif;padding:12px;z-index:2147483647';
    panel.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center">' +
      '<b>🎴 eBay Deal Alert</b><button id="edp-hide" style="border:0;background:none;cursor:pointer">—</button></div>' +
      '<div id="edp-body">' +
      '<div style="color:#555;margin:4px 0 8px">Pokémon / One Piece — alerts when a new listing is well below recent sold prices. Monitor only, never buys.</div>' +
      '<label>Watch phrases (one per line, specific = better)<br>' +
      '<textarea id="edp-watches" rows="4" style="width:100%;box-sizing:border-box"></textarea></label>' +
      '<div style="display:flex;gap:8px;margin-top:6px">' +
      '<label style="flex:1">Alert if % below sold median<br><input id="edp-disc" type="number" min="5" max="80" style="width:100%"></label>' +
      '<label style="flex:1">Ignore totals under $<br><input id="edp-min" type="number" min="0" style="width:100%"></label>' +
      '<label style="flex:1">Check every (sec)<br><input id="edp-int" type="number" min="30" style="width:100%"></label></div>' +
      '<label style="display:block;margin-top:6px"><input id="edp-auc" type="checkbox"> Also check auctions ending soonest</label>' +
      '<label style="display:block;margin-top:6px">Discord webhook (optional)<br>' +
      '<input id="edp-hook" type="password" placeholder="https://discord.com/api/webhooks/…" style="width:100%;box-sizing:border-box"></label>' +
      '<div style="display:flex;gap:8px;margin-top:10px">' +
      '<button id="edp-start" style="flex:1;padding:8px;background:#0654ba;color:#fff;border:0;border-radius:8px;cursor:pointer;font-weight:bold"></button>' +
      '<button id="edp-reset" style="padding:8px;border:1px solid #ccc;background:#fff;border-radius:8px;cursor:pointer" title="Forget seen listings and baselines">Reset seen</button></div>' +
      '<div id="edp-status" style="color:#555;margin-top:8px">Idle.</div>' +
      '<div id="edp-log" style="margin-top:6px"></div></div>';
    document.body.appendChild(panel);

    const $ = (id) => panel.querySelector(id);
    logEl = $('#edp-log'); statusEl = $('#edp-status'); startBtn = $('#edp-start');
    $('#edp-watches').value = cfg.watches.map((w) => w.keyword + (w.maxPrice ? ' | max ' + w.maxPrice : '')).join('\n');
    $('#edp-disc').value = cfg.discountPct;
    $('#edp-min').value = cfg.minTotal;
    $('#edp-int').value = cfg.intervalSec;
    $('#edp-auc').checked = !!cfg.includeAuctions;
    $('#edp-hook').value = cfg.discordWebhook || '';
    renderButtons();

    $('#edp-hide').onclick = () => {
      const b = $('#edp-body');
      b.style.display = b.style.display === 'none' ? '' : 'none';
    };
    $('#edp-reset').onclick = () => {
      seen = {}; baselined = {}; saveSeen();
      log('Seen list cleared. Next scan of each watch is a fresh baseline.');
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
