// collect.mjs  -  Buying group deals collector (Node 22, runs in GitHub Actions every 15 min)
// usage: node collect.mjs <prev deals.json or ''> <out deals.json> [test html file]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const RH_URL = 'https://deals.resellflo.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const GROUP_NAMES = {
  bfmr: 'BFMR', bigdealpoints: 'BigDealPoints', buyersforpoints: 'BuyersForPoints', buygetpaid: 'BuyGetPaid',
  buygetrewards: 'BuyGetRewards', buyinggroup: 'BuyingGroup', buytofill: 'BuyToFill', cashoutkings: 'CashoutKings',
  dealandrunner: 'DealAndRunner', earnfrombuying: 'EarnFromBuying', makemoneyormiles: 'MakeMoneyOrMiles',
  maxoutdeals: 'MaxOutDeals', miamibuyinggroup: 'MiamiBuyingGroup', mvpbuyinggroup: 'MVPBuyingGroup',
  points4days: 'Points4Days', powerbuynetwork: 'PowerBuyNetwork', usabuying: 'GoBuyMe',
};
const RETAILER_NAMES = {
  'amazon.com': 'Amazon', 'bestbuy.com': 'Best Buy', 'walmart.com': 'Walmart', 'target.com': 'Target', 'costco.com': 'Costco',
  'bhphotovideo.com': 'B&H', 'abt.com': 'Abt', 'samsclub.com': "Sam's Club", 'bjs.com': "BJ's", 'homedepot.com': 'Home Depot',
  'lowes.com': "Lowe's", 'kohls.com': "Kohl's", 'staples.com': 'Staples', 'dell.com': 'Dell', 'lenovo.com': 'Lenovo', 'hp.com': 'HP',
  'gamestop.com': 'GameStop', 'pcrichard.com': 'P.C. Richard', 'microcenter.com': 'Micro Center', 'adorama.com': 'Adorama',
  'apple.com': 'Apple', 'microsoft.com': 'Microsoft', 'newegg.com': 'Newegg', 'direct.playstation.com': 'PlayStation Direct',
  'playstation.com': 'PlayStation', 'xbox.com': 'Xbox', 'nintendo.com': 'Nintendo', 'store.google.com': 'Google Store',
  'ouraring.com': 'Oura', 'woot.com': 'Woot', 'ebay.com': 'eBay', 'verizon.com': 'Verizon', 'att.com': 'AT&T',
  'brandsmartusa.com': 'BrandsMart', 'macys.com': "Macy's", 'zappos.com': 'Zappos', 'usa.canon.com': 'Canon',
  'sharkninja.com': 'SharkNinja', 'aliexpress.us': 'AliExpress',
};

const log = m => console.error(new Date().toISOString() + '  ' + m);
const groupName = k => GROUP_NAMES[String(k).toLowerCase()] || k;
const retailerName = host => {
  const h = String(host).toLowerCase().replace(/^www\./, '');
  if (RETAILER_NAMES[h]) return RETAILER_NAMES[h];
  const p = h.split('.'); const base = p.length >= 2 ? p[p.length - 2] : h;
  return base.charAt(0).toUpperCase() + base.slice(1);
};
const isoToTs = iso => { if (!iso) return null; const t = Date.parse(iso); return Number.isNaN(t) ? null : Math.floor(t / 1000); };
const dealId = (upc, model, title) => upc ? 'upc:' + upc.toLowerCase() : model ? 'model:' + model.toLowerCase() : 'name:' + simpleHash(title);
const simpleHash = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(16); };
const fmtRemaining = s => s <= 0 ? 'ended' : s < 3600 ? Math.max(1, Math.floor(s / 60)) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd';
const dateStr = ts => new Date(ts * 1000).toISOString().slice(0, 10);

async function fetchHtml(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
  const body = await r.text();
  if (r.status !== 200) throw new Error(`fetch failed: ${url} http=${r.status} cf-mitigated=${r.headers.get('cf-mitigated') || '-'} body=${body.replace(/<[^>]+>/g, ' ').slice(0, 200)}`);
  return body;
}

