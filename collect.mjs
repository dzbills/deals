// collect.mjs  -  Buying group deals collector  (v4)
// Runs in GitHub Actions every 15 min.  usage: node collect.mjs <prev deals.json or ''> <out deals.json> [test html]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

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
const EVENT_KEEP = 20, EVENT_TTL = 7 * 86400, CAP_SAMPLES = 8, GONE_TTL = 48 * 3600, SEEN_TTL = 30 * 86400;

const log = m => console.error(new Date().toISOString() + '  ' + m);
const num = v => { if (v == null || v === '') return null; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };
const bool = v => v === true || v === 'true' || v === 1 || v === '1';
const str = v => (v == null ? '' : String(v)).trim();
const ident = v => { const s = str(v); return s === '' || /^(null|undefined|n\/a|none)$/i.test(s) ? null : s; };
const groupName = k => GROUP_NAMES[String(k).toLowerCase()] || k;
const retailerName = host => {
  const h = String(host).toLowerCase().replace(/^www\./, '');
  if (RETAILER_NAMES[h]) return RETAILER_NAMES[h];
  const p = h.split('.'); const base = p.length >= 2 ? p[p.length - 2] : h;
  return base.charAt(0).toUpperCase() + base.slice(1);
};
const isoToTs = iso => { if (!iso) return null; const t = Date.parse(iso); return Number.isNaN(t) ? null : Math.floor(t / 1000); };
const md5 = s => createHash('md5').update(s).digest('hex');
const dealId = (upc, model, title) => upc ? 'upc:' + upc.toLowerCase() : model ? 'model:' + model.toLowerCase() : 'name:' + md5(title);
const etDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const dateStrET = ts => etDate.format(new Date(ts * 1000));
const absUrl = (u, base) => { try { return new URL(u, base).href; } catch { return ''; } };
const relAgo = s => { // "17 mins ago" / "1 hour ago" / "just now" -> seconds
  s = String(s || '').toLowerCase(); if (/just now|now/.test(s)) return 0;
  const m = s.match(/(\d+)\s*(sec|min|hour|hr|day|d|h|m)/); if (!m) return null;
  const mult = /^(sec)/.test(m[2]) ? 1 : /^(min|m)/.test(m[2]) ? 60 : /^(hour|hr|h)/.test(m[2]) ? 3600 : 86400; return +m[1] * mult;
};

async function fetchHtml(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
      const body = await r.text();
      const title = ((body.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim().slice(0, 80);
      const info = `http=${r.status} server=${r.headers.get('server') || '-'} cf-ray=${r.headers.get('cf-ray') || '-'} cf-mitigated=${r.headers.get('cf-mitigated') || '-'} title="${title}" url=${r.url}`;
      log(`fetch ${info}`);
      if (r.status !== 200 || r.headers.get('cf-mitigated') || /just a moment|attention required|enable javascript and cookies/i.test(title + body.slice(0, 2000)))
        throw new Error(`blocked/challenged: ${info}`);
      return { body, url: r.url || url };
    } catch (e) { lastErr = e; log(`fetch attempt ${attempt} failed: ${e.message}`); if (attempt < 3) await new Promise(res => setTimeout(res, 15000 * attempt)); }
  }
  throw lastErr;
}

