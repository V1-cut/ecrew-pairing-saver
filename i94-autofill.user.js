// ==UserScript==
// @name         I-94 Recent Search Autofill
// @namespace    personal.i94.autofill
// @version      1.2.1
// @description  Fills the CBP "Get Most Recent I-94" form from details stored only in this browser. You solve the reCAPTCHA and click Continue yourself. Works with Tampermonkey/Violentmonkey (desktop) and Userscripts/Macaque/Stay (iOS Safari).
// @match        https://i94.cbp.dhs.gov/search/recent-search*
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/i94-autofill.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/i94-autofill.user.js
// ==/UserScript==

(async function () {
  'use strict';

  const KEY = 'i94_profile';

  // ---------- storage that works across userscript managers ----------
  const hasGM = typeof GM !== 'undefined';
  const store = {
    async get(k) {
      if (hasGM && GM.getValue) return GM.getValue(k, null);
      if (typeof GM_getValue === 'function') return GM_getValue(k, null);
      try { return localStorage.getItem('__' + k); } catch { return null; }
    },
    async set(k, v) {
      if (hasGM && GM.setValue) return GM.setValue(k, v);
      if (typeof GM_setValue === 'function') return GM_setValue(k, v);
      try { localStorage.setItem('__' + k, v); } catch {}
    },
    async del(k) {
      if (hasGM && GM.deleteValue) return GM.deleteValue(k);
      if (typeof GM_deleteValue === 'function') return GM_deleteValue(k);
      try { localStorage.removeItem('__' + k); } catch {}
    },
  };
  function addMenu(label, fn) {
    try {
      if (hasGM && GM.registerMenuCommand) return GM.registerMenuCommand(label, fn);
      if (typeof GM_registerMenuCommand === 'function') return GM_registerMenuCommand(label, fn);
    } catch {}
  }
  const FIELDS = [
    ['firstName', 'First (given) name, as on passport'],
    ['lastName', 'Last (family) name, as on passport'],
    ['dob', 'Date of birth (MM/DD/YYYY)'],
    ['country', 'Country of citizenship, 3-letter code (e.g. IND, BRA, GBR)'],
    ['passport', 'Passport (document) number'],
  ];

  // ---------- profile storage (kept in your userscript manager, not in this file) ----------
  async function askProfile(existing = {}) {
    const p = {};
    for (const [k, label] of FIELDS) {
      const v = prompt(`I-94 Autofill setup\n${label}:`, existing[k] || '');
      if (v === null) return null; // cancelled
      p[k] = v.trim();
    }
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(p.dob)) {
      alert('Date of birth must be MM/DD/YYYY. Please run setup again.');
      return null;
    }
    p.country = p.country.toUpperCase();
    await store.set(KEY, JSON.stringify(p));
    return p;
  }
  async function loadProfile() {
    try { return JSON.parse((await store.get(KEY)) || 'null'); } catch { return null; }
  }
  async function editProfile() { await askProfile((await loadProfile()) || {}); location.reload(); }
  async function deleteProfile() {
    if (confirm('Delete your saved I-94 details from this browser?')) { await store.del(KEY); alert('Deleted.'); }
  }

  addMenu('Edit my I-94 details', editProfile);
  addMenu('Fill form now', () => run(true));
  addMenu('Delete my saved details', deleteProfile);

  // Small on-page buttons, since menus are awkward to reach on iPhone/iPad.
  function addToolbar() {
    if (document.getElementById('i94-autofill-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'i94-autofill-bar';
    bar.style.cssText =
      'position:fixed;top:8px;right:8px;z-index:99999;display:flex;gap:6px;font:13px system-ui,sans-serif';
    const mk = (txt, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = txt;
      b.style.cssText =
        'padding:6px 10px;border:0;border-radius:6px;background:#1f3b63;color:#fff;cursor:pointer;opacity:.9';
      b.addEventListener('click', (e) => { e.preventDefault(); fn(); });
      bar.appendChild(b);
    };
    mk('Autofill', () => run(true));
    mk('Edit details', editProfile);
    mk('Forget', deleteProfile);
    document.body.appendChild(bar);
  }
  addToolbar();

  // ---------- helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout = 60000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  }

  // Sets a value in a way Angular's reactive forms will notice.
  function setInput(el, value) {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function blur(el) {
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    el.blur();
  }

  const byControl = (name) => document.querySelector(`input[formcontrolname="${name}"]`);

  async function fillCountry(code) {
    const el = byControl('alpha3CountryCode');
    if (!el) return false;
    setInput(el, code);
    // The country box is an autocomplete: pick the matching suggestion.
    const option = await waitFor(() => {
      const opts = [...document.querySelectorAll('mat-option, [role="option"]')];
      if (!opts.length) return null;
      return (
        opts.find((o) => new RegExp(`\\b${code}\\b`, 'i').test(o.innerText)) ||
        (opts.length === 1 ? opts[0] : null)
      );
    }, 5000);
    if (option) { option.click(); return true; }
    blur(el);
    return false;
  }

  function banner(msg, ok = true) {
    let b = document.getElementById('i94-autofill-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'i94-autofill-banner';
      b.style.cssText =
        'position:fixed;bottom:16px;right:16px;z-index:99999;padding:10px 14px;border-radius:8px;' +
        'font:14px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 4px 12px rgba(0,0,0,.25);max-width:320px';
      document.body.appendChild(b);
    }
    b.style.background = ok ? '#1b6e3a' : '#a33';
    b.textContent = msg;
    setTimeout(() => b.remove(), 8000);
  }

  // ---------- main ----------
  let running = false;
  async function run(manual = false) {
    if (running) return;
    running = true;
    try {
      let p = await loadProfile();
      if (!p) {
        p = await askProfile();
        if (!p) { running = false; return; }
      }

      // Waits until you've clicked AGREE on the Terms of Service popup and the form is showing.
      const first = await waitFor(() => {
        const el = byControl('firstName');
        return el && el.offsetParent !== null ? el : null;
      }, manual ? 5000 : 30 * 60 * 1000); // keep waiting up to 30 min for AGREE
      if (!first) { if (manual) banner('Form not visible yet. Click AGREE first.', false); return; }
      await sleep(300);

      setInput(first, p.firstName); blur(first);
      const last = byControl('lastName'); setInput(last, p.lastName); blur(last);
      const dob = byControl('dob'); setInput(dob, p.dob); blur(dob);
      const countryOk = await fillCountry(p.country);
      const num = byControl('number'); setInput(num, p.passport); blur(num);

      banner(
        countryOk
          ? 'I-94 form filled. Complete the "I\'m not a robot" check, then click Continue.'
          : `Filled, but couldn't pick country "${p.country}". Please choose it from the list, then do the robot check and Continue.`,
        countryOk
      );
      const captcha = document.querySelector('iframe[title*="reCAPTCHA"]');
      if (captcha) captcha.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } finally {
      running = false;
    }
  }

  run();

  // Re-try when the form appears (after AGREE), when the page is restored
  // from Safari's back/forward cache, or when you return to the tab.
  let filledOnce = false;
  const obs = new MutationObserver(() => {
    const el = document.querySelector('input[formcontrolname="firstName"]');
    if (el && el.offsetParent !== null && !el.value && !filledOnce) {
      filledOnce = true;
      run(true);
    }
    if (!document.getElementById('i94-autofill-bar')) addToolbar();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { filledOnce = false; addToolbar(); run(true); } });
  document.addEventListener('visibilitychange', () => {
    const el = document.querySelector('input[formcontrolname="firstName"]');
    if (document.visibilityState === 'visible' && el && !el.value) run(true);
  });
})();
