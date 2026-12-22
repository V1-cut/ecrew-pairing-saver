// ==UserScript==
// @name         Amazon Order Export (read-only)
// @namespace    amazon-order-export
// @version      1.5.1
// @description  Export your Amazon "Your Orders" list to CSV or JSON. Read-only: it only reads pages you can already see.
// @match        https://www.amazon.com/*
// @match        https://smile.amazon.com/*
// @match        https://www.amazon.ca/*
// @match        https://www.amazon.co.uk/*
// @match        https://www.amazon.com.au/*
// @match        https://www.amazon.de/*
// @match        https://www.amazon.fr/*
// @match        https://www.amazon.it/*
// @match        https://www.amazon.es/*
// @match        https://www.amazon.in/*
// @match        https://www.amazon.com.mx/*
// @grant        none
// @run-at       document-idle
// @noframes
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/amazon-order-export.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/amazon-order-export.user.js
// ==/UserScript==

/*
 * READ-ONLY GUARANTEE
 *  - Never clicks anything on the Amazon page and never submits a form.
 *  - The only network requests are same-origin HTTP GETs of the order-history
 *    pagination links ("Next page") that already appear on the page.
 *  - Uses no GM_* APIs (@grant none), so it behaves the same in Tampermonkey
 *    and in the iOS "Userscripts" app.
 *  - Data stays in your browser until you choose Download / Copy / Share.
 *  - Invoices are gathered into one printable view in this tab; your browser's own
 *    "Save as PDF" makes a single text PDF per batch. The list of order
 *    numbers already saved is kept in this browser's storage for Amazon, so
 *    each batch holds only invoices you haven't saved yet.
 */