// ---- primary: Next.js flight payload ----
function parseFlightRows(html, warnings) {
  const needle = '__next_f.push([1,"';
  let inner = '', pos = 0, i, idx = 0;
  while ((i = html.indexOf(needle, pos)) !== -1) {
    const start = i + needle.length - 1;
    let j = start + 1;
    while (j < html.length) { const c = html[j]; if (c === '\\') { j += 2; continue; } if (c === '"') break; j++; }
    if (j >= html.length) break;
    try { const s = JSON.parse(html.slice(start, j + 1)); if (typeof s === 'string') inner += s; }
    catch (e) { warnings.push(`flight chunk ${idx} unparseable: ${html.slice(start, start + 80)}`); }
    idx++; pos = j + 1;
  }
  if (!inner) return {};
  const rows = {};
  let p = 0;
  while (p < inner.length) {
    const c = inner.indexOf(':', p); if (c < 0) break;
    const id = inner.slice(p, c); const q = c + 1;
    if (inner[q] === 'T') {
      const comma = inner.indexOf(',', q); if (comma < 0) break;
      const len = parseInt(inner.slice(q + 1, comma), 16);
      let bytes = 0, k = comma + 1;
      while (k < inner.length && bytes < len) {           // count UTF-8 bytes without allocating
        const cc = inner.charCodeAt(k);
        if (cc < 0x80) bytes += 1; else if (cc < 0x800) bytes += 2;
        else if (cc >= 0xd800 && cc <= 0xdbff) { bytes += 4; k++; } else bytes += 3;
        k++;
      }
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
function findBoard(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const d0 = Array.isArray(node.deals) ? node.deals[0] : null;
    if (d0 && typeof d0 === 'object' && 'retailPrice' in d0) return node;
    for (const v of Array.isArray(node) ? node : Object.values(node)) if (v && typeof v === 'object') stack.push(v);
  }
  return null;
}
function stockOf(s) {
  if (!s || typeof s !== 'object') return null;
  return { status: str(s.status), price: num(s.price), price_ok: bool(s.priceOk), checked_at: num(s.checkedAt) ? Math.floor(num(s.checkedAt) / 1000) : null };
}
function parseFlight(html, base, now, warnings) {
  const rows = parseFlightRows(html, warnings);
  if (!Object.keys(rows).length) throw new Error('flight: no __next_f chunks in HTML');
  let board = null;
  for (const r of Object.values(rows)) { if (r.t === 'J') { board = findBoard(r.v); if (board) break; } }
  if (!board) throw new Error('flight: board.deals not found in ' + Object.keys(rows).length + ' rows');
  const deals = [];
  for (const d of board.deals) {
    const title = str(d.title); if (!title) continue;
    const upc = ident(d.upc), model = ident(d.model);
    const retail = num(d.retailPrice);
    const offers = [];
    for (const o of d.offers || []) {
      const cap = o.capacity && typeof o.capacity === 'object' ? o.capacity : null; const exp = isoToTs(o.expiresAt);
      const link = absUrl(str(o.url), base); if (!link) continue;
      offers.push({
        group: groupName(str(o.group)), group_key: str(o.group).toLowerCase(),
        payout: num(o.price), vs_retail_pct: num(o.margin_pct),
        available: o.available == null ? true : bool(o.available), bb: bool(o.bb),
        ends: exp ? dateStrET(exp) : null, ends_at: exp,
        capacity: cap ? { committed: num(cap.committed), total: num(cap.total), pct: num(cap.pct), full: bool(cap.full), user_limit: num(cap.userLimit) } : null,
        link,
      });
    }
    if (!offers.length) continue;
    const retailers = [];
    for (const r of d.retailers || []) {
      const host = str(r.host).toLowerCase().replace(/^www\./, ''); if (!host || host === 'example.com') continue;
      retailers.push({ name: retailerName(host), host, link: absUrl(str(r.url), base), in_stock: false });
    }
    const bbStock = stockOf(d.bbStock), amStock = stockOf(d.amStock);
    for (const r of retailers) {
      if (r.host === 'bestbuy.com' && bbStock && bbStock.status === 'IN_STOCK') r.in_stock = true;
      if (r.host === 'amazon.com' && amStock && amStock.status === 'IN_STOCK') r.in_stock = true;
    }
    deals.push({
      id: dealId(upc, model, title), src_id: str(d.id), name: title, upc, model,
      image: /^https?:/.test(str(d.image)) ? str(d.image) : null,
      retail, src_best_group: groupName(str(d.bestGroup)), src_best_price: num(d.bestPrice),
      posted: isoToTs(d.postedAt), bb_stock: bbStock, am_stock: amStock, bb_drop: num(d.bbDrop), bb_match: num(d.bbMatch),
      has_history: bool(d.hasHistory), offers, retailers, source: 'refundhunter',
    });
  }
  const meta = board.meta || {};
  return { updated_text: meta.updated != null ? str(meta.updated) : null, src_count: num(meta.dealCount), src_groups: num(meta.groupCount), deals };
}

// ---- fallback: rendered cards (partial) ----
function parseArticles(html, base) {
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
      offers.push({ group: dec(grp), group_key: dec(grp).toLowerCase(), payout: num(m[2].split('·')[0]),
        vs_retail_pct: num((m[2].match(/([+-]?[\d.]+)%/) || [])[1]), available: !/Locked/.test(m[3]), bb: false,
        ends: null, ends_at: null, capacity: /Full/.test(m[3]) ? { committed: null, total: null, pct: 100, full: true, user_limit: null } : null,
        link: absUrl(m[1], base) });
    }
    if (!offers.length) continue;
    const upc = idm && idm[1] === 'UPC' ? ident(idm[2]) : null; const model = idm && idm[1] === 'Model' ? ident(idm[2]) : null;
    deals.push({ id: dealId(upc, model, dec(name)), src_id: '', name: dec(name), upc, model, image: null,
      retail: num(retail), src_best_group: '', src_best_price: null, posted: null,
      bb_stock: null, am_stock: null, bb_drop: null, bb_match: null, has_history: false, offers, retailers: [], source: 'refundhunter' });
  }
  return { updated_text: null, src_count: null, src_groups: null, deals };
}

