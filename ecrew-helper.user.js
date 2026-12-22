// ==UserScript==
// @name         Bidline Ranker eCrew helper
// @namespace    https://v1-cut.github.io/BidlineRanker/
// @version      1.11.1
// @description  On eCrew's Bidline Bidding page: export the package's lines, put your Bidline Ranker list into the Selection boxes for you to check and save, and watch the bid triangle. Never saves a bid itself.
// @match        https://aims.atlasair.com/eCrew/*
// @match        https://v1-cut.github.io/BidlineRanker/*
// @run-at       document-idle
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      api.github.com
// @inject-into  content
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-helper.user.js
// ==/UserScript==

/*
 * What this does and does not do
 * ------------------------------
 * - Runs only in the Bidline Bidding frame (/eCrew/BidlineBidding/), inside the signed-in page.
 *   It never signs in, and it never presses Save Bid, Clear Selections or anything else of eCrew's.
 * - "Fill boxes" changes the Selection numbers on screen only. Nothing reaches eCrew until you
 *   press eCrew's own Save Bid. "Undo fill" puts back what was on screen before.
 * - The page's ClearSelections() POSTs an empty bid, so this script never calls it, nor Bid(),
 *   SaveBids(), ConfirmNotification, WillingToFly or ReplaceGDO.
 * - "Download pairings" asks RetrieveFLT1 for each trip's read-only details link and saves that
 *   page as PDFs, as Pairing Saver does.
 * - The triangle is read with GetTriangle?refresh=false (read only). Its rows hold other crew's
 *   names; only line numbers and counts are kept or copied.
 * - State is kept in IndexedDB, because eCrew's logout clears localStorage.
 *
 * Ranker <-> eCrew without copy and paste
 * ---------------------------------------
 * The script runs on both sites. Its own storage (GM.getValue / GM.setValue) is shared between
 * them, in Tampermonkey and in the Userscripts app alike, so it carries two values across:
 *   bid  {list, n, month, year, at}  written by the Ranker, read on the bidding page
 *   tri  {at, period, pos, of, ahead, aheadBid, pred, taken, mine}  the other way round
 * Line numbers and counts only: never crew names. The pages talk to this bridge with DOM events
 * (blr:to-bridge / blr:to-page, JSON strings), because the page code runs in the page's own
 * world and only the bridge can reach the script's storage.
 *
 * Across devices (optional, set up once per device)
 * -------------------------------------------------
 * The same two values are also kept as bidline-ranker/bid.json and bidline-ranker/tri.json in a
 * private GitHub repository (default v1-cut/pairing-inbox, Pairing Saver's drop box; its Mac puller
 * only touches inbox/). So the Mac Studio's triangle reads reach the Ranker on every device, and a
 * list ranked on one device reaches eCrew on another. The newer `at` wins. The token is typed in
 * by the user, kept only in this script's storage and sent only to api.github.com. Use a
 * fine-grained token for that one repository, Contents: read and write.
 */
(function bridge() {
  'use strict';
  if (window.top !== window && !/^\/eCrew\/BidlineBidding/i.test(location.pathname)) return;
  const onEcrew = /^\/eCrew\/BidlineBidding/i.test(location.pathname) && location.hostname === 'aims.atlasair.com';
  const onRanker = location.hostname === 'v1-cut.github.io' && /^\/BidlineRanker\//.test(location.pathname);
  if (!onEcrew && !onRanker) return;
  const G = typeof GM !== 'undefined' && GM && GM.getValue ? GM : null;
  const get = k => G ? G.getValue(k) : Promise.resolve(typeof GM_getValue === 'function' ? GM_getValue(k) : undefined);
  const set = (k, v) => G ? G.setValue(k, v) : Promise.resolve(typeof GM_setValue === 'function' ? GM_setValue(k, v) : undefined);
  const toPage = m => document.dispatchEvent(new CustomEvent('blr:to-page', { detail: JSON.stringify(m) }));
  const KEYS = ['bid', 'tri', 'pack', 'prefs', 'sess']; // pack = the month's bid files as parsed by the Ranker (lines and credit values, no names)
  const parse = s => { try { return s == null ? null : JSON.parse(s); } catch (x) { return null; } };
  const local = async k => parse(await get(k));
  const newer = (a, b) => !!(a && a.at && (!b || !b.at || a.at > b.at));

  // ---- GitHub copy, for other devices ----
  const xhrFn = G && G.xmlHttpRequest ? G.xmlHttpRequest.bind(G) : (typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null);
  const REPO_OK = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
  const DIR = 'bidline-ranker';
  function github(method, url, token, body, accept) {
    return new Promise((res, rej) => {
      if (!/^https:\/\/api\.github\.com\//.test(url)) return rej(new Error('blocked'));
      const headers = { Authorization: 'Bearer ' + token, Accept: accept || 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
      if (!xhrFn) return fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }).then(r => r.text().then(text => res({ status: r.status, text })), () => rej(new Error('Could not reach GitHub.')));
      xhrFn({ method, url, data: body ? JSON.stringify(body) : undefined, timeout: 30000, headers,
        onload: r => res({ status: r.status, text: r.responseText || '' }), onerror: () => rej(new Error('Could not reach GitHub.')), ontimeout: () => rej(new Error('GitHub did not answer in time.')) });
    });
  }
  const msgOf = r => { try { return JSON.parse(r.text).message || ('HTTP ' + r.status); } catch (e) { return 'HTTP ' + r.status; } };
  const fromB64 = b => new TextDecoder().decode(Uint8Array.from(atob(String(b).replace(/\s+/g, '')), c => c.charCodeAt(0)));
  const toB64 = s => { const u = new TextEncoder().encode(s); let x = ''; for (const c of u) x += String.fromCharCode(c); return btoa(x); };
  const conf = async () => { const repo = (await get('syncRepo')) || '', token = (await get('syncToken')) || ''; return repo && token ? { repo, token } : null; };
  let SYNC = { on: false, repo: '', err: '', at: '' };
  const status = () => toPage({ t: 'sync', v: SYNC });
  async function remoteGet(c, k) {
    const r = await github('GET', `https://api.github.com/repos/${c.repo}/contents/${DIR}/${k}.json?t=${Date.now()}`, c.token);
    if (r.status === 404) return { v: null, sha: null };
    if (r.status !== 200) throw new Error('GitHub: ' + msgOf(r));
    const j = JSON.parse(r.text);
    if (j.content || !j.size) return { v: parse(fromB64(j.content || '')), sha: j.sha };
    // Over 1 MB the contents API leaves content out; fetch the file itself.
    const raw = await github('GET', `https://api.github.com/repos/${c.repo}/contents/${DIR}/${k}.json?t=${Date.now()}`, c.token, null, 'application/vnd.github.raw+json');
    if (raw.status !== 200) throw new Error('GitHub: ' + msgOf(raw));
    return { v: parse(raw.text), sha: j.sha };
  }
  let chain = Promise.resolve(); // one GitHub write at a time
  function remotePut(k, v) {
    chain = chain.then(async () => {
      const c = await conf(); if (!c) return;
      try {
        const cur = await remoteGet(c, k);
        if (cur.v && !newer(v, cur.v)) return;
        const body = { message: `Bidline Ranker: ${k} ${v.at}`, content: toB64(JSON.stringify(v)) };
        if (cur.sha) body.sha = cur.sha;
        const r = await github('PUT', `https://api.github.com/repos/${c.repo}/contents/${DIR}/${k}.json`, c.token, body);
        if (r.status !== 200 && r.status !== 201) throw new Error('GitHub: ' + msgOf(r));
        SYNC = { on: true, repo: c.repo, err: '', at: new Date().toISOString() }; status();
      } catch (e) { SYNC = { on: true, repo: c.repo, err: String(e.message || e), at: SYNC.at }; status(); }
    });
    return chain;
  }
  const lastPull = {};
  async function remotePull(k, force) {
    const c = await conf(); if (!c) return;
    if (!force && Date.now() - (lastPull[k] || 0) < (k === 'pack' ? 300e3 : 20e3)) return; // the files change once a month
    lastPull[k] = Date.now();
    try {
      const { v } = await remoteGet(c, k);
      if (newer(v, await local(k))) { await set(k, JSON.stringify(v)); toPage({ t: 'changed', k }); }
      SYNC = { on: true, repo: c.repo, err: '', at: new Date().toISOString() }; status();
    } catch (e) { SYNC = { on: true, repo: c.repo, err: String(e.message || e), at: SYNC.at }; status(); }
  }
  async function setup() {
    const cur = (await get('syncRepo')) || '';
    const repo = (prompt('Sync across devices: your private GitHub repository, as owner/name', cur || 'v1-cut/pairing-inbox') || '').trim();
    if (!repo) return;
    if (!REPO_OK.test(repo)) { alert('That is not owner/name. Nothing was stored.'); return; }
    const token = (prompt(`GitHub token for ${repo} (fine-grained, this repository only, Contents: read and write).` + (cur ? ' Leave empty to keep the one already stored.' : ''), '') || '').trim() || (await get('syncToken')) || '';
    if (!token) return;
    try {
      const r = await github('GET', `https://api.github.com/repos/${repo}`, token);
      if (r.status !== 200) throw new Error(`GitHub did not accept that for ${repo}: ${msgOf(r)}`);
      if (JSON.parse(r.text).private === false) throw new Error(`${repo} is public. Use a private repository; nothing was stored.`);
      await set('syncRepo', repo); await set('syncToken', token);
      SYNC = { on: true, repo, err: '', at: '' }; status();
      // What is already shared wins: a device joining must not overwrite the other devices' values.
      // Settings changed here before joining carry later times than the shared ones, so the shared
      // settings are marked `joined`: the Ranker on this device takes them whatever the times say.
      for (const k of KEYS) { const { v: rv } = await remoteGet({ repo, token }, k); if (rv) { if (k === 'prefs') rv.joined = new Date().toISOString(); await set(k, JSON.stringify(rv)); toPage({ t: 'changed', k }); } else { const v = await local(k); if (v) remotePut(k, v); } }
    } catch (e) { alert(String(e.message || e)); }
  }
  async function stopSync() { await set('syncRepo', ''); await set('syncToken', ''); SYNC = { on: false, repo: '', err: '', at: '' }; status(); }

  document.addEventListener('blr:to-bridge', async e => {
    let m; try { m = JSON.parse(e.detail); } catch (x) { return; }
    if (!m) return;
    if (m.t === 'sync-setup') return setup();
    if (m.t === 'sync-stop') return stopSync();
    if (m.t === 'sync-status') { const c = await conf(); SYNC.on = !!c; SYNC.repo = c ? c.repo : ''; return status(); }
    if (!KEYS.includes(m.k)) return;
    if (m.t === 'set') {
      // A Ranker's first send after opening is only a default: it never replaces a list that already
      // exists here or on another device.
      if (m.v && m.v.initial) {
        if (await local(m.k)) return;
        const c = await conf();
        if (c) { try { if ((await remoteGet(c, m.k)).v) return; } catch (x) { return; } }
      }
      if (newer(m.v, await local(m.k)) || !m.v || !m.v.at) await set(m.k, JSON.stringify(m.v));
      if (m.v && m.v.at) remotePut(m.k, m.v);
    } else if (m.t === 'get') {
      // Nothing here yet but sync is on: fetch the shared copy before answering, so a new device
      // sees the other devices' value instead of taking its own for the only one.
      if (!(await local(m.k)) && await conf()) await Promise.race([remotePull(m.k, true), new Promise(r => setTimeout(r, 6000))]);
      toPage({ t: 'val', id: m.id, k: m.k, v: await local(m.k) });
      remotePull(m.k); // a newer copy from another device arrives as a 'changed' event
    }
  });
  // A change made in another tab of this browser (the Ranker open beside eCrew) is passed on at once,
  // instead of waiting for the panel's next minute check (CJ's bid lagged a quick re-rank, 17DEC26).
  try { if (typeof GM_addValueChangeListener === 'function') for (const k of KEYS) GM_addValueChangeListener(k, (n, o, v, remote) => { if (remote) toPage({ t: 'changed', k }); }); } catch (e) { }
  const ready = () => toPage({ t: 'ready', v: '1.11.1' });
  if (onRanker) {
    // The Ranker has its own code for this; the bridge only answers it, and says it is here.
    ready(); document.addEventListener('blr:hello', ready);
    return;
  }
  // eCrew: run the panel in the page's own world, where eCrew's globals live.
  if (window.__blrHelper) return;
  window.__blrHelper = true;
  hidePS(window);
  let up = false;
  document.addEventListener('blr:page-up', () => { up = true; }, { once: true });
  const s = document.createElement('script');
  s.textContent = '(' + pagePart.toString() + ')();';
  const nn = [...document.scripts].map(x => x.nonce || x.getAttribute('nonce')).find(Boolean); // a site that allows only its own scripts by nonce
  if (nn) s.nonce = nn;
  (document.head || document.documentElement).appendChild(s); s.remove();
  // If the page refused the script (a browser or site rule against added scripts), say so on screen
  // rather than showing nothing.
  setTimeout(() => {
    if (up || document.getElementById('blr')) return;
    const d = document.createElement('div');
    d.id = 'blr-blocked';
    d.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:2147483000;max-width:300px;background:#15212c;color:#fff;font:13px/1.4 -apple-system,system-ui,sans-serif;padding:10px 12px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.25)';
    d.textContent = 'Bidline Ranker helper 1.5.2 is running, but this browser stopped it from opening its panel on this page.';
    document.body.appendChild(d);
    console.warn('[Bidline Ranker helper] page part did not start; inline script blocked?');
  }, 4000);
})();