(function () {
  'use strict';

  // Only show on order-history pages.
  var ORDER_PAGE_RE = /\/(gp\/your-account\/order-history|gp\/css\/order-history|your-orders\/orders|your-orders\/?$|your-orders\/\?)/i;
  if (!ORDER_PAGE_RE.test(location.pathname + location.search)) return;
  if (document.getElementById('aoe-host')) return;

  var ORDER_ID_RE = /\b(\d{3}-\d{7}-\d{7}|D\d{2}-\d{7}-\d{7})\b/;
  var MONEY_RE = /(?:[$£€₹¥]|CA\$|A\$|AU\$|MX\$|EUR|USD|GBP|CAD|INR)\s?\d[\d.,]*|\d[\d.,]*\s?(?:€|EUR)/;
  var DATE_RE = /\b(?:\d{1,2}\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|janv|févr|mars|avr|mai|juin|juil|août|sept|déc|märz|okt|dez|ene|abr|ago|dic|gen|mag|giu|lug|set|ott)[a-zéû.]*\.?\s+\d{1,2}?,?\s*\d{4}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/i;

  var LABELS = {
    date: /^(order placed|ordered on|bestellung aufgegeben|commande effectuée|pedido realizado|ordine effettuato|date de commande)\s*:?$/i,
    total: /^(total|order total|summe|gesamt|totale|montant total)\s*:?$/i,
    orderNo: /^(order\s*#|order number|bestellnr\.?|n° de commande|nº de pedido|ordine n\.?)\s*:?$/i
  };

  var STATUS_RE = /^(delivered|arriving|arrives|now arriving|shipped|out for delivery|not yet shipped|preparing for shipment|order received|cancelled|canceled|refunded|refund|return|replacement|payment|your package|package was|undeliverable|delayed|on the way|zugestellt|livré|entregado|consegnato)\b/i;

  var JUNK_TITLES = /^(buy it again|view your item|view item|track package|return or replace items?|write a product review|leave seller feedback|get product support|archive order|view order details|view invoice|invoice|problem with order|ask product question|share gift receipt|see all|\d+)$/i;

  // ---------- helpers ----------
  function clean(s) { return (s || '').replace(/\s+/g, ' ').trim(); }

  // Text nodes as lines. Works identically on the live page and on pages
  // fetched with DOMParser (where innerText has no layout).
  function textLines(root) {
    var out = [];
    var walker = (root.ownerDocument || document).createTreeWalker(root, 4 /* SHOW_TEXT */, null);
    var n;
    while ((n = walker.nextNode())) {
      var p = n.parentNode;
      if (p && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(p.nodeName)) continue;
      var t = clean(n.nodeValue);
      if (t) out.push(t);
    }
    return out;
  }

  function valueAfterLabel(lines, labelRe) {
    for (var i = 0; i < lines.length; i++) {
      if (labelRe.test(lines[i])) {
        for (var j = i + 1; j < Math.min(lines.length, i + 4); j++) {
          if (lines[j] && !/^[:#]$/.test(lines[j])) return lines[j];
        }
      }
    }
    return '';
  }

  function absUrl(href, base) {
    try { return new URL(href, base).href; } catch (e) { return ''; }
  }

  function qsa(root, sel) {
    try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (e) { return []; }
  }

  function firstText(root, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var els = qsa(root, selectors[i]);
      for (var k = 0; k < els.length; k++) {
        var t = clean(els[k].textContent);
        if (t) return t;
      }
    }
    return '';
  }

  // ---------- finding order cards ----------
  var CARD_SELECTORS = [
    '.order-card',
    '.js-order-card',
    '#ordersContainer > .order',
    '#orderCard',
    '.a-box-group.order',
    'div.order'
  ];

  function findCards(doc) {
    for (var i = 0; i < CARD_SELECTORS.length; i++) {
      var found = qsa(doc, CARD_SELECTORS[i]).filter(function (el) {
        // Skip nested matches (keep outermost card).
        var p = el.parentElement;
        while (p) { if (p.matches && p.matches(CARD_SELECTORS[i])) return false; p = p.parentElement; }
        return ORDER_ID_RE.test(el.textContent || '') || el.querySelector('a[href*="orderID="]');
      });
      if (found.length) return found;
    }
    // Fallback: climb from each order-details link to the largest ancestor
    // that still contains only one order number.
    var seen = new Set();
    var cards = [];
    qsa(doc, 'a[href*="orderID="], a[href*="order-details"]').forEach(function (a) {
      var m = (a.getAttribute('href') || '').match(/orderID=([\w-]+)/);
      var id = m ? m[1] : null;
      var el = a;
      var best = null;
      while (el && el.parentElement && el.parentElement !== doc.body) {
        el = el.parentElement;
        var ids = (el.textContent || '').match(new RegExp(ORDER_ID_RE.source, 'g')) || [];
        var uniq = Array.from(new Set(ids));
        if (uniq.length > 1) break;
        best = el;
      }
      if (best && !seen.has(best)) {
        var key = id || best;
        if (!seen.has(key)) { seen.add(key); seen.add(best); cards.push(best); }
      }
    });
    return cards;
  }

  // ---------- parsing one order ----------
  function parseCard(card, baseUrl) {
    var lines = textLines(card);
    var joined = lines.join(' \n ');

    // Order number
    var orderNo = '';
    var bdi = card.querySelector('.yohtmlc-order-id bdi, .yohtmlc-order-id span[dir="ltr"], bdi[dir="ltr"]');
    if (bdi && ORDER_ID_RE.test(bdi.textContent)) orderNo = bdi.textContent.match(ORDER_ID_RE)[1];
    if (!orderNo) {
      var v = valueAfterLabel(lines, LABELS.orderNo);
      var mm = v.match(ORDER_ID_RE);
      if (mm) orderNo = mm[1];
    }
    if (!orderNo) {
      var m2 = joined.match(ORDER_ID_RE);
      if (m2) orderNo = m2[1];
    }
    if (!orderNo) {
      var link0 = card.querySelector('a[href*="orderID="]');
      var m3 = link0 && link0.getAttribute('href').match(/orderID=([\w-]+)/);
      if (m3) orderNo = m3[1];
    }

    // Date
    var date = valueAfterLabel(lines, LABELS.date);
    if (!date) {
      var md = joined.match(DATE_RE);
      if (md) date = clean(md[0]);
    }

    // Total
    var total = valueAfterLabel(lines, LABELS.total);
    if (total && !MONEY_RE.test(total) && !/\d/.test(total)) total = '';
    if (!total) {
      var mt = joined.match(MONEY_RE);
      if (mt) total = clean(mt[0]);
    }

    // Status (one per shipment; joined)
    var statuses = [];
    qsa(card, [
      '.delivery-box__primary-text',
      '.yohtmlc-shipment-status-primaryText',
      '.shipment-top-row .a-size-medium',
      '.js-shipment-info-container .a-size-medium',
      '.a-box.shipment .a-row.shipment-top-row span.a-text-bold'
    ].join(',')).forEach(function (el) {
      var t = clean(el.textContent);
      if (t && statuses.indexOf(t) < 0) statuses.push(t);
    });
    if (!statuses.length) {
      lines.forEach(function (l) {
        if (STATUS_RE.test(l) && l.length < 90 && statuses.indexOf(l) < 0) statuses.push(l);
      });
    }

    // Items
    var titles = [];
    function addTitle(t) {
      t = clean(t);
      if (!t || t.length < 3 || JUNK_TITLES.test(t)) return;
      if (titles.indexOf(t) < 0) titles.push(t);
    }
    qsa(card, '.yohtmlc-product-title, .yohtmlc-item .a-link-normal, .item-box .yohtmlc-product-title').forEach(function (el) { addTitle(el.textContent); });
    if (!titles.length) {
      qsa(card, 'a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/gp/video/"], a[href*="/gp/digital/"]').forEach(function (a) { addTitle(a.textContent); });
    }
    if (!titles.length) {
      qsa(card, 'img[alt]').forEach(function (img) {
        var alt = img.getAttribute('alt') || '';
        if (!/^(amazon|prime|logo)$/i.test(alt)) addTitle(alt);
      });
    }

    // Link
    var link = '';
    var a = card.querySelector('a[href*="order-details"], a[href*="orderID="]');
    if (a) link = absUrl(a.getAttribute('href'), baseUrl);
    if (!link && orderNo) link = location.origin + '/gp/your-account/order-details?orderID=' + encodeURIComponent(orderNo);

    // Invoice: prefer the card's own invoice / printable-summary link.
    var invoice = '';
    var inv = card.querySelector('a[href*="print.html"], a[href*="/invoice"], a[href*="invoice"]');
    if (inv) invoice = absUrl(inv.getAttribute('href'), baseUrl);
    if (!invoice && orderNo) invoice = defaultInvoiceUrl(orderNo);

    return {
      order_number: orderNo,
      order_date: date,
      total: total,
      status: statuses.join(' | '),
      item_count: titles.length,
      items: titles,
      order_link: link,
      invoice_link: invoice
    };
  }

  function defaultInvoiceUrl(orderNo) {
    return /^D/.test(orderNo)
      ? location.origin + '/gp/digital/your-account/order-summary.html?orderID=' + encodeURIComponent(orderNo) + '&print=1'
      : location.origin + '/gp/css/summary/print.html?orderID=' + encodeURIComponent(orderNo);
  }

  function parseDoc(doc, baseUrl) {
    return findCards(doc).map(function (c) { return parseCard(c, baseUrl); })
      .filter(function (o) { return o.order_number || o.items.length; });
  }

  function findNextUrl(doc, baseUrl) {
    var sels = [
      '.a-pagination li.a-last:not(.a-disabled) a',
      'ul.a-pagination li.a-last a',
      'a[aria-label*="Next"]'
    ];
    for (var i = 0; i < sels.length; i++) {
      var a = doc.querySelector(sels[i]);
      if (a && a.getAttribute('href')) {
        var li = a.closest('li');
        if (li && li.classList.contains('a-disabled')) continue;
        return absUrl(a.getAttribute('href'), baseUrl);
      }
    }
    var links = qsa(doc, '.a-pagination a, nav a');
    for (var k = 0; k < links.length; k++) {
      if (/^next/i.test(clean(links[k].textContent)) && links[k].getAttribute('href')) {
        return absUrl(links[k].getAttribute('href'), baseUrl);
      }
    }
    return '';
  }

  function sameOrigin(url) {
    try { return new URL(url).origin === location.origin; } catch (e) { return false; }
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // Read-only: GET only, same origin only, no body.
  function fetchDoc(url) {
    if (!sameOrigin(url)) return Promise.reject(new Error('Refusing cross-origin URL'));
    return fetch(url, { method: 'GET', credentials: 'include', redirect: 'follow' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        if (r.url && /\/ap\/signin/.test(r.url)) throw new Error('Amazon asked you to sign in again');
        return r.text();
      })
      .then(function (html) { return new DOMParser().parseFromString(html, 'text/html'); });
  }

  // ---------- state ----------
  var orders = [];
  var orderKeys = new Set();
  function addOrders(list) {
    var added = 0;
    list.forEach(function (o) {
      var key = o.order_number || (o.order_date + '|' + o.items.join('|'));
      if (orderKeys.has(key)) return;
      orderKeys.add(key);
      orders.push(o);
      added++;
    });
    return added;
  }

  // ---------- export formats ----------
  function csvCell(v) {
    v = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(v)) v = "'" + v; // avoid spreadsheet formula injection
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function toCSV() {
    var cols = ['order_number', 'order_date', 'total', 'status', 'item_count', 'items', 'order_link', 'invoice_link'];
    var rows = [cols.join(',')];
    orders.forEach(function (o) {
      rows.push(cols.map(function (c) { return csvCell(c === 'items' ? o.items.join(' | ') : o[c]); }).join(','));
    });
    return rows.join('\r\n');
  }
  function toJSON() {
    return JSON.stringify({ exported_at: new Date().toISOString(), source: location.origin, count: orders.length, orders: orders }, null, 2);
  }
  // "Amazon Orders 28NOV26" (export date, local time). Used for CSV, JSON and the PDF.
  function baseName() {
    var d = new Date();
    var mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getMonth()];
    return 'Amazon Orders ' + String(d.getDate()).padStart(2, '0') + mon + String(d.getFullYear()).slice(-2);
  }
  function fileName(ext) {
    return baseName() + '.' + ext;
  }

  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function blobFor(kind) {
    return kind === 'csv'
      ? new Blob(['﻿' + toCSV()], { type: 'text/csv;charset=utf-8' })
      : new Blob([toJSON()], { type: 'application/json;charset=utf-8' });
  }

  function download(kind) {
    if (!orders.length) return setStatus('Nothing to export yet. Tap "Scan" first.');
    var blob = blobFor(kind);
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName(kind);
    a.rel = 'noopener';
    a.style.display = 'none';
    // Appended to our own shadow root, not to Amazon's page.
    ui.root.appendChild(a);
    a.click(); // this is our own temporary link, not an Amazon element
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
    setStatus('Downloaded ' + fileName(kind) + (IS_IOS ? ' (if nothing happened, try Share or Open as text).' : '.'));
  }

  function share(kind) {
    if (!orders.length) return setStatus('Nothing to export yet. Tap "Scan" first.');
    var type = kind === 'csv' ? 'text/csv' : 'application/json';
    var file;
    try { file = new File([kind === 'csv' ? '﻿' + toCSV() : toJSON()], fileName(kind), { type: type }); } catch (e) { file = null; }
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: fileName(kind) })
        .then(function () { setStatus('Shared ' + fileName(kind) + '.'); })
        .catch(function (e) { if (e && e.name !== 'AbortError') setStatus('Share failed: ' + e.message); });
    } else if (navigator.share) {
      navigator.share({ title: fileName(kind), text: kind === 'csv' ? toCSV() : toJSON() })
        .catch(function (e) { if (e && e.name !== 'AbortError') setStatus('Share failed: ' + e.message); });
    } else {
      setStatus('Sharing is not supported here. Use Download or Copy.');
    }
  }

  function copy(kind) {
    if (!orders.length) return setStatus('Nothing to export yet. Tap "Scan" first.');
    var text = kind === 'csv' ? toCSV() : toJSON();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      ui.root.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      setStatus(ok ? 'Copied ' + kind.toUpperCase() + ' to clipboard.' : 'Copy blocked. Use "Open as text" and copy from there.');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(function () { setStatus('Copied ' + kind.toUpperCase() + ' to clipboard.'); })
        .catch(fallback);
    } else fallback();
  }

  function openAsText(kind) {
    if (!orders.length) return setStatus('Nothing to export yet. Tap "Scan" first.');
    var text = kind === 'csv' ? toCSV() : toJSON();
    var w = window.open('', '_blank');
    if (!w) {
      // Pop-up blocked: show inside the panel instead.
      ui.preview.value = text;
      ui.preview.style.display = 'block';
      setStatus('Pop-up blocked, so the data is shown below. Select all and copy.');
      return;
    }
    var esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    w.document.open();
    w.document.write('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      fileName(kind) + '</title><pre style="white-space:pre-wrap;word-break:break-word;font:12px/1.4 ui-monospace,Menlo,monospace;padding:12px">' + esc + '</pre>');
    w.document.close();
    setStatus('Opened ' + kind.toUpperCase() + ' in a new tab.');
  }

  // ---------- invoices -> one printable page -> "Save as PDF" ----------
  // Fetches each order's printable invoice (GET only), strips scripts, and
  // stacks them one per page in a new tab. Then the browser's own Print
  // dialog saves it as a PDF (Mac: "Save as PDF"; iOS: Share > Save to Files).
  // Guard against ending up on a non-invoice page (e.g. the order list itself).
  function looksLikeOrderList(doc) {
    return findCards(doc).length > 1 || !!doc.querySelector('.a-pagination, #ordersContainer');
  }

  function resolveInvoiceDoc(url, orderNo) {
    var fallback = orderNo ? defaultInvoiceUrl(orderNo) : '';
    return fetchDoc(url).then(function (doc) {
      // Newer layout: "View invoice" opens a popover that lists the real links.
      if (/popover/i.test(url) || !doc.body || textLines(doc.body).length < 15) {
        var a = doc.querySelector('a[href*="print.html"], a[href*="order-summary"], a[href*="invoice"][href*="print"]');
        if (a) {
          var next = absUrl(a.getAttribute('href'), url);
          if (next && next !== url) return fetchDoc(next).then(function (d) { return { doc: d, url: next }; });
        }
        if (/popover/i.test(url) && fallback && fallback !== url) {
          return fetchDoc(fallback).then(function (d) { return { doc: d, url: fallback }; });
        }
      }
      return { doc: doc, url: url };
    }).then(function (r) {
      if (looksLikeOrderList(r.doc)) throw new Error('got the order list instead of an invoice');
      if (orderNo && (r.doc.body ? r.doc.body.textContent : '').indexOf(orderNo) < 0) throw new Error('invoice page does not mention this order number');
      return r;
    });
  }

  function sanitizeInto(targetDoc, srcDoc) {
    var wrap = targetDoc.createElement('section');
    wrap.className = 'aoe-invoice';
    var body = srcDoc.body ? srcDoc.body.cloneNode(true) : srcDoc.createElement('div');
    qsa(body, 'script, noscript, iframe, object, embed, form, input, button, select, textarea, #navbar, #nav-main, #navFooter, header#navbar-main, .nav-footer, [onclick]').forEach(function (el) {
      if (/^(FORM)$/.test(el.nodeName)) {
        // keep content, drop the form wrapper
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
      }
      el.remove();
    });
    // Amazon's own "Print" / action buttons are not part of the invoice.
    qsa(body, 'a, span.a-button, .a-button').forEach(function (el) {
      if (/^(print|print this page( for your records)?|view order details|track package|return or replace items?|buy it again|write a product review|get product support|cancel items?|archive order)$/i.test(clean(el.textContent))) {
        var b = el.closest('.a-button') || el;
        if (b.parentNode) b.remove();
      }
    });
    qsa(body, '*').forEach(function (el) {
      for (var i = el.attributes.length - 1; i >= 0; i--) {
        var n = el.attributes[i].name;
        if (/^on/i.test(n)) el.removeAttribute(n);
        if ((n === 'href' || n === 'src') && /^\s*javascript:/i.test(el.attributes[i].value)) el.removeAttribute(n);
      }
    });
    while (body.firstChild) wrap.appendChild(targetDoc.importNode(body.firstChild, true)), body.removeChild(body.firstChild);
    return wrap;
  }

  // Builds the batch inside THIS tab (an overlay we add) and prints this tab.
  // v1.3.0 printed a separate pop-up tab, which Safari saved as a blank page.
  // Printing the real Amazon tab, with print CSS that hides everything except
  // our overlay, works the same in Safari (Mac + iOS) and Chrome.
  var PRINT_CSS =
    '#aoe-print-root{position:fixed;inset:0;z-index:2147483640;overflow:auto;-webkit-overflow-scrolling:touch;background:#fff;color:#111}' +
    '#aoe-print-root .aoe-pbar{position:sticky;top:0;z-index:2;background:#232f3e;color:#fff;padding:10px 12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font:14px -apple-system,BlinkMacSystemFont,Arial,sans-serif}' +
    '#aoe-print-root .aoe-pbar button{background:#ffd814;color:#111;border:0;border-radius:8px;padding:8px 12px;font:600 14px -apple-system,Arial,sans-serif;cursor:pointer}' +
    '#aoe-print-root .aoe-pbar button.s{background:#fff}' +
    '#aoe-print-root .aoe-hide{display:none !important}' +
    '#aoe-print-root .aoe-pages{padding:16px;max-width:900px;margin:0 auto}' +
    '#aoe-print-root .aoe-invoice{page-break-after:always;break-after:page;margin-bottom:32px}' +
    '#aoe-print-root section.aoe-invoice:last-of-type{page-break-after:auto;break-after:auto}' +
    '#aoe-print-root .aoe-err{color:#b00;border:1px solid #b00;padding:8px;margin:8px 0}' +
    '#aoe-print-root .aoe-marker{display:none}' +
    '@media print{' +
    // One line above each invoice: "Invoice-start 112-1234567-1234567". The Mac
    // splitter finds it to know where each order begins. fitZoom() trims the
    // left gap by --aoe-mk, so the marker is pushed right by the same amount.
    '#aoe-print-root .aoe-marker{display:block !important;visibility:visible !important;position:static !important;margin:0 0 6px !important;padding:0 0 0 var(--aoe-mk,0) !important;color:#666 !important;font:11px/14px Arial,Helvetica,sans-serif !important;letter-spacing:normal !important;white-space:nowrap !important;text-align:left !important;break-after:avoid;page-break-after:avoid}' +
    'html,body{background:#fff !important;margin:0 !important;padding:0 !important;height:auto !important;min-height:0 !important;overflow:visible !important}' +
    'body>*:not(#aoe-print-root){display:none !important}' +
    '#aoe-print-root{display:block !important;position:static !important;inset:auto !important;overflow:visible !important;height:auto !important;z-index:auto !important}' +
    '#aoe-print-root .aoe-pbar,#aoe-print-root .aoe-err{display:none !important}' +
    '#aoe-print-root .aoe-pages{padding:0 !important;max-width:none !important}' +
    // Fit to portrait width WITHOUT changing Amazon's layout: the whole batch
    // is scaled down with CSS zoom (set just before printing, see fitZoom()).
    // v1.4.1 squeezed every element to 100% width instead, which broke the
    // invoice's columns.
    'html,body{min-width:0 !important}' +
    '#aoe-print-root .aoe-pages{zoom:var(--aoe-zoom,1);width:var(--aoe-cw,auto) !important;overflow:hidden !important;margin:0 !important}' +
    '#aoe-print-root section.aoe-invoice{width:var(--aoe-w,auto) !important;margin-left:var(--aoe-trim,0) !important;margin-right:0 !important}' +
    // Grey page backgrounds and shadows waste ink and framed the invoice.
    '#aoe-print-root .aoe-invoice *{background-color:transparent !important;box-shadow:none !important}' +
    '@page{margin:10mm}' +
    '}';

  function invoicesToPdf(newOnly) {
    if (busy) return;
    if (!orders.length) return setStatus('Scan your orders first, then tap this again.');
    if (document.getElementById('aoe-print-root')) return setStatus('An invoice batch is already open. Close it first.');
    var saved = newOnly ? loadSaved() : {};
    var list = orders.filter(function (o) {
      return o.invoice_link && sameOrigin(o.invoice_link) && !(newOnly && saved[o.order_number]);
    });
    if (!list.length) {
      return setStatus(newOnly
        ? 'No new invoices. All ' + orders.length + ' scanned order(s) are already saved.'
        : 'No invoice links found for the scanned orders.');
    }
    busy = true;
    ui.panel.classList.remove('open');

    var oldTitle = document.title;
    var style = document.createElement('style');
    style.id = 'aoe-print-style';
    style.textContent = PRINT_CSS;
    (document.head || document.documentElement).appendChild(style);

    var root = document.createElement('div');
    root.id = 'aoe-print-root';
    root.innerHTML =
      '<div class="aoe-pbar"><span class="aoe-msg">Loading invoices…</span>' +
      '<button type="button" data-p="print" disabled>Print / Save as PDF</button>' +
      '<button type="button" data-p="mark" class="aoe-hide">I saved the PDF</button>' +
      '<button type="button" data-p="skip" class="s aoe-hide">Not saved</button>' +
      '<button type="button" data-p="close" class="s">Close</button></div>' +
      '<div class="aoe-pages"></div>';
    document.body.appendChild(root);
    var out = root.querySelector('.aoe-pages');
    var msg = root.querySelector('.aoe-msg');
    var btn = root.querySelector('[data-p="print"]');
    var markBtn = root.querySelector('[data-p="mark"]');
    var skipBtn = root.querySelector('[data-p="skip"]');
    var loaded = []; // order numbers whose invoice actually made it into this batch
    var cancelled = false;

    function askMark() {
      if (!newOnly || !loaded.length) return;
      markBtn.textContent = 'I saved the PDF (mark ' + loaded.length + ' as saved)';
      markBtn.classList.remove('aoe-hide');
      skipBtn.classList.remove('aoe-hide');
    }
    // Lay the batch out at portrait paper width (A4/Letter minus 10mm margins
    // is ~718-740 CSS px; 700 leaves room). Amazon's ~1000px-wide invoice then
    // overflows; zoom = 700 / that width shrinks the whole thing to fit, keeping
    // columns and text intact (and selectable). Landscape just gets a margin.
    function fitZoom() {
      // v1.4.2 only set zoom, so in print the zoomed box got WIDER (page width
      // / zoom), Amazon's centered layout spread out, and the invoice landed
      // off-centre and clipped. Now: lay out at a fixed width W, measure where
      // the visible content actually is (text and images, not empty
      // wrappers), trim the empty left gap, and lock that same width for print.
      var TARGET = 700;
      var prevOut = out.style.cssText;
      var secs = qsa(out, 'section.aoe-invoice');
      function measure(W) {
        out.style.cssText = 'width:' + W + 'px !important;max-width:none !important;padding:0 !important;zoom:1 !important;margin:0 !important';
        var minL = Infinity, maxR = 0;
        secs.forEach(function (sec) {
          sec.style.marginLeft = '';
          var base = sec.getBoundingClientRect().left;
          qsa(sec, '*').forEach(function (el) {
            if (el.className === 'aoe-marker') return; // ours, not part of Amazon's layout
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height) return;
            var leaf = el.nodeName === 'IMG' || el.nodeName === 'svg' ||
              Array.prototype.some.call(el.childNodes, function (n) { return n.nodeType === 3 && n.nodeValue.trim(); });
            if (!leaf) return;
            minL = Math.min(minL, r.left - base);
            maxR = Math.max(maxR, r.right - base);
          });
        });
        if (minL === Infinity) { minL = 0; maxR = W; }
        return { left: Math.max(0, Math.floor(minL)), right: Math.ceil(maxR) };
      }
      var W = TARGET, m = measure(W);
      // Content wider than the box: widen the box to fit it, then re-measure.
      for (var k = 0; k < 3 && m.right > W + 2; k++) { W = Math.min(2000, m.right + 16); m = measure(W); }
      out.style.cssText = prevOut;
      var trim = m.left > 12 ? m.left - 8 : 0;
      var contentW = Math.max(100, m.right - trim + 8);
      var z = Math.max(0.35, Math.min(1, TARGET / contentW));
      z = Math.floor(z * 1000) / 1000;
      root.style.setProperty('--aoe-zoom', String(z));
      root.style.setProperty('--aoe-w', W + 'px');
      root.style.setProperty('--aoe-trim', (-trim) + 'px');
      root.style.setProperty('--aoe-mk', trim + 'px');
      root.style.setProperty('--aoe-cw', contentW + 'px');
      return z;
    }
    function closeBatch() {
      cancelled = true;
      busy = false;
      root.remove();
      style.remove();
      document.title = oldTitle;
      window.removeEventListener('afterprint', askMark);
    }
    window.addEventListener('afterprint', askMark);

    root.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-p]') : null;
      if (!t || !root.contains(t)) return;
      e.preventDefault();
      e.stopPropagation();
      var a = t.getAttribute('data-p');
      if (a === 'print') {
        fitZoom();
        // Safari and Chrome use the page title as the default PDF file name.
        document.title = baseName();
        window.print();
        setTimeout(askMark, 500);
      } else if (a === 'mark') {
        markSaved(loaded);
        msg.textContent = 'Marked ' + loaded.length + ' invoice(s) as saved.';
        markBtn.classList.add('aoe-hide'); skipBtn.classList.add('aoe-hide');
        setStatus('Marked ' + loaded.length + ' invoice(s) as saved. They will be skipped next time.');
      } else if (a === 'skip') {
        msg.textContent = 'Not marked. These invoices will be included again next time.';
        markBtn.classList.add('aoe-hide'); skipBtn.classList.add('aoe-hide');
      } else if (a === 'close') {
        closeBatch();
      }
    });

    var styles = new Set();
    var ok = 0, failed = 0, i = 0;
    function copyStyles(src) {
      // Only the invoice's inline <style>; Amazon's main stylesheets are already on this page.
      qsa(src, 'style').forEach(function (el) {
        var css = el.textContent;
        if (!css || styles.has(css)) return;
        styles.add(css);
        var n = document.createElement('style');
        n.textContent = css;
        root.insertBefore(n, out);
      });
    }

    function nextInvoice() {
      if (cancelled) return setStatus('Invoice batch closed.');
      if (i >= list.length) {
        busy = false;
        msg.textContent = ok + ' invoice(s) ready' + (failed ? ', ' + failed + ' failed (they stay unsaved)' : '') + '.';
        btn.disabled = !ok;
        setStatus('Invoices ready. Tap "Print / Save as PDF"' +
          (IS_IOS ? ', then Share > Save to Files.' : ', then choose Save as PDF.'));
        return;
      }
      var o = list[i++];
      msg.textContent = 'Loading invoice ' + i + ' of ' + list.length + '…';
      (i === 1 ? Promise.resolve() : sleep(1000 + Math.random() * 700))
        .then(function () { return resolveInvoiceDoc(o.invoice_link, o.order_number); })
        .then(function (r) {
          if (cancelled) return;
          copyStyles(r.doc);
          var sec = sanitizeInto(document, r.doc);
          sec.setAttribute('data-order', o.order_number);
          if (o.order_number) {
            var marker = document.createElement('div');
            marker.className = 'aoe-marker';
            marker.textContent = 'Invoice-start ' + o.order_number;
            sec.insertBefore(marker, sec.firstChild);
          }
          out.appendChild(sec);
          o.invoice_link = r.url;
          if (o.order_number) loaded.push(o.order_number);
          ok++;
        })
        .catch(function (e) {
          failed++;
          var err = document.createElement('div');
          err.className = 'aoe-err';
          err.textContent = 'Order ' + (o.order_number || '?') + ': could not load invoice (' + e.message + '). ' + o.invoice_link;
          out.appendChild(err);
        })
        .then(nextInvoice);
    }
    nextInvoice();
  }

  // ---------- remembering which invoices are already saved ----------
  var SAVED_KEY = 'aoe_saved_invoices_v1';
  function loadSaved() {
    try { var o = JSON.parse(localStorage.getItem(SAVED_KEY) || '{}'); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
    catch (e) { return {}; }
  }
  function storeSaved(obj) {
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(obj)); return true; } catch (e) { return false; }
  }
  function markSaved(ids) {
    var o = loadSaved();
    var now = new Date().toISOString();
    ids.forEach(function (id) { if (id && !o[id]) o[id] = now; });
    storeSaved(o);
    renderSaved();
  }
  function savedCount() { return Object.keys(loadSaved()).length; }

  function isoDate(s) {
    var d = new Date(s);
    if (s && !isNaN(d.getTime()) && d.getFullYear() > 1995) {
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    return clean(s).replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'unknown-date';
  }
  function markScannedSaved() {
    var ids = orders.map(function (o) { return o.order_number; }).filter(Boolean);
    if (!ids.length) return setStatus('Scan your orders first.');
    if (!window.confirm('Mark all ' + ids.length + ' scanned order(s) as already saved? Their invoices will be skipped from now on.')) return;
    markSaved(ids);
    setStatus('Marked ' + ids.length + ' order(s) as saved.');
  }
  function copySavedList() {
    var text = Object.keys(loadSaved()).sort().join('\n');
    if (!text) return setStatus('The saved list is empty.');
    ui.preview.value = text;
    ui.preview.style.display = 'block';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { setStatus('Saved list copied (also shown below).'); },
        function () { setStatus('Saved list shown below. Select all and copy.'); });
    } else setStatus('Saved list shown below. Select all and copy.');
  }
  function importSavedList() {
    var text = window.prompt('Paste order numbers that already have an invoice saved (any separator):', '');
    if (!text) return;
    var ids = text.match(new RegExp(ORDER_ID_RE.source, 'g')) || [];
    if (!ids.length) return setStatus('No order numbers found in what you pasted.');
    markSaved(ids);
    setStatus('Added ' + ids.length + ' order number(s) to the saved list.');
  }
  function resetSavedList() {
    if (!window.confirm('Forget all ' + savedCount() + ' saved invoice(s)? Next time every scanned invoice will be downloaded again.')) return;
    storeSaved({});
    renderSaved();
    setStatus('Saved list reset.');
  }

  // ---------- scanning ----------
  var busy = false;
  function scanThisPage() {
    var added = addOrders(parseDoc(document, location.href));
    setStatus('Found ' + added + ' new order(s) on this page. Total: ' + orders.length + '.');
    renderCount();
  }

  function scanAllPages() {
    if (busy) return;
    busy = true;
    var maxPages = Math.max(1, Math.min(100, parseInt(ui.maxPages.value, 10) || 10));
    var page = 1;
    addOrders(parseDoc(document, location.href));
    renderCount();
    var next = findNextUrl(document, location.href);
    var visited = new Set([location.href]);
    setStatus('Page 1: ' + orders.length + ' order(s).');

    function step() {
      if (!next || page >= maxPages || visited.has(next)) {
        busy = false;
        setStatus('Done. ' + orders.length + ' order(s) from ' + page + ' page(s).' + (next && page >= maxPages ? ' Stopped at the page limit.' : ''));
        return;
      }
      visited.add(next);
      page++;
      setStatus('Reading page ' + page + '…');
      var url = next;
      sleep(1200 + Math.random() * 800)
        .then(function () { return fetchDoc(url); })
        .then(function (doc) {
          var added = addOrders(parseDoc(doc, url));
          renderCount();
          setStatus('Page ' + page + ': +' + added + ' (total ' + orders.length + ').');
          next = findNextUrl(doc, url);
          step();
        })
        .catch(function (e) {
          busy = false;
          setStatus('Stopped on page ' + page + ': ' + e.message + '. ' + orders.length + ' order(s) collected so far.');
        });
    }
    step();
  }

  function clearAll() {
    orders = [];
    orderKeys = new Set();
    ui.preview.style.display = 'none';
    renderCount();
    setStatus('Cleared.');
  }

  // ---------- UI (inside a shadow root so Amazon's CSS can't break it) ----------
  var ui = {};
  function setStatus(t) { if (ui.status) ui.status.textContent = t; }
  function renderSaved() { if (ui.saved) ui.saved.textContent = savedCount() + ' saved'; }

  function renderCount() { if (ui.badge) ui.badge.textContent = orders.length ? String(orders.length) : ''; }

  function buildUI() {
    var host = document.createElement('div');
    host.id = 'aoe-host';
    host.style.cssText = 'position:fixed;z-index:2147483646;right:16px;bottom:16px;';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    ui.root = root;
    root.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif}' +
      '.fab{display:flex;align-items:center;gap:6px;background:#232f3e;color:#fff;border:0;border-radius:24px;padding:12px 16px;font-size:14px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}' +
      '.badge{background:#ff9900;color:#111;border-radius:10px;padding:0 7px;font-size:12px;min-width:0}' +
      '.badge:empty{display:none}' +
      '.panel{display:none;position:absolute;right:0;bottom:56px;width:300px;max-width:calc(100vw - 32px);background:#fff;color:#111;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.35);padding:14px}' +
      '.panel.open{display:block;max-height:calc(100vh - 90px);overflow:auto;-webkit-overflow-scrolling:touch}' +
      'h3{margin:0 0 4px;font-size:15px}' +
      '.sub{margin:0 0 10px;font-size:12px;color:#555}' +
      '.row{display:flex;gap:6px;margin:6px 0;flex-wrap:wrap}' +
      'button.b{flex:1 1 0;min-width:0;border:1px solid #ccc;background:#f7f7f7;color:#111;border-radius:8px;padding:9px 6px;font-size:13px;cursor:pointer}' +
      'button.p{background:#ffd814;border-color:#fcd200}' +
      'label{font-size:12px;color:#333;display:flex;align-items:center;gap:6px}' +
      'input{width:56px;padding:4px;border:1px solid #ccc;border-radius:6px;font-size:13px}' +
      '.sec{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#777;margin:10px 0 2px}' +
      '.status{font-size:12px;color:#0a5;min-height:16px;margin-top:8px;word-break:break-word}' +
      'textarea{display:none;width:100%;height:140px;margin-top:8px;font:11px ui-monospace,Menlo,monospace}' +
      '</style>' +
      '<div class="panel" part="panel">' +
      '<h3>Export orders</h3>' +
      '<p class="sub">Read-only. Nothing on Amazon is clicked or changed.</p>' +
      '<div class="row"><button class="b" data-a="scan">Scan this page</button><button class="b p" data-a="all">Scan all pages</button></div>' +
      '<div class="row"><label>Max pages <input type="number" min="1" max="100" value="10" data-f="max"></label></div>' +
      '<div class="sec">Download</div>' +
      '<div class="row"><button class="b" data-a="dl-csv">CSV</button><button class="b" data-a="dl-json">JSON</button></div>' +
      '<div class="sec">Share / save (best on iPhone/iPad)</div>' +
      '<div class="row"><button class="b" data-a="sh-csv">Share CSV</button><button class="b" data-a="sh-json">Share JSON</button></div>' +
      '<div class="sec">Invoice PDF (<span data-f="saved"></span>)</div>' +
      '<div class="row"><button class="b p" data-a="newpdf">New invoices → one PDF</button></div>' +
      '<div class="row"><button class="b" data-a="markall">Mark scanned as saved</button><button class="b" data-a="inv">All scanned invoices</button></div>' +
      '<div class="row"><button class="b" data-a="savedcopy">Show saved list</button><button class="b" data-a="savedimport">Import list</button><button class="b" data-a="savedreset">Reset</button></div>' +
      '<div class="sec">Copy or view</div>' +
      '<div class="row"><button class="b" data-a="cp-csv">Copy CSV</button><button class="b" data-a="cp-json">Copy JSON</button></div>' +
      '<div class="row"><button class="b" data-a="op-csv">Open CSV as text</button><button class="b" data-a="op-json">Open JSON as text</button></div>' +
      '<div class="row"><button class="b" data-a="clear">Clear</button></div>' +
      '<div class="status" data-f="status"></div>' +
      '<textarea readonly data-f="preview"></textarea>' +
      '</div>' +
      '<button class="fab" data-a="toggle">📦 Export orders <span class="badge" data-f="badge"></span></button>';

    ui.panel = root.querySelector('.panel');
    ui.status = root.querySelector('[data-f="status"]');
    ui.badge = root.querySelector('[data-f="badge"]');
    ui.maxPages = root.querySelector('[data-f="max"]');
    ui.preview = root.querySelector('[data-f="preview"]');
    ui.saved = root.querySelector('[data-f="saved"]');
    renderSaved();

    var actions = {
      toggle: function () { ui.panel.classList.toggle('open'); },
      scan: scanThisPage,
      all: scanAllPages,
      'dl-csv': function () { download('csv'); },
      'dl-json': function () { download('json'); },
      'sh-csv': function () { share('csv'); },
      'sh-json': function () { share('json'); },
      'cp-csv': function () { copy('csv'); },
      'cp-json': function () { copy('json'); },
      'op-csv': function () { openAsText('csv'); },
      'op-json': function () { openAsText('json'); },
      inv: function () { invoicesToPdf(false); },
      newpdf: function () { invoicesToPdf(true); },
      markall: markScannedSaved,
      savedcopy: copySavedList,
      savedimport: importSavedList,
      savedreset: resetSavedList,
      clear: clearAll
    };
    root.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-a]') : null;
      if (!t) return;
      e.preventDefault();
      e.stopPropagation();
      var fn = actions[t.getAttribute('data-a')];
      if (fn) fn();
    });

    (document.body || document.documentElement).appendChild(host);
    setStatus(IS_IOS ? 'Tip: on iPhone/iPad, "Share" is the most reliable way to save a file.' : 'Tap "Scan this page" or "Scan all pages".');
  }

  buildUI();

  // Expose a tiny read-only hook for debugging in the console.
  try { window.__amazonOrderExport = { get orders() { return orders.slice(); }, scanThisPage: scanThisPage }; } catch (e) {}
})();