// ---- main ----
const [, , prevPath, outPath, testHtml] = process.argv;
const now = Math.floor(Date.now() / 1000);
let prev = {};
if (prevPath && existsSync(prevPath)) { try { prev = JSON.parse(readFileSync(prevPath, 'utf8')) || {}; } catch { prev = {}; } }
const prevDeals = new Map((prev.deals || []).map(d => [d.id, d]));
const prevCount = prevDeals.size;
const seenIndex = Object.assign({}, prev.seen_index || {});        // id -> [first_seen, last_seen]
for (const d of prev.deals || []) if (!seenIndex[d.id]) seenIndex[d.id] = [d.first_seen ?? now, prev.generated ?? now];

const errors = [], warnings = [];
let rh = { updated_text: null, src_count: null, src_groups: null, deals: [] }, parser = null, fetchedUrl = RH_URL;
try {
  let html;
  if (testHtml) html = readFileSync(testHtml, 'utf8'); else ({ body: html, url: fetchedUrl } = await fetchHtml(RH_URL));
  let parsed;
  try { parsed = parseFlight(html, fetchedUrl, now, warnings); parser = 'flight'; }
  catch (e) { warnings.push('flight parser failed, using article fallback: ' + e.message); log(warnings.at(-1)); parsed = parseArticles(html, fetchedUrl); parser = 'articles'; }
  const n = parsed.deals.length;
  if (n === 0) throw new Error('parsed 0 deals (layout changed or challenge page)');
  if (prevCount >= 20 && n < prevCount * 0.5 && parsed.src_count !== n) throw new Error(`deal count collapsed ${prevCount} -> ${n} (source claims ${parsed.src_count ?? '?'}); keeping previous file`);
  rh = parsed;
  log(`refundhunter[${parser}]: ${n} deals (src says ${rh.src_count ?? '?'}, ${rh.updated_text ?? '?'})`);
} catch (e) { errors.push('refundhunter: ' + e.message); log(errors.at(-1)); }