// Hide Pairing Saver's button on the Dashboard while the bidding page is open (user, 16DEC26).
// Only a style rule in the parent page; Pairing Saver itself is untouched and returns when this page goes.
function hidePS(W) {
  try {
    const pd = W.parent !== W && W.parent.document;
    if (pd && !pd.getElementById('blr-hide-ps')) {
      const st = pd.createElement('style'); st.id = 'blr-hide-ps'; st.textContent = '#ps-btn{display:none!important}';
      (pd.head || pd.documentElement).appendChild(st);
      W.addEventListener('pagehide', () => { try { st.remove(); } catch (e) { } });
    }
  } catch (e) { }
}

function pagePart() {
  'use strict';
  if (window.__blrPage) return;
  window.__blrPage = true;

  const W = window;

  document.dispatchEvent(new Event('blr:page-up'));
  const RANKER = 'https://v1-cut.github.io/BidlineRanker/';
  const AUTO_MIN = 15; // triangle auto-refresh, minutes
  const KEEP_MIN = 4, KEEP_MAX = 14; // quiet keep-alive read: a random gap between these, minutes
  const LITE_MIN = 6, LITE_MAX = 15; // Lite switch flick, minutes (CJ's instruction, 18DEC26)
  const finalPathSafe = () => (typeof W.finalPath === 'function' ? W.finalPath() : '/eCrew/BidlineBidding/');

  // ---------------- shared values, through the script's bridge ----------------
  const KV = (() => {
    let n = 0; const wait = {};
    document.addEventListener('blr:to-page', e => {
      let m; try { m = JSON.parse(e.detail); } catch (x) { return; }
      if (m && m.t === 'val' && wait[m.id]) { wait[m.id](m.v); delete wait[m.id]; }
    });
    const send = m => document.dispatchEvent(new CustomEvent('blr:to-bridge', { detail: JSON.stringify(m) }));
    return {
      get: k => new Promise(res => { const id = ++n; wait[id] = res; send({ t: 'get', k, id }); setTimeout(() => { if (wait[id]) { delete wait[id]; res(undefined); } }, 2000); }),
      set: (k, v) => send({ t: 'set', k, v }),
    };
  })();

  // ---------------- session watch (user, 18DEC26) ----------------
  // eCrew signed CJ out overnight on the Mac Studio although the page was open and the keep-alive
  // was reading. This records when the session was last good, when it was found signed out, and
  // any stretch where this page's clock stopped (the computer asleep), and shares that as `sess` so
  // every Ranker can say the triangle has stopped and why. It never signs in.
  let LITE_AT = null;
  const SESS = (() => {
    const since = new Date().toISOString(), iso = ms => new Date(ms).toISOString();
    let lastOk = '', outAt = '', sentAt = 0, beat = Date.now(); const gaps = [];
    setInterval(() => { const now = Date.now(); if (now - beat > 3 * 60e3) gaps.push([iso(beat), iso(now)]); if (gaps.length > 5) gaps.shift(); beat = now; }, 60e3);
    const send = state => { sentAt = Date.now(); KV.set('sess', { at: iso(sentAt), state, since, lastOk, outAt, gaps: gaps.slice() }); };
    return {
      ok() { lastOk = new Date().toISOString(); const was = outAt; outAt = ''; if (was || !sentAt || Date.now() - sentAt > 3600e3) send('in'); },
      isOut: () => !!outAt,
      out() { if (outAt) return; outAt = new Date().toISOString(); send('out'); try { W.top.document.title = '⚠ eCrew signed out'; } catch (e) { document.title = '⚠ eCrew signed out'; } },
    };
  })();

  // ---------------- tiny IndexedDB key/value store ----------------
  const db = (() => {
    let p;
    const open = () => p || (p = new Promise((res, rej) => {
      const r = indexedDB.open('blr-ecrew-helper', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
    const tx = (mode, fn) => open().then(d => new Promise((res, rej) => {
      const t = d.transaction('kv', mode), s = t.objectStore('kv'), q = fn(s);
      t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
    }));
    return {
      get: k => tx('readonly', s => s.get(k)).catch(() => undefined),
      set: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => undefined),
    };
  })();

  // ---------------- page access ----------------
  const ready = () => W.model && W.schedTotals && W.schedTotals.Bids instanceof Map && W.dp_bidding && typeof W.NormalizeSchedulerResources === 'function';
  const json = v => typeof v === 'string' ? JSON.parse(v) : v;
  let PKG = null; // { lines:[ "1781", ... ], set:Set, period:[from,to], window:[from,to], round }
  function pkg() {
    if (PKG) return PKG;
    const m = W.model;
    const rows = json(m.BidLinesRowInfo) || [];
    const lines = rows.map(r => String(r.LineNo)).filter(l => /^\d+$/.test(l) && l !== '0');
    PKG = { lines, set: new Set(lines), period: [m.PeriodStartDisplay, m.PeriodEndDisplay], window: [m.BiddingPeriodStart, m.BiddingPeriodEnd], round: m.Round, awarded: m.AwardedLine };
    return PKG;
  }
  function resourceOf(id) {
    const rs = (W.dp_bidding && W.dp_bidding.resources) || [];
    return rs.find(r => String(r.id) === String(id) || String(r.name) === String(id));
  }
  // Lines eCrew's own SetBID would refuse. Entering them by script would side-step its checks.
  function refusal(id) {
    try { if (W.UIPreferencesModel && W.UIPreferencesModel.AwardedLine) return 'a line is already awarded'; } catch (e) { }
    try {
      const art33 = typeof W.schedTotals.CheckArt33Line === 'function' && W.schedTotals.CheckArt33Line(+id);
      if (art33 && !W.willing2FlyArt33) return 'Art 33 line, and you are not marked willing to fly Art 33';
    } catch (e) { }
    const r = resourceOf(id);
    if (r && r.isVisaCompliance === false) return 'visa compliance';
    return '';
  }

  // ---------------- sector times ----------------
  // ActualLegs start/end are the duty period (report/release), in UTC whatever TimesIn says.
  // STD/STA are only in each trip's `details` table, one row per sector:
  //   [DddDDMmm] flight DEP ARR HH:MM HH:MM
  // The date is left out when the sector is on the same duty day as the one before, so it rolls
  // forward from the previous STA, and STA a day on when it is earlier than STD.
  const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  function detailRows(details) {
    const clean = s => String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;?/gi, ' ').replace(/&amp;/g, '&').replace(/&#94;|&Hat;/g, '^').replace(/\s+/g, ' ').trim();
    const html = String(details || ''), rows = [];
    if (/<tr\b/i.test(html)) {
      for (const tr of html.split(/<tr\b[^>]*>/i).slice(1)) {
        const cells = (tr.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || []).map(clean);
        if (cells.length >= 5) rows.push(cells.length === 5 ? [''].concat(cells) : cells.slice(0, 6));
      }
    } else {
      // No table: fall back to reading the text a row at a time.
      for (const ln of clean(html.replace(/<br\s*\/?>/gi, '\n')).split('\n')) {
        const m = ln.match(/^(?:([A-Z][a-z]{2}\d{2}[A-Z][a-z]{2})\s+)?(\S+)\s+(\*?[A-Z]{3})\s+(\*?[A-Z]{3})\s+(\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})/);
        if (m) rows.push([m[1] || ''].concat(m.slice(2)));
      }
    }
    return rows.filter(r => /^\d{1,2}:\d{2}$/.test(r[4]) && /^\d{1,2}:\d{2}$/.test(r[5]));
  }
  function parseDetails(details, tripStart) {
    const t0 = new Date(tripStart), out = [];
    const ymd = ms => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
    let day = isNaN(t0) ? null : ymd(t0.getTime()), prevSta = null;
    for (const [date, flt, dep, arr, a, b] of detailRows(details)) {
      const dm = date.match(/(\d{2})([A-Z][a-z]{2})/);
      if (dm && dm[2] in MON && !isNaN(t0)) {
        let y = t0.getUTCFullYear();
        if (MON[dm[2]] < t0.getUTCMonth() - 6) y++; else if (MON[dm[2]] > t0.getUTCMonth() + 6) y--;
        day = Date.UTC(y, MON[dm[2]], +dm[1]);
      }
      if (day == null) continue;
      const hm = s => { const [h, m] = s.split(':'); return (+h * 60 + +m) * 6e4; };
      let std = day + hm(a);
      if (!dm && prevSta != null) while (std < prevSta) std += 864e5;
      let sta = ymd(std) + hm(b);
      if (sta < std) sta += 864e5;
      prevSta = sta; day = ymd(sta);
      const iso = ms => new Date(ms).toISOString().slice(0, 16) + 'Z';
      out.push({ flight: flt.replace(/^\*/, ''), dep: dep.replace(/^\*/, ''), arr: arr.replace(/^\*/, ''), std: iso(std), sta: iso(sta), block: Math.round((sta - std) / 36e3) / 100, dh: /\^/.test(flt) || /^\*/.test(dep) ? 1 : 0 });
    }
    return out;
  }
  if (W.__blrTest) W.__blrTest.parseDetails = parseDetails;

  // ---------------- line export (read only) ----------------
  function exportLines() {
    const P = pkg();
    const ev = json(W.model.EventsForScenarios) || [];
    const by = {};
    for (const e of ev) (by[e.resource] = by[e.resource] || []).push(e);
    const d = s => String(s || '').slice(5, 10);
    const out = [['line', 'trips', 'trip_list', 'sectors', 'dh_sectors', 'days_X', 'VTO', 'WORK', 'SCDY']];
    const sec = [['line', 'trip', 'flight', 'dep', 'arr', 'std_utc', 'sta_utc', 'block_h', 'deadhead', 'duty_start_utc', 'duty_end_utc']];
    const full = { source: 'eCrew Bidline Bidding', extractedAt: new Date().toISOString(), period: P.period, biddingWindowUTC: P.window, round: P.round, lines: {} };
    for (const id of P.lines) {
      const es = (by[id] || []).slice().sort((a, b) => String(a.start).localeCompare(String(b.start)));
      const trips = es.filter(e => +e.type === 6);
      const legs = trips.flatMap(e => e.ActualLegs || []);
      const dh = legs.filter(l => /\^/.test(String(l.FlightNumbers || ''))).length;
      const cnt = re => es.filter(e => +e.type !== 6 && re.test(String(e.text || ''))).length;
      out.push([id, trips.length, trips.map(e => `${String(e.text || '').trim()} ${d(e.start)}→${d(e.end)} ${e.AirportCodes || ''}`).join(' | '), legs.length, dh, cnt(/^X\b/), cnt(/^VTO\b/), cnt(/^WORK\b/), es.filter(e => +e.type === 2).length]);
      const z = s => s ? new Date(s).toISOString().slice(0, 16) + 'Z' : '';
      full.lines[id] = es.map(e => {
        const o = { type: +e.type, text: e.text, start: z(e.start), end: z(e.end), airports: e.AirportCodes, flights: e.FlightNumbers, duties: (e.ActualLegs || []).map(l => [l.AirportCodes, l.FlightNumbers, z(l.start), z(l.end)]) };
        if (+e.type === 6) {
          o.sectors = parseDetails(e.details, e.start);
          // Each sector's duty period: the ActualLeg whose window holds its STD.
          const duty = (e.ActualLegs || []).map(l => [new Date(l.start).getTime(), new Date(l.end).getTime(), z(l.start), z(l.end)]);
          for (const s of o.sectors) {
            const t = new Date(s.std).getTime(), d = duty.find(x => t >= x[0] && t <= x[1]) || [];
            sec.push([id, String(e.text || '').trim().split(/\s+/)[0], s.flight, s.dep, s.arr, s.std, s.sta, s.block.toFixed(2), s.dh, d[2] || '', d[3] || '']);
          }
        }
        return o;
      });
    }
    const q = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v;
    const tag = String(P.period[0] || '').replace(/\D/g, '').slice(0, 8) || 'lines';
    download(`ecrew-lines-${tag}.csv`, out.map(r => r.map(q).join(',')).join('\n'), 'text/csv');
    // One download at a time: some browsers drop a second one fired behind an open save prompt.
    setTimeout(() => download(`ecrew-sectors-${tag}.csv`, sec.map(r => r.map(q).join(',')).join('\n'), 'text/csv'), 1500);
    setTimeout(() => download(`ecrew-lines-${tag}.json`, JSON.stringify(full), 'application/json'), 3000);
    return { lines: P.lines.length, sectors: sec.length - 1 };
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  // ---------------- bid list ----------------
  let LIST = [];   // the pasted ranked list (strings), in order
  let UNDO = null; // Map snapshot taken just before the last fill
  function parseList(text) {
    const seen = new Set(), dup = [], list = [];
    for (const m of String(text || '').matchAll(/\b\d{4}\b/g)) { const id = m[0]; if (seen.has(id)) dup.push(id); else { seen.add(id); list.push(id); } }
    return { list, dup };
  }
  function plan() {
    const P = pkg(), n = Math.max(0, Math.min(LIST.length, Math.floor(+$('#blr-n').value || 0)));
    const want = LIST.slice(0, n), enter = [], skip = [];
    for (const id of want) {
      if (!P.set.has(id)) { skip.push([id, 'not in this bid package']); continue; }
      const why = refusal(id); if (why) { skip.push([id, why]); continue; }
      enter.push(id);
    }
    return { n, enter, skip, missing: P.lines.filter(id => !want.includes(id)) };
  }
  // eCrew lists, sorts (Sort By Selection) and saves the Map in the order its entries were added,
  // not by the numbers in the boxes (17DEC26: 1846 read 4 but saved 6th). So "on screen" is the
  // Map's own order, and it only counts as right when that order and the numbers agree.
  function screenBids() { return [...W.schedTotals.Bids.keys()].map(String); }
  function numbersMatchOrder() { const e = [...W.schedTotals.Bids.entries()]; return e.every((x, i) => +x[1] === i + 1); }
  function repaint() {
    const el = document.querySelector('.selection_input');
    W.NormalizeSchedulerResources(W.dp_bidding, W.schedTotals.Bids, el, 1);
    if (typeof W.dp_bidding.update === 'function') W.dp_bidding.update();
  }
  function fill(list) {
    const B = W.schedTotals.Bids;
    UNDO = new Map(B);
    B.clear();
    list.forEach((id, i) => W.schedTotals.SetBids(+id, i + 1)); // added top down: the order eCrew saves
    repaint();
    // With Sort By Selection on, let eCrew re-sort the rows itself (display only, nothing is sent).
    try { const sw = W.$$ && W.$$('sortBySelectedLineSwt'); if (sw && sw.getValue() && typeof W.SortByLineSelection === 'function') W.SortByLineSelection(true); } catch (e) { }
    const got = screenBids();
    return got.length === list.length && got.every((id, i) => id === list[i]) && numbersMatchOrder();
  }
  function undo() {
    if (!UNDO) return false;
    const B = W.schedTotals.Bids; B.clear();
    [...UNDO.entries()].sort((a, b) => a[1] - b[1]).forEach(([id, p]) => W.schedTotals.SetBids(id, p));
    UNDO = null; repaint(); return true;
  }

  // ---------------- triangle (read only) ----------------
  let TRI = null, PREV = null, timer = null;
  async function triangle() {
    const base = typeof W.finalPath === 'function' ? W.finalPath() : '/eCrew/BidlineBidding/';
    const res = await fetch(base + 'GetTriangle?refresh=false', { credentials: 'include', headers: { Accept: 'application/json' } });
    const text = await res.text();
    if (!res.ok) throw new Error('eCrew answered ' + res.status + (res.status >= 500 ? ' (busy in the bidding window; try again shortly)' : ''));
    if (/<html/i.test(text)) throw new Error('eCrew sent a web page instead of data: the session has probably expired. Sign in again.');
    // The reply can come back JSON-encoded twice, and its data list as a JSON string: unwrap both.
    let o = JSON.parse(text);
    for (let i = 0; i < 3 && typeof o === 'string'; i++) o = JSON.parse(o);
    let data = o && o.data;
    for (let i = 0; i < 3 && typeof data === 'string'; i++) data = JSON.parse(data);
    if (!Array.isArray(data)) throw new Error('The triangle reply had no list of crew (' + (o ? typeof o.data : typeof o) + ').');
    const rows = data.slice().sort((a, b) => a.IDX - b.IDX);
    // Find the viewer's row: by crew id (trimmed, leading zeros ignored), else by seniority number.
    const norm = v => String(v == null ? '' : v).trim().replace(/^0+(?=\d)/, '').toUpperCase();
    const u = norm(o.user), sn = norm(o.senior);
    const me = (u && rows.find(r => norm(r.CrewID) === u))
      || (sn && rows.find(r => norm(r.SENIOR) === sn))
      || (u && rows.find(r => Object.keys(r).some(k => /crew|emp|id$/i.test(k) && norm(r[k]) === u)));
    if (!me) throw new Error(`Could not find you on the triangle (${rows.length} rows; eCrew gave user ${o.user ? 'id' : 'nothing'}, seniority ${o.senior != null ? o.senior : 'none'}).`);
    const ahead = rows.filter(r => r.IDX < me.IDX);
    const pick = v => (v && v !== '-1' && v !== -1) ? String(v) : '';
    const split = s => String(s || '').split(/[,\s]+/).filter(x => /^\d+$/.test(x));
    // Names and crew ids stay here; only line numbers and counts leave this function.
    let casc = null; try { casc = cascade(ahead, pkg().lines, split); } catch (e) { }
    return { casc,
      at: new Date().toISOString(), period: pkg().period, window: pkg().window, awarded: pkg().awarded ? String(pkg().awarded) : '', // window = bidding opens/closes, ISO UTC
      pos: me.IDX, of: rows.length, ahead: ahead.length, aheadBid: ahead.filter(r => String(r.BidsStr || '').trim()).length,
      taken: [...new Set(ahead.map(r => pick(r.PredBid)).filter(Boolean))],
      pred: pick(me.PredBid), mine: split(me.BidsStr),
    };
  }
  // Bid cascade (user, 17DEC26): replay the crew ahead in seniority order many times. Those who have
  // bid take the first line on their list still free; those who haven't (yet) bid, with chance P_BID,
  // take a free line in proportion to how strongly the crew who have bid want it. Each run leaves a set
  // of lines gone before your turn; the Ranker reads your award chances off these. Only line numbers
  // leave here: each run is a bitset over the package lines.
  function cascade(ahead, pkgLines, split) {
    const lines = pkgLines.map(String), ix = new Map(lines.map((l, i) => [l, i])), L = lines.length;
    const lists = ahead.map(r => split(r.BidsStr).map(l => ix.get(l)).filter(i => i != null));
    const w = new Float64Array(L).fill(0.05);
    for (const li of lists) li.forEach((i, k) => { w[i] += 1 / (1 + k); });
    let seed = 20261217; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const N = 400, P_BID = 0.85, bits = [];
    for (let n = 0; n < N; n++) {
      const gone = new Uint8Array(L);
      for (const li of lists) {
        if (li.length) { const i = li.find(i => !gone[i]); if (i != null) gone[i] = 1; continue; }
        if (rnd() >= P_BID) continue;
        let tot = 0; for (let i = 0; i < L; i++) if (!gone[i]) tot += w[i];
        let r = rnd() * tot;
        for (let i = 0; i < L; i++) { if (gone[i]) continue; r -= w[i]; if (r <= 0) { gone[i] = 1; break; } }
      }
      const by = new Uint8Array(Math.ceil(L / 8)); for (let i = 0; i < L; i++) if (gone[i]) by[i >> 3] |= 1 << (i & 7);
      let b = ''; for (const c of by) b += String.fromCharCode(c); bits.push(btoa(b));
    }
    return { lines, n: N, pBid: P_BID, unbid: lists.filter(l => !l.length).length, bits };
  }
  function likely(t, list) { const tk = new Set(t.taken); return list.find(id => !tk.has(id)) || ''; }
  function statusLine(t) {
    const o = { at: t.at, period: t.period, window: t.window, awarded: t.awarded, casc: t.casc, pos: t.pos, of: t.of, ahead: t.ahead, aheadBid: t.aheadBid, pred: t.pred, taken: t.taken, mine: t.mine };
    return 'BLR-TRI1 ' + JSON.stringify(o);
  }

  // ---------------- pairing PDFs for the lines that matter ----------------
  // Each bid period CJ keeps the pairings of the top 10 lines, and, when the likely award is lower
  // than 10th, that line and the next 3 on the list. Every trip is saved as a UTC and a local-time
  // PDF of eCrew's own pairing details page, laid out as Pairing Saver does, all in one zip:
  //   Bid JAN27/01 L1821/Pairing UTC 06JAN27 A1071.pdf  (and the LCL twin)
  // RetrieveFLT1 only returns a link to a read-only details page.
  const TOP = 10, NEXT = 3;
  const MMM = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const pad2 = n => String(n).padStart(2, '0');
  const tr = v => String(v == null ? '' : v).trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // A bid month is not a calendar month (FEB27 runs 31JAN-01MAR), so the month is read from the middle of the period.
  function bidTag() {
    const d = x => { const m = String(x || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? Date.UTC(+m[3], +m[1] - 1, +m[2]) : NaN; };
    const [a, b] = pkg().period.map(d), mid = new Date(isNaN(b) ? a + 14 * 864e5 : (a + b) / 2);
    return isNaN(a) ? 'BID' : MMM[mid.getUTCMonth()] + String(mid.getUTCFullYear()).slice(2);
  }
  function pairingTargets(list, t) {
    const out = list.slice(0, TOP).map((id, i) => ({ id, rank: i + 1 }));
    const lk = t ? likely(t, list) : '', at = lk ? list.indexOf(lk) : -1;
    if (at >= TOP) list.slice(at, at + 1 + NEXT).forEach((id, j) => out.push({ id, rank: at + j + 1, likely: j === 0 }));
    return out;
  }
  // A crew day runs 07:00z to 06:59z: a report before 07:00z belongs to the day before.
  function tripDay(start) { const d = new Date(new Date(start).getTime() - 7 * 36e5); return pad2(d.getUTCDate()) + MMM[d.getUTCMonth()] + String(d.getUTCFullYear()).slice(2); }
  function tripsFor(id) {
    const ev = EVENTS();
    return (ev[id] || []).filter(e => +e.type === 6 && e.id && e.StartDay != null).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }
  let EV = null;
  function EVENTS() {
    if (EV) return EV;
    EV = {};
    for (const e of json(W.model.EventsForScenarios) || []) (EV[e.resource] = EV[e.resource] || []).push(e);
    return EV;
  }
  function flt1(e, tm) {
    const fn = W.eval('typeof EcallUrlAsync === "function" ? EcallUrlAsync : null');
    if (!fn) throw new Error('This eCrew page has no EcallUrlAsync; it may have changed.');
    const params = { DutyNo: Number(String(e.id).split('_')[3]), DutyDay: e.StartDay, RouteVer: 0, TimesIn: tm, EC: 9 };
    return new Promise((res, rej) => {
      fn('/eCrew/BidlineBidding/RetrieveFLT1', params, 'post',
        r => Promise.resolve(r && typeof r.text === 'function' ? r.text() : r).then(x => res(String(x).replace(/^"|"$/g, ''))),
        er => rej(new Error('RetrieveFLT1 ' + ((er && er.status) || '') + ' ' + ((er && er.responseText) || '').slice(0, 120))), null, null);
    });
  }
  async function openDetails(url) {
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;left:-20000px;top:0;width:1400px;height:3000px;border:0';
    fr.src = new URL(url, location.href).href;
    document.body.appendChild(fr);
    for (let i = 0; i < 80; i++) {
      await sleep(500);
      try {
        const g = fr.contentWindow;
        if (g.model && g.model.Sectors && g.$$ && g.$$('mainscr') && g.$$('OKdetailsGrid') && g.$$('OKdetailsGrid').count() >= g.model.Sectors.length) {
          try { g.SetHeights(9999); } catch (e) { }
          await sleep(900);
          return { g, close: () => fr.remove() };
        }
      } catch (e) { }
    }
    fr.remove();
    throw new Error('The pairing details page did not load.');
  }
  function scrapeDetails(g) {
    const d = g.document, view = g.$$('mainscr').$view, root = view.getBoundingClientRect(), items = [];
    const w = d.createTreeWalker(view, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
      const str = n.nodeValue.replace(/\s+/g, ' ').trim(); if (!str) continue;
      const cs = g.getComputedStyle(n.parentElement);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const r = d.createRange(); r.selectNodeContents(n);
      const q = [...r.getClientRects()].filter(x => x.width > 0 && x.height > 0); if (!q.length) continue;
      items.push({ x: q[0].left - root.left, y: q[0].top - root.top, size: parseFloat(cs.fontSize) || 12, bold: (parseInt(cs.fontWeight, 10) || 400) >= 600, str });
    }
    let zone = '';
    try { const b = g.$$('TimezoneBtn'); zone = tr(b.config.label || (b.getValue && b.getValue()) || ''); } catch (e) { }
    return { items, width: root.width, zone };
  }
  function detailsPdf(g, kind, name) {
    const s = scrapeDetails(g), texts = s.items.map(i => i.str);
    if (kind === 'UTC' && !/^UTC$/i.test(s.zone)) throw new Error(`expected the UTC page, eCrew showed "${s.zone}"`);
    if (kind === 'LCL' && (/^UTC$/i.test(s.zone) || !s.zone)) throw new Error(`expected the local-time page, eCrew showed "${s.zone}"`);
    for (const h of ['Flight', 'DEP', 'ARR', 'STD', 'STA']) if (!texts.includes(h)) throw new Error(`the details page has no "${h}" column`);
    const legs = (g.model.Sectors || []).map(x => tr(x.Flight)).filter(Boolean);
    for (const fl of legs) if (!texts.includes(fl)) throw new Error(`flight ${fl} is missing from the details page`);
    const cap = g.model.UtcScreenCaption || g.model.LStationScreenCaption || '';
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';
    const pages = layoutDetails(s.items, s.width, { title: cap, subtitle: (kind === 'UTC' ? 'All times UTC' : `All times local (${s.zone})`) + `     ${name}`, footer: `Saved from AIMS eCrew (bid package) by Bidline Ranker helper on ${stamp}` });
    return { bytes: makePdf(pages, { title: name }), flights: legs };
  }
  async function pairingPdfs(targets, say) {
    const tag = bidTag(), files = [], errors = [];
    for (const tg of targets) {
      const dir = `Bid ${tag}/${pad2(tg.rank)} L${tg.id}`;
      const trips = tripsFor(tg.id).filter(e => /^[A-Z]+\d*/.test(tr(e.text)));
      if (!trips.length) { errors.push(`L${tg.id}: no trips on this line`); continue; }
      for (const e of trips) {
        const code = tr(e.text).split(/\s+/)[0], day = tripDay(e.start);
        for (const [kind, tm] of [['UTC', 0], ['LCL', 2]]) {
          const name = `Pairing ${kind} ${day} ${code}.pdf`;
          say(`L${tg.id} ${code} ${kind}…`);
          let pg = null;
          try {
            const url = await flt1(e, tm);
            if (!/\/AIMS\/OKDetails\/Main\?/.test(url) || !new RegExp(`[?&]tm=${tm}(&|$)`).test(url)) throw new Error('unexpected details link');
            pg = await openDetails(url);
            files.push([`${dir}/${name}`, detailsPdf(pg.g, kind, name).bytes]);
          } catch (er) { errors.push(`L${tg.id} ${code} ${kind}: ${er.message || er}`); }
          finally { if (pg) pg.close(); }
        }
      }
    }
    if (errors.length) files.push([`Bid ${tag}/problems.txt`, errors.join('\n') + '\n']);
    return { files, errors, tag };
  }

  // ---- minimal PDF and layout, as in Pairing Saver (v1-cut/PairingSaver) ----
  const WIN = { '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '…': 0x85, '€': 0x80 };
  function pdfText(s) {
    let o = '';
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (WIN[ch]) c = WIN[ch]; else if (c === 0xA0) c = 0x20; else if (c < 0x20 || (c > 0x7E && c < 0xA1) || c > 0xFF) c = 0x3F;
      const k = String.fromCharCode(c);
      o += (k === '\\' || k === '(' || k === ')') ? '\\' + k : k;
    }
    return o;
  }
  const f2 = n => (Math.round(n * 100) / 100).toString();
  function makePdf(pages, meta = {}, Wd = 595.28, H = 841.89) {
    const objs = [], add = b => { objs.push(b); return objs.length; };
    const catalog = add(''), pagesObj = add('');
    const fReg = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const fBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of pages) {
      let s = '';
      if (p.rules && p.rules.length) { s += '0.82 G 0.4 w\n'; for (const r of p.rules) s += `${f2(r.x1)} ${f2(r.y)} m ${f2(r.x2)} ${f2(r.y)} l S\n`; }
      s += '0 g\n';
      for (const x of p.texts) s += `BT /${x.bold ? 'F2' : 'F1'} ${f2(x.size)} Tf ${f2(x.x)} ${f2(x.y)} Td (${pdfText(x.str)}) Tj ET\n`;
      const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${f2(Wd)} ${f2(H)}] /Resources << /Font << /F1 ${fReg} 0 R /F2 ${fBold} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title (${pdfText(meta.title || '')}) /Producer (Bidline Ranker helper) /Creator (Bidline Ranker helper) >>`);
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offs = [];
    objs.forEach((b, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
    return bytes;
  }
  function layoutDetails(items, width, opts = {}) {
    const Wd = 595.28, H = 841.89, M = 28, TOPM = 62, BOTTOM = 30, list = [];
    for (const it of [...items].sort((a, b) => (a.size || 12) - (b.size || 12))) {
      if (!it.str) continue;
      if (list.some(o => o.str === it.str && Math.abs(o.x - it.x) <= 3 && Math.abs(o.y - it.y) <= 3)) continue;
      list.push(it);
    }
    list.sort((a, b) => a.y - b.y || a.x - b.x);
    const scale = Math.min(0.75, (Wd - 2 * M) / Math.max(width, 1)), perPage = (H - TOPM - BOTTOM) / scale, rows = [];
    for (const it of list) { const r = rows[rows.length - 1]; if (r && it.y - r.y <= 8) r.items.push(it); else rows.push({ y: it.y, items: [it] }); }
    const pages = []; let page = null, startY = 0;
    for (const r of rows) {
      if (!page || r.y + 20 - startY > perPage) { page = { texts: [], rules: [] }; pages.push(page); startY = r.y - 4; }
      for (const it of r.items) { const size = (it.size || 12) * scale; page.texts.push({ x: M + it.x * scale, y: H - TOPM - (it.y - startY) * scale - size * 0.9, size, bold: !!it.bold, str: it.str }); }
    }
    if (!pages.length) pages.push({ texts: [], rules: [] });
    pages.forEach((p, i) => {
      p.texts.unshift({ x: M, y: H - 34, size: 11, bold: true, str: opts.title || '' });
      p.texts.unshift({ x: M, y: H - 47, size: 8, bold: false, str: opts.subtitle || '' });
      p.rules.push({ x1: M, x2: Wd - M, y: H - 53 });
      p.texts.push({ x: M, y: 16, size: 7, bold: false, str: (opts.footer || '') + `   Page ${i + 1} of ${pages.length}` });
    });
    return pages;
  }
  // ---- stored zip (no compression), so a whole bid period is one download on every device ----
  const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = b => { let c = 0xFFFFFFFF; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zip(files) {
    const enc = new TextEncoder(), parts = [], central = [], now = new Date();
    const dt = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), dd = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    let offset = 0;
    const put = (v, spec) => { const d = new DataView(new ArrayBuffer(spec.size)); spec.f.forEach(([at, x, n]) => n === 4 ? d.setUint32(at, x, true) : d.setUint16(at, x, true)); return new Uint8Array(d.buffer); };
    for (const [name, body] of files) {
      const nb = enc.encode(name), data = typeof body === 'string' ? enc.encode(body) : body, crc = crc32(data);
      parts.push(put(0, { size: 30, f: [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, dt, 2], [12, dd, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nb.length, 2], [28, 0, 2]] }), nb, data);
      central.push(put(0, { size: 46, f: [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, dt, 2], [14, dd, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nb.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]] }), nb);
      offset += 30 + nb.length + data.length;
    }
    const size = central.reduce((n, p) => n + p.length, 0);
    const end = put(0, { size: 22, f: [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4], [20, 0, 2]] });
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }
  // ---- save straight into the rostering folder (user, 16DEC26): Work/Rostering/<MON>/Bidding/Bid MMMYY/...
  // Needs the File System Access API (Chrome, Edge). Safari and iOS have none, so they keep the zip download.
  // The folder is chosen once and remembered; an existing file is never replaced.
  const canFolder = () => typeof W.showDirectoryPicker === 'function';
  const MONDIR = /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$/i;
  async function folderGranted(ask) {
    const h = await db.get('dir');
    if (!h || !h.queryPermission) return null;
    try {
      let p = await h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && ask) p = await h.requestPermission({ mode: 'readwrite' });
      return p === 'granted' ? h : null;
    } catch (e) { return null; }
  }
  async function chooseFolder() { // from a click only
    const h = await W.showDirectoryPicker({ id: 'blr-rostering', mode: 'readwrite', startIn: 'downloads' });
    await db.set('dir', h);
    return h;
  }
  const sub = async (d, name, create) => { try { return await d.getDirectoryHandle(name, { create }); } catch (e) { return null; } };
  // From the chosen folder to <MON>/Bidding. Accepts iCloud Downloads, Work, Rostering, the month or its Bidding folder.
  // Only the month and Bidding folders are ever created; a missing Work or Rostering means the wrong folder was chosen.
  async function biddingDir(root, tag) {
    const mon = tag.slice(0, 3), n = root.name;
    if (/^bidding$/i.test(n)) return { dir: root, path: n };
    if (MONDIR.test(n)) {
      if (n.toUpperCase() !== mon) throw new Error(`The chosen folder is ${n}, but this bid is for ${mon}. Choose the Rostering folder instead.`);
      return { dir: await root.getDirectoryHandle('Bidding', { create: true }), path: `${n}/Bidding` };
    }
    let d = root, path = [];
    if (!/^rostering$/i.test(n)) {
      if (!/^work$/i.test(n)) { d = await sub(d, 'Work', false); path.push('Work'); }
      d = d && await sub(d, 'Rostering', false); path.push('Rostering');
      if (!d) throw new Error(`No Work/Rostering inside "${n}". Choose your Rostering folder.`);
    } else path.push(n);
    const m = await d.getDirectoryHandle(mon, { create: true }), b = await m.getDirectoryHandle('Bidding', { create: true });
    return { dir: b, path: [...path, mon, 'Bidding'].join('/') };
  }
  // The bid package's pairings don't change during bidding, so a file already there is left as it is and skipped.
  async function writeFiles(base, files) {
    const enc = new TextEncoder(); let wrote = 0, same = 0;
    for (const [name, body] of files) {
      const parts = name.split('/'), file = parts.pop(), data = typeof body === 'string' ? enc.encode(body) : body;
      let d = base; for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
      try { await d.getFileHandle(file); same++; continue; } catch (e) { if (!e || e.name !== 'NotFoundError') throw e; }
      const w = await (await d.getFileHandle(file, { create: true })).createWritable();
      await w.write(data); await w.close(); wrote++;
    }
    return { wrote, same };
  }
  async function renderFolder() {
    const el = $('#blr-folder'); if (!el) return;
    if (!canFolder()) { el.textContent = 'This browser saves a zip to Downloads. In Chrome on a Mac they can go straight into Rostering.'; return; }
    const h = await db.get('dir');
    const fixed = h && (MONDIR.test(h.name) || /^bidding$/i.test(h.name));
    el.innerHTML = h ? `Saving into <b>${esc(h.name)}</b>${fixed ? '' : ` › ${esc(bidTag().slice(0, 3))} › Bidding`}, folder chosen by bid month.${fixed ? ' <span class="bad">This folder is one month\'s; choose Rostering so later months follow by themselves.</span>' : ''} <a href="#" data-f="pick">Change</a> · <a href="#" data-f="zip">Use a zip instead</a>`
      : `<a href="#" data-f="pick">Choose your Rostering folder</a> to save pairings into its ${esc(bidTag().slice(0, 3))} › Bidding folder. Until then they come as a zip.`;
  }
  if (W.__blrTest) Object.assign(W.__blrTest, { bidTag, zip, makePdf, layoutDetails, pairingTargets, tripDay, biddingDir, writeFiles });

  // ---------------- panel ----------------
  const $ = s => panel.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const css = `
#blr{position:fixed;right:12px;bottom:12px;z-index:2147483000;width:min(380px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;background:#fff;color:#15212c;border:1px solid #c9d1d8;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);font:13px/1.45 -apple-system,system-ui,"Segoe UI",sans-serif}
#blr *{box-sizing:border-box}
#blr header{display:flex;align-items:center;gap:8px;padding:8px 10px;background:#15212c;color:#fff;border-radius:9px 9px 0 0;position:sticky;top:0}
#blr header b{flex:1;font-weight:600}
#blr header button{background:none;border:0;color:#fff;font-size:16px;cursor:pointer;padding:0 4px}
#blr.min{width:auto}#blr.min section{display:none}#blr.min header{border-radius:9px}
#blr section{padding:10px;border-top:1px solid #e3e8ec}
#blr h3{margin:0 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:#5a6774}
#blr textarea{width:100%;height:54px;font:12px ui-monospace,Menlo,monospace;border:1px solid #c9d1d8;border-radius:6px;padding:5px}
#blr input[type=number]{width:64px;font:inherit;border:1px solid #c9d1d8;border-radius:5px;padding:3px 5px}
#blr .row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px}
#blr button.b{border:1px solid #c9d1d8;background:#fff;border-radius:6px;padding:5px 10px;font:inherit;font-weight:500;cursor:pointer;color:#15212c}
#blr button.p{background:#b8650b;border-color:#b8650b;color:#fff}
#blr button:disabled{opacity:.45;cursor:default}
#blr .hint{color:#5a6774;font-size:12px}
#blr .ok{color:#1f7a55}#blr .bad{color:#b0362c}
#blr .list{font:12px/1.6 ui-monospace,Menlo,monospace;display:flex;flex-wrap:wrap;gap:0 8px;max-height:150px;overflow:auto;background:#f5f7f9;border:1px solid #e3e8ec;border-radius:6px;padding:5px 7px;margin-top:6px}
#blr .list:empty{display:none}
#blr .list i{font-style:normal;color:#8a96a2;font-size:10px;margin-right:2px}
#blr .list .tk{color:#b0362c;text-decoration:line-through}
#blr .list .lk{color:#1f7a55;font-weight:700}
#blr .list .new{background:#fbe9c4}
#blr label{display:inline-flex;gap:5px;align-items:center}`;
  const panel = document.createElement('div');
  panel.id = 'blr';
  panel.innerHTML = `<style>${css}</style>
<header><b>Bidline Ranker</b><a href="${RANKER}" target="_blank" rel="noopener" style="color:#f2b84b;font-size:12px">open Ranker</a><button type="button" id="blr-min" title="Minimise">–</button></header>
<section>
  <div class="hint" id="blr-sync" style="margin-bottom:6px"></div>
  <h3>Your bid</h3>
  <div class="hint" id="blr-from">Open Bidline Ranker in this browser and your list arrives here by itself. You can also paste it.</div>
  <textarea id="blr-in" placeholder="Your list arrives from Bidline Ranker, or paste it here"></textarea>
  <div class="row"><button type="button" class="b" id="blr-paste">Paste from clipboard</button><label>Lines to enter <input type="number" id="blr-n" min="0" step="1"></label><span class="hint" id="blr-of"></span></div>
  <div class="list" id="blr-list"></div>
  <div class="hint" id="blr-check"></div>
  <div class="row"><button type="button" class="b p" id="blr-fill" disabled>Fill Selection boxes</button><button type="button" class="b" id="blr-undo" hidden>Undo fill</button></div>
  <div class="hint" id="blr-msg">Filling only changes the boxes on screen. Check them, then press eCrew's <b>Save Bid</b> yourself.</div>
</section>
<section>
  <h3>Bid triangle</h3>
  <div id="blr-tri" class="hint">Not read yet.</div>
  <div class="list" id="blr-trilist"></div>
  <div class="row"><button type="button" class="b" id="blr-refresh">Read triangle</button><button type="button" class="b" id="blr-copy" disabled title="Only needed when the Ranker is open in a browser without this helper">Copy status</button><label class="hint"><input type="checkbox" id="blr-auto"> every ${AUTO_MIN} min</label></div>
</section>
<section>
  <h3>Pairings for this bid period</h3>
  <div class="hint" id="blr-pairwho"></div>
  <div class="row"><button type="button" class="b" id="blr-pairs" disabled>Download pairings</button></div>
  <div class="hint" id="blr-folder"></div>
  <div class="hint" id="blr-pairmsg"></div>
</section>
<section>
  <h3>Line data</h3>
  <div class="row"><button type="button" class="b" id="blr-export">Download lines and times</button></div>
  <div class="hint" id="blr-exmsg"></div>
</section>`;

  let RETAKE = false; // once per page: swap a list that fits nothing here for the Ranker's
  function renderBid() {
    if (!ready()) { $('#blr-check').textContent = 'Waiting for the bidding page to finish loading…'; $('#blr-fill').disabled = true; return; }
    const P = pkg();
    $('#blr-of').textContent = LIST.length ? `of ${LIST.length} pasted` : '';
    if (!LIST.length) { $('#blr-list').innerHTML = ''; $('#blr-check').textContent = `${P.lines.length} lines in this package (${P.period.join(' – ')}).`; $('#blr-fill').disabled = true; renderPairs(); return; }
    const pl = plan(), tk = TRI ? new Set(TRI.taken) : null, lk = TRI ? likely(TRI, pl.enter) : '';
    if (!pl.enter.length && FROM && FROM.list.some(id => P.set.has(String(id))) && !RETAKE) { RETAKE = true; db.set('listAt', '').then(() => { FROM = null; pullBid(); }); }
    $('#blr-list').innerHTML = pl.enter.map((id, i) => `<span class="${tk && tk.has(id) ? 'tk' : id === lk ? 'lk' : ''}"><i>${i + 1}</i>${id}</span>`).join('');
    const msgs = [`<span class="ok">${pl.enter.length} line${pl.enter.length === 1 ? '' : 's'} will be entered, priorities 1–${pl.enter.length}.</span>`];
    if (pl.skip.length) msgs.push(`<span class="bad">Left out: ${pl.skip.map(([id, w]) => `${id} (${esc(w)})`).join(', ')}.</span>`);
    if (pl.missing.length) msgs.push(`${pl.missing.length} package line${pl.missing.length === 1 ? ' is' : 's are'} not on this bid.`);
    if (P.awarded) msgs.push('<span class="bad">eCrew shows a line already awarded; it will not take changes.</span>');
    const now = screenBids();
    const same = now.length === pl.enter.length && now.every((id, i) => id === pl.enter[i]);
    if (!now.length) msgs.push('On screen now: no selections.');
    else if (same && !numbersMatchOrder()) msgs.push(`<span class="bad">On screen now: the numbers are right but eCrew holds the lines in a different click order, which is the order it saves. Press Fill again before Save Bid.</span>`);
    else if (same) msgs.push(`<span class="ok">On screen now: the same ${now.length} lines, in the same order.</span>`);
    else { const at = now.findIndex((id, i) => id !== pl.enter[i]); msgs.push(`<span class="bad">On screen now: ${now.length} selections that differ from this list${at >= 0 ? ` from priority ${at + 1} (${now[at]} on screen, ${pl.enter[at] || 'nothing'} here)` : ''}. Press Fill again before Save Bid.</span>`); }
    $('#blr-check').innerHTML = msgs.join(' ');
    $('#blr-fill').disabled = !pl.enter.length || !!P.awarded;
    $('#blr-fill').textContent = `Fill ${pl.enter.length} Selection box${pl.enter.length === 1 ? '' : 'es'}`;
    renderPairs();
  }
  // Lines whose pairings to keep: from the pasted list, or the bid saved in eCrew if none is pasted.
  function pairList() { return LIST.length ? plan().enter : (TRI ? TRI.mine : []); }
  async function renderPairs() {
    if (!ready()) return;
    renderFolder();
    const list = pairList(), tg = pairingTargets(list, TRI);
    const done = (await db.get('pairs:' + bidTag())) || [];
    const fresh = tg.filter(x => !done.includes(x.id));
    $('#blr-pairs').disabled = !tg.length || PAIRING;
    $('#blr-pairs').textContent = !tg.length ? 'Download pairings' : fresh.length && fresh.length < tg.length ? `Download ${fresh.length} new line${fresh.length === 1 ? '' : 's'}` : `Download pairings (${tg.length} lines)`;
    if (!tg.length) { $('#blr-pairwho').textContent = 'Paste your list above, or save a bid in eCrew, to choose the lines.'; return; }
    const lk = tg.find(x => x.likely);
    $('#blr-pairwho').innerHTML = `Top ${Math.min(TOP, list.length)}: ${tg.filter(x => !x.likely && x.rank <= TOP).map(x => x.id).join(' ')}` +
      (lk ? `. <b>Likely award ${lk.id} (#${lk.rank})</b> and the next ${tg.length - TOP - 1}: ${tg.filter(x => x.rank > lk.rank).map(x => x.id).join(' ')}` : TRI ? '. Your likely award is in the top 10.' : '. Read the triangle to add your likely award if it falls below 10th.') +
      (done.length ? `. <span class="ok">Already downloaded for ${bidTag()}: ${done.filter(id => tg.some(x => x.id === id)).length} of these.</span>` : '');
  }
  let PAIRING = false;
  async function runPairs() {
    if (PAIRING || !ready()) return;
    const list = pairList(), tg = pairingTargets(list, TRI), done = (await db.get('pairs:' + bidTag())) || [];
    const fresh = tg.filter(x => !done.includes(x.id)), todo = fresh.length ? fresh : tg;
    PAIRING = true; $('#blr-pairs').disabled = true;
    const say = s => { $('#blr-pairmsg').textContent = s; };
    const root = canFolder() ? await folderGranted(true) : null; // asked now, while the click still counts
    let where = '';
    try {
      const r = await pairingPdfs(todo, say);
      const pdfs = r.files.filter(f => /\.pdf$/.test(f[0])).length;
      if (pdfs && root) {
        try {
          const b = await biddingDir(root, r.tag), w = await writeFiles(b.dir, r.files);
          where = ` Saved in ${esc(b.path)}/Bid ${esc(r.tag)}: ${w.wrote} new file${w.wrote === 1 ? '' : 's'}${w.same ? `, ${w.same} already there and left as they were` : ''}.`;
        } catch (e) {
          download(`Bid ${r.tag} pairings ${new Date().toISOString().slice(0, 10)}.zip`, zip(r.files));
          where = ` <span class="bad">Could not save into the folder (${esc(e.message || e)}), so they came as a zip.</span>`;
        }
      } else if (pdfs) {
        download(`Bid ${r.tag} pairings ${new Date().toISOString().slice(0, 10)}.zip`, zip(r.files));
        where = ' In one zip in Downloads.';
      }
      const ok = todo.filter(x => r.files.some(f => f[0].includes(` L${x.id}/`) && /\.pdf$/.test(f[0]))).map(x => x.id);
      await db.set('pairs:' + bidTag(), [...new Set(done.concat(ok))]);
      $('#blr-pairmsg').innerHTML = `${pdfs} PDF${pdfs === 1 ? '' : 's'} for ${ok.length} line${ok.length === 1 ? '' : 's'}.${where}` + (r.errors.length ? ` <span class="bad">${r.errors.length} problem${r.errors.length === 1 ? '' : 's'} (listed in problems.txt): ${esc(r.errors.slice(0, 3).join('; '))}${r.errors.length > 3 ? '…' : ''}</span>` : '');
    } catch (e) {
      $('#blr-pairmsg').innerHTML = `<span class="bad">${esc(e.message || e)}</span>`;
    } finally { PAIRING = false; renderPairs(); }
  }
  function renderTri() {
    if (!TRI) return;
    const t = TRI, when = new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const list = LIST.length ? plan().enter : t.mine, tk = new Set(t.taken), lk = likely(t, list);
    const fresh = PREV ? new Set(t.taken.filter(id => !PREV.taken.includes(id))) : new Set();
    const li = lk ? list.indexOf(lk) + 1 : 0;
    const bits = [`Read at ${when}. You are <b>${t.pos}</b> of ${t.of}; ${t.aheadBid} of the ${t.ahead} ahead of you have bid.`];
    bits.push(lk ? `Likely award from ${LIST.length ? 'this list' : 'your saved bid'}: <b class="ok">${lk}</b> (#${li}).` : '<span class="bad">Every line on the list is predicted to go senior.</span>');
    if (t.pred) bits.push(`eCrew's own prediction for your saved bid: <b>${t.pred}</b>.`);
    if (!t.mine.length) bits.push('<span class="bad">You have no bid saved in eCrew yet.</span>');
    bits.push(LINKED ? '<span class="ok">Sent to the Ranker.</span>' : '');
    if (fresh.size) bits.push(`<span class="bad">Newly taken since the last read: ${[...fresh].join(', ')}.</span>`);
    $('#blr-tri').innerHTML = bits.join(' ');
    $('#blr-trilist').innerHTML = list.map((id, i) => `<span class="${tk.has(id) ? 'tk' : id === lk ? 'lk' : ''}${fresh.has(id) ? ' new' : ''}"><i>${i + 1}</i>${id}</span>`).join('');
    $('#blr-copy').disabled = false;
    renderPairs();
  }
  async function readTri() {
    $('#blr-refresh').disabled = true; $('#blr-tri').textContent = 'Reading…';
    try {
      const t = await triangle();
      PREV = TRI || (await db.get('tri')) || null;
      TRI = t; db.set('tri', t); KV.set('tri', t);
      renderTri(); renderBid(); SESS.ok();
    } catch (e) {
      $('#blr-tri').innerHTML = `<span class="bad">${esc(e.message || e)}</span>`;
      if (/expired/.test(String(e.message))) { clearInterval(timer); timer = null; SESS.out(); } // stop for this page only; the setting stays on
    } finally { $('#blr-refresh').disabled = false; }
  }
  function setAuto(on) {
    clearInterval(timer); timer = null;
    $('#blr-auto').checked = !!on; db.set('auto', !!on);
    if (on) timer = setInterval(readTri, AUTO_MIN * 60e3);
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; }
    catch (e) { W.prompt('Copy this:', t); return false; }
  }

  function bind() {
    $('#blr-min').addEventListener('click', () => { panel.classList.toggle('min'); $('#blr-min').textContent = panel.classList.contains('min') ? '+' : '–'; db.set('min', panel.classList.contains('min')); });
    const setList = (text, keepN) => {
      const { list, dup } = parseList(text); LIST = list;
      if (!keepN || +$('#blr-n').value > list.length || !+$('#blr-n').value) $('#blr-n').value = list.length || '';
      $('#blr-n').max = list.length || '';
      db.set('list', list.join('\n')); db.set('n', +$('#blr-n').value || 0); db.set('listAt', new Date().toISOString());
      setTimeout(showFrom);
      $('#blr-msg').innerHTML = dup.length ? `<span class="bad">Repeated lines ignored: ${dup.join(', ')}.</span>` : "Filling only changes the boxes on screen. Check them, then press eCrew's <b>Save Bid</b> yourself.";
      renderBid(); renderTri();
    };
    $('#blr-in').addEventListener('input', e => setList(e.target.value, false));
    $('#blr-paste').addEventListener('click', async () => {
      try { const t = await navigator.clipboard.readText(); $('#blr-in').value = t; setList(t, false); }
      catch (e) { $('#blr-in').focus(); $('#blr-msg').textContent = 'This browser would not hand over the clipboard here. Paste into the box instead.'; }
    });
    $('#blr-n').addEventListener('input', () => { db.set('n', +$('#blr-n').value || 0); renderBid(); renderTri(); });
    $('#blr-fill').addEventListener('click', () => {
      if (!ready()) return;
      const pl = plan();
      const ok = W.confirm(`Put these ${pl.enter.length} lines in the Selection boxes, replacing what is on screen?\n\n${pl.enter.map((id, i) => `${i + 1}. ${id}`).join('   ')}\n\nNothing is sent to eCrew. Press Save Bid yourself when they look right.`);
      if (!ok) return;
      let good = false;
      try { good = fill(pl.enter); } catch (e) { $('#blr-msg').innerHTML = `<span class="bad">Could not fill the boxes: ${esc(e.message || e)}. Nothing was saved.</span>`; return; }
      $('#blr-undo').hidden = !UNDO;
      $('#blr-msg').innerHTML = good
        ? `<span class="ok">${pl.enter.length} boxes filled on screen.</span> Scroll the list to check them, then press eCrew's <b>Save Bid</b>. Nothing has been saved yet.`
        : '<span class="bad">The boxes did not come out in the expected order. Use Undo fill, or check them by hand before saving.</span>';
      renderBid();
    });
    $('#blr-undo').addEventListener('click', () => { if (undo()) $('#blr-msg').textContent = 'Put back what was on screen before the fill. Nothing was saved.'; $('#blr-undo').hidden = true; renderBid(); });
    $('#blr-refresh').addEventListener('click', readTri);
    $('#blr-sync').addEventListener('click', e => { const a = e.target.closest('[data-s]'); if (!a) return; e.preventDefault(); sendB({ t: a.dataset.s === 'setup' ? 'sync-setup' : 'sync-stop' }); });
    $('#blr-pairs').addEventListener('click', runPairs);
    $('#blr-folder').addEventListener('click', async e => {
      const a = e.target.closest('[data-f]'); if (!a) return; e.preventDefault();
      try {
        if (a.dataset.f === 'zip') await db.set('dir', null);
        else { const h = await chooseFolder(); $('#blr-pairmsg').textContent = `Pairings will be saved under "${h.name}".`; }
      } catch (e2) { if (e2 && e2.name !== 'AbortError') $('#blr-pairmsg').innerHTML = `<span class="bad">${esc(e2.message || e2)}</span>`; }
      renderFolder();
    });
    $('#blr-auto').addEventListener('change', e => { setAuto(e.target.checked); if (e.target.checked) readTri(); });
    $('#blr-copy').addEventListener('click', async () => { if (TRI && await copyText(statusLine(TRI))) { $('#blr-copy').textContent = 'Copied'; setTimeout(() => { $('#blr-copy').textContent = 'Copy status'; }, 1500); } });
    $('#blr-export').addEventListener('click', () => {
      if (!ready()) return;
      try { const n = exportLines(); $('#blr-exmsg').textContent = `${n.lines} lines and ${n.sectors} sectors with STD/STA (UTC): three files, a second or two apart.`; }
      catch (e) { $('#blr-exmsg').innerHTML = `<span class="bad">${esc(e.message || e)}</span>`; }
    });
  }

  // The list the Ranker last sent. Taken over when it is newer than what this panel holds, so a
  // list pasted or typed here is not overwritten by an older one.
  let FROM = null, LINKED = false;
  let pullQ = Promise.resolve(); // one at a time, so an older answer can't land after a newer one
  function pullBid() { pullQ = pullQ.then(pullBid1, pullBid1); return pullQ; }
  async function pullBid1() {
    const b = await KV.get('bid');
    if (b !== undefined) LINKED = true; // the bridge answered, even if with nothing
    if (!b || !Array.isArray(b.list) || !b.list.length) return;
    const have = (await db.get('listAt')) || '';
    if (FROM && FROM.at === b.at) return;
    // A list kept here is only worth keeping over the Ranker's newer one if it is for this package.
    // One with no line in it (an old month's, say) gives way to a Ranker list that fits (iPhone, 16DEC26).
    const fits = l => ready() && l.some(id => pkg().set.has(String(id)));
    if (have && have >= b.at && !(ready() && LIST.length && !fits(LIST) && fits(b.list))) { FROM = b; showFrom(); return; }
    FROM = b;
    $('#blr-in').value = b.list.join('\n');
    LIST = parseList(b.list.join(' ')).list;
    $('#blr-n').value = LIST.length; $('#blr-n').max = LIST.length;
    db.set('list', LIST.join('\n')); db.set('n', LIST.length); db.set('listAt', b.at);
    showFrom(); renderBid(); renderTri();
  }
  function showFrom() {
    if (!FROM) return;
    const P = ready() ? pkg() : null, m = P && String(P.period[0] || '').match(/^(\d{2})\/\d{2}\/(\d{4})$/);
    const clash = m && FROM.month != null && (+m[1] - 1 !== FROM.month || +m[2] !== FROM.year);
    const same = FROM.list.length === LIST.length && FROM.list.every((id, i) => id === LIST[i]);
    $('#blr-from').innerHTML = (same ? `<span class="ok">From Bidline Ranker</span>, ${new Date(FROM.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: ${FROM.list.length} lines.` : `The Ranker's list (${FROM.list.length} lines, ${new Date(FROM.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}) differs from this one. <button type="button" class="b" id="blr-take">Use the Ranker's list</button>`)
      + (clash ? ` <span class="bad">The Ranker has ${FROM.monthName || 'another month'} loaded, not this bid period.</span>` : '');
    const tk = $('#blr-take'); if (tk) tk.addEventListener('click', async () => { await db.set('listAt', ''); FROM = null; pullBid(); });
  }

  // Sync across devices: the bridge holds the settings; this only shows them.
  let SYNCV = null;
  document.addEventListener('blr:to-page', e => {
    let m; try { m = JSON.parse(e.detail); } catch (x) { return; }
    if (m && m.t === 'changed' && m.k === 'bid') pullBid();
    if (m && m.t === 'sync') { SYNCV = m.v; renderSync(); }
  });
  const sendB = m => document.dispatchEvent(new CustomEvent('blr:to-bridge', { detail: JSON.stringify(m) }));
  function renderSync() {
    const el = $('#blr-sync'); if (!el) return;
    el.innerHTML = SYNCV && SYNCV.on
      ? `<span class="ok">Synced across devices</span> through ${esc(SYNCV.repo)}${SYNCV.err ? ` <span class="bad">(${esc(SYNCV.err)})</span>` : ''}. <a href="#" data-s="stop">Stop on this device</a>`
      : `Only this browser for now. <a href="#" data-s="setup">Sync across devices…</a>`;
  }

  async function start() {
    document.body.appendChild(panel);
    bind(); renderSync(); sendB({ t: 'sync-status' });
    const [list, n, min, auto, tri] = await Promise.all([db.get('list'), db.get('n'), db.get('min'), db.get('auto'), db.get('tri')]);
    if (min) { panel.classList.add('min'); $('#blr-min').textContent = '+'; }
    if (list) { $('#blr-in').value = list; LIST = parseList(list).list; $('#blr-n').value = n && n <= LIST.length ? n : LIST.length; $('#blr-n').max = LIST.length; }
    if (tri) { TRI = tri; }
    // The page's globals arrive after load; poll briefly rather than guess.
    let waited = 0;
    const iv = setInterval(() => {
      waited += 500;
      if (ready() || waited > 30000) {
        clearInterval(iv);
        renderBid(); if (TRI) { renderTri(); $('#blr-tri').insertAdjacentHTML('afterbegin', '<span class="hint">(from an earlier read) </span>'); }
        // On by default (user's choice); only an explicit untick turns it off. Read once now, too.
        if (auto !== false && ready()) { setAuto(true); readTri(); }
        pullBid();
      }
    }, 500);
    // Keep the eCrew session in use while this page is open (user, 16DEC26): a quiet read of the
    // triangle at random 4-14 minute gaps, the same read-only request as "Read triangle", nothing shown or saved.
    // It stops once the session has ended: signing in again is always CJ's.
    // Random gap each time, KEEP_MIN to KEEP_MAX minutes (user, 16DEC26).
    const keep = async () => {
      try {
        const r = await fetch(finalPathSafe() + 'GetTriangle?refresh=false', { credentials: 'include', headers: { Accept: 'application/json' } });
        const t = await r.text();
        if (/<html/i.test(t)) { $('#blr-tri').innerHTML = '<span class="bad">eCrew has signed you out. Sign in again and reopen Bidline Bidding to resume.</span>'; SESS.out(); return; }
        if (r.ok) SESS.ok();
      } catch (e) { }
      setTimeout(keep, (KEEP_MIN + Math.random() * (KEEP_MAX - KEEP_MIN)) * 60e3);
    };
    setTimeout(keep, (KEEP_MIN + Math.random() * (KEEP_MAX - KEEP_MIN)) * 60e3);
    // The quiet reads were not enough: eCrew still signed CJ out overnight (18DEC26), so it seems to
    // watch for activity on the page itself. On CJ's instruction the helper flicks eCrew's own Lite
    // switch and back, at a random 6-15 minute gap, with a mouse movement on the page, but only while
    // CJ is not using the page (hidden, or no real input for 3 min) and never once signed out.
    let lastInput = Date.now();
    for (const ev of ['mousemove', 'keydown', 'pointerdown', 'wheel', 'touchstart']) document.addEventListener(ev, e => { if (e.isTrusted) lastInput = Date.now(); }, true);
    const lite = () => {
      try {
        const sw = typeof W.$$ === 'function' && W.$$('liteModeSwtFull');
        if (sw && !SESS.isOut() && (document.hidden || Date.now() - lastInput > 3 * 60e3)) {
          const was = sw.getValue();
          sw.setValue(was ? 0 : 1);
          setTimeout(() => { try { sw.setValue(was); } catch (e) { } }, 4000);
          for (const d of [document, (() => { try { return W.top.document; } catch (e) { return null; } })()]) if (d) d.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5 + Math.random() * 50, clientY: 5 + Math.random() * 50 }));
          LITE_AT = new Date();
        }
      } catch (e) { }
      setTimeout(lite, (LITE_MIN + Math.random() * (LITE_MAX - LITE_MIN)) * 60e3);
    };
    setTimeout(lite, (LITE_MIN + Math.random() * (LITE_MAX - LITE_MIN)) * 60e3);
    // Bid close (user, 18DEC26): besides the 15-minute and random reads, read the triangle at
    // one minute before the close and at the close itself (eCrew's BiddingPeriodEnd, else the
    // standard 18th 1200z). One-shot timers, so a hidden tab's throttling of repeating timers
    // doesn't delay them; re-armed every 15 min in case eCrew moves the close.
    const closeAt = () => {
      let c = NaN; try { c = Date.parse(pkg().window[1]); } catch (e) { }
      if (isNaN(c)) { const n = new Date(); c = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 18, 12); }
      return c;
    };
    const closeT = [];
    const armClose = () => {
      closeT.splice(0).forEach(clearTimeout);
      const c = closeAt();
      for (const at of [c - 60e3, c]) { const d = at - Date.now(); if (d > 0 && d < 20 * 864e5) closeT.push(setTimeout(() => { if (!SESS.isOut()) readTri(); }, d)); }
    };
    armClose(); setInterval(armClose, 15 * 60e3);
    // Pick up a newer list from the Ranker when this tab comes back into view.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pullBid(); });
    setInterval(pullBid, 60e3);
  }
  if (document.body) start(); else W.addEventListener('DOMContentLoaded', start);
}