// ---- primary: Next.js flight payload ----
function parseFlightRows(html) {
  const needle = '__next_f.push([1,"';
  let inner = '', pos = 0, i;
  while ((i = html.indexOf(needle, pos)) !== -1) {
    const start = i + needle.length - 1;
    let j = start + 1;
    while (j < html.length) { const c = html[j]; if (c === '\\') { j += 2; continue; } if (c === '"') break; j++; }
    if (j >= html.length) break;
    try { const s = JSON.parse(html.slice(start, j + 1)); if (typeof s === 'string') inner += s; } catch {}
    pos = j + 1;
  }
  if (!inner) return {};
  const rows = {}; const enc = new TextEncoder();
  let p = 0;
  while (p < inner.length) {
    const c = inner.indexOf(':', p); if (c < 0) break;
    const id = inner.slice(p, c); let q = c + 1;
    if (inner[q] === 'T') {
      const comma = inner.indexOf(',', q); if (comma < 0) break;
      const len = parseInt(inner.slice(q + 1, comma), 16);
      let bytes = 0, k = comma + 1;
      while (k < inner.length && bytes < len) { bytes += enc.encode(inner[k]).length; k++; }
      rows[id] = { t: 'T', v: inner.slice(comma + 1, k) };
      p = k; if (inner[p] === '\n') p++;
    } else {
      const nl = inner.indexOf('\n', q);
      const body = inner.slice(q, nl < 0 ? inner.length : nl);
      try { rows[id] = { t: 'J', v: JSON.parse(body) }; } catch { rows[id] = { t: '?', v: null }; }
      p = nl < 0 ? inner.length : nl + 1;
    }
  }
  return rows;
}
function findBoard(node, depth = 0) {
  if (depth > 40 || !node || typeof node !== 'object') return null;
  if (Array.isArray(node.deals) && node.deals[0] && 'retailPrice' in node.deals[0]) return node;
  for (const v of Array.isArray(node) ? node : Object.values(node)) { if (v && typeof v === 'object') { const r = findBoard(v, depth + 1); if (r) return r; } }
  return null;
}
function parseFlight(html, now) {
  const rows = parseFlightRows(html);
  if (!Object.keys(rows).length) throw new Error('flight: no __next_f chunks in HTML');
  let board = null;
  for (const r of Object.values(rows)) { if (r.t === 'J') { board = findBoard(r.v); if (board) break; } }
  if (!board) throw new Error('flight: board.deals not found in ' + Object.keys(rows).length + ' rows');
  const deals = [];
  for (const d of board.deals) {
    const title = String(d.title || '').trim(); if (!title) continue;
    const upc = d.upc ? String(d.upc) : null; const model = d.model ? String(d.model) : null;
    const retail = d.retailPrice != null ? +d.retailPrice : null;
    const offers = [];
    for (const o of d.offers || []) {
      const cap = o.capacity || null; const exp = isoToTs(o.expiresAt); const url = String(o.url || '');
      offers.push({
        group: groupName(o.group || ''), group_key: String(o.group || ''),
        payout: o.price != null ? +o.price : null, vs_retail_pct: o.margin_pct != null ? +o.margin_pct : null,
        available: o.available !== false, bb: !!o.bb,
        ends: exp ? dateStr(exp) : null, ends_at: exp, ends_label: exp ? fmtRemaining(exp - now) : 'open',
        capacity: cap ? { committed: cap.committed ?? null, total: cap.total ?? null, pct: cap.pct != null ? +cap.pct : null, full: !!cap.full, user_limit: cap.userLimit ?? null } : null,
        link: /^https?:/.test(url) ? url : RH_URL.replace(/\/$/, '') + '/' + url.replace(/^\//, ''),
      });
    }
    if (!offers.length) continue;
    const retailers = [];
    for (const r of d.retailers || []) {
      const host = String(r.host || ''); if (!host || host === 'example.com') continue;
      retailers.push({ name: retailerName(host), host, link: String(r.url || ''), in_stock: false });
    }
    const bb = d.bbStock || null;
    const bbStock = bb ? { status: String(bb.status || ''), price: bb.price != null ? +bb.price : null, price_ok: !!bb.priceOk, checked_at: bb.checkedAt ? Math.floor(bb.checkedAt / 1000) : null } : null;
    if (bbStock && bbStock.status === 'IN_STOCK') for (const r of retailers) if (r.host === 'bestbuy.com') r.in_stock = true;
    deals.push({
      id: dealId(upc, model, title), src_id: String(d.id || ''), name: title,
      ident_type: upc ? 'UPC' : model ? 'Model' : '', ident: upc || model || '', upc, model,
      image: typeof d.image === 'string' && /^https?:/.test(d.image) ? d.image : null,
      retail, best_payout: null, margin: null, margin_pct: null, src_best_group: groupName(d.bestGroup || ''),
      posted: isoToTs(d.postedAt), bb_stock: bbStock, bb_drop: d.bbDrop != null ? +d.bbDrop : null, bb_match: d.bbMatch != null ? +d.bbMatch : null,
      has_history: !!d.hasHistory, offers, retailers, source: 'refundhunter',
    });
  }
  const meta = board.meta || {};
  return { updated_text: meta.updated != null ? String(meta.updated) : null, src_count: meta.dealCount ?? null, src_groups: meta.groupCount ?? null, deals };
}

// ---- fallback: rendered cards (partial) ----
function parseArticles(html, now) {
  const deals = [];
  const arts = html.split(/<article\b/).slice(1);
  if (!arts.length) throw new Error('articles: 0 cards');
  const dec = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<!--.*?-->/g, '').replace(/\s+/g, ' ').trim();
  for (const a of arts) {
    const name = (a.match(/<p[^>]*\btitle="([^"]*)"/) || [])[1]; if (!name) continue;
    const idm = a.match(/title="Copy (UPC|Model) ([^"]+)"/);
    const retail = (a.match(/Retail<\/p><p[^>]*>\$?([\d,]+\.?\d*)/) || [])[1];
    const offers = [];
    for (const m of a.matchAll(/<a href="([^"]+)" title="(\$[\d,.]+ · [^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const grp = (m[3].match(/class="[^"]*truncate[^"]*"[^>]*>([^<]+)</) || [])[1]; if (!grp) continue;
      offers.push({ group: dec(grp), group_key: dec(grp).toLowerCase(), payout: +m[2].split('·')[0].replace(/[^0-9.]/g, ''),
        vs_retail_pct: +((m[2].match(/([+-]?[\d.]+)%/) || [])[1] || 0), available: !/Locked/.test(m[3]), bb: false,
        ends: null, ends_at: null, ends_label: 'open', capacity: /Full/.test(m[3]) ? { committed: null, total: null, pct: 100, full: true, user_limit: null } : null,
        link: RH_URL.replace(/\/$/, '') + m[1] });
    }
    if (!offers.length) continue;
    const upc = idm && idm[1] === 'UPC' ? idm[2] : null; const model = idm && idm[1] === 'Model' ? idm[2] : null;
    deals.push({ id: dealId(upc, model, dec(name)), src_id: '', name: dec(name), ident_type: upc ? 'UPC' : model ? 'Model' : '', ident: upc || model || '', upc, model, image: null,
      retail: retail ? +retail.replace(/,/g, '') : null, best_payout: null, margin: null, margin_pct: null, src_best_group: '', posted: null,
      bb_stock: null, bb_drop: null, bb_match: null, has_history: false, offers, retailers: [], source: 'refundhunter' });
  }
  return { updated_text: null, src_count: null, src_groups: null, deals };
}