// merge duplicates by id
const byId = new Map();
for (const d of rh.deals) {
  if (!byId.has(d.id)) { byId.set(d.id, d); continue; }
  const x = byId.get(d.id);
  x.offers.push(...d.offers); x.retailers.push(...d.retailers);
  if (!x.image && d.image) x.image = d.image; if (!x.bb_stock && d.bb_stock) x.bb_stock = d.bb_stock; if (!x.am_stock && d.am_stock) x.am_stock = d.am_stock;
  if (!x.posted && d.posted) x.posted = d.posted;
  if (d.retail != null && (x.retail == null || d.retail < x.retail)) x.retail = d.retail;   // duplicates list different retail prices; keep the lowest, order-independent
}
const isOpen = o => o.available && !(o.capacity && o.capacity.full);
const groups = new Set(), retailerNames = new Set();
let newDeals = 0, changedDeals = 0;
for (const d of byId.values()) {
  const pd = prevDeals.get(d.id);
  const seen = seenIndex[d.id];
  d.first_seen = seen ? seen[0] : now;
  d.returned = !!(seen && !pd && seen[1] < now - 6 * 3600);     // was off the board for 6h+ and is back
  seenIndex[d.id] = [d.first_seen, now];

  // dedupe offers (by link), merge capacity history from the previous run, derive fill rate
  const seenO = new Map();
  for (const o of d.offers) { const k = o.link + '|' + o.group; if (!seenO.has(k)) seenO.set(k, o); }
  d.offers = [...seenO.values()];
  const prevOffers = new Map((pd?.offers || []).map(o => [o.link + '|' + o.group, o]));
  for (const o of d.offers) {
    const po = prevOffers.get(o.link + '|' + o.group);
    const c = o.capacity?.committed;
    let hist = (po?.cap_hist || []).filter(h => now - h[0] < 3 * 3600);
    if (c != null && (!hist.length || hist.at(-1)[1] !== c)) hist.push([now, c]);
    if (hist.length > CAP_SAMPLES) hist = hist.slice(-CAP_SAMPLES);
    o.cap_hist = hist.length ? hist : undefined;
    o.fill_rate_h = null; o.eta_full_at = null;
    if (hist.length >= 2) {
      const dt = (hist.at(-1)[0] - hist[0][0]) / 3600, dc = hist.at(-1)[1] - hist[0][1];
      if (dt >= 0.25 && dc > 0) {
        o.fill_rate_h = Math.round(dc / dt * 10) / 10;
        const total = o.capacity?.total; if (total != null && total > c) o.eta_full_at = now + Math.round((total - c) / (dc / dt) * 3600);
      }
    }
  }
  d.offers.sort((a, b) => (isOpen(a) ? 0 : 1) - (isOpen(b) ? 0 : 1) || (b.payout ?? 0) - (a.payout ?? 0));
  const seenR = new Map();
  for (const r of d.retailers) { const k = r.name; if (seenR.has(k)) seenR.get(k).in_stock ||= r.in_stock; else seenR.set(k, r); }
  d.retailers = [...seenR.values()];

  const open = d.offers.filter(isOpen);
  d.open_offers = open.length;
  d.best_payout = open.length ? open[0].payout : null;              // open offers only
  d.best_group = open.length ? open[0].group : null;
  d.best_closed_payout = open.length ? null : (d.offers[0]?.payout ?? null);
  d.margin = d.retail != null && d.best_payout != null ? Math.round((d.best_payout - d.retail) * 100) / 100 : null;
  d.margin_pct = d.retail && d.best_payout != null ? Math.round((d.best_payout - d.retail) / d.retail * 10000) / 100 : null;
  const bbp = d.bb_stock?.price;
  d.margin_bb = bbp != null && d.best_payout != null ? Math.round((d.best_payout - bbp) * 100) / 100 : null;
  const ends = open.map(o => o.ends_at).filter(Boolean); const etas = open.map(o => o.eta_full_at).filter(Boolean);
  d.next_end_at = ends.length ? Math.min(...ends) : null;
  d.next_eta_full_at = etas.length ? Math.min(...etas) : null;
  d.gone_at = null;

  // change events vs previous run
  const ev = (pd?.events || []).filter(e => now - e.at < EVENT_TTL);
  const push = (t, extra) => ev.push({ at: now, t, ...extra });
  if (!pd) {
    if (seen && now - seen[1] < 6 * 3600) { /* brief dropout from the board, not news */ }
    else if (prevCount) push(d.returned ? 'returned' : 'new_deal', {});
    if (!seen) newDeals++;
  }
  else {
    const prevByGroup = new Map(); for (const o of pd.offers || []) if (!prevByGroup.has(o.group) || (o.payout ?? 0) > (prevByGroup.get(o.group).payout ?? 0)) prevByGroup.set(o.group, o);
    const curByGroup = new Map(); for (const o of d.offers) if (!curByGroup.has(o.group) || (o.payout ?? 0) > (curByGroup.get(o.group).payout ?? 0)) curByGroup.set(o.group, o);
    for (const [g, o] of curByGroup) {
      const po = prevByGroup.get(g);
      if (!po) { push('new_offer', { group: g, to: o.payout }); continue; }
      if (po.payout != null && o.payout != null && Math.abs(o.payout - po.payout) >= 0.5) push(o.payout > po.payout ? 'payout_up' : 'payout_down', { group: g, from: po.payout, to: o.payout });
      const wasOpen = po.available && !(po.capacity && po.capacity.full), nowOpen = isOpen(o);
      if (wasOpen && !nowOpen) push('offer_closed', { group: g }); else if (!wasOpen && nowOpen) push('offer_reopened', { group: g });
    }
    for (const g of prevByGroup.keys()) if (!curByGroup.has(g)) push('offer_removed', { group: g });
    if (pd.retail != null && d.retail != null && Math.abs(pd.retail - d.retail) >= 0.5) push('retail', { from: pd.retail, to: d.retail });
    const ps = pd.bb_stock?.status, cs = d.bb_stock?.status;
    if (ps !== cs && cs) push('bb_stock', { to: cs });
    if (pd.bb_stock?.price != null && bbp != null && Math.abs(pd.bb_stock.price - bbp) >= 0.5) push('bb_price', { from: pd.bb_stock.price, to: bbp });
  }
  d.events = ev.slice(-EVENT_KEEP);
  d.changed_at = d.events.length ? Math.max(...d.events.map(e => e.at)) : (pd?.changed_at ?? null);
  if (d.events.some(e => e.at === now)) changedDeals++;

  d.offers.forEach(o => groups.add(o.group)); d.retailers.forEach(r => retailerNames.add(r.name));
}

