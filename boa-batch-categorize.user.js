// ==UserScript==
// @name         BoA batch categorize: Business Miscellaneous
// @description  Tick credit card transactions and set them all to "Business Expenses: Business Miscellaneous"
// @namespace    v1-cut.boa-batch-categorize
// @version      1.0.5
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/boa-batch-categorize.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/boa-batch-categorize.user.js
// @match        https://secure.bankofamerica.com/myaccounts/*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// ==/UserScript==

// Run it on the credit card activity page, either from a userscript manager or
// by pasting the whole file into the browser console. It sends the same request
// the page sends for Edit > Save changes > "Only this transaction", one
// transaction at a time. It talks only to bankofamerica.com.

(function () {
  'use strict';

  const RETRY_MS = 1500; // wait before retrying a transaction BoA refused
  const CANT_UPDATE = 'TXN_UPDATE_ERR8'; // BoA won't recategorize this one, even by hand
  const MAX_REFUSED = 3; // stop after this many refusals in a row for any other reason
  const WAIT_MS = 60000; // how long to wait for the transaction table to appear

  const TARGET = { code: '100', name: 'Business Expenses: Business Miscellaneous' };
  const PAUSE_MS = 500; // wait between transactions
  const UPDATE_URL = '/myaccounts/omni/spending/v5/transaction';
  const CATEGORY_URL = '/myaccounts/omni/spending/v4/category-domain';

  if (window.bbcLoaded) return; // already running or waiting
  window.bbcLoaded = true;

  const ready = () => window.jQuery && document.querySelector('#transactions td.trans-date-cell');
  const deadline = Date.now() + WAIT_MS;
  (function waitForTable() {
    if (ready()) {
      start(window.jQuery, document.querySelector('#transactions'));
    } else if (Date.now() < deadline) {
      setTimeout(waitForTable, 500);
    } else {
      window.bbcLoaded = false; // so that pasting it again can retry
      console.info('[BoA batch] No credit card transaction table on this page.');
    }
  })();

  function start($, table) {
    let running = false;
    let stopRequested = false;
    let lastTicked = null;
    let undoList = []; // [{ row, code, name }] from the last batch

    // ---------- Page helpers ----------

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const clean = (text) => text.replace(/\s+/g, ' ').trim();
    const allRows = () =>
      [...table.querySelectorAll('td.trans-date-cell')].map((cell) => cell.closest('tr'));
    const boxOf = (row) => row.querySelector('.bbc-box');
    const isPending = (row) => row.classList.contains('trans-pending-row');
    const isPurchase = (row) => !!row.querySelector('.trans-type-cell .icon-type-purchase');
    const tickedRows = () => allRows().filter((row) => boxOf(row)?.checked);

    function describe(row) {
      const link = row.querySelector('.trans-desc-cell a.expand-trans').cloneNode(true);
      link.querySelectorAll('.ada-hidden').forEach((el) => el.remove());
      return `${clean(link.textContent)} ${clean(row.querySelector('.trans-amount-cell').textContent)}`;
    }

    // ---------- BoA requests ----------

    class SkipError extends Error {} // this transaction can't be changed; carry on
    class RefusedError extends Error {} // BoA rejected this one request; retry, then carry on
    class StopError extends Error {} // something is wrong; stop the batch

    function request(options) {
      return new Promise((resolve, reject) => {
        $.ajax({ type: 'POST', timeout: 20000, ...options })
          .done((data, status, xhr) => {
            // BoA can issue a new token with any reply, and the next save needs it.
            const token = xhr.getResponseHeader('csrfToken');
            if (token != null) window.fixcatCsrfToken = token;
            resolve(data);
          })
          .fail((xhr, status) => reject(failure(xhr, status)));
      });
    }

    function failure(xhr, status) {
      if (status === 'parsererror') {
        return new StopError('BoA sent an unexpected reply. You may be signed out');
      }
      console.warn('[BoA batch] BoA answered', xhr.status || status, xhr.responseText);
      if (![400, 404, 409, 422].includes(xhr.status)) {
        return new StopError(`BoA did not answer normally (${xhr.status || status})`);
      }
      const error = new RefusedError(`error ${xhr.status}`);
      error.code = errorCode(xhr.responseText);
      return error;
    }

    function errorCode(text) {
      try {
        return String(JSON.parse(text).errorInfo[0].code || '');
      } catch {
        return '';
      }
    }

    const postJson = (url, body, headers) =>
      request({
        url,
        data: JSON.stringify(body),
        dataType: 'json',
        contentType: 'application/json; charset=UTF-8',
        headers,
      });

    async function readDetails(row) {
      const url = row.querySelector('.trans-date-cell img.expand-trans').getAttribute('rel');
      const html = await request({ url, dataType: 'html' });
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const details = doc.querySelector('table.trans-expanded-details');
      if (!details)
        throw new StopError('BoA did not return the transaction. You may be signed out');
      const code = details.querySelector('.lblCategoryCode');
      const merchant = details.querySelector('.lblMerchantNameVal');
      if (!code || !merchant || !details.querySelector('select.txnMerchantcategory')) {
        throw new SkipError('BoA offers no category to edit');
      }
      return {
        txnId: details.getAttribute('rel'),
        merchant: merchant.textContent,
        code: clean(code.textContent),
        name: clean(details.querySelector('.lblCategoryName')?.textContent || ''),
        // BoA warns that it allows "limited categorization changes" on these.
        limited: details.querySelector('select.txnMerchantcategory').getAttribute('rel') !== 'Y',
      };
    }

    async function saveCategory(details, code) {
      const reply = await postJson(
        UPDATE_URL,
        {
          payload: {
            transaction: {
              txnId: details.txnId,
              preferredDesc: details.merchant,
              categoryCode: code,
              currentCategoryCode: details.code,
            },
          },
        },
        window.fixcatCsrfToken != null ? { csrfToken: window.fixcatCsrfToken } : {},
      );
      const result = String(reply?.payload?.responseCode ?? 'none');
      if (result !== '200') throw new StopError(`BoA did not save the change (code ${result})`);
    }

    // Confirms that BoA still uses this code for this category, and gets a token.
    async function checkCategory(target) {
      const reply = await postJson(CATEGORY_URL, {});
      const match = (reply?.payload || []).find((c) => String(c.categoryId) === target.code);
      const decoded = match && new DOMParser().parseFromString(match.categoryName, 'text/html');
      if (!match || clean(decoded.body.textContent) !== target.name) {
        throw new StopError(`BoA's category list no longer has "${target.name}" as ${target.code}`);
      }
    }

    // Sets one transaction and returns its previous category, or null if it was already set.
    // If BoA refuses, tries once more with a new token and freshly read details.
    async function setCategory(job) {
      let before = null;
      for (let attempt = 1; ; attempt++) {
        let details = null;
        try {
          details = await readDetails(job.row);
          if (details.code === job.code) return before;
          before = { code: details.code, name: details.name };
          await saveCategory(details, job.code);
          return before;
        } catch (err) {
          if (!(err instanceof RefusedError)) throw err;
          if (attempt === 2) {
            const notes = [];
            if (err.code !== CANT_UPDATE) notes.push(err.code || err.message);
            if (!details) notes.push('while reading it');
            if (details?.limited) notes.push('limited by BoA');
            err.note = notes.length ? ` (${notes.join(', ')})` : '';
            throw err;
          }
          await sleep(RETRY_MS);
          await checkCategory(TARGET);
        }
      }
    }

    // Keeps details that are already open on the page in step with the change.
    function refreshOpenDetails(row, target) {
      const details = row.querySelector('table.trans-expanded-details');
      if (!details) return;
      const set = (selector, text) => {
        const el = details.querySelector(selector);
        if (el) el.textContent = text;
      };
      set('.lblCategoryCode', target.code);
      set('.lblCategoryName', target.name);
      const select = details.querySelector('select.txnMerchantcategory');
      if (select) select.value = target.code;
    }

    // ---------- Batch ----------

    // jobs: [{ row, code, name }]
    async function run(jobs, { undoing = false } = {}) {
      if (running || !jobs.length) return;
      running = true;
      stopRequested = false;
      const counts = { changed: 0, already: 0, skipped: 0 };
      const undo = [];
      const refused = [];
      let refusedInARow = 0;
      let problem = '';
      jobs.forEach(({ row }) => mark(row, ''));
      render();

      try {
        if (!undoing) await checkCategory(TARGET);
        for (const [i, job] of jobs.entries()) {
          if (stopRequested) break;
          setStatus(`${i + 1} of ${jobs.length}: ${describe(job.row)}`);
          try {
            const before = await setCategory(job);
            if (before) {
              counts.changed++;
              undo.push({ row: job.row, ...before });
              refreshOpenDetails(job.row, job);
            } else {
              counts.already++;
            }
            mark(job.row, 'ok', before ? `Was ${before.name || before.code}` : 'Already set');
            refusedInARow = 0;
            boxOf(job.row).checked = false;
          } catch (err) {
            mark(job.row, 'bad', err.message);
            if (err instanceof SkipError) {
              counts.skipped++;
            } else if (err instanceof RefusedError) {
              refused.push(describe(job.row) + err.note);
              mark(job.row, 'bad', 'Refused by BoA');
              boxOf(job.row).checked = false;
              refusedInARow = err.code === CANT_UPDATE ? 0 : refusedInARow + 1;
              if (refusedInARow >= MAX_REFUSED) {
                throw new StopError(`BoA refused ${MAX_REFUSED} in a row`);
              }
            } else {
              throw err;
            }
          }
          if (i < jobs.length - 1) await sleep(PAUSE_MS);
        }
      } catch (err) {
        problem = err.message;
        console.error('[BoA batch]', err);
      }

      // 998 is BoA's "not categorized yet" placeholder, which can't be set again.
      undoList = undoing ? [] : undo.filter((job) => job.code !== '998');
      running = false;
      const parts = [`${counts.changed} ${undoing ? 'restored' : 'changed'}`];
      if (counts.already) parts.push(`${counts.already} already set`);
      if (counts.skipped) parts.push(`${counts.skipped} skipped`);
      if (refused.length) parts.push(`${refused.length} refused by BoA`);
      const left = jobs.length - counts.changed - counts.already - counts.skipped - refused.length;
      if (left) parts.push(`${left} not done`);
      const lines = [`${parts.join(', ')}.${problem ? ` Stopped: ${problem}.` : ''}`];
      if (refused.length)
        lines.push('Refused by BoA, shown in red:', ...refused.map((x) => `• ${x}`));
      setStatus(lines.join('\n'), lines.length > 1 || !!problem);
      render();
    }

    // ---------- Interface ----------

    const style = document.createElement('style');
    style.textContent = `
    .bbc-box { width: 16px; height: 16px; margin: 0 6px 0 0; vertical-align: middle; cursor: pointer; }
    tr.bbc-ok > td { background: #cdebd5 !important; }
    tr.bbc-bad > td { background: #fdecea !important; }
    #bbc-panel { position: fixed; right: 16px; bottom: 16px; z-index: 99999; width: 330px;
      box-sizing: border-box; padding: 12px 14px; background: #fff; color: #222;
      border: 1px solid #012169; border-radius: 6px; box-shadow: 0 3px 14px rgba(0,0,0,.25);
      font: 13px/1.4 Arial, sans-serif; }
    #bbc-panel button { font: inherit; padding: 6px 10px; margin: 8px 6px 0 0; cursor: pointer;
      color: #012169; background: #fff; border: 1px solid #012169; border-radius: 4px; }
    #bbc-panel button.bbc-main { color: #fff; background: #012169; }
    #bbc-panel button:disabled { opacity: .45; cursor: default; }
    #bbc-panel button[hidden] { display: none; }
    #bbc-status { max-height: 220px; overflow: auto; overflow-wrap: anywhere; white-space: pre-line; }
    #bbc-status.bbc-error { color: #b00020; }`;
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'bbc-panel';
    panel.innerHTML = `
    <strong>Set to ${TARGET.name}</strong>
    <div id="bbc-status" role="status">Tick transactions. Shift-click ticks a range.</div>
    <button type="button" class="bbc-main" data-do="apply"></button>
    <button type="button" data-do="stop">Stop</button>
    <button type="button" data-do="all">Tick all purchases</button>
    <button type="button" data-do="none">Untick all</button>
    <button type="button" data-do="undo"></button>`;
    document.body.appendChild(panel);
    const button = (name) => panel.querySelector(`[data-do="${name}"]`);

    function setStatus(text, isError = false) {
      const el = panel.querySelector('#bbc-status');
      el.textContent = text;
      el.classList.toggle('bbc-error', isError);
    }

    function mark(row, state, note = '') {
      row.classList.toggle('bbc-ok', state === 'ok');
      row.classList.toggle('bbc-bad', state === 'bad');
      row.title = note;
    }

    function render() {
      const count = tickedRows().length;
      button('apply').textContent = `Categorize ${count} selected`;
      button('apply').disabled = running || !count;
      button('stop').hidden = !running;
      button('all').disabled = running;
      button('none').disabled = running || !count;
      button('undo').textContent = `Undo last batch (${undoList.length})`;
      button('undo').hidden = running || !undoList.length;
      allRows().forEach((row) => {
        if (boxOf(row)) boxOf(row).disabled = running;
      });
    }

    function addBoxes() {
      for (const row of allRows()) {
        if (boxOf(row)) continue;
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'bbc-box';
        box.setAttribute('aria-label', `Select ${describe(row)}`);
        row.querySelector('.trans-date-cell').prepend(box);
      }
    }

    table.addEventListener('click', (event) => {
      if (!event.target.matches('.bbc-box')) return;
      const box = event.target;
      if (event.shiftKey && lastTicked?.isConnected) {
        const boxes = allRows().map(boxOf);
        const [from, to] = [boxes.indexOf(lastTicked), boxes.indexOf(box)].sort((a, b) => a - b);
        boxes.slice(from, to + 1).forEach((b) => {
          b.checked = box.checked;
        });
      }
      lastTicked = box;
      render();
    });

    panel.addEventListener('click', (event) => {
      const action = event.target.dataset.do;
      if (action === 'apply') run(tickedRows().map((row) => ({ row, ...TARGET })));
      if (action === 'undo') run(undoList, { undoing: true });
      if (action === 'stop') {
        stopRequested = true;
        setStatus('Stopping after this one.');
      }
      if (action === 'all' || action === 'none') {
        allRows().forEach((row) => {
          boxOf(row).checked = action === 'all' && isPurchase(row) && !isPending(row);
        });
        render();
      }
    });

    addBoxes();
    render();
    console.info('[BoA batch] Ready.');
  }
})();