// ---- main ----
const [, , prevPath, outPath, testHtml] = process.argv;
const now = Math.floor(Date.now() / 1000);
let prev = {}; const prevSeen = {};
if (prevPath && existsSync(prevPath)) { try { prev = JSON.parse(readFileSync(prevPath, 'utf8')) || {}; } catch { prev = {}; } }
for (const d of prev.deals || []) prevSeen[d.id] = d.first_seen ?? now;
const prevCount = (prev.deals || []).length;

const errors = [], warnings = []; let rh = { updated_text: null, src_count: null, src_groups: null, deals: [] }; let parser = null;
try {
  const html = testHtml ? readFileSync(testHtml, 'utf8') : await fetchHtml(RH_URL);
  try { rh = parseFlight(html, now); parser = 'flight'; }
  catch (e) { warnings.push('flight parser failed, using article fallback: ' + e.message); log(warnings.at(-1)); rh = parseArticles(html, now); parser = 'articles'; }
  const n = rh.deals.length;
  if (n === 0) throw new Error('parsed 0 deals (layout changed or challenge page)');
  if (prevCount >= 20 && n < prevCount * 0.5) throw new Error(`deal count collapsed ${prevCount} -> ${n}; keeping previous file`);
  log(`refundhunter[${parser}]: ${n} deals (src says ${rh.src_count ?? '?'}, ${rh.updated_text ?? '?'})`);
} catch (e) { errors.push('refundhunter: ' + e.message); log(errors.at(-1)); }