// deals that vanished: keep for 48 h, flagged gone, so a watchlist can show them
const gone = [];
const prevGone = new Map([...prevDeals, ...(prev.gone || []).filter(g => g && g.id).map(g => [g.id, g])]);   // carry earlier gone deals too
for (const [id, pd] of prevGone) {
  if (byId.has(id)) continue;
  const goneAt = pd.gone_at ?? now;
  if (now - goneAt > GONE_TTL) continue;
  gone.push({ ...pd, gone_at: goneAt, open_offers: 0, best_payout: null, best_group: null, margin: null, margin_pct: null, margin_bb: null, next_end_at: null, next_eta_full_at: null, returned: false });
}
for (const id of Object.keys(seenIndex)) if (now - seenIndex[id][1] > SEEN_TTL) delete seenIndex[id];

const deals = [...byId.values()].sort((a, b) => (b.posted || 0) - (a.posted || 0));
const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

if (!deals.length) {
  if (prev.deals && prev.deals.length) {
    prev.errors = errors; prev.warnings = warnings; prev.last_attempt = now;
    writeFileSync(outPath, JSON.stringify(prev)); log('no deals collected; republishing previous file with errors'); process.exit(0);
  }
  log('no deals collected and no previous file'); process.exit(1);
}
// source "updated" is either relative text ("17 mins ago"), an epoch (s or ms) or an ISO string
const srcUpdatedAt = (() => {
  const u = rh.updated_text; if (u == null) return null;
  const n = Number(u);
  if (Number.isFinite(n) && n > 1e9) return Math.floor(n > 1e11 ? n / 1000 : n);
  const iso = isoToTs(u); if (iso) return iso;
  const rel = relAgo(u); return rel != null ? now - rel : null;
})();
const out = {
  version: 4, generated: now, generated_iso: new Date(now * 1000).toISOString(), last_attempt: now, count: deals.length,
  new_deals: newDeals, changed_deals: changedDeals,
  groups: [...groups].sort(coll.compare), retailers: [...retailerNames].sort(coll.compare),
  sources: { refundhunter: { url: fetchedUrl, parser, updated_text: rh.updated_text, source_updated_at: srcUpdatedAt, src_count: rh.src_count, src_groups: rh.src_groups } },
  errors, warnings, deals, gone, seen_index: seenIndex,
};
writeFileSync(outPath, JSON.stringify(out));
log(`wrote ${outPath} (${deals.length} deals, ${groups.size} groups, ${newDeals} new, ${changedDeals} changed, ${gone.length} gone)`);
