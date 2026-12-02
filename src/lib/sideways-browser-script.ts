/**
 * The Slotcar Boutique scan, run from the admin's own signed-in browser.
 *
 * Their site serves blank pages to servers, so the Railway scan cannot get in.
 * This script is pasted into the browser console on www.slotcar-boutique.com
 * while signed in to the trade account. It reads the Sideways category tree one
 * request at a time (about one a second), then downloads sideways-scan.json,
 * which is uploaded on Supplier Catalogue → Sideways sync.
 *
 * Output rows match ScannedItem minus category/flag — the server classifies.
 * Kept free of backticks and template placeholders so it can live in a template string.
 */
export const SIDEWAYS_BROWSER_SCRIPT = `(async function () {
  var START = '/gb/18-sideways-racer-';
  var PAUSE = 900;
  if (!/slotcar-boutique\\.com$/.test(location.hostname)) { alert('Open www.slotcar-boutique.com first, signed in.'); return; }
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
  var seen = {}, visited = {}, log = [];
  async function walk(url, path, depth) {
    var key = url.split('?')[0];
    if (visited[key] || depth > 4) return;
    visited[key] = 1;
    console.log('[sideways] ' + path.join(' > '));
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
  }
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
      if (i % 10 === 0) console.log('[sideways] product pages ' + i + '/' + ids.length);
    }
    var path = it.path;
    if (path.length === 1 && it.defaultCategory && it.defaultCategory !== path[0]) path = path.concat([it.defaultCategory]);
    out.push({ sku: it.sku, description: it.description, wholesalePrice: Math.round((it.price || 0) * 100) / 100, currency: 'EUR', imageUrl: it.imageUrl, url: it.url, supplierPath: path });
  }
  var blob = new Blob([JSON.stringify({ source: 'slotcar-boutique', scannedAt: new Date().toISOString(), log: log, items: out })], { type: 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'sideways-scan.json';
  document.body.appendChild(a); a.click(); a.remove();
  console.log('[sideways] done: ' + out.length + ' items saved to sideways-scan.json');
})();`
