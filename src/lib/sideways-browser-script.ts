/**
 * The Slotcar Boutique scan, run from the admin's own signed-in browser.
 *
 * Their site serves blank pages to servers, so the Railway scan cannot get in.
 * The admin clicks the "Update Sideways" bookmark while on www.slotcar-boutique.com
 * (signed in to the trade account). The script:
 *   1. opens the R66Slot Sideways panel in a new tab straight away (on the click,
 *      so Chrome does not block it),
 *   2. reads the Sideways category tree one request at a time (~1 a second),
 *      posting progress to that tab,
 *   3. hands the results to the tab with postMessage — the panel uploads them.
 * If the tab is gone or never answers, it falls back to downloading
 * sideways-scan.json for the Upload button.
 *
 * Output rows match ScannedItem minus category/flag — the server classifies.
 * Kept free of backticks and template placeholders so it can live in a template string.
 */

const SCRIPT = `(async function () {
  var R66 = '__R66_ORIGIN__';
  var START = '/gb/18-sideways-racer-';
  var PAUSE = 900;
  if (!/slotcar-boutique\\.com$/.test(location.hostname)) { alert('Open www.slotcar-boutique.com first, signed in, then click Update Sideways.'); return; }
  if (window.__r66SidewaysRunning) { alert('The Sideways scan is already running in this tab.'); return; }
  window.__r66SidewaysRunning = true;
  var tab = null;
  try { tab = window.open(R66 + '/admin/supplier-catalogue?supplier=sc-4&sideways=receive', 'r66sideways'); } catch (e) {}
  var tell = function (msg) { console.log('[sideways] ' + msg); try { if (tab && !tab.closed) tab.postMessage({ type: 'sideways-progress', text: msg }, R66); } catch (e) {} };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var num = function (v) {
    if (typeof v === 'number') return v;
    var s = String(v == null ? '' : v).replace(/[^\\d.,]/g, '');
    if (s.indexOf(',') > -1 && s.indexOf('.') > -1) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else s = s.replace(',', '.');
    return Number(s);
  };
  var html = async function (url) { await sleep(PAUSE); var r = await fetch(url, { credentials: 'include' }); return new DOMParser().parseFromString(await r.text(), 'text/html'); };
  var json = async function (url) {
    await sleep(PAUSE);
    var r = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
    try { return JSON.parse(await r.text()); } catch (e) { return null; }
  };
  try {
    var seen = {}, visited = {}, log = [];
    var walk = async function (url, path, depth) {
      var key = url.split('?')[0];
      if (visited[key] || depth > 4) return;
      visited[key] = 1;
      tell('Reading ' + path.slice(1).join(' > ') + ' (' + Object.keys(seen).length + ' items so far)');
      var pages = 1;
      for (var p = 1; p <= pages && p <= 60; p++) {
        var j = await json(key + '?page=' + p + '&resultsPerPage=60&from-xhr');
        if (!j || !j.products) { log.push('No JSON listing at ' + key); break; }
        pages = (j.pagination && j.pagination.pages_count) || 1;
        j.products.forEach(function (x) {
          var id = String(x.id_product || x.url);
          var prev = seen[id];
          if (prev && prev.path.length >= path.length) return;
          var c = x.cover || {};
          seen[id] = {
            path: path,
            sku: String(x.reference || ''),
            description: String(x.name || ''),
            price: isFinite(Number(x.price_tax_exc)) ? Number(x.price_tax_exc) : num(x.price_amount != null ? x.price_amount : x.price),
            imageUrl: (c.bySize && c.bySize.large_default && c.bySize.large_default.url) || (c.large && c.large.url) || (c.medium && c.medium.url) || '',
            url: String(x.url || ''),
            defaultCategory: String(x.category_name || '')
          };
        });
        if (!j.products.length) break;
      }
      var doc = await html(key);
      var links = doc.querySelectorAll('#subcategories a[href], .subcategory-heading a[href], .subcategory-name[href]');
      var subs = {};
      links.forEach(function (a) {
        var href = a.href.split('?')[0];
        var name = (a.textContent || a.title || '').trim();
        if (name && /\\/\\d+-[^/]+\\/?$/.test(href) && !subs[href]) subs[href] = name;
      });
      for (var h in subs) await walk(h, path.concat([subs[h]]), depth + 1);
    };
    var root = await html(START);
    var rootName = ((root.querySelector('h1') || {}).textContent || 'Sideways Racer').trim();
    await walk(location.origin + START, [rootName], 0);
    var ids = Object.keys(seen), out = [];
    for (var i = 0; i < ids.length; i++) {
      var it = seen[ids[i]];
      if ((!it.sku || !(it.price > 0)) && it.url) {
        var d = await html(it.url);
        var skuEl = d.querySelector('[itemprop="sku"]');
        it.sku = it.sku || (skuEl && (skuEl.getAttribute('content') || skuEl.textContent) || ((d.querySelector('.product-reference span') || {}).textContent) || '').trim();
        if (!(it.price > 0)) { var pe = d.querySelector('[itemprop="price"]'); if (pe) it.price = num(pe.getAttribute('content') || pe.textContent); }
        if (i % 10 === 0) tell('Product pages ' + i + '/' + ids.length);
      }
      var path = it.path;
      if (path.length === 1 && it.defaultCategory && it.defaultCategory !== path[0]) path = path.concat([it.defaultCategory]);
      out.push({ sku: it.sku, description: it.description, wholesalePrice: Math.round((it.price || 0) * 100) / 100, currency: 'EUR', imageUrl: it.imageUrl, url: it.url, supplierPath: path });
    }
    var payload = { type: 'sideways-scan', source: 'slotcar-boutique', scannedAt: new Date().toISOString(), log: log, items: out };

    // Hand over to the R66Slot tab; wait up to 15 s for it to confirm.
    var handed = await new Promise(function (resolve) {
      if (!tab || tab.closed) return resolve(false);
      var done = false;
      var onMsg = function (e) { if (e.origin === R66 && e.data && e.data.type === 'sideways-received') { done = true; window.removeEventListener('message', onMsg); resolve(true); } };
      window.addEventListener('message', onMsg);
      var tries = 0;
      var send = function () {
        if (done) return;
        if (tries++ > 15 || tab.closed) { window.removeEventListener('message', onMsg); return resolve(false); }
        try { tab.postMessage(payload, R66); } catch (e) {}
        setTimeout(send, 1000);
      };
      send();
    });
    if (handed) {
      console.log('[sideways] done: ' + out.length + ' items sent to R66Slot');
      try { tab.focus(); } catch (e) {}
    } else {
      var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'sideways-scan.json';
      document.body.appendChild(a); a.click(); a.remove();
      alert('Scan done: ' + out.length + ' items. The R66Slot tab did not answer, so the results were saved as sideways-scan.json — use Upload scan file on the Sideways panel.');
    }
  } catch (err) {
    tell('Scan failed: ' + (err && err.message ? err.message : err));
    alert('Sideways scan failed: ' + (err && err.message ? err.message : err));
  } finally {
    window.__r66SidewaysRunning = false;
  }
})();`

/** The script for the given R66Slot origin (where the results are sent). */
export function sidewaysBrowserScript(r66Origin: string): string {
  return SCRIPT.replace('__R66_ORIGIN__', r66Origin.replace(/\/$/, ''))
}

/** The same script as a bookmark URL ("Update Sideways" on the bookmarks bar). */
export function sidewaysBookmarklet(r66Origin: string): string {
  return 'javascript:' + encodeURIComponent(sidewaysBrowserScript(r66Origin))
}

/** Where a scan may post from — the panel ignores messages from anywhere else. */
export const SIDEWAYS_SHOP_ORIGIN = 'https://www.slotcar-boutique.com'
