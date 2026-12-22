// ==UserScript==
// @name         Atlas GlobalNet – Crew Report Downloader
// @namespace    v1-cut
// @version      1.0.1
// @description  Downloads Crew Sick Bank reports from GlobalNet, named "<Report Name> <MON><YY>.xlsx"
// @match        https://employees2.atlasair.com/GlobalNetMVC/CrewSickBank/Reports/*
// @run-at       document-idle
// @grant        none
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/atlas-crew-reports.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/atlas-crew-reports.user.js
// ==/UserScript==

(function () {
  'use strict';

  // Export endpoint per report, and the folder/file name you file it under.
  // Note the two different server-side spellings: ...ExcelExport vs ...ExportToExcel.
  const REPORTS = [
    { key: 'detailed',  name: 'Crew Detailed Payroll Report',        path: 'DetailedPayrollReportExcelExport' },
    { key: 'perdiem',   name: 'Crew Per Diem Report',                path: 'PerDiemReportExcelExport' },
    { key: 'pdsummary', name: 'Crew Per Diem Summary Report',        path: 'PerDiemSummaryReportExcelExport' },
    { key: 'ag',        name: 'Crew Above Guarantee Report',         path: 'AboveGuaranteeReportExportToExcel' },
    { key: 'agsummary', name: 'Crew Above Guarantee Summary Report', path: 'AboveGuaranteeSummaryReportExportToExcel' },
    { key: 'agpayroll', name: 'Crew Above Guarantee Payroll Report', path: 'AboveGuaranteePayrollReportExportToExcel' },
  ];

  const BASE = '/GlobalNetMVC/CrewSickBank/Reports/';
  const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const LOGKEY = 'atlasCrewReports.fetched';

  // "September 2026" -> "SEP26"
  function tag(label) {
    const m = String(label).trim().match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (!m) return null;
    const i = MONTHS.indexOf(m[1].slice(0, 3).toUpperCase());
    return i < 0 ? null : MONTHS[i] + m[2].slice(2);
  }

  function employeeId() {
    const el = document.querySelector('#txtBxEmployeeNameAndId');
    const m = el && String(el.value).match(/\((\d+)\)/);
    if (m) return m[1];
    const ddl = window.jQuery && jQuery('#ddlCrewMembers').data('kendoDropDownList');
    return ddl ? ddl.value() : null;
  }

  function periods() {
    const w = window.jQuery && jQuery('#ddlTimePeriods').data('kendoDropDownList');
    if (!w) return [];
    return (w.dataSource.data() || [])
      .map(d => ({ id: String(d.Id), label: String(d.Label) }))
      .filter(p => tag(p.label));
  }

  function fetched() {
    try { return JSON.parse(localStorage.getItem(LOGKEY) || '{}'); } catch (e) { return {}; }
  }
  function remember(name) {
    const f = fetched(); f[name] = new Date().toISOString().slice(0, 10);
    try { localStorage.setItem(LOGKEY, JSON.stringify(f)); } catch (e) {}
  }

  async function grab(report, period, log) {
    const t = tag(period.label);
    const filename = `${report.name} ${t}.xlsx`;
    const qs = new URLSearchParams({
      employeeId: employeeId(),
      timePeriodId: period.id,
      monthYear: period.label,
    });
    try {
      const res = await fetch(BASE + report.path + '?' + qs.toString(), { credentials: 'same-origin' });
      if (!res.ok) { log(`✗ ${filename} — HTTP ${res.status}`, 'bad'); return false; }
      const blob = await res.blob();
      // A valid .xlsx is a zip: first two bytes are "PK". Anything else is an error page.
      const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      if (head[0] !== 0x50 || head[1] !== 0x4b) { log(`✗ ${filename} — not a spreadsheet`, 'bad'); return false; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 20000);
      remember(filename);
      log(`✓ ${filename}  (${Math.round(blob.size / 1024)} KB)`, 'ok');
      return true;
    } catch (e) {
      log(`✗ ${filename} — ${e.message}`, 'bad');
      return false;
    }
  }

  function ui() {
    const periodList = periods();
    if (!periodList.length) return;

    const box = document.createElement('div');
    box.id = 'acr-panel';
    box.innerHTML = `
      <style>
        #acr-panel{position:fixed;right:16px;bottom:16px;z-index:99999;width:340px;font:13px/1.4 "Segoe UI",system-ui,sans-serif;
          background:#fff;border:1px solid #c8d0e0;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.18);color:#17213a}
        #acr-panel h4{margin:0;padding:9px 12px;background:#1f4fb4;color:#fff;border-radius:7px 7px 0 0;font-size:13px;
          display:flex;justify-content:space-between;align-items:center;cursor:pointer}
        #acr-body{padding:10px 12px;display:grid;gap:9px;max-height:70vh;overflow:auto}
        #acr-panel label{display:flex;gap:7px;align-items:center;font-size:12.5px}
        #acr-panel select{width:100%;padding:4px;border:1px solid #c8d0e0;border-radius:4px;font:inherit}
        #acr-panel .reps{display:grid;gap:3px;border:1px solid #e3e8f2;border-radius:5px;padding:7px}
        #acr-go{width:100%;padding:7px;background:#1f4fb4;color:#fff;border:0;border-radius:5px;font:inherit;cursor:pointer}
        #acr-go:disabled{background:#9aa6c0;cursor:default}
        #acr-log{font:11.5px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap;max-height:150px;overflow:auto;
          background:#f5f7fb;border-radius:5px;padding:7px;display:none}
        #acr-log .ok{color:#1d7a4a}#acr-log .bad{color:#b4232c}
        #acr-panel.min #acr-body{display:none}
      </style>
      <h4><span>Crew Report Downloader</span><span id="acr-min">–</span></h4>
      <div id="acr-body">
        <label style="display:block">Month
          <select id="acr-month">${periodList.map(p => `<option value="${p.id}">${p.label}</option>`).join('')}</select>
        </label>
        <div class="reps">${REPORTS.map(r =>
          `<label><input type="checkbox" data-key="${r.key}" checked> ${r.name.replace('Crew ', '')}</label>`).join('')}
        </div>
        <button id="acr-go">Download selected</button>
        <div id="acr-log"></div>
      </div>`;
    document.body.appendChild(box);

    box.querySelector('h4').onclick = () => box.classList.toggle('min');

    const logEl = box.querySelector('#acr-log');
    const log = (msg, cls) => {
      logEl.style.display = 'block';
      const line = document.createElement('div');
      if (cls) line.className = cls;
      line.textContent = msg;
      logEl.appendChild(line);
      logEl.scrollTop = logEl.scrollHeight;
    };

    box.querySelector('#acr-go').onclick = async (ev) => {
      const btn = ev.target;
      btn.disabled = true;
      logEl.innerHTML = '';
      const sel = box.querySelector('#acr-month');
      const period = { id: sel.value, label: sel.options[sel.selectedIndex].text };
      const chosen = REPORTS.filter(r => box.querySelector(`input[data-key="${r.key}"]`).checked);
      if (!employeeId()) { log('✗ Could not read your employee number from this page', 'bad'); btn.disabled = false; return; }
      log(`${period.label} — ${chosen.length} report(s)`);
      let ok = 0;
      for (const r of chosen) {
        if (await grab(r, period, log)) ok++;
        await new Promise(res => setTimeout(res, 400)); // let Chrome queue each download
      }
      log(`Done: ${ok}/${chosen.length}`);
      btn.disabled = false;
    };
  }

  // Kendo populates the dropdown after load; wait for it, then draw the panel.
  let tries = 0;
  const t = setInterval(() => {
    if (periods().length || ++tries > 40) { clearInterval(t); ui(); }
  }, 250);
})();