const byId = new Map();
for (const d of rh.deals) {
  if (!byId.has(d.id)) { byId.set(d.id, d); continue; }
  const x = byId.get(d.id); x.offers.push(...d.offers); x.retailers.push(...d.retailers); if (!x.image && d.image) x.image = d.image;
}
const isOpen = o => o.available && !(o.capacity && o.capacity.full);
const groups = new Set(), retailerNames = new Set();
for (const d of byId.values()) {
  d.first_seen = prevSeen[d.id] ?? now;
  const seen = new Set(); d.offers = d.offers.filter(o => { const k = o.link + '|' + o.group + '|' + o.payout; if (seen.has(k)) return false; seen.add(k); return true; });
  d.offers.sort((a, b) => (isOpen(a) ? 0 : 1) - (isOpen(b) ? 0 : 1) || (b.payout ?? 0) - (a.payout ?? 0));
  const seenR = new Set(); d.retailers = d.retailers.filter(r => { if (seenR.has(r.name)) return false; seenR.add(r.name); return true; });
  const open = d.offers.filter(isOpen);
  const best = open.length ? open[0].payout ?? 0 : d.offers[0]?.payout ?? 0;
  d.best_payout = best; d.open_offers = open.length;
  d.margin = d.retail != null ? Math.round((best - d.retail) * 100) / 100 : null;
  d.margin_pct = d.retail ? Math.round((best - d.retail) / d.retail * 10000) / 100 : null;
  const ends = open.map(o => o.ends_at).filter(Boolean); d.next_end_at = ends.length ? Math.min(...ends) : null;
  d.offers.forEach(o => groups.add(o.group)); d.retailers.forEach(r => retailerNames.add(r.name));
}
const deals = [...byId.values()].sort((a, b) => (b.posted || 0) - (a.posted || 0));
const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

if (!deals.length) {
  log('no deals collected; keeping previous deals.json');
  if (prev.deals && errors.length) { prev.errors = errors; prev.last_attempt = now; writeFileSync(outPath, JSON.stringify(prev)); }
  else if (existsSync(prevPath || '')) writeFileSync(outPath, readFileSync(prevPath));
  process.exit(1);
}
const out = {
  version: 3, generated: now, generated_iso: new Date(now * 1000).toISOString(), count: deals.length,
  groups: [...groups].sort(coll.compare), retailers: [...retailerNames].sort(coll.compare),
  sources: { refundhunter: { url: RH_URL, parser, updated_text: rh.updated_text, src_count: rh.src_count, src_groups: rh.src_groups } },
  errors, warnings, deals,
};
writeFileSync(outPath, JSON.stringify(out));
log(`wrote ${outPath} (${deals.length} deals, ${groups.size} groups)`);
